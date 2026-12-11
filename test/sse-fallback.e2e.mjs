// Transport fallback contract: when the /stream connection dies mid-session,
// the page falls back to 1 s polling and keeps showing agent patches.
// PLAYWRIGHT_PKG=file:///path/to/node_modules/@playwright/test/index.mjs node test/sse-fallback.e2e.mjs
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = await import(process.env.PLAYWRIGHT_PKG || "@playwright/test");
const server = join(dirname(fileURLToPath(import.meta.url)), "..", "server.mjs");
const scratch = mkdtempSync(join(tmpdir(), "grill-fallback-"));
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
  const { session } = JSON.parse(cli(["new", "--topic", "Fallback contract"]));
  cli(["patch", "--session", session], JSON.stringify({
    agent: { status: "waiting", handled: 0 },
    questions: [{ id: "q1", round: 1, title: "First", body: "One?", rec: { option: "a", text: "a", why: "a" }, options: [{ k: "a", text: "alpha" }], status: "open" }],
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
  const counts = { stream: 0, state: 0 };
  page.on("request", (r) => { const p = new URL(r.url()).pathname; if (p === "/stream") counts.stream++; if (p === "/state") counts.state++; });
  await page.goto(ready.url);
  await page.locator('.item[data-q="q1"]').waitFor();
  check("the page starts on the SSE stream", counts.stream >= 1 && counts.state === 0, `stream ${counts.stream} state ${counts.state}`);

  // Playwright cannot abort an already-open SSE response, so block the route and
  // reload: EventSource fails three attempts (the server's 3 s retry hint) and the
  // page falls back to the 1 s poll — the same onerror path a mid-session stream
  // death takes.
  await page.route("**/stream", (r) => r.abort());
  await page.reload();
  cli(["patch", "--session", session], JSON.stringify({ questions: [{ id: "q2", round: 2, title: "Second", body: "Two?", rec: { option: "b", text: "b", why: "b" }, options: [{ k: "b", text: "beta" }], status: "open" }] }));
  await page.locator('.item[data-q="q2"]').waitFor({ timeout: 20000 });
  check("a patch lands with the stream dead (polling takes over)", counts.state > 0, `state polls ${counts.state}`);
  check("the gone banner is cleared once polling syncs", !(await page.locator("#banner").textContent()).includes("Server gone"));
  check("no page errors", errors.length === 0, errors.join(" | "));
  console.log(`sse-fallback e2e: ${checks}/${checks} checks passed`);
} finally {
  await browser.close();
  await stop();
  rmSync(scratch, { recursive: true, force: true });
}
