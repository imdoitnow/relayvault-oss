import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

test("offline walkthrough runs from a single file without accounts or persistence", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rv try-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const name = "Try-RelayVault.html";
  const path = join(dir, name);
  copyFileSync(new URL(name, import.meta.url), path);
  const url = pathToFileURL(path).href;
  const browser = await chromium.launch({
    channel: process.env.RELAY_BROWSER_CHANNEL,
    chromiumSandbox: true,
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ offline: true, serviceWorkers: "block" });
  const unexpected = [];
  context.on("request", request => {
    if (request.url() !== url) unexpected.push(request.url());
  });
  const page = await context.newPage();
  page.on("pageerror", error => unexpected.push(error.message));
  page.setDefaultTimeout(4000);
  await page.addInitScript(() => {
    window.violations = [];
    document.addEventListener("securitypolicyviolation", e => window.violations.push(e.blockedURI));
  });
  await page.goto(url);
  const member = page.getByLabel(/qa-member/);
  const admin = page.getByLabel(/qa-admin/);
  const button = name => page.getByRole("button", { name, exact: true });
  const approve = button("기기 승인");
  const initial = async () => {
    assert.ok(await approve.isEnabled());
    assert.ok(await member.isDisabled());
    assert.ok(await admin.isDisabled());
    assert.equal(await page.locator("input:checked, #actions button, input:not([type=checkbox]), form, a, iframe").count(), 0);
    assert.equal(await page.locator("#session").textContent(), "");
  };
  const clean = async () => {
    assert.deepEqual(await page.evaluate(async () => [
      localStorage.length, sessionStorage.length, (await indexedDB.databases()).length,
      ...window.violations,
    ]), [0, 0, 0]);
    assert.deepEqual(await context.cookies(), []);
    assert.deepEqual(unexpected, []);
  };
  await initial();
  await approve.click();
  assert.match(await page.locator("output").textContent(), /0개/);
  await member.check();
  assert.equal(await page.locator("#actions button").count(), 1);
  await button("qa-member 모의 로그인").click();
  await member.uncheck();
  assert.match(await page.locator("#session").textContent(), /기존 사이트 세션/);
  await button("모의 로그아웃").click();
  assert.equal(await page.locator("#actions button").count(), 0);
  await admin.check();
  await button("qa-admin 모의 로그인").click();
  assert.match(await page.locator("#session").textContent(), /qa-admin 모의 로그인 완료/);
  await clean();
  await page.reload();
  await initial();
  await page.setViewportSize({ width: 360, height: 740 });
  await approve.click();
  await member.check();
  await admin.check();
  assert.equal(await page.locator("#actions button").count(), 2);
  await button("qa-member 모의 로그인").click();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await button("처음부터").click();
  await initial();
  await clean();
  await approve.click();
  await member.check();
  await button("qa-member 모의 로그인").click();
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto(url);
  assert.equal(await reopened.locator("#session").textContent(), "");
  assert.equal(await reopened.locator("input:checked, #actions button").count(), 0);
  assert.ok(await reopened.locator("#approve").isEnabled());
  assert.deepEqual(unexpected, []);
  await context.close();
  assert.deepEqual(readdirSync(dir), [name]);
  unlinkSync(path);
  assert.deepEqual(readdirSync(dir), []);
});
