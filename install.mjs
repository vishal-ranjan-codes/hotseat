#!/usr/bin/env node
// Install hotseat into every agent platform's skills folder on this machine.
// Zero dependencies. Usage: node install.mjs [--all] [--copy] [--uninstall] [--dry-run]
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
const uninstall = args.has("--uninstall");
const dry = args.has("--dry-run");
if (args.has("--help") || args.has("-h")) {
  console.log(`node install.mjs [--all] [--copy] [--uninstall] [--dry-run]
  (default)  link this folder into every platform skills folder that already exists
  --all      also create skills folders for platforms that are installed without one
  --copy     copy the files instead of linking (skips .git and test/)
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
