import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vaultPaths } from "./scope.js";
import { open } from "./vault.js";

test("scoped CLI stores isolate keys, aliases and account changes", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-scope-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    RELAY_HOME: join(dir, "data"),
    RELAY_KEY_DIR: join(dir, "keys"),
  };
  assert.equal(vaultPaths(env).root, env.RELAY_HOME);
  for (const scope of ["", "unknown", "../qa", "constructor"])
    assert.throws(() => vaultPaths({ ...env, RELAY_SCOPE: scope }));
  assert.throws(() =>
    vaultPaths({ ...env, RELAY_SCOPE: "qa", RELAY_KEY_FILE: "shared" }),
  );
  const stores = [];
  for (const scope of ["personal", "work", "qa"]) {
    const config = { ...env, RELAY_SCOPE: scope };
    const cli = (...args) =>
      execFileSync(process.execPath, ["cli.js", ...args], {
        env: config,
        encoding: "utf8",
        stdio: "pipe",
      });
    cli("init");
    const { root, key } = vaultPaths(config);
    if (process.platform !== "win32")
      assert.equal(statSync(key).mode & 0o077, 0);
    const file = join(root, "vault.sqlite");
    const db = open(file, key);
    db.save("shared", { user: scope });
    db.save(scope, { user: scope });
    db.close();
    stores.push({ file, key, scope, cli });
  }
  for (const a of stores) {
    for (const b of stores) {
      if (a === b) continue;
      const wrong = open(a.file, b.key);
      assert.throws(() => wrong.get("shared"));
      wrong.close();
      assert.throws(() => a.cli("read", b.scope));
    }
    assert.deepEqual(
      a.cli("list").trim().split("\n").sort(),
      [a.scope, "shared"].sort(),
    );
    a.cli("remove", "shared");
  }
});
