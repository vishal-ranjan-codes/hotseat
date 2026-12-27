// End-to-end check of the reply-first two-patch turn: one send is answered by an ack patch
// (replies recorded, handled reaching the send's seq, the next round announced) and then a round
// patch (new questions, roundPending cleared). Needs Playwright with Chromium, like page.e2e.mjs:
//   PLAYWRIGHT_PKG=file:///path/to/node_modules/@playwright/test/index.mjs node test/split-patch.e2e.mjs
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = await import(process.env.PLAYWRIGHT_PKG || "@playwright/test");
const here = dirname(fileURLToPath(import.meta.url));
const SERVER = join(here, "..", "server.mjs");
const home = mkdtempSync(join(tmpdir(), "grill-split-home-"));
const env = { ...process.env, GRILL_HOME: home };

const { session } = JSON.parse(execFileSync(process.execPath, [SERVER, "new", "--topic", "Split topic"], { encoding: "utf8", env, cwd: mkdtempSync(join(tmpdir(), "grill-split-proj-")) }));
const stateFile = join(session, "state.json");
const base = JSON.parse(readFileSync(stateFile, "utf8"));
const now = new Date().toISOString();
const fixture = () => ({
  ...base,
  agent: { status: "waiting", since: now, handled: 0 },
  questions: [
    { id: "q1", round: 1, deps: [], title: "Storage question", body: "Pick one.", options: [{ k: "A", text: "localStorage" }, { k: "B", text: "Server" }], rec: { option: "A", why: "Simple." }, status: "open", durable: false, updated: false, thread: [] },
  ],
});
const writeState = (s) => writeFileSync(stateFile, JSON.stringify(s, null, 2));
writeState(fixture());

function startServe() {
  const child = spawn(process.execPath, [SERVER, "serve", "--session", session], { env, stdio: ["ignore", "pipe", "inherit"] });
  let buf = ""; const lines = []; const waiters = [];
  child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { lines.push(buf.slice(0, i)); buf = buf.slice(i + 1); waiters.splice(0).forEach((w) => w()); } });
  const nth = (n) => new Promise((res) => { const c = () => (lines.length >= n ? res(lines[n - 1]) : waiters.push(c)); c(); });
  const stop = () => new Promise((res) => { if (child.exitCode !== null || child.signalCode !== null) return res(); child.on("exit", res); child.kill(); });
  return { child, lines, nth, stop };
}
let srv = startServe();
const ready = JSON.parse(await srv.nth(1));
const url = ready.url;
const patch = (p) => execFileSync(process.execPath, [SERVER, "patch", "--session", session], { env, encoding: "utf8", input: JSON.stringify(p) });
const state = () => JSON.parse(readFileSync(stateFile, "utf8"));

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push(String(e)));
const results = [];
const check = (name, ok, extra = "") => { results.push({ name, ok, extra }); if (!ok) console.log("FAIL", name, extra); };

