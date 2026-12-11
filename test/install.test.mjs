// Tests for install.mjs: links/copies this repo into platform skills folders. Each run is a
// child process with HOME/USERPROFILE stubbed to a temp dir and cwd at a temp project, because
// install.mjs picks its target roots from os.homedir() and process.cwd(). The name and marker
// are read from what install.mjs actually creates (hotseat/.hotseat-copy).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(join(here, ".."));
const INSTALL = join(REPO, "install.mjs");
const norm = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
const samePath = (a, b) => norm(resolve(a)) === norm(resolve(b));
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const HOMEDIR_SKIP = "os.homedir() ignores the stubbed HOME/USERPROFILE here; install.mjs's home roots cannot be isolated, so its behavior cannot be tested without touching the real home";

const probeDir = tmp("grill-install-homeprobe-");
const probe = spawnSync(process.execPath, ["-e", "process.stdout.write(require('node:os').homedir())"], { encoding: "utf8", env: { ...process.env, HOME: probeDir, USERPROFILE: probeDir } });
const homeHonored = probe.status === 0 && samePath(probe.stdout, probeDir);

function fixture() {
  const home = tmp("grill-install-home-");
  const proj = tmp("grill-install-proj-");
  for (const p of [join(home, ".claude", "skills"), join(home, ".agents", "skills"), join(proj, ".claude", "skills"), join(proj, ".agents", "skills")]) mkdirSync(p, { recursive: true });
  return { home, proj };
}
const install = (args, f) => spawnSync(process.execPath, [INSTALL, ...args], { encoding: "utf8", env: { ...process.env, HOME: f.home, USERPROFILE: f.home }, cwd: f.proj });
const roots = (f) => [join(f.home, ".claude", "skills"), join(f.home, ".agents", "skills"), join(f.proj, ".claude", "skills"), join(f.proj, ".agents", "skills")];

const nameFixture = homeHonored ? fixture() : null;
const nameRun = nameFixture ? install([], nameFixture) : null;
const name = nameFixture ? (readdirSync(join(nameFixture.proj, ".claude", "skills"))[0] || "") : "";
const markerFixture = homeHonored ? fixture() : null;
const markerRun = markerFixture ? install(["--copy"], markerFixture) : null;
const copyDir = name && markerFixture ? join(markerFixture.proj, ".claude", "skills", name) : "";
const marker = copyDir && existsSync(copyDir)
  ? (readdirSync(copyDir).find((f) => { try { return samePath(readFileSync(join(copyDir, f), "utf8").trim(), REPO); } catch { return false; } }) || "")
  : "";

test("env: os.homedir() follows the stubbed HOME/USERPROFILE", (t) => {
  if (!homeHonored) return t.skip(`${HOMEDIR_SKIP} (os.homedir() returned ${JSON.stringify(probe.stdout)})`);
  assert.ok(homeHonored);
});

test("install: the discovery runs succeed and expose the skill name and copy marker", (t) => {
  if (!homeHonored) return t.skip(HOMEDIR_SKIP);
  assert.equal(nameRun.status, 0, nameRun.stderr);
  assert.equal(markerRun.status, 0, markerRun.stderr);
  assert.ok(name, "a link name was created under the project skills folder");
  assert.ok(marker, "a copy marker was found in the copied skill");
  assert.ok(samePath(readFileSync(join(copyDir, marker), "utf8").trim(), REPO), "the marker points back at this repo");
});

test("install: links this repo into every existing skills folder under the skill name", (t) => {
  if (!homeHonored) return t.skip(HOMEDIR_SKIP);
  const f = fixture();
  const r = install([], f);
  assert.equal(r.status, 0, r.stderr);
  for (const root of roots(f)) {
    const dest = join(root, name);
    assert.ok(lstatSync(dest).isSymbolicLink(), `${dest} is a link`);
    assert.ok(samePath(realpathSync(dest), realpathSync(REPO)), `${dest} resolves to this repo`);
  }
  assert.ok(!existsSync(join(f.proj, ".gemini")), "skills folders that do not exist stay uncreated without --all");
  assert.match(r.stdout, /linked/);
});

test("install: --dry-run prints the plan and changes nothing", (t) => {
  if (!homeHonored) return t.skip(HOMEDIR_SKIP);
  const f = fixture();
  const r = install(["--dry-run"], f);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\[dry-run\] link/);
  assert.ok(r.stdout.includes(name), "the printed destinations carry the skill name");
  for (const root of roots(f)) assert.deepEqual(readdirSync(root), [], `${root} is untouched`);
});

