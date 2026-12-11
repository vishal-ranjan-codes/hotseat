// Keyboard contract: j/k/arrows move between questions, 1-4 pick options,
// a accepts the recommendation, d defers (or reopens), and typing stays typing.
// PLAYWRIGHT_PKG=file:///path/to/node_modules/@playwright/test/index.mjs node test/keyboard.e2e.mjs
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = await import(process.env.PLAYWRIGHT_PKG || "@playwright/test");
const server = join(dirname(fileURLToPath(import.meta.url)), "..", "server.mjs");
const scratch = mkdtempSync(join(tmpdir(), "grill-keys-"));
const env = { ...process.env, GRILL_HOME: join(scratch, "home") };
const cli = (args, input) => execFileSync(process.execPath, [server, ...args], { env, cwd: scratch, encoding: "utf8", input });
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
let child, checks = 0;
const check = (name, ok, detail = "") => {
  assert.ok(ok, name + (detail ? " · " + detail : ""));
  checks++;
  console.log(`ok ${checks} - ${name}`);
};
const stop = async () => {
  // Windows leaves exitCode null after a signal kill; signalCode is the dead marker.
  if (child && child.exitCode === null && child.signalCode === null) await new Promise((resolve) => { child.once("exit", resolve); child.kill(); });
};
try {
  const { session } = JSON.parse(cli(["new", "--topic", "Keyboard contract"]));
  cli(["patch", "--session", session], JSON.stringify({
    agent: { status: "waiting", handled: 0 },
    questions: [
      { id: "q1", round: 1, title: "First", body: "One?", rec: { option: "b", text: "b", why: "because" }, options: [{ k: "a", text: "alpha" }, { k: "b", text: "beta" }, { k: "c", text: "gamma" }], status: "open" },
      { id: "q2", round: 1, title: "Second", body: "Two?", multi: true, rec: { options: ["x", "y"], text: "x+y", why: "both" }, options: [{ k: "x", text: "ex" }, { k: "y", text: "why" }], status: "open" },
      { id: "q3", round: 2, title: "Third", body: "Three?", rec: { option: "m", text: "m", why: "maybe" }, options: [{ k: "m", text: "em" }, { k: "n", text: "en" }], status: "deferred" },
    ],
  }));
  child = spawn(process.execPath, [server, "serve", "--session", session], { env, stdio: ["ignore", "pipe", "inherit"] });
  const ready = await new Promise((resolve, reject) => {
    let output = "";
    const timeout = setTimeout(() => reject(new Error("Server did not become ready")), 5000);
    child.once("error", (error) => { clearTimeout(timeout); reject(error); });
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const line = output.split("\n").find((s) => s.includes('"type":"ready"'));
      if (line) { clearTimeout(timeout); resolve(JSON.parse(line)); }
    });
  });
  await page.goto(ready.url);
  await page.locator('.item[data-q="q1"]').click();
  const selectedId = () => page.locator(".item.selected").getAttribute("data-q");
  const stagedLine = () => page.locator(".staged-line").first().textContent();
  const stagedOpts = () => page.locator("li.opt.staged:not(.text-answer)").count();

  await page.keyboard.press("j");
  check("j moves to the next question", (await selectedId()) === "q2");
  await page.keyboard.press("ArrowDown");
  check("ArrowDown moves to the next question", (await selectedId()) === "q3");
  await page.keyboard.press("ArrowUp");
  check("ArrowUp moves back", (await selectedId()) === "q2");
  await page.keyboard.press("k");
  check("k moves back to the first question", (await selectedId()) === "q1");

  await page.keyboard.press("3");
  check("3 stages the third option", (await stagedLine()).includes("Staged: option c"));
  await page.keyboard.press("a");
  check("a stages the recommended option as accepted", (await stagedLine()).includes("Staged: accept b"));
  await page.keyboard.press("d");
  check("d stages a defer", (await stagedLine()).includes("Staged: defer"));
  await page.keyboard.press("1");
  check("a later option press replaces the staged defer", (await stagedLine()).includes("Staged: option a"));

  await page.locator("#free").click();
  await page.keyboard.press("3");
  check("typing a digit in a compose box stages nothing", (await stagedLine()).includes("Staged: option a") && (await stagedOpts()) === 1 && (await page.locator("#free").inputValue()) === "3");

  await page.locator('.item[data-q="q2"]').click();
  await page.keyboard.press("1");
  check("1 toggles an option on a multi question", (await stagedOpts()) === 1);
  await page.keyboard.press("2");
  check("a second digit adds to the staged set", (await stagedOpts()) === 2);
  await page.keyboard.press("a");
  check("a on a multi question accepts the recommended set", (await stagedLine()).includes("Staged: accept") && (await stagedOpts()) === 2);

  await page.locator('.item[data-q="q3"]').click();
  await page.keyboard.press("d");
  check("d on a deferred question stages a reopen", (await stagedLine()).includes("Staged: reopen"));

  await page.locator('.item[data-q="q1"]').click();
  await page.keyboard.press("/");
  check("/ focuses the question filter", (await page.evaluate(() => document.activeElement && document.activeElement.id)) === "filter");
  await page.keyboard.type("second");
  check("the text filter narrows the list", (await page.locator(".item").count()) === 1 && (await page.locator(".item").getAttribute("data-q")) === "q2");
  await page.locator("#filter").fill("");
  await page.locator('.schip[data-status="deferred"]').click();
  check("status chips narrow the list", (await page.locator(".item").count()) === 1 && (await page.locator(".item").getAttribute("data-q")) === "q3");
  await page.locator('.schip[data-status="all"]').click();
  check("the all chip restores every question", (await page.locator(".item").count()) === 3);
  check("the progress header counts the session", (await page.locator("#progress").textContent()).includes("0/3 answered"));
  check("no page errors", errors.length === 0, errors.join(" | "));
  console.log(`keyboard e2e: ${checks}/${checks} checks passed`);
} finally {
  // Windows leaves exitCode null after a signal kill; signalCode is the dead marker.
  await browser.close();
  await stop();
  rmSync(scratch, { recursive: true, force: true });
}
