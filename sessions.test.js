import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { adminServer } from "./admin.js";
import { openStores } from "./persistent.js";
import { listenQa, listFromBroker } from "./broker.js";

test("sessions revoke independently and timed approvals hide accounts at the deadline", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rv-devices-"));
  const stores = openStores(join(dir, "vault"), join(dir, "keys"), true);
  let now = Date.now() + 10000;
  const password = "fixture-admin-secret";
  const server = adminServer(stores, password, () => now);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const socket = join(dir, "qa.sock");
  const db = stores.get("qa");
  const broker = await listenQa(socket, db, undefined, () => now);
  t.after(() => {
    server.close();
    broker.close();
    for (const db of stores.values()) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const post = (token, action, extra = {}) =>
    fetch(origin + "/api", {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        authorization: "Bearer " + token,
        "user-agent": "test-private-agent",
      },
      body: JSON.stringify({ action, scope: "qa", ...extra }),
    });
  const login = async () =>
    (await (await post("", "login", { password })).json()).token;
  const first = await login(),
    second = await login();
  const rows = await (await post(first, "sessions")).json();
  assert.equal(rows.length, 2);
  assert(!JSON.stringify(rows).includes(first));
  assert(!JSON.stringify(rows).includes(second));
  assert(!JSON.stringify(rows).includes("test-private-agent"));
  assert.equal(
    (await post(first, "revokeSession", { id: rows.find((r) => r.current).id }))
      .status,
    404,
  );
  assert.equal(
    (
      await post(first, "revokeSession", {
        id: rows.find((r) => !r.current).id,
      })
    ).status,
    200,
  );
  assert.equal((await post(second, "list")).status, 401);
  assert.equal((await post(first, "ping")).status, 200);
  const account = {
    name: "short",
    login: "https://example.org/login",

    user: "fixture",
    pass: "test-only",
    mcpApproved: true,
    mcpAccess: "fill",
  };
  assert.equal(
    (await post(first, "create", { ...account, mcpUntil: now })).status,
    400,
  );
  assert.equal(
    (await post(first, "create", { ...account, mcpUntil: now + 60000 })).status,
    200,
  );
  assert.equal((await listFromBroker(socket)).length, 1);
  now += 60000;
  assert.deepEqual(await listFromBroker(socket), []);
  const [expired] = await (await post(first, "list")).json();
  assert.equal(expired.mcpApproved, false);
  assert.equal(expired.mcpUntil, now);
  const browser = await chromium.launch({
    channel:
      process.env.RELAY_BROWSER_CHANNEL === "chrome" ? "chrome" : undefined,
    chromiumSandbox: process.platform === "linux",
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  page.setDefaultTimeout(8000);
  await page.goto(origin);
  await page.fill("#auth input", password);
  await page.click("#auth button");
  await page.waitForSelector("#dashboard");
  const before = await page.evaluate(() =>
    sessionStorage.getItem("relayvault.session"),
  );
  now += 60000;
  await page.reload();
  await page.waitForSelector("#dashboard");
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem("relayvault.session")),
    before,
  );
  assert.equal((await (await post(before, "resume")).json()).remaining, 840000);
  await page.click("#devices");
  await page.click("#device-all");
  await page.getByText("1개 세션을 종료했습니다.").waitFor();
  assert.equal((await post(first, "ping")).status, 401);
  await page.click("#device-close");
  await page.getByText(/접근 만료 ·/).waitFor();
  await page.getByRole("button", { name: "수정", exact: true }).click();
  assert.equal(await page.isChecked("#approve"), false);
  await page.check("#approve");
  await page.fill("#access-until", "2036-12-31T12:00:00");
  await page.click("#save");
  await page.getByText(/접근 만료 예정/).waitFor();
  assert.equal((await listFromBroker(socket)).length, 1);
  now += 840001;
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await page.locator("#auth").waitFor();
  await page.reload();
  await page.locator("#auth").waitFor();
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem("relayvault.session")),
    null,
  );
});
