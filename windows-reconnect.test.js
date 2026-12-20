import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  bindingState,
  powershellEnv,
  reconnect,
  checkAccess,
} from "./scripts/windows.mjs";
import { serviceBinding } from "./client-origin.js";

const host = "https://vault.example.org";
const token = (c) => "rv2_" + c.repeat(32) + "_" + c.repeat(64);
const legacy = token("a"),
  fresh = token("b");
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "rv-reconnect-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "device.dpapi");
  writeFileSync(file, legacy);
  const options = {
    read: (path) => readFileSync(path, "utf8"),
    seal: (value) => value,
    authorize: async (origin) => {
      assert.equal(origin, host);
      return fresh;
    },
    verify: async (value) => {
      assert.equal(value, fresh + "@" + host);
      assert.equal(options.read(file), legacy);
      return [];
    },
  };
  return { dir, file, options };
}
test("legacy remains unusable until separate approval and successful empty listing", async (t) => {
  const { dir, file, options } = fixture(t);
  assert.throws(() => serviceBinding(legacy));
  assert.equal(bindingState(legacy), "legacy");
  assert.equal(await reconnect(dir, host + "/", options), 0);
  assert.equal(options.read(file), fresh + "@" + host);
  assert.deepEqual(readdirSync(dir), ["device.dpapi"]);
});
test("invalid origin, damaged and already bound credentials cannot start pairing", async (t) => {
  const { dir, file, options } = fixture(t);
  let calls = 0;
  options.authorize = async () => {
    calls++;
    return fresh;
  };
  for (const [input, target] of [
    [legacy, "http://vault.example.org"],
    ["broken", host],
    [legacy + "@" + host, host],
  ]) {
    writeFileSync(file, input);
    await assert.rejects(reconnect(dir, target, options));
    assert.equal(options.read(file), input);
  }
  assert.equal(calls, 0);
});
test("cancel, reused token, encryption mismatch and list failure preserve device", async (t) => {
  const { dir, file, options } = fixture(t);
  const fail = async () => {
    throw Error();
  };
  for (const override of [
    { authorize: fail },
    { authorize: async () => legacy },
    { seal: () => "broken" },
    { verify: fail },
  ]) {
    await assert.rejects(reconnect(dir, host, { ...options, ...override }));
    assert.equal(options.read(file), legacy);
    assert.deepEqual(readdirSync(dir), ["device.dpapi"]);
  }
});
test("a concurrent replacement survives verification", async (t) => {
  const { dir, file, options } = fixture(t);
  options.verify = async () => {
    writeFileSync(file, "changed");
    return [];
  };
  await assert.rejects(reconnect(dir, host, options));
  assert.equal(options.read(file), "changed");
});

test("PowerShell 7 module paths do not leak into Windows PowerShell", () => {
  const parent = { PSModulePath: "pwsh", Path: "bin" };
  const child = powershellEnv(parent, { PSMODULEPATH: "other", RV_DIR: "dir" });
  assert.deepEqual(child, { Path: "bin", RV_DIR: "dir" });
  assert.equal(parent.PSModulePath, "pwsh");
});

test("device permissions must match exact aliases without disclosing account metadata", () => {
  const expected = ["user", "admin"];
  const rows = [{ account: "admin" }, { account: "user" }];
  assert.deepEqual(checkAccess(rows, expected), {
    missing: 0,
    extra: 0,
    ok: true,
  });
  assert.deepEqual(checkAccess([], expected), {
    missing: 2,
    extra: 0,
    ok: false,
  });
  assert.deepEqual(checkAccess([...rows, { account: "other" }], expected), {
    missing: 0,
    extra: 1,
    ok: false,
  });
  assert.deepEqual(checkAccess(rows, ["admin", "User"]), {
    missing: 1,
    extra: 1,
    ok: false,
  });
  assert.equal(checkAccess([rows[0], rows[0]], expected).ok, false);
  for (const bad of [[], ["a", "a"], ["a/b"]])
    assert.throws(() => checkAccess(rows, bad));
});

test("display only this service's public prefix and a matching safe device label", async () => {
  const { deviceDisplay, identityText } = await import("./scripts/windows.mjs");
  const id = "123456abcdef",
    origin = "https://vault.example.org";
  const binding =
    "rv2_" + id + "a".repeat(20) + "_" + "b".repeat(64) + "@" + origin;
  let row;
  const cache = { write: (value) => (row = value), read: () => row };
  const live = await deviceDisplay(binding, cache, async () => ({
    id,
    label: "집 pc",
    extra: "ignored",
  }));
  assert.deepEqual(live, { id, label: "집 pc" });
  assert.deepEqual(row, { ...live, origin });
  assert.equal(identityText(live), "집 pc · " + id);
  const offline = async () => {
    throw Error();
  };
  assert.deepEqual(await deviceDisplay(binding, cache, offline), {
    ...live,
    cached: true,
  });
  assert.deepEqual(
    await deviceDisplay(binding.replace("vault.", "other."), cache, offline),
    { id },
  );
  row = undefined;
  for (const data of [
    { id: "other", label: "other" },
    { id, label: "x\nspoof" },
    { id, label: "\u202efoo" },
    { id, label: "" },
    { id, label: "x".repeat(49) },
    null,
  ]) {
    assert.deepEqual(await deviceDisplay(binding, cache, async () => data), {
      id,
    });
  }
  assert.equal(row, undefined);
});
