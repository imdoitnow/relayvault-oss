import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { openStores } from "./persistent.js";
import { adminServer } from "./admin.js";
import { listenQa, listFromBroker } from "./broker.js";
import { login, inspectAccount } from "./agent-login.js";
const url = "https://project.example/login",
  password = "fixture password only";
async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "rv-service-"));
  const stores = openStores(join(dir, "data"), join(dir, "keys"), true);
  const db = stores.get("qa");
  for (const name of ["manager", "member", "other", "private"])
    db.save(name, {
      login: url,
      target: url,
      content: "autofill",
      autofill: true,
      user: name,
      pass: "test-only-" + name,
      mcpApproved: name === "private" ? undefined : "fill",
    });
  let time = Date.now();
  const now = () => time;
  const server = adminServer(stores, { verify: (s) => s === password }, now);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const socket = join(dir, "exec"),
    owner = join(dir, "owner"),
    tokenFile = join(dir, "token");
  const read = join(dir, "metadata");
  const broker = await listenQa(read, db, owner, now, socket);
  t.after(() => {
    server.close();
    broker.close();
    for (const d of stores.values()) d.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let token;
  async function api(action, data = {}) {
    const r = await fetch(origin + "/api", {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
      },
      body: JSON.stringify({ scope: "qa", action, ...data }),
    });
    return { status: r.status, data: await r.json() };
  }
  token = (await api("login", { password })).data.token;
  return {
    api,
    origin,
    db,
    read,
    owner,
    options: { socket, tokenFile },
    advance: (ms) => (time += ms),
  };
}
test("runner grants are scoped, atomic, reauthenticated, revocable and expired independently of web sessions", async (t) => {
  const { api, db, read, owner, options, advance } = await setup(t);
  const issue = async (names, pass = password) => {
    const entries = (await api("list")).data
      .filter((a) => names.includes(a.name))
      .map(({ name, revision }) => ({ name, revision }));
    return api("issueRunner", {
      entries,
      hours: 1,
      label: "CI",
      password: pass,
    });
  };
  assert.equal((await issue(["manager"], "wrong")).status, 403);
  assert.equal((await issue(["manager", "private"])).status, 400);
  assert.equal(db.get("manager").account.runners, undefined);
  const { data: g } = await issue(["manager", "member"]);
  writeFileSync(options.tokenFile, g.token, { mode: 0o600 });
  assert.ok(!JSON.stringify((await api("list")).data).includes(g.token));
  assert.ok(!JSON.stringify(db.get("manager").account).includes(g.token));
  assert.doesNotMatch(
    JSON.stringify(await listFromBroker(read)),
    /rv1_|test-only|runners/,
  );
  assert.equal((await inspectAccount("member", options)).loginUrl, url);
  // Retired suite tokens must never inherit direct local access.
  const old = db.get("member");
  old.account.runners[0].remote = true;
  db.save("member", old.account, old.version);
  await assert.rejects(inspectAccount("member", options));
  await assert.rejects(inspectAccount("member", { ...options, socket: owner }));
  await assert.rejects(inspectAccount("member", { ...options, socket: read }));
  await assert.rejects(inspectAccount("other", options));
  chmodSync(options.tokenFile, 0o644);
  await assert.rejects(inspectAccount("manager", options));
  chmodSync(options.tokenFile, 0o600);
  assert.equal((await api("revokeRunner", { id: g.id })).status, 200);
  for (const a of ["manager", "member"])
    await assert.rejects(inspectAccount(a, options));
  writeFileSync(options.tokenFile, (await issue(["manager"])).data.token);
  await api("logout");
  assert.equal((await inspectAccount("manager", options)).account, "manager");
  advance(3600000);
  await assert.rejects(inspectAccount("manager", options));
});
test("headless runner uses two independent roles with no extension or interactive approval", async (t) => {
  const { origin, options } = await setup(t);
  const browser = await chromium.launch({
    channel: process.env.RELAY_BROWSER_CHANNEL,
    chromiumSandbox: true,
  });
  t.after(() => browser.close());
  const web = await browser.newPage({ viewport: { width: 375, height: 812 } });
  web.setDefaultTimeout(8000);
  await web.goto(origin);
  await web.fill("#auth input", password);
  await web.click("#auth button");
  await web.click("#automation");
  await web.locator("#token-page").waitFor();
  assert.equal(await web.isVisible("#dashboard"), false);
  assert.equal(await web.isVisible("dialog[open]"), false);
  assert.equal(await web.isVisible("#logout"), true);
  assert.equal(await web.isVisible("#expiry"), true);
  const initial = await web.textContent("#expiry");
  assert.match(initial, /만료까지 \d{2}:\d{2}/);
  await web.waitForFunction(
    (value) => document.querySelector("#expiry").textContent !== value,
    initial,
    { timeout: 3000 },
  );
  await web.reload();
  await web.locator("#token-page").waitFor();
  assert.ok(
    await web.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await web.fill("#runner-label", "project");
  for (const role of ["member", "manager"])
    await web
      .locator("#runner-accounts label")
      .filter({ hasText: role })
      .locator("input")
      .check();
  await web.fill("#runner-password", password);
  await web.click("#issue");
  await web.locator("#runner-token").waitFor();
  writeFileSync(options.tokenFile, await web.inputValue("#runner-token"), {
    mode: 0o600,
  });
  await web.click("#runner-close");
  assert.equal(await web.inputValue("#runner-token"), "");
  assert.equal(await web.isVisible("#dashboard"), true);
  await web.click("#logout");
  const pages = [];
  for (const role of ["manager", "member"]) {
    const page = await browser.newPage();
    pages.push(page);
    await page.route("**/*", (r) => {
      const req = r.request();
      if (req.url() === url)
        return r.fulfill({
          contentType: "text/html",
          body: '<form method=post action="/home"><input name=user><input name=pass type=password></form>',
        });
      const ok =
        req.url() === "https://project.example/home" &&
        req.postData() === "user=" + role + "&pass=test-only-" + role;
      return r.fulfill({
        contentType: "text/html",
        body: ok ? role : "denied",
      });
    });
    assert.deepEqual(await login(page, role, options), {
      account: role,
      status: "submitted",
    });
    await page.waitForURL("https://project.example/home", { timeout: 5000 });
  }
  for (const i of [0, 1, 0, 1])
    assert.equal(await pages[i].innerText("body"), ["manager", "member"][i]);
  await assert.rejects(login(pages[0], "member", options));
});

test("token page locks and clears credentials at the original session deadline", async (t) => {
  const { origin, advance } = await setup(t);
  const browser = await chromium.launch({
    channel: process.env.RELAY_BROWSER_CHANNEL,
    chromiumSandbox: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(origin + "/#tokens");
  await page.fill("#auth input", password);
  await page.click("#auth button");
  await page.locator("#token-page").waitFor();
  advance(840000);
  await page.reload();
  await page.locator("#token-page").waitFor();
  assert.match(await page.textContent("#expiry"), /01:00|00:59/);
  await page.fill("#runner-label", "expiry");
  await page.locator("#runner-accounts input").first().check();
  await page.fill("#runner-password", password);
  await page.click("#issue");
  await page.locator("#runner-token").waitFor();
  assert.ok(await page.inputValue("#runner-token"));
  assert.equal(await page.inputValue("#runner-password"), "");
  advance(60001);
  await page.clock.setFixedTime(new Date(Date.now() + 61000));
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await page.locator("#auth").waitFor();
  assert.equal(await page.inputValue("#runner-token"), "");
  assert.equal(await page.isVisible("#token-page"), false);
  assert.equal(await page.isVisible("#expiry"), false);
  assert.equal(new URL(page.url()).hash, "");
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem("relayvault.session")),
    null,
  );
});
