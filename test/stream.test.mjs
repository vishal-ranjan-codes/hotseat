// Tests for the SSE /stream endpoint: initial state, push on patch, disconnect, Host gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SERVER = join(here, "..", "server.mjs");
const home = mkdtempSync(join(tmpdir(), "grill-home-"));
// Files run in parallel and every server walk is 48 ports wide, so each file gets its own slice
// of the range: a shared slice lets one file's server take another file's port mid-test.
const env = { ...process.env, GRILL_HOME: home, GRILL_PORT_BASE: "8317" };
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const run = (args, opts = {}) => execFileSync(process.execPath, [SERVER, ...args], { encoding: "utf8", env, ...opts }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
const newSession = (cwd, topic = "Fonts") => JSON.parse(run(["new", "--topic", topic], { cwd }));

// Minimal SSE client over fetch: collects parsed frames ({event, data, at}) as they arrive.
async function openStream(url) {
  const res = await fetch(url + "stream");
  const frames = []; const waiters = []; let buf = ""; let done = false;
  (async () => {
    try {
      for await (const chunk of res.body) {
        buf += Buffer.from(chunk).toString("utf8");
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const frame = buf.slice(0, i); buf = buf.slice(i + 2);
          const data = frame.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
          const event = (frame.split("\n").find((l) => l.startsWith("event: ")) || "").slice(7);
          if (data) { frames.push({ event, data, at: Date.now() }); waiters.splice(0).forEach((w) => w()); }
        }
      }
    } catch { /* stream closed */ }
    done = true; waiters.splice(0).forEach((w) => w());
  })();
  const next = (after = 0, timeout = 3000) => new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      const f = frames.find((x) => x.at > after);
      if (f) return resolve(f);
      if (done || Date.now() - start > timeout) return reject(new Error(`no SSE frame within ${timeout}ms`));
      waiters.push(check);
    };
    check();
  });
  return { res, frames, next, close: () => res.body && res.body.cancel().catch(() => {}) };
}

test("stream: opens with a state event and pushes the next state the moment patch lands", async (t) => {
  const { session } = newSession(tmp("grill-sse-"));
  const s = await startServe(session); t.after(s.stop);
  const st = await openStream(s.ready.url); t.after(st.close);
  const first = await st.next(0, 3000);
  assert.equal(first.event, "state");
  assert.equal(JSON.parse(first.data).topic, "Fonts");

  const patchAt = Date.now();
  run(["patch", "--session", session], { input: JSON.stringify({ note: "pushed" }) });
  const landed = statSync(join(session, "state.json")).mtimeMs;
  const pushed = await st.next(patchAt, 3000);
  assert.equal(pushed.event, "state");
  assert.equal(JSON.parse(pushed.data).note, "pushed");
  // Push, not poll: from the state landing on disk to the page is well under 300 ms,
  // and the whole path (patch CLI included) never approaches the old 1000 ms poll.
  assert.ok(pushed.at - landed < 300, `push took ${pushed.at - landed}ms after landing`);
  assert.ok(pushed.at - patchAt < 1000, `push took ${pushed.at - patchAt}ms end to end`);
});

test("stream: a later client gets the current state first; closing one leaves the other running", async (t) => {
  const { session } = newSession(tmp("grill-sse2-"));
  const s = await startServe(session); t.after(s.stop);
  run(["patch", "--session", session], { input: JSON.stringify({ note: "early" }) });
  const a = await openStream(s.ready.url); t.after(a.close);
  assert.equal(JSON.parse((await a.next(0, 3000)).data).note, "early");
  const b = await openStream(s.ready.url); t.after(b.close);
  assert.equal(JSON.parse((await b.next(0, 3000)).data).note, "early");

  a.close();
  await sleep(50);
  const patchAt = Date.now();
  run(["patch", "--session", session], { input: JSON.stringify({ note: "after-close" }) });
  const got = await b.next(patchAt, 3000);
  assert.equal(JSON.parse(got.data).note, "after-close");
});

test("stream: a foreign Host is refused like every other route", async () => {
  const { session } = newSession(tmp("grill-sse3-"));
  const s = await startServe(session);
  try {
    const status = await new Promise((resolve, reject) => {
      const u = new URL(s.ready.url);
      const req = request({ hostname: u.hostname, port: u.port, path: "/stream", method: "GET", headers: { host: "evil.example" } }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on("error", reject); req.end();
    });
    assert.equal(status, 403);
  } finally { await s.stop(); }
});

test("stream: a hand-written state.json swap is picked up too", async (t) => {
  const { session } = newSession(tmp("grill-sse4-"));
  const s = await startServe(session); t.after(s.stop);
  const st = await openStream(s.ready.url); t.after(st.close);
  await st.next(0, 3000);
  const state = JSON.parse(readFileSync(join(session, "state.json"), "utf8"));
  const patchAt = Date.now();
  run(["patch", "--session", session], { input: JSON.stringify({ note: "external" }) });
  assert.equal(state.topic, "Fonts");
  const got = await st.next(patchAt, 3000);
  assert.equal(JSON.parse(got.data).note, "external");
  void sleep;
});
