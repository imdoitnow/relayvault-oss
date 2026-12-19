import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { init, open } from "./vault.js";
import { adminServer } from "./admin.js";
import { initializePassword, passwordStore } from "./credentials.js";
import { chromium } from "playwright";

test("owner rotates the password, revoking all sessions and surviving restart", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rv-rotate-")),
    file = join(dir, "admin.scrypt");
  const old = "initial-fixture-only",
    next = "replacement-fixture-only";
  initializePassword(file, old);
  assert.throws(() => initializePassword(file, next));
  const key = join(dir, "qa.key");
  init(key);
  const db = open(join(dir, "qa.sqlite"), key);
  const id = "a".repeat(32);
  db.services([{ id, label: "fixture" }]);
  const stores = new Map([["qa", db]]);
  let server, url;
  async function start() {
    server = adminServer(stores, passwordStore(file));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    url = "http://127.0.0.1:" + server.address().port;
  }
  await start();
  t.after(() => {
    server.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = (action, password, token, newPassword) =>
    fetch(url + "/api", {
      method: "POST",
      headers: {
        Origin: url,
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action, password, newPassword, scope: "qa" }),
    });
  const { token } = await (await call("login", old)).json();
  assert.equal((await call("changePassword", old, "bad", next)).status, 401);
  assert.equal(
    (await call("changePassword", "incorrect", token, next)).status,
    403,
  );
  assert.equal((await call("changePassword", old, token, old)).status, 422);
  const record = readFileSync(file);
  const transaction = db.transaction;
  db.transaction = (fn) =>
    transaction(() => {
      fn();
      throw Error("simulated failure");
    });
  const failed = await call("changePassword", old, token, next);
  db.transaction = transaction;
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).rotation, "unchanged");
  assert.deepEqual(readFileSync(file), record);
  assert.equal(db.services().length, 1);
  assert.deepEqual(db.serviceHistory(), []);
  const browser = await chromium.launch({
    channel:
      process.env.RELAY_BROWSER_CHANNEL === "chrome" ? "chrome" : undefined,
    chromiumSandbox: process.platform === "linux",
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  page.setDefaultTimeout(5000);
  await page.goto(url);
  await page.fill("#auth input", old);
  await page.click("#auth button");
  await page.click("#change");
  await page.fill("#rotation [name=current]", old);
  await page.fill("#rotation [name=next]", next);
  await page.fill("#rotation [name=confirm]", next);
  await page.click("#rotate");
  await page.locator("#auth").waitFor();
  assert.equal((await call("list", undefined, token)).status, 401);
  assert.equal((await call("login", old)).status, 401);
  assert.deepEqual(db.services(), []);
  assert.deepEqual(
    db.serviceHistory().map((e) => [e.id, e.kind]),
    [[id, "revoked"]],
  );
  assert(!readFileSync(file).includes(next));
  server.close();
  await start();
  assert.equal((await call("login", old)).status, 401);
  assert.equal((await call("login", next)).status, 200);
});

test("rotation rolls back account write failures and reports committed revocation on rename failure", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rv-failed-rotation-"));
  const key = join(dir, "qa.key"),
    path = join(dir, "qa.sqlite");
  init(key);
  const db = open(path, key);
  const old = "initial-fixture-only",
    next = "replacement-fixture-only";
  const service = { id: "a".repeat(32), label: "test" };
  db.services([service]);
  for (const name of ["one", "two"])
    db.save(name, { link: true, runners: [service] });
  let fail = "prepare";
  const secret = {
    verify: (value) => value === old,
    replaceAfter(value, beforeCommit) {
      assert.equal(value, next);
      if (fail === "prepare") throw Error("write");
      beforeCommit();
      throw Error("rename");
    },
  };
  const server = adminServer(new Map([["qa", db]]), secret);
  t.after(() => {
    server.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  let token;
  const call = (action) =>
    fetch(url + "/api", {
      method: "POST",
      headers: {
        Origin: url,
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        action,
        password: old,
        newPassword: next,
        scope: "qa",
      }),
    });
  token = (await (await call("login")).json()).token;
  const save = db.save;
  db.save = (name, ...args) => {
    if (name === "two") throw Error("account write");
    return save(name, ...args);
  };
  for (fail of ["prepare", "account"]) {
    const result = await call("changePassword");
    assert.equal(result.status, 503);
    assert.equal((await result.json()).rotation, "unchanged");
    assert.deepEqual(db.services(), [service]);
    assert.deepEqual(db.serviceHistory(), []);
    assert.equal(db.get("one").account.link, true);
  }
  db.save = save;
  const result = await call("changePassword");
  assert.equal(result.status, 503);
  assert.equal((await result.json()).rotation, "revoked");
  assert.equal((await call("list")).status, 401);
  assert.equal((await call("login")).status, 200);
  const reopened = open(path, key);
  try {
    assert.deepEqual(reopened.services(), []);
    assert.equal(reopened.serviceHistory().length, 1);
    for (const name of ["one", "two"]) {
      assert.equal(reopened.get(name).account.link, undefined);
      assert.equal(reopened.get(name).account.runners, undefined);
    }
  } finally {
    reopened.close();
  }
});
