import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { adminServer } from "./admin.js";
import { init, open } from "./vault.js";

const password = "admin-fixture-only";
async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "relay-admin-"));
  const key = join(dir, "key");
  init(key);
  const db = open(join(dir, "db"), key);
  let time = 0;
  const server = adminServer(db, password, () => time);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + server.address().port;
  t.after(() => {
    server.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const post = (body, token, origin = url) =>
    fetch(url + "/api", {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        Origin: origin,
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
    });
  return { post, db, url, advance: (ms) => (time += ms) };
}

test("admin rejects unauthorized requests, stale changes and expired sessions", async (t) => {
  const { db, post, advance } = await setup(t);
  const login = { action: "login", password };
  assert.equal((await post({ action: "list" })).status, 401);
  assert.equal((await post(login, "", "https://invalid.example")).status, 403);
  for (let n = 0; n < 5; n++)
    assert.equal((await post({ ...login, password: "wrong" })).status, 401);
  assert.equal((await post(login)).status, 429);
  advance(60001);
  const { token } = await (await post(login)).json();
  db.save("qa", {
    login: "https://example.org/",
    target: "https://example.org/me",
    user: "test",
    pass: "fixture-secret",
    content: "main",
    state: { cookies: ["cookie-secret"] },
    loginPaused: true,
  });
  const [row] = await (await post({ action: "list" }, token)).json();
  assert.equal(row.mcpApproved, false);
  assert.doesNotMatch(JSON.stringify(row), /secret/);
  const beforeReset = { ...row, action: "resetSession" };
  assert.equal((await post(beforeReset, token)).status, 200);
  assert.equal(db.get("qa").account.loginPaused, true);
  assert.equal(db.get("qa").account.state, undefined);
  const [afterReset] = await (await post({ action: "list" }, token)).json();
  const edit = { ...afterReset, action: "update", pass: "", convert: true };
  assert.equal((await post({ ...edit, user: "other" }, token)).status, 422);
  assert.equal(
    (await post({ ...edit, target: "https://other.example/" }, token)).status,
    400,
  );
  assert.equal(
    (await post({ ...edit, options: { flow: "unsupported" } }, token)).status,
    400,
  );
  assert.equal((await post(edit, token)).status, 200);
  const { account } = db.get("qa");
  assert.equal(account.pass, "fixture-secret");
  assert.equal(account.state, undefined);
  assert.equal(account.autofill, true);
  assert.equal((await post({ ...edit, action: "delete" }, token)).status, 409);
  advance(900001);
  assert.equal((await post({ action: "list" }, token)).status, 401);
});

test("mobile admin login, CRUD, search and logout invalidate access", async (t) => {
  const { url, post, db } = await setup(t);
  const browser = await chromium.launch({
    chromiumSandbox: process.platform === "linux",
    channel:
      process.env.RELAY_BROWSER_CHANNEL === "chrome" ? "chrome" : undefined,
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => console.error(e.message));
  await page.goto(url);
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.fill("#auth input", password);
  const login = page.waitForResponse(url + "/api");
  await click("로그인");
  const { token } = await (await login).json();
  const requests = [];
  page.on("request", (req) =>
    requests.push(req.url() + (req.postData() ?? "")),
  );
  const suggestion = page.locator("#service-suggestion");
  const loginUrl = page.locator('#editor [name="login"]');
  const serviceUrl = page.locator('#editor [name="serviceUrl"]');
  const authUrl =
    "https://example.org/login?client_id=test&response_type=code&state=never-post&redirect_uri=";
  await click("＋ 계정 등록");
  await loginUrl.fill(
    authUrl +
      encodeURIComponent("https://app.example.org/") +
      "&client_id=ambiguous",
  );
  assert.ok(await suggestion.isHidden());
  for (const invalid of [
    "http://app.example.org/",
    "https://user@app.example.org/",
    "https://127.0.0.1/",
    "https://app.example.org:8443/",
  ]) {
    await loginUrl.fill(authUrl + encodeURIComponent(invalid));
    assert.ok(await suggestion.isHidden());
  }
  await loginUrl.fill(
    authUrl + encodeURIComponent("https://app.example.org/finish"),
  );
  assert.match(await suggestion.innerText(), /https:\/\/app\.example\.org\//);
  assert.equal(await serviceUrl.inputValue(), "");
  assert.equal(await loginUrl.inputValue(), "https://example.org/login");
  await loginUrl.fill("https://other.example.org/");
  assert.ok(await suggestion.isHidden());
  await page.click("#cancel");
  await click("＋ 계정 등록");
  await loginUrl.fill(
    authUrl + encodeURIComponent("https://app.example.org/finish"),
  );
  await click("이 주소 사용");
  assert.equal(await serviceUrl.inputValue(), "https://app.example.org/");
  assert.ok(await suggestion.isHidden());
  assert.equal(requests.length, 0);
  for (const [name, value] of Object.entries({
    name: "qa",
    user: "tester",
    pass: "test-only",
  }))
    await page.fill('input[name="' + name + '"]', value);
  await click("저장");
  await page.getByText("example.org", { exact: true }).waitFor();
  assert.doesNotMatch(JSON.stringify(requests), /never-post|redirect_uri/);
  assert.equal(db.get("qa").account.serviceUrl, "https://app.example.org/");
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.fill("#search", "missing");
  await page.getByText("검색 결과가 없습니다.").waitFor();
  await page.fill("#search", "");
  for (const [part, path] of [
    ["회사", "회사"],
    ["개발", "회사/개발"],
  ]) {
    await page.click("#new-folder");
    await page.fill("#folder-name", part);
    await page.click("#organize-submit");
    await page.locator("#location").filter({ hasText: path }).waitFor();
  }
  await page.locator("#tree button").filter({ hasText: "전체 계정" }).click();
  await click("이동");
  await page.selectOption("#destination", "회사/개발");
  await page.click("#organize-submit");
  await page.locator("#list").getByText("회사/개발", { exact: true }).waitFor();
  assert.equal(db.get("qa").account.folder, "회사/개발");
  await page.click("#rename-folder");
  await page.fill("#folder-name", "제품");
  await page.click("#organize-submit");
  await page.locator("#list").getByText("회사/제품", { exact: true }).waitFor();
  await page.locator("#tree button").filter({ hasText: "전체 계정" }).click();
  await click("같은 사이트 추가");
  assert.equal(await serviceUrl.inputValue(), "");
  assert.ok(await suggestion.isVisible());
  await click("이 주소 사용");
  assert.equal(await serviceUrl.inputValue(), "https://app.example.org/");
  assert.equal(await page.inputValue("#account-folder"), "회사/제품");
  assert.equal(
    await page.inputValue("input[name=login]"),
    "https://example.org/login",
  );
  assert.equal(await page.inputValue("input[name=user]"), "");
  assert.equal(await page.inputValue("input[name=pass]"), "");
  assert.equal(await page.isChecked("#approve"), false);
  await page.click("#cancel");
  await click("수정");
  assert.equal(
    await page.inputValue("input[name=serviceUrl]"),
    "https://app.example.org/",
  );
  assert.equal(await page.inputValue("input[name=pass]"), "");
  await click("저장");
  await page.locator("#editor").waitFor({ state: "hidden" });
  assert.equal(db.get("qa").account.autofill, true);
  await click("수정");
  await page.fill("input[name=user]", "");
  await page.fill("input[name=pass]", "test-only");
  await click("저장");
  await page.locator("#editor").waitFor({ state: "hidden" });
  assert.equal(db.get("qa").account.user, "");
  await click("삭제");
  await click("삭제 확인");
  await page.getByText(/등록된 계정이 없습니다/).waitFor();
  assert.deepEqual(db.list(), []);
  await click("로그아웃");
  await page.locator("#auth").waitFor();
  assert.equal((await post({ action: "list" }, token)).status, 401);
});

test("HTTPS demo uses its dedicated host and revokes bearer sessions", async (t) => {
  const { db } = await setup(t);
  const url = new URL("https://relayvault.example.org/");
  const server = adminServer(db, password, Date.now, "데모", url);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { request } = await import("node:http");
  function call(
    path,
    action,
    token,
    origin = url.origin,
    proto = "https",
    host = url.host,
  ) {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: server.address().port,
          path,
          method: action ? "POST" : "GET",
          headers: {
            Host: host,
            Origin: origin,
            "X-Forwarded-Proto": proto,
            "Content-Type": "application/json",
            Authorization: "Bearer " + token,
          },
        },
        (res) => {
          let text = "";
          res.on("data", (chunk) => (text += chunk));
          res.on("end", () => resolve({ code: res.statusCode, text }));
        },
      );
      req.on("error", reject);
      req.end(action ? JSON.stringify({ action, password }) : undefined);
    });
  }
  assert.equal((await call("/")).code, 200);
  assert.equal(
    (await call("/", null, null, url.origin, "https", "preview.example.org"))
      .code,
    403,
  );
  assert.equal((await call("/relayvault/")).code, 403);
  assert.equal((await call("/app.js")).code, 200);
  const api = "/api";
  assert.equal(
    (await call(api, "login", null, "https://other.example.org")).code,
    403,
  );
  assert.equal((await call(api, "login", null, url.origin, "http")).code, 403);
  assert.equal((await call(api, "list")).code, 401);
  const { token } = JSON.parse((await call(api, "login")).text);
  assert.equal((await call(api, "list", token)).code, 200);
  assert.equal((await call(api, "logout", token)).code, 200);
  assert.equal((await call(api, "list", token)).code, 401);
});
