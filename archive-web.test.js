import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { chromium } from "playwright";
import { adminServer } from "./admin.js";
import { openStores } from "./persistent.js";
import { verify } from "./backup.js";
test("mobile archive requires reauthentication, previews duplicates and restores only new accounts", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rv-archive-"));
  const stores = openStores(join(dir, "data"), join(dir, "keys"), true);
  const password = "admin-fixture-password",
    phrase = "separate-archive-pass";
  let clock = Date.now();
  const server = adminServer(
    stores,
    { verify: (v) => v === password },
    () => clock,
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  t.after(() => {
    server.close();
    for (const db of stores.values()) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const db = stores.get("qa");
  const a = {
    login: "https://example.org/login",
    target: "https://example.org/me",
    content: "main",
    user: "private-user",
    pass: "private-value",
    state: { cookies: ["private-cookie"] },
    mcpApproved: true,
    loginPaused: true,
  };
  db.save("first", a);
  db.save("second", a);
  const browser = await chromium.launch({
    chromiumSandbox: process.platform === "linux",
    channel:
      process.env.RELAY_BROWSER_CHANNEL === "chrome" ? "chrome" : undefined,
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  page.setDefaultTimeout(10000);
  await page.goto(origin);
  await page.fill("#auth input", password);
  const login = page.waitForResponse(origin + "/api");
  await page.click("#auth button");
  const { token } = await (await login).json();
  const call = (action, extra = {}, session = token) =>
    fetch(origin + "/archive", {
      method: "POST",
      headers: {
        Origin: origin,
        Authorization: "Bearer " + session,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action, phrase, password, scope: "qa", ...extra }),
    });
  assert.equal((await call("export", {}, "bad")).status, 401);
  assert.equal((await call("export", { password: "bad" })).status, 403);
  assert.equal((await call("export", { phrase: password })).status, 422);
  await page.click("#archives");
  await page.fill("#archive-admin", password);
  await page.fill("#archive-phrase", phrase);
  await page.fill("#archive-confirm", phrase);
  const pending = page.waitForEvent("download");
  await page.click("#archive-run");
  const path = join(dir, "test.rvb");
  await (await pending).saveAs(path);
  assert.equal(verify(path, phrase, { RELAY_SCOPE: "qa" }).count, 2);
  const file = readFileSync(path).toString("base64");
  assert.equal((await call("preview", { file, scope: "work" })).status, 400);
  assert.equal(
    (await call("preview", { file, phrase: "wrong-fixture-pass" })).status,
    400,
  );
  db.remove("first");
  const existing = db.get("second").version;
  const preview = await (await call("preview", { file })).json();
  assert.deepEqual(preview.aliases, ["first"]);
  assert.equal(preview.skipped, 1);
  assert.doesNotMatch(JSON.stringify(preview), /private/);
  clock += 121000;
  assert.equal(
    (await call("restore", { ticket: preview.ticket, file })).status,
    409,
  );
  assert.deepEqual(db.list(), ["second"]);
  await page.click("#archives");
  await page.selectOption("#archive-mode", "preview");
  await page.setInputFiles("#archive-file", path);
  await page.fill("#archive-admin", password);
  await page.fill("#archive-phrase", phrase);
  await page.click("#archive-run");
  await page.getByText(/추가 1개 · 중복 1개/).waitFor();
  await page.click("#archive-run");
  await page.getByText(/1개 계정을 복구했습니다/).waitFor();
  assert.deepEqual(db.get("second").version, existing);
  const restored = db.get("first").account;
  assert.equal(restored.pass, a.pass);
  assert.equal(restored.loginPaused, true);
  assert.equal(restored.state, undefined);
  assert.equal(restored.mcpApproved, undefined);
  assert.equal(restored.audit.events[0].kind, "restored");
  assert.throws(() =>
    db.insertNew([
      { name: "third", account: a },
      { name: "second", account: a },
    ]),
  );
  assert.deepEqual(db.list(), ["first", "second"]);
  await page.click("#logout");
  await page.locator("#auth").waitFor();
  assert.equal((await call("export")).status, 401);
});