try {
  await page.goto(url);
  await page.locator(".item").first().waitFor();

  // one user send: a staged answer plus a staged discussion message
  await page.locator('.item[data-q="q1"]').click();
  await page.locator('.opt[data-opt="A"]').click();
  await page.locator("#thread-in").fill("Durability matters to me.");
  await page.locator("#stage-thread").click();
  check("the send counts the staged answer and the message", (await page.locator("#send").textContent()) === "Send 2 to Agent");
  await page.locator("#send").click();
  await page.waitForFunction(() => (document.getElementById("staged-list").textContent || "").includes("Sent #"));
  const sent = JSON.parse(readFileSync(join(session, "events.jsonl"), "utf8").trim().split("\n").at(-1));
  check("the send lands as one event with the answer and the message",
    sent.actions.length === 2
    && sent.actions.some((a) => a.q === "q1" && a.type === "answer" && a.kind === "accept" && a.option === "A")
    && sent.actions.some((a) => a.q === "q1" && a.type === "thread" && a.text === "Durability matters to me."),
    JSON.stringify(sent.actions));
  check("the sent note carries a spinner until the agent handles the send",
    await page.locator("#staged-list .sent .spin").count() === 1 && (await page.locator("#staged-list").textContent()).includes(`Sent #${sent.seq}`));

  // Server-gone regression (the dead window a child-killing harness opens): the detached serve
  // dies the moment `wait` delivers this send, so the page is unreachable while the agent
  // handles it. With work in flight the banner must stay calm — no terminal instruction.
  await srv.stop();
  await page.waitForFunction(() => document.getElementById("banner").classList.contains("show"), null, { timeout: 8000 });
  const goneText = await page.locator("#banner").textContent();
  check("server gone with the send in flight: calm banner, no terminal instruction",
    goneText.includes("The agent is handling your send") && !goneText.includes("Resume the grill"), goneText);
  check("the send note says reconnecting, not server gone", (await page.locator("#send-why").textContent()).includes("reconnecting"), await page.locator("#send-why").textContent());
  srv = startServe();
  await page.waitForFunction(() => !document.getElementById("banner").classList.contains("show"), null, { timeout: 5000 });
  check("the banner clears when the server comes back", true);

  // patch 1 — the ack: replies recorded, handled caught up, the next round announced
  patch({
    agent: { status: "waiting", handled: sent.seq, roundPending: sent.seq },
    questions: [{ id: "q1", status: "answered", answer: { kind: "accept", option: "A" }, thread: [
      { who: "user", text: "Durability matters to me." },
      { who: "agent", text: "Logged — backups come in the next round." },
    ] }],
  });
  await page.waitForFunction(() => !(document.getElementById("staged-list").textContent || "").includes("Sent #"));
  check("the sent spinner clears when handled reaches the send's seq", await page.locator("#staged-list .sent .spin").count() === 0);
  check("the ack's recorded answer and reply replace the in-flight staging",
    await page.locator('.opt.chosen[data-opt="A"]').count() === 1
    && (await page.locator("aside .msgs").textContent()).includes("backups come in the next round.")
    && await page.locator("aside .msg.pending").count() === 0);
  check("the ack records handled and roundPending on the agent", state().agent.handled === sent.seq && state().agent.roundPending === sent.seq);
  check("no new question cards yet: the round is still being drafted", (await page.locator("nav .item").count()) === 1);
  await page.waitForFunction(() => (document.getElementById("agent-status").textContent || "").includes("drafting the next round"));
  check("roundPending shows a drafting-the-next-round hint in the agent status", true);
  // Premature-Finish regression: everything is settled here, but the round is still being
  // drafted — the button must not carry the completion indication yet.
  check("during drafting the finish button is not flashing as ready", await page.locator("#finish.ready").count() === 0);
  check("and it does not claim every question is settled", !(await page.locator("#finish").getAttribute("title") || "").includes("Every question is settled"));
  check("early finish stays available, labelled as an action", await page.locator("#finish").isEnabled() && (await page.locator("#finish").textContent()) === "Finish grill");

  // The same dead window seen from the drafting side: the ack has landed and the next round is
  // being written. This is the exact window that used to show "Server gone" in ChatGPT.
  await srv.stop();
  await page.waitForFunction(() => document.getElementById("banner").classList.contains("show"), null, { timeout: 8000 });
  check("server gone while the round is drafted: still the calm in-flight banner",
    (await page.locator("#banner").textContent()).includes("The agent is handling your send"), await page.locator("#banner").textContent());
  srv = startServe();
  await page.waitForFunction(() => !document.getElementById("banner").classList.contains("show"), null, { timeout: 5000 });
  check("the drafting banner clears when the server comes back", true);

  // patch 2 — the round: the new questions land, the hint clears
  // Notification contract: a hidden tab's title flashes and the sound plays when the round
  // lands. The page only flashes while document.hidden, so fake it and count beep() calls.
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { get: () => true, configurable: true });
    window.__beeps = 0;
    window.AudioContext = class {
      constructor() { window.__beeps++; }
      createOscillator() { return { connect() {}, start() {}, stop() {}, frequency: {} }; }
      createGain() { return { connect() {}, gain: {} }; }
      get destination() { return {}; }
      get currentTime() { return 0; }
      close() {}
    };
  });
  await page.locator("#sound-toggle").click();
  const beepsAfterToggle = await page.evaluate(() => window.__beeps);
  patch({
    agent: { roundPending: null },
    questions: [
      { id: "q2", round: 2, deps: ["q1"], title: "Backup target", body: "Where do backups live?", options: [{ k: "A", text: "Same disk" }, { k: "B", text: "Off-site" }], rec: { option: "B", why: "Survives the disk." }, status: "open", durable: false, updated: false, thread: [] },
      { id: "q3", round: 2, deps: ["q1"], title: "Restore drills", body: "How often is a restore tested?", options: [{ k: "A", text: "Quarterly" }, { k: "B", text: "Yearly" }], rec: { option: "A", why: "Often enough." }, status: "open", durable: false, updated: false, thread: [] },
    ],
  });
  await page.waitForFunction(() => !!document.querySelector('.item[data-q="q2"]') && !!document.querySelector('.item[data-q="q3"]'));
  check("the round patch renders the new question cards", (await page.locator("nav .item").count()) === 3 && (await page.locator("nav .round.current").textContent()).includes("Round 2"));
  await page.waitForFunction(() => !(document.getElementById("agent-status").textContent || "").includes("drafting"));
  check("clearing roundPending clears the drafting hint", true);
  check("the round patch clears roundPending in the state", !("roundPending" in state().agent));
  await page.waitForFunction(() => document.title.startsWith("! "), null, { timeout: 3000, polling: 100 });
  check("a hidden tab flashes its title when the round lands", true);
  check("the round landing plays the notification sound once", (await page.evaluate(() => window.__beeps)) === beepsAfterToggle + 1);
  await page.evaluate(() => { window.dispatchEvent(new Event("focus")); delete document.hidden; });
  check("focusing the tab stops the flash and restores the title", (await page.title()) === "grill · Split topic");

  // The genuinely-complete state: every question settled and no round being drafted is the
  // only state that carries the completion indication.
  patch({
    questions: [
      { id: "q2", status: "answered", answer: { kind: "option", option: "B" } },
      { id: "q3", status: "answered", answer: { kind: "option", option: "A" } },
    ],
  });
  await page.waitForFunction(() => document.getElementById("finish").classList.contains("ready"), null, { timeout: 5000 });
  check("with every question settled and no round pending the finish button is ready",
    (await page.locator("#finish").getAttribute("title") || "").includes("Every question is settled"));

  // net:: errors are the deliberate server-gone fetches from the dead-window checks above.
  const real = errors.filter((e) => !/net::ERR_/.test(e));
  check("no console errors during the two-patch turn", real.length === 0, real.join(" | "));
} finally {
  await browser.close();
  await srv.stop();
}
const failed = results.filter((r) => !r.ok);
console.log(`split-patch e2e: ${results.length - failed.length}/${results.length} checks passed${failed.length ? " — FAILED: " + failed.map((f) => f.name).join("; ") : ""}`);
process.exit(failed.length ? 1 : 0);
