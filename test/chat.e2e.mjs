// End-to-end check of the chat panel and the reply-first roundPending hint.
// Needs Playwright with Chromium, like page.e2e.mjs:
//   PLAYWRIGHT_PKG=file:///path/to/node_modules/@playwright/test/index.mjs node test/chat.e2e.mjs
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const { chromium } = await import(process.env.PLAYWRIGHT_PKG || "@playwright/test");
const here = dirname(fileURLToPath(import.meta.url));
const SERVER = join(here, "..", "server.mjs");
const home = mkdtempSync(join(tmpdir(), "grill-chat-home-"));
const env = { ...process.env, GRILL_HOME: home };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { session } = JSON.parse(execFileSync(process.execPath, [SERVER, "new", "--topic", "Chat topic"], { encoding: "utf8", env, cwd: mkdtempSync(join(tmpdir(), "grill-chat-proj-")) }));
const stateFile = join(session, "state.json");
const base = JSON.parse(readFileSync(stateFile, "utf8"));
const now = new Date().toISOString();
const fixture = (over = {}) => ({
  ...base,
  agent: { status: "waiting", since: now, handled: 0 },
  chat: [],
  questions: [
    { id: "q1", round: 1, deps: [], title: "Storage question", body: "Pick one.", options: [{ k: "A", text: "localStorage" }, { k: "B", text: "Server" }], rec: { option: "A", why: "Simple." }, status: "open", durable: false, updated: false, thread: [] },
  ],
  ...over,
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
const srv = startServe();
const ready = JSON.parse(await srv.nth(1));
const url = ready.url;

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

  check("tab strip shows Discussion | Chat", await page.locator('.tabs [data-tab="disc"]').count() === 1 && await page.locator('.tabs [data-tab="chat"]').count() === 1);
  check("Discussion is the default tab", (await page.locator('.tabs [data-tab="disc"]').getAttribute("class")) === "on");
  check("no unread badge on an empty chat", await page.locator(".tabs .badge").count() === 0);

  // "Ask about this" opens chat with the question attached.
  await page.locator("#ask-about").click();
  await page.locator("#chat-in").waitFor();
  check("ask about this opens the chat tab", (await page.locator('.tabs [data-tab="chat"]').getAttribute("class")) === "on");
  check("the ref chip names the question", (await page.locator(".ref-chip").textContent()).includes("Q1"));
  check("composer is focused", await page.evaluate(() => document.activeElement && document.activeElement.id === "chat-in"));

  // Enter sends immediately as its own event; the message shows as queued until handled.
  await page.locator("#chat-in").fill("why not localStorage?");
  await page.locator("#chat-in").press("Enter");
  await page.waitForFunction(() => document.getElementById("chat-in").value === "");
  const evLines = readFileSync(join(session, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const chatEv = evLines.find((e) => e.actions.some((a) => a.type === "chat"));
  check("chat send lands as its own event with the ref", !!chatEv && chatEv.actions[0].text === "why not localStorage?" && chatEv.actions[0].ref === "q1", JSON.stringify(evLines));
  check("sent message renders as queued until handled", (await page.locator(".msg.pending").count()) === 1 && (await page.locator(".msg.pending .who").textContent()).includes("queued"));
  check("the ref chip is cleared after sending", await page.locator(".ref-chip").count() === 0);

  // The agent's ack patch appends both messages and acks the send. A hidden tab flashes
  // its title and (sound on) beeps for the agent reply — the notification rule's chat half.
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
  const seq = chatEv.seq;
  writeState(fixture({ agent: { status: "waiting", since: now, handled: seq }, chat: [
    { who: "user", text: "why not localStorage?", at: now, ref: "q1" },
    { who: "agent", text: "A second browser would lose them.", at: now, ref: "q1" },
  ] }));
  await page.waitForFunction(() => document.querySelectorAll(".msg .who").length >= 2);
  check("queued message is replaced by the recorded one", await page.locator(".msg.pending").count() === 0);
  check("both chat messages render", (await page.locator(".msgs .msg").count()) === 2);
  check("agent message links back to the question", await page.locator('.msgs .goto[data-goto="q1"]').count() === 1);
  check("chat never records answers", await page.locator(".opt.chosen").count() === 0);
  await page.waitForFunction(() => document.title.startsWith("! "), null, { timeout: 3000, polling: 100 });
  check("a hidden tab flashes its title when an agent chat reply lands", true);
  check("the chat reply plays the notification sound once", (await page.evaluate(() => window.__beeps)) === beepsAfterToggle + 1);
  await page.evaluate(() => { window.dispatchEvent(new Event("focus")); delete document.hidden; });
  check("focusing the tab stops the flash and restores the title", (await page.title()) === "grill · Chat topic");

  // Unread badge while away from the tab.
  await page.locator('.tabs [data-tab="disc"]').click();
  writeState(fixture({ agent: { status: "waiting", since: now, handled: seq }, chat: [
    { who: "user", text: "why not localStorage?", at: now, ref: "q1" },
    { who: "agent", text: "A second browser would lose them.", at: now, ref: "q1" },
    { who: "agent", text: "One more thing.", at: now },
  ] }));
  await page.waitForFunction(() => document.querySelector(".tabs .badge") !== null);
  check("unread badge counts the unseen message", (await page.locator(".tabs .badge").textContent()) === "1");
  await page.locator('.tabs [data-tab="chat"]').click();
  check("opening the chat clears the badge", await page.locator(".tabs .badge").count() === 0);

  // Reply-first hint: roundPending shows "drafting", its end clears it.
  writeState(fixture({ agent: { status: "waiting", since: now, handled: seq, roundPending: seq }, chat: [{ who: "agent", text: "On it.", at: now }] }));
  await page.waitForFunction(() => (document.getElementById("agent-status").textContent || "").includes("drafting the next round"));
  check("roundPending shows drafting the next round", true);
  writeState(fixture({ agent: { status: "waiting", since: now, handled: seq }, chat: [{ who: "agent", text: "On it.", at: now }] }));
  await page.waitForFunction(() => !(document.getElementById("agent-status").textContent || "").includes("drafting"));
  check("clearing roundPending clears the hint", true);

  check("no console errors during the chat flow", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
  await srv.stop();
}
const failed = results.filter((r) => !r.ok);
console.log(`chat e2e: ${results.length - failed.length}/${results.length} checks passed${failed.length ? " — FAILED: " + failed.map((f) => f.name).join("; ") : ""}`);
process.exit(failed.length ? 1 : 0);
