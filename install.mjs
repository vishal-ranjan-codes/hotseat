#!/usr/bin/env node
// Install hotseat into every agent platform's skills folder on this machine.
// Zero dependencies. Usage: node install.mjs [--all] [--copy] [--host] [--uninstall] [--dry-run]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAME = "hotseat";
const MARKER = ".hotseat-copy";
const args = new Set(process.argv.slice(2));
const all = args.has("--all");
const copy = args.has("--copy");
const host = args.has("--host");
const uninstall = args.has("--uninstall");
const dry = args.has("--dry-run");
if (args.has("--help") || args.has("-h")) {
  console.log(`node install.mjs [--all] [--copy] [--host] [--uninstall] [--dry-run]
  (default)  link this folder into every platform skills folder that already exists
  --all      also create skills folders for platforms that are installed without one
  --copy     copy the files instead of linking (skips .git and test/)
  --host     register the host-side launcher (remove it with --host --uninstall): a
             per-login task that serves every grill from outside agent sandboxes, for
             harnesses that cannot open ports. Runs alone; skills folders untouched.
  --uninstall remove only the links/copies this script created for ${HERE}
  --dry-run  print what would happen, change nothing`);
  process.exit(0);
}

const home = os.homedir();
const cwd = process.cwd();
const roots = [
  ["Claude Code", path.join(home, ".claude", "skills")],
  ["Codex", path.join(home, ".codex", "skills")],
  ["Codex/Gemini/Cursor/Copilot", path.join(home, ".agents", "skills")],
  ["Anti Gravity", path.join(home, ".gemini", "config", "skills")],
  ["Gemini CLI", path.join(home, ".gemini", "skills")],
  ["Cursor", path.join(home, ".cursor", "skills")],
  ["GitHub Copilot", path.join(home, ".copilot", "skills")],
  ["Qoder", path.join(home, ".qoder", "skills")],
  ["project .claude", path.join(cwd, ".claude", "skills")],
  ["project .agents", path.join(cwd, ".agents", "skills")],
  ["project .gemini", path.join(cwd, ".gemini", "skills")],
  ["project .cursor", path.join(cwd, ".cursor", "skills")],
  ["project .copilot", path.join(cwd, ".copilot", "skills")],
  ["project .qoder", path.join(cwd, ".qoder", "skills")],
  ["project .github", path.join(cwd, ".github", "skills")],
];

const log = (s) => console.log((dry ? "[dry-run] " : "") + s);
const lstat = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
const realTarget = (dest) => {
  const st = lstat(dest);
  if (!st) return null;
  if (st.isSymbolicLink()) { try { return fs.realpathSync(dest); } catch { return null; } }
  if (st.isDirectory()) {
    try { return fs.readFileSync(path.join(dest, MARKER), "utf8").trim(); } catch { return null; }
  }
  return null;
};

function remove(dest) {
  const st = lstat(dest);
  if (!st) { log(`absent  ${dest}`); return; }
  if (realTarget(dest) !== HERE) { log(`SKIPPED ${dest} — not created by this repo`); return; }
  if (dry) return log(`remove  ${dest}`);
  if (st.isSymbolicLink()) fs.unlinkSync(dest);
  else fs.rmSync(dest, { recursive: true, force: true });
  log(`removed ${dest}`);
}

function install(dest) {
  const st = lstat(dest);
  if (st && realTarget(dest) === HERE && !copy) { log(`already linked  ${dest}`); return; }
  if (st && realTarget(dest) === HERE && copy) {
    if (!dry) { fs.rmSync(dest, { recursive: true, force: true }); doCopy(dest); }
    return log(`refreshed copy  ${dest}`);
  }
  if (st) { log(`SKIPPED ${dest} — exists and is not this repo (move it aside first)`); return; }
  if (dry) return log(`${copy ? "copy" : "link"}    ${dest}`);
  if (copy) doCopy(dest);
  else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.symlinkSync(HERE, dest, process.platform === "win32" ? "junction" : "dir");
    log(`linked  ${dest}`);
  }
}

