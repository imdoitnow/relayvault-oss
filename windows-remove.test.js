import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plan, clearEmptyFolders } from "./scripts/remove-connect.mjs";

function fixture(t) {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "rv-removal-")));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const root = join(tmp, "RelayVault-Connect");
  mkdirSync(join(root, "scripts"), { recursive: true });
  const entries = {};
  for (const path of [
    "Connect-RelayVault.cmd",
    "Remove-RelayVault.cmd",
    "scripts/windows.mjs",
    "scripts/remove-connect.mjs",
  ]) {
    writeFileSync(join(root, path), path);
    entries[path] = createHash("sha256").update(path).digest("hex");
  }
  writeFileSync(join(root, "connect-files.json"), JSON.stringify(entries));
  return { root, tmp };
}

test("standalone removal clears shipped files, cached runtime and update state", (t) => {
  const { tmp, root } = fixture(t);
  const cache = join(root, ".relayvault-updates");
  const code = join(cache, "build-012abc", "scripts");
  mkdirSync(code, { recursive: true });
  writeFileSync(join(code, "windows.mjs"), "cached");
  writeFileSync(join(cache, "state.sqlite"), "cache");
  const erase = plan(root, ["scripts/windows.mjs"]);
  assert.ok(existsSync(root));
  erase();
  assert.ok(!existsSync(root));
  assert.ok(existsSync(tmp));
});

test("unknown and changed files block removal before anything is deleted", (t) => {
  const { root } = fixture(t);
  const extra = join(root, "notes.txt");
  writeFileSync(extra, "keep");
  assert.throws(() => plan(root, []));
  assert.equal(readFileSync(extra, "utf8"), "keep");
  rmSync(extra);
  writeFileSync(join(root, "scripts/windows.mjs"), "changed");
  assert.throws(() => plan(root, []));
  assert.ok(existsSync(join(root, "Remove-RelayVault.cmd")));
});

test("removal never follows a linked directory", (t) => {
  const { tmp, root } = fixture(t);
  const other = join(tmp, "other");
  mkdirSync(other);
  writeFileSync(join(other, "state.sqlite"), "keep");
  symlinkSync(other, join(root, ".relayvault-updates"), "junction");
  assert.throws(() => plan(root, []));
  assert.equal(readFileSync(join(other, "state.sqlite"), "utf8"), "keep");
});

test("shared browser profiles and Ego settings survive cleanup", (t) => {
  const { tmp } = fixture(t);
  const data = join(tmp, "RelayVault");
  const profile = join(data, "browsers", "profile");
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(data, "ego.json"), "keep");
  clearEmptyFolders(data);
  assert.ok(existsSync(profile));
  rmSync(profile, { recursive: true });
  clearEmptyFolders(data);
  assert.ok(!existsSync(join(data, "browsers")));
  assert.equal(readFileSync(join(data, "ego.json"), "utf8"), "keep");
  rmSync(join(data, "ego.json"));
  clearEmptyFolders(data);
  assert.ok(!existsSync(data));
});
