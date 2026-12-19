import test from "node:test";
import assert from "node:assert/strict";
import { recordEvent, history } from "./audit.js";

test("bounded history retains last login times independently and only exposes fixed metadata", () => {
  const a = {};
  recordEvent(a, "cli", "loginSuccess");
  recordEvent(a, "web", "loginFailure", "submit");
  const { success, failure } = history(a);
  assert.ok(success && failure);
  for (let i = 0; i < 60; i++) recordEvent(a, "mcp", "reused");
  recordEvent(a, "web", "readFailure", "secret-error");
  a.audit.events[0].note = "secret-cookie";
  const result = history(a);
  assert.equal(result.events.length, 50);
  assert.equal(result.success, success);
  assert.equal(result.failure, failure);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  assert.deepEqual(history({}), { success: null, failure: null, events: [] });
});

import { init, open } from "./vault.js";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("service audit is encrypted, bounded, transactional and survives reopening", (t) => {
  const root = mkdtempSync(join(tmpdir(), "rv-history-"));
  const path = join(root, "test.sqlite"),
    key = join(root, "test.key");
  init(key);
  let db = open(path, key);
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const principal = {
    id: "a".repeat(32),
    label: "audit-unique-label",
    hash: "ignored-service-secret",
  };
  db.transaction(() => {
    for (let i = 1; i <= 502; i++)
      db.recordService(i, "delivered", principal, "audit-unique-alias");
  });
  assert.throws(() =>
    db.transaction(() => {
      db.recordService(503, "revoked", principal);
      throw Error("abort");
    }),
  );
  db.close();
  assert.doesNotMatch(
    readFileSync(path, "latin1"),
    /audit-unique|ignored-service-secret/,
  );
  db = open(path, key);
  const rows = db.serviceHistory();
  assert.equal(rows.length, 500);
  assert.equal(rows[0].at, 502);
  assert.equal(rows.at(-1).at, 3);
  assert.doesNotMatch(JSON.stringify(rows), /ignored-service-secret/);
  assert.throws(() => db.recordService(505, "unknown", principal));
});
