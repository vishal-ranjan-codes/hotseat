// Tests for the sandbox-compatibility surface: liveness decided by the HTTP identity probe (a
// pid check that throws EPERM or lies must not be read as death), the doctor diagnostic, the
// preferred port range, wait --serve relaunch, and the host daemon.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SERVER = join(here, "..", "server.mjs");
const home = mkdtempSync(join(tmpdir(), "grill-compat-home-"));
// Files run in parallel and every server walk is 48 ports wide, so each file gets its own slice
// of the range: a shared slice lets one file's server take another file's port mid-test.
const env = { ...process.env, GRILL_HOME: home, GRILL_PORT_BASE: "7917" };
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const run = (args, opts = {}) => execFileSync(process.execPath, [SERVER, ...args], { encoding: "utf8", env, ...opts }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const newSession = (cwd, topic = "Fonts") => JSON.parse(run(["new", "--topic", topic], { cwd }));
const serverFile = (session) => join(session, "server.json");
const readServer = (session) => JSON.parse(readFileSync(serverFile(session), "utf8"));
const writeServer = (session, obj) => writeFileSync(serverFile(session), JSON.stringify(obj, null, 2));

function lineReader(stream) {
  const lines = []; const waiters = []; let buf = "";
  stream.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { lines.push(buf.slice(0, i)); buf = buf.slice(i + 1); waiters.splice(0).forEach((w) => w()); } });
  const nth = (n) => new Promise((res) => { const check = () => (lines.length >= n ? res(lines[n - 1]) : waiters.push(check)); check(); });
  return { lines, nth };
}
async function startServe(session, extra = []) {
  const child = spawn(process.execPath, [SERVER, "serve", "--session", session, ...extra], { env, stdio: ["ignore", "pipe", "inherit"] });
  const out = lineReader(child.stdout);
  // Fail loudly if serve dies before speaking: otherwise the test hangs until the runner timeout.
  const ready = JSON.parse(await Promise.race([
    out.nth(1),
    new Promise((_, rej) => child.on("exit", (code, sig) => rej(new Error(`serve exited before its ready line (code ${code}, signal ${sig})`)))),
  ]));
  const stop = () => new Promise((res) => { if (child.exitCode !== null || child.signalCode !== null) return res(); child.on("exit", res); child.kill(); });
  return { child, ready, out, stop };
}
const detach = (session, extra = [], envOverride = {}) =>
  spawnSync(process.execPath, [SERVER, "serve", "--session", session, "--detach", ...extra], { env: { ...env, ...envOverride }, encoding: "utf8", timeout: 15000 });
// A pid that is verifiably dead: spawn a process that exits immediately and use its pid.
const deadPid = () => spawnSync(process.execPath, ["-e", ""], { timeout: 15000 }).pid;
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const killPid = async (pid) => {
  // pid === process.pid happens when a test forges server.json with our own pid; never kill ourselves.
  if (!pid || pid === process.pid || !pidAlive(pid)) return;
  try { process.kill(pid); } catch { return; }
  for (let i = 0; i < 100 && pidAlive(pid); i++) await sleep(50);
};
const killSessionServer = (session) => async () => {
  try { await killPid(readServer(session).pid); } catch { /* none started */ }
};

test("liveness: a dead pid in server.json is not proof of death — the identity probe decides", async (t) => {
  const { session } = newSession(tmp("grill-lv-"));
  const s = await startServe(session); t.after(s.stop);
  const info = readServer(session);
  const gone = deadPid();
  writeServer(session, { ...info, pid: gone }); // the sandbox case generalised: a wrong pid answer
  assert.equal(run(["url", "--session", session]), info.url, "url prints while the server answers for this session");
  const again = detach(session);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(JSON.parse(again.stdout.trim()).already, true, "no duplicate launch against a live server");
  assert.equal(readServer(session).pid, gone, "and the record was not rewritten by a second server");
});

test("liveness: an alive pid whose server does not answer is inconclusive — never a blind relaunch", async (t) => {
  const { session } = newSession(tmp("grill-lu-"));
  t.after(killSessionServer(session));
  writeServer(session, { url: "http://127.0.0.1:1/", port: 1, pid: process.pid, started: new Date().toISOString(), host: "127.0.0.1" });
  const r = detach(session);
  assert.equal(r.status, 0, r.stderr);
  const ready = JSON.parse(r.stdout.trim());
  assert.equal(ready.already, true, "EPERM/alive is not evidence the server is gone");
  assert.equal(ready.pid, process.pid);
});

