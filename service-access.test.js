import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  authenticateService,
  parseServiceHeader,
  inheritedNames,
  serviceSummary,
  recordClient,
} from "./service-access.js";

test("service authentication enforces both expiry boundaries and rejects malformed records", () => {
  const id = "a".repeat(32);
  const token = "rv2_" + id + "_" + "b".repeat(64);
  const hash = createHash("sha256").update(token).digest("hex");
  assert.equal(parseServiceHeader("Basic " + token), undefined);
  const current = { id, hash, until: 100 };
  const check = (row, time = 10) =>
    authenticateService(parseServiceHeader("Bearer " + token), [row], time);
  assert.equal(check(current), current);
  assert.equal(check(current, 100), undefined);
  for (const until of [undefined, NaN, "100", Infinity, null])
    assert.equal(check({ ...current, until }), undefined);
  const rotated = {
    ...current,
    hash: "c".repeat(64),
    previous: { hash, until: 50 },
  };
  assert.equal(check(rotated, 49), rotated);
  assert.equal(check(rotated, 50), undefined);
  assert.equal(check({ ...rotated, until: 20 }, 20), undefined);
  assert.equal(check({ ...current, hash: hash + "!" }), undefined);
});

test("admin views exclude token hashes and preview only active descendants", () => {
  const item = serviceSummary({
    id: "a",
    hash: "private",
    previous: { until: 9, hash: "old" },
    extra: "private",
  });
  assert.deepEqual(JSON.parse(JSON.stringify(item)), {
    id: "a",
    graceUntil: 9,
    folders: [],
    all: false,
  });
  const db = {
    list: () => ["team/b", "teams", "team", "team/expired"],
    get: (folder) => ({
      account: {
        folder,
        autofill: true,
        mcpApproved: {
          mode: "fill",
          until: folder.endsWith("expired") ? 10 : 11,
        },
      },
    }),
  };
  assert.deepEqual(inheritedNames(db, { folders: ["team"] }, 10), [
    "team",
    "team/b",
  ]);
  assert.deepEqual(inheritedNames(db, { all: true }, 11), []);
});

test("reports keep one platform/version transition and reject untrusted history", () => {
  const id = "a".repeat(32);
  const token = "rv2_" + id + "_" + "c".repeat(64);
  const item = {
    id,
    until: 500000,
    hash: createHash("sha256").update(token).digest("hex"),
  };
  const db = { services: () => [item], transaction: (fn) => fn() };
  const send = (client, time) =>
    recordClient(db, { id, token }, item, client, time);
  const first = { platform: "windows", version: "v1.0.0" };
  const second = { ...first, version: "v1.0.1" };
  send(first, 1);
  send(second, 2);
  send({ ...second, mode: "notify" }, 3);
  send({ ...second, mode: "notify" }, 4);
  assert.equal(item.lastSeen, 3);
  assert.deepEqual(serviceSummary(item).transition, { ...first, at: 2 });
  send({ ...first, transition: { ...first, at: 5 } }, 5);
  assert.equal(item.lastSeen, 3);
  send(first, 6);
  assert.deepEqual(serviceSummary(item).transition, { ...second, at: 6 });
  send({ ...first, platform: "macos" }, 7);
  assert.deepEqual(serviceSummary(item).transition, { ...first, at: 7 });
  for (const transition of [
    { ...first, at: 8 },
    { ...first, at: 7, token: "private" },
  ])
    assert.equal(serviceSummary({ ...item, transition }).transition, undefined);
});