test("install: --copy makes a real directory with SKILL.md and the copy marker", (t) => {
  if (!homeHonored) return t.skip(HOMEDIR_SKIP);
  const f = fixture();
  const r = install(["--copy"], f);
  assert.equal(r.status, 0, r.stderr);
  for (const root of roots(f)) {
    const dest = join(root, name);
    const st = lstatSync(dest);
    assert.ok(st.isDirectory() && !st.isSymbolicLink(), `${dest} is a real directory, not a link`);
    assert.ok(existsSync(join(dest, "SKILL.md")), `${dest} carries SKILL.md`);
    assert.ok(marker && existsSync(join(dest, marker)), `${dest} carries the copy marker`);
    assert.ok(samePath(readFileSync(join(dest, marker), "utf8").trim(), REPO), "the marker points back at this repo");
  }
  const dest = join(f.proj, ".claude", "skills", name);
  for (const leftOut of ["test", ".git", "node_modules"]) assert.ok(!existsSync(join(dest, leftOut)), `${leftOut} is left out of the copy`);
  assert.match(r.stdout, /copied/);
});

test("install: running twice is idempotent (links)", (t) => {
  if (!homeHonored) return t.skip(HOMEDIR_SKIP);
  const f = fixture();
  assert.equal(install([], f).status, 0);
  const again = install([], f);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /already linked/);
  for (const root of roots(f)) {
    const dest = join(root, name);
    assert.ok(lstatSync(dest).isSymbolicLink(), `${dest} is still one link`);
    assert.ok(samePath(realpathSync(dest), realpathSync(REPO)), `${dest} still resolves to this repo`);
  }
});

test("install: running --copy twice is idempotent (the second run refreshes the copy)", (t) => {
  if (!homeHonored) return t.skip(HOMEDIR_SKIP);
  const f = fixture();
  assert.equal(install(["--copy"], f).status, 0);
  const again = install(["--copy"], f);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /refreshed copy/);
  const dest = join(f.proj, ".claude", "skills", name);
  assert.ok(lstatSync(dest).isDirectory() && existsSync(join(dest, "SKILL.md")) && existsSync(join(dest, marker)), "the refreshed copy is complete");
});

test("install: --uninstall removes only what this repo created", (t) => {
  if (!homeHonored) return t.skip(HOMEDIR_SKIP);
  const f = fixture();
  const other = tmp("grill-install-other-");
  writeFileSync(join(other, "SKILL.md"), "another skill\n");
  mkdirSync(join(f.proj, ".cursor", "skills"), { recursive: true });
  const foreignLink = join(f.proj, ".cursor", "skills", name);
  symlinkSync(other, foreignLink, "junction");
  assert.equal(install([], f).status, 0);
  const foreignDir = join(f.proj, ".agents", "skills", name);
  unlinkSync(foreignDir);
  mkdirSync(foreignDir);
  writeFileSync(join(foreignDir, "keep.txt"), "keep\n");
  const r = install(["--uninstall"], f);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /uninstalled from/);
  assert.match(r.stdout, /SKIPPED/);
  for (const root of [join(f.home, ".claude", "skills"), join(f.home, ".agents", "skills"), join(f.proj, ".claude", "skills")]) {
    assert.ok(!existsSync(join(root, name)), `${join(root, name)} it created is removed`);
  }
  assert.ok(existsSync(join(foreignDir, "keep.txt")), "a directory it did not create stays");
  assert.ok(lstatSync(foreignLink).isSymbolicLink() && samePath(realpathSync(foreignLink), realpathSync(other)), "another repo's link stays");
});

test("install: --uninstall removes a copy this repo made (the marker says it is ours)", (t) => {
  if (!homeHonored) return t.skip(HOMEDIR_SKIP);
  const f = fixture();
  assert.equal(install(["--copy"], f).status, 0);
  const r = install(["--uninstall"], f);
  assert.equal(r.status, 0, r.stderr);
  for (const root of roots(f)) assert.ok(!existsSync(join(root, name)), `${join(root, name)} it created is removed`);
});

test("naming: install.mjs installs as hotseat with the .hotseat-copy marker", (t) => {
  if (!homeHonored) return t.skip(HOMEDIR_SKIP);
  assert.equal(name, "hotseat");
  assert.equal(marker, ".hotseat-copy");
});