test("liveness: an ESRCH pid and no identity answer is death — serve takes over the remembered port", async (t) => {
  const { session } = newSession(tmp("grill-ld-"));
  t.after(killSessionServer(session));
  const { createServer } = await import("node:net");
  const probe = createServer(); await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port; await new Promise((r) => probe.close(r));
  writeServer(session, { url: `http://127.0.0.1:${port}/`, port, pid: deadPid(), started: new Date().toISOString(), host: "127.0.0.1" });
  const r = detach(session);
  assert.equal(r.status, 0, r.stderr);
  const ready = JSON.parse(r.stdout.trim());
  assert.equal(ready.already, undefined, "the dead server is relaunched");
  assert.equal(new URL(ready.url).port, String(port), "on the remembered port");
  assert.equal((await fetch(ready.url + "state")).status, 200);
});

// ---- doctor ----
const doctor = (args = []) => {
  try { return { code: 0, out: run(["doctor", ...args]) }; }
  catch (e) { return { code: e.status ?? 1, out: String(e.stdout || "").trim() }; }
};

test("doctor: bare doctor is the loopback preflight and it passes here", () => {
  const d = doctor();
  assert.equal(d.code, 0, d.out);
  assert.match(d.out, /loopback: ok/);
});

test("doctor: a live session is reported with its url; a gone one is reported as gone, not as a network problem", async (t) => {
  const { session } = newSession(tmp("grill-dr-"));
  const s = await startServe(session); t.after(s.stop);
  const live = doctor(["--session", session]);
  assert.equal(live.code, 0, live.out);
  assert.ok(live.out.includes(`session: live at ${s.ready.url}`), live.out);
  const dead = newSession(tmp("grill-dr2-"));
  writeServer(dead.session, { url: "http://127.0.0.1:1/", port: 1, pid: deadPid(), started: new Date().toISOString(), host: "127.0.0.1" });
  const d = doctor(["--session", dead.session]);
  assert.equal(d.code, 1);
  assert.match(d.out, /loopback: ok/);
  assert.match(d.out, /session: gone/);
  assert.doesNotMatch(d.out, /network access/i, "a dead server is not a network fault");
});

test("doctor: --url probes the given server and names a reachable one", async (t) => {
  const { session } = newSession(tmp("grill-dr3-"));
  const s = await startServe(session); t.after(s.stop);
  const good = doctor(["--url", s.ready.url]);
  assert.equal(good.code, 0, good.out);
  assert.match(good.out, /url: reachable/);
  assert.ok(good.out.includes(session), good.out);
  const bad = doctor(["--url", "http://127.0.0.1:1/"]);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /url: nothing answers/);
});

// ---- preferred port range ----
test("ports: serve takes GRILL_PORT_BASE and walks the range before going ephemeral", async (t) => {
  const { session } = newSession(tmp("grill-ports-"));
  t.after(killSessionServer(session));
  const { createServer } = await import("node:net");
  const base = 30000 + Math.floor(Math.random() * 2000) * 2;
  const first = detach(session, [], { GRILL_PORT_BASE: String(base) });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(new URL(JSON.parse(first.stdout.trim()).url).port, String(base), "a free base is taken exactly");
  await killSessionServer(session)();
  // The OS can release a killed server's socket a beat after its pid is gone; retry the bind.
  const blocker = createServer();
  for (let i = 0; ; i++) {
    try { await new Promise((res, rej) => { const onErr = (e) => rej(e); blocker.once("error", onErr); blocker.listen(base, "127.0.0.1", () => { blocker.off("error", onErr); res(); }); }); break; }
    catch (e) { if (i >= 20) throw e; await sleep(100); }
  }
  t.after(() => blocker.close());
  const second = detach(session, [], { GRILL_PORT_BASE: String(base) });
  assert.equal(second.status, 0, second.stderr);
  const port = Number(new URL(JSON.parse(second.stdout.trim()).url).port);
  assert.ok(port > base && port < base + 48, `walks the range past the blocked base, got ${port}`);
});

