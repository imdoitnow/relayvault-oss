import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { connect, probe, registered } from "./scripts/mac.mjs";
import { workerEnv } from "./scripts/device-worker.mjs";
import { deviceRequest, pair } from "./scripts/device.mjs";

const host = "https://vault.example.org";
const token = "rv2_" + "c".repeat(32) + "_" + "e".repeat(64);
function fake() {
  let value = null;
  return {
    getPassword: () => value,
    setPassword: (s) => {
      value = s;
    },
    deleteCredential: () => {
      value = null;
      return true;
    },
  };
}
test("Mac registration uses the same binding on repeated setup and refuses a different issuer", async (t) => {
  const entry = fake();
  probe(entry);
  assert.equal(entry.getPassword(), null);
  let approvals = 0;
  const save = (origin) =>
    connect(entry, origin, async (h) => {
      assert.equal(h, host);
      approvals++;
      return token;
    });
  await save(host);
  await save(host + "/");
  await assert.rejects(save("https://other.example.org"));
  assert.equal(approvals, 1);
  assert.throws(() => probe(entry));
  assert.equal(entry.getPassword(), token + "@" + host);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, host + "/service");
    assert.equal(init.headers.Authorization, "Bearer " + token);
    assert.equal(init.redirect, "error");
    return Response.json([
      {
        account: "fixture",
        loginUrl: "https://example.org/",
        pass: "redacted",
      },
    ]);
  });
  assert.deepEqual(await deviceRequest({ op: "list" }, entry.getPassword), [
    { account: "fixture", loginUrl: "https://example.org/" },
  ]);
  entry.deleteCredential();
  await assert.rejects(deviceRequest({ op: "list" }, entry.getPassword));
  assert.equal(fetch.mock.callCount(), 1);
});
test("Mac keychain failure and invalid approval stop before storage or credential use", async () => {
  const locked = {
    getPassword() {
      throw Error("locked");
    },
  };
  let calls = 0;
  await assert.rejects(connect(locked, host, () => calls++));
  await assert.rejects(
    deviceRequest(
      { op: "login", account: "a", selected: { account: "b", loginUrl: host } },
      () => calls++,
    ),
  );
  await assert.rejects(
    pair(
      () => calls++,
      async () =>
        Response.json({
          id: ["a".repeat(64)],
          code: "0123ABCD",
          proof: "b".repeat(64),
        }),
      undefined,
      host,
    ),
  );
  assert.equal(calls, 0);
  const entry = fake();
  await assert.rejects(connect(entry, host, async () => "invalid"));
  assert.equal(entry.getPassword(), null);
  await assert.rejects(
    connect(entry, host, async () => {
      entry.setPassword("other");
      return token;
    }),
  );
  assert.equal(entry.getPassword(), "other");
});
test("Mac registration checks the exact script and resolves Node symlinks", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rv-mac-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const node = join(dir, "node");
  if (process.platform !== "win32") symlinkSync(process.execPath, node);
  const app = {
    name: "relayvault-browser",
    transport: {
      type: "stdio",
      command: process.platform === "win32" ? process.execPath : node,
      args: [
        fileURLToPath(new URL("./scripts/mac.mjs", import.meta.url)),
        "serve",
      ],
    },
  };
  assert.equal(registered([app]), true);
  app.enabled = false;
  assert.throws(() => registered([app]));
  assert.equal(registered([app], { removing: true }), true);
  app.transport.args[0] = "other.mjs";
  assert.throws(() => registered([app], { removing: true }));
  assert.throws(() => registered([app]));
  assert.equal(registered([]), false);
  assert.deepEqual(
    workerEnv(
      {
        HOME: "/test",
        TMPDIR: "/tmp",
        RELAY_TOKEN_FILE: "hidden",
        NODE_OPTIONS: "bad",
        PATH: "bad",
      },
      "darwin",
    ),
    { HOME: "/test", TMPDIR: "/tmp", PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
  );
});
