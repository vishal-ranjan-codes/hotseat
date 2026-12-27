// Tests for the patch surface: top-level chat appends and agent.roundPending.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SERVER = join(here, "..", "server.mjs");
const home = mkdtempSync(join(tmpdir(), "grill-home-"));
// Files run in parallel and every server walk is 48 ports wide, so each file gets its own slice
// of the range: a shared slice lets one file's server take another file's port mid-test.
const env = { ...process.env, GRILL_HOME: home, GRILL_PORT_BASE: "8117" };
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const run = (args, opts = {}) => execFileSync(process.execPath, [SERVER, ...args], { encoding: "utf8", env, ...opts }).trim();
const newSession = (cwd, topic = "Fonts") => JSON.parse(run(["new", "--topic", topic], { cwd }));
const patch = (session, p) => run(["patch", "--session", session], { input: JSON.stringify(p) });
const state = (session) => JSON.parse(readFileSync(join(session, "state.json"), "utf8"));
function patchFails(session, p) {
  try { patch(session, p); } catch (e) { return String(e.stderr || e.message); }
  return null;
}

function lineReader(stream) {
  const lines = []; const waiters = []; let buf = "";
  stream.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { lines.push(buf.slice(0, i)); buf = buf.slice(i + 1); waiters.splice(0).forEach((w) => w()); } });
  const nth = (n) => new Promise((res) => { const check = () => (lines.length >= n ? res(lines[n - 1]) : waiters.push(check)); check(); });
  return { lines, nth };
}
async function startServe(session) {
  const child = spawn(process.execPath, [SERVER, "serve", "--session", session], { env, stdio: ["ignore", "pipe", "inherit"] });
  const out = lineReader(child.stdout);
  // Fail loudly if serve dies before speaking: otherwise the test hangs until the runner timeout.
  const ready = JSON.parse(await Promise.race([
    out.nth(1),
    new Promise((_, rej) => child.on("exit", (code, sig) => rej(new Error(`serve exited before its ready line (code ${code}, signal ${sig})`)))),
  ]));
  const stop = () => new Promise((res) => { if (child.exitCode !== null || child.signalCode !== null) return res(); child.on("exit", res); child.kill(); });
  return { child, ready, out, stop };
}

test("patch: chat appends like threads, at is stamped, later patches append", () => {
  const { session } = newSession(tmp("grill-chat-"));
  patch(session, { chat: [{ who: "user", text: "why not localStorage?", at: "2026-01-01T00:00:00Z" }, { who: "agent", text: "A second browser would lose them." }] });
  let s = state(session);
  assert.equal(s.chat.length, 2);
  assert.equal(s.chat[0].at, "2026-01-01T00:00:00Z");
  assert.match(s.chat[1].at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(s.chat[1].who, "agent");
  patch(session, { chat: [{ who: "user", text: "makes sense", ref: "q7" }] });
  s = state(session);
  assert.equal(s.chat.length, 3);
  assert.equal(s.chat[2].ref, "q7");
  const out = patch(session, { chat: [{ who: "agent", text: "ok" }] });
  assert.match(out, /"ok":true/);
  assert.equal(state(session).chat.length, 4);
});

test("patch: bad chat shapes are rejected and the state is untouched", () => {
  const { session } = newSession(tmp("grill-chat2-"));
  patch(session, { chat: [{ who: "user", text: "hi" }] });
  const before = state(session);
  assert.ok(patchFails(session, { chat: [{ who: "bot", text: "hi" }] }), "bad who rejected");
  assert.ok(patchFails(session, { chat: [{ who: "user", text: 42 }] }), "non-string text rejected");
  assert.ok(patchFails(session, { chat: [{ who: "user" }] }), "missing text rejected");
  assert.ok(patchFails(session, { chat: [{ who: "user", text: "hi", ref: 7 }] }), "non-string ref rejected");
  assert.deepEqual(state(session), before);
});

test("patch: agent.roundPending records, null deletes, bad values rejected", () => {
  const { session } = newSession(tmp("grill-rp-"));
  patch(session, { agent: { status: "waiting", handled: 3, roundPending: 3 } });
  let s = state(session);
  assert.equal(s.agent.roundPending, 3);
  assert.equal(s.agent.handled, 3);
  assert.equal(s.agent.status, "waiting");
  patch(session, { agent: { roundPending: null } });
  assert.equal("roundPending" in state(session).agent, false);
  assert.ok(patchFails(session, { agent: { roundPending: "x" } }), "string rejected");
  assert.ok(patchFails(session, { agent: { roundPending: -1 } }), "negative rejected");
  assert.ok(patchFails(session, { agent: { roundPending: 1.5 } }), "non-integer rejected");
});

test("send: a chat action is queued and printed like any other action", async (t) => {
  const { session } = newSession(tmp("grill-chat3-"));
  const s = await startServe(session); t.after(s.stop);
  const actions = [{ type: "chat", text: "can we revisit q2?", ref: "q2" }];
  const r = await fetch(s.ready.url + "send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ actions }) });
  assert.deepEqual(await r.json(), { ok: true, seq: 1 });
  const ev = JSON.parse(await s.out.nth(2));
  assert.equal(ev.type, "send");
  assert.deepEqual(ev.actions, actions);
});
