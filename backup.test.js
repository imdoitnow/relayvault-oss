import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { backup, restore, verify } from "./backup.js";
import { init, open } from "./vault.js";
import { vaultPaths } from "./scope.js";

const phrase = "only for the fixture";
function fixture(t, scope) {
  const dir = mkdtempSync(join(tmpdir(), "relay-backup-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const env = { RELAY_HOME: join(dir, "source"), RELAY_SCOPE: scope };
  const { root, key } = vaultPaths(env);
  init(key);
  const db = open(join(root, "vault.sqlite"), key);
  const account = {
    folder: "회사/개발",
    login: "https://example.org/login",
    target: "https://example.org/account",
    user: "fake-user",
    pass: "fixture-value",
    content: "main",
    sessionHours: 24,
    pages: [
      {
        name: "orders",
        target: "https://example.org/orders",
        content: "#orders",
      },
    ],
    options: {
      flow: "sequential",
      username: "#email",
      authenticated: "#logout",
    },
  };
  const service = {
    id: "a".repeat(32),
    label: "fixture device",
    all: true,
    hash: "excluded",
  };
  db.services([service]);
  db.recordService(1, "issued", service);
  db.save("private-alias", {
    ...account,
    mcpApproved: { mode: "fill", until: Number.MAX_SAFE_INTEGER },
    runners: [
      {
        id: service.id,
        service: true,
        login: account.login,
        until: Number.MAX_SAFE_INTEGER,
      },
    ],
    state: { cookies: ["cookie-secret"] },
    audit: { events: [{ at: 1, source: "web", kind: "reset" }] },
    loginPaused: true,
  });
  db.save("second", {
    autofill: true,
    login: account.login,
    target: account.login,
    content: "autofill",
    user: "",
    pass: account.pass,
  });
  db.close();
  return {
    env,
    key,
    account,
    file: join(dir, "snapshot.rvb"),
    dest: join(dir, "restored"),
  };
}

test("restore scoped accounts after loss of all original files, without cookies", (t) => {
  const { env, key, account, file, dest } = fixture(t, "qa");
  const oldKey = readFileSync(key);
  const summary = backup(file, phrase, env);
  assert.equal(summary.count, 2);
  const bytes = readFileSync(file);
  for (const value of [
    oldKey,
    "private-alias",
    "회사/개발",
    "fake-user",
    "fixture-value",
    "example.org",
    "cookie-secret",
    phrase,
  ])
    assert(!bytes.includes(value));
  if (process.platform !== "win32")
    assert.equal(statSync(file).mode & 0o777, 0o600);
  rmSync(env.RELAY_HOME, { recursive: true });
  assert.deepEqual(verify(file, phrase, env), summary);
  assert.deepEqual(restore(file, phrase, dest, env), summary);
  assert(!existsSync(env.RELAY_HOME));
  const paths = vaultPaths({ ...env, RELAY_HOME: dest });
  assert(!oldKey.equals(readFileSync(paths.key)));
  const restored = open(join(paths.root, "vault.sqlite"), paths.key);
  try {
    assert.deepEqual(restored.get("private-alias").account, {
      ...account,
      loginPaused: true,
    });
    assert.deepEqual(restored.services(), []);
    assert.deepEqual(restored.serviceHistory(), []);
    assert.equal(restored.get("second").account.user, "");
  } finally {
    restored.close();
  }
});

test("failed verification never creates a destination or overwrites files", (t) => {
  const { env, file, dest, key } = fixture(t);
  backup(file, phrase, env);
  const bytes = readFileSync(file),
    oldKey = readFileSync(key);
  assert.throws(() => backup(file, phrase, env), { code: "EEXIST" });
  assert.deepEqual(readFileSync(file), bytes);
  assert.throws(() => restore(file, phrase, env.RELAY_HOME, env), {
    code: "EEXIST",
  });
  assert.deepEqual(readFileSync(key), oldKey);
  assert.throws(() => restore(file, phrase + "!", dest, env));
  assert.throws(
    () => restore(file, phrase, dest, { ...env, RELAY_SCOPE: "work" }),
    /Scope mismatch/,
  );
  for (const offset of [0, 32, bytes.length - 1]) {
    const changed = Buffer.from(bytes);
    changed[offset] ^= 1;
    writeFileSync(file, changed);
    assert.throws(() => restore(file, phrase, dest, env));
  }
  assert(!existsSync(dest));
});

test("missing source database cannot silently produce an empty backup", (t) => {
  const { env, file } = fixture(t);
  const path = join(env.RELAY_HOME, "vault.sqlite");
  rmSync(path);
  assert.throws(() => backup(file, phrase, env));
  assert(!existsSync(path));
  assert(!existsSync(file));
});