function doCopy(dest) {
  fs.cpSync(HERE, dest, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(HERE, src);
      return !(rel === ".git" || rel.startsWith(".git" + path.sep) || rel === "test" || rel.startsWith("test" + path.sep) || rel.startsWith("node_modules"));
    },
  });
  fs.writeFileSync(path.join(dest, MARKER), HERE, "utf8");
  log(`copied  ${dest}`);
}

// ---- host-side launcher (optional): a per-login task running `server.mjs host` on the machine
// itself, so a sandbox that cannot open ports (ChatGPT desktop with network access off) only
// ever touches session files. Windows: a hidden Startup task. Others: a printed recipe.
const HOST_MARKER = "hotseat host launcher";
function hostLauncher() {
  const server = (function () {
    const installed = path.join(home, ".agents", "skills", NAME);
    try { return path.join(fs.realpathSync(installed), "server.mjs"); } catch { return path.join(HERE, "server.mjs"); }
  })();
  const logFile = path.join(home, ".hotseat", "host.log");
  const run = `node ${server} host`;
  if (process.platform !== "win32") {
    const where = process.platform === "darwin" ? "a LaunchAgent (RunAtLoad)" : "crontab (@reboot)";
    if (uninstall) return console.log(`nothing was registered automatically; remove the line you added to ${where}:\n  ${run}`);
    return console.log(`Add this line to ${where} to serve every grill on login:\n  ${run}\nOutput lands in ${logFile}`);
  }
  const startup = path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
  const vbs = path.join(startup, "hotseat-host.vbs");
  const existing = (() => { try { return fs.readFileSync(vbs, "utf8"); } catch { return null; } })();
  const ours = existing !== null && existing.includes(HOST_MARKER);
  if (uninstall) {
    if (existing === null) return log(`absent  ${vbs}`);
    if (!ours) return log(`SKIPPED ${vbs} — not created by this script`);
    if (!dry) fs.unlinkSync(vbs);
    return log(`removed ${vbs}`);
  }
  if (existing !== null && !ours) return log(`SKIPPED ${vbs} — exists and is not this script's (move it aside first)`);
  const body = [
    `' ${HOST_MARKER} — written by install.mjs --host; safe to delete`,
    `Set sh = CreateObject("WScript.Shell")`,
    `sh.Run "cmd /c ""${process.execPath}"" ""${server}"" host >> ""${logFile}"" 2>&1", 0, False`,
    "",
  ].join("\r\n");
  if (dry) return log(`${existing !== null ? "refresh" : "write"}  ${vbs} (hidden window, runs: node server.mjs host)`);
  fs.mkdirSync(startup, { recursive: true });
  fs.writeFileSync(vbs, body, "utf8");
  log(`${existing !== null ? "refreshed" : "wrote"}  ${vbs}`);
  console.log(`Serves every grill on login, loopback only. It starts at the next login (or run it now: ${run}). Output lands in ${logFile}`);
}

if (host) {
  hostLauncher();
} else {
  let acted = 0;
  for (const [label, root] of roots) {
    const dest = path.join(root, NAME);
    if (uninstall) {
      if (lstat(dest)) { remove(dest); acted++; }
      continue;
    }
    const rootExists = fs.existsSync(root);
    if (!rootExists && !all) {
      if (fs.existsSync(path.dirname(root))) log(`skipped ${label}: ${root} does not exist (use --all to create)`);
      continue;
    }
    if (!rootExists && !dry) fs.mkdirSync(root, { recursive: true });
    if (rootExists || all) {
      log(`${label}:`);
      install(dest);
      acted++;
    }
  }
  if (uninstall) console.log(acted ? `uninstalled from ${acted} location(s)` : "nothing to uninstall");
  else console.log(acted ? `\nStart a hotseat: /hotseat <topic> — or say "hotseat: <topic>"` : `\nNo skills folders found. Re-run with --all to create them.`);
}