// ---- wait --serve ----
test("wait --serve: brings the page server up and revives one the harness killed", async (t) => {
  const { session } = newSession(tmp("grill-ws-"));
  const w = spawn(process.execPath, [SERVER, "wait", "--session", session, "--after", "0", "--timeout", "60", "--serve"], { env, stdio: ["ignore", "pipe", "inherit"] });
  const out = lineReader(w.stdout);
  t.after(async () => { try { w.kill(); } catch { /* gone */ } await killSessionServer(session)(); });
  const answered = async () => {
    try {
      const s = JSON.parse(readFileSync(serverFile(session), "utf8"));
      if (!s.url || !s.pid) return null;
      const r = await fetch(s.url + "listener", { signal: AbortSignal.timeout(1000) });
      return r.ok ? s : null;
    } catch { return null; }
  };
  let first = null;
  for (let i = 0; i < 100 && !first; i++) { first = await answered(); if (!first) await sleep(100); }
  assert.ok(first, "the page server came up under wait --serve");
  await killPid(first.pid);
  let second = null;
  for (let i = 0; i < 150 && !(second && second.pid !== first.pid); i++) { await sleep(100); second = await answered(); }
  assert.ok(second && second.pid !== first.pid, "a killed page server is revived with a fresh pid");
  assert.equal(out.lines.length, 0, "stdout stays send-only while the server is tended");
});

// ---- host daemon ----
test("host: serves every unfinished session and stops the server of a finished one", async (t) => {
  const hostHome = mkdtempSync(join(tmpdir(), "grill-host-home-"));
  const henv = { ...env, GRILL_HOME: hostHome };
  const runH = (args, opts = {}) => execFileSync(process.execPath, [SERVER, ...args], { encoding: "utf8", env: henv, ...opts }).trim();
  const { session } = JSON.parse(runH(["new", "--topic", "Hosted"], { cwd: tmp("grill-host-cwd-") }));
  const d = spawn(process.execPath, [SERVER, "host", "--interval", "0.5"], { env: henv, stdio: ["ignore", "pipe", "inherit"] });
  t.after(async () => { try { d.kill(); } catch { /* gone */ } await killSessionServer(session)(); });
  const answered = async () => {
    try {
      const s = JSON.parse(readFileSync(serverFile(session), "utf8"));
      if (!s.url || !s.pid) return null;
      const r = await fetch(s.url + "state", { signal: AbortSignal.timeout(1000) });
      return r.ok ? s : null;
    } catch { return null; }
  };
  let up = null;
  for (let i = 0; i < 100 && !up; i++) { up = await answered(); if (!up) await sleep(100); }
  assert.ok(up, "the daemon served the unfinished session");
  runH(["patch", "--session", session], { input: JSON.stringify({ finished: { doc: "docs/hosted-design.md" } }) });
  let stopped = false;
  for (let i = 0; i < 100 && !stopped; i++) { await sleep(100); stopped = !(await answered()); }
  assert.ok(stopped, "the daemon stopped the finished session's server");
});

// ---- install --host ----
test("install --host: registers a Startup launcher, --uninstall removes only the one it wrote", () => {
  const appdata = mkdtempSync(join(tmpdir(), "grill-appdata-"));
  const inst = (args) => execFileSync(process.execPath, [join(here, "..", "install.mjs"), ...args], { encoding: "utf8", env: { ...process.env, APPDATA: appdata }, cwd: tmp("grill-inst-cwd-") }).trim();
  if (process.platform !== "win32") {
    assert.match(inst(["--host", "--dry-run"]), /LaunchAgent|crontab/);
    return;
  }
  const vbs = join(appdata, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "hotseat-host.vbs");
  assert.match(inst(["--host", "--dry-run"]), /write/);
  assert.equal((() => { try { readFileSync(vbs); return true; } catch { return false; } })(), false, "dry-run writes nothing");
  assert.match(inst(["--host"]), /wrote/);
  const body = readFileSync(vbs, "utf8");
  assert.match(body, /hotseat host launcher/);
  assert.ok(body.includes("server.mjs") && body.includes(process.execPath), "it runs node on the installed server.mjs, hidden");
  inst(["--host", "--uninstall"]);
  assert.equal((() => { try { readFileSync(vbs); return true; } catch { return false; } })(), false, "ours is gone");
  writeFileSync(vbs, "' someone else's own startup script");
  assert.match(inst(["--host", "--uninstall"]), /SKIPPED/);
  assert.match(readFileSync(vbs, "utf8"), /someone else/, "a foreign file with our name is never deleted");
});
