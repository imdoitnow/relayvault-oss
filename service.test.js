import {
  clientReport,
  clientVersion,
  deviceRequest,
} from "./scripts/device.mjs";
import { pair } from "./scripts/windows.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, request } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { chromium } from "playwright";
import { openStores } from "./persistent.js";
import { adminServer } from "./admin.js";
import { listAccounts, inspectAccount, serviceMcp } from "./agent-login.js";
import { bindService } from "./client-origin.js";
const vaultOrigin = "https://vault.example.org";

test("service identity, folder snapshot, host MCP, rotation, expiry and removal", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rv-svc-"));
  const stores = openStores(join(dir, "data"), join(dir, "keys"), true),
    db = stores.get("qa");
  const roles = ["manager", "member"],
    password = "test owner",
    url = "https://fixture.example/login";
  function add(name) {
    db.save(name, {
      login: url,
      target: url,
      content: "autofill",
      autofill: true,
      user: name,
      pass: "fixture-" + name,
      mcpApproved: "fill",
      folder: "Group",
    });
  }
  roles.forEach(add);
  db.folders(["Group"]);
  let time = Date.now();
  const app = adminServer(
    stores,
    { verify: (v) => v === password },
    () => time,
    "test",
    new URL(vaultOrigin),
  );
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const proxy = createServer((req, res) => {
    const headers = {
      ...req.headers,
      host: new URL(vaultOrigin).host,
      "x-forwarded-proto": "https",
    };
    if (headers.origin) headers.origin = vaultOrigin;
    req.pipe(
      request(
        {
          hostname: "127.0.0.1",
          port: app.address().port,
          path: req.url,
          method: req.method,
          headers,
        },
        (r) => {
          res.writeHead(r.statusCode, r.headers);
          r.pipe(res);
        },
      ),
    );
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const origin = "http://127.0.0.1:" + proxy.address().port;
  const http = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    assert.equal(input, vaultOrigin + "/service");
    assert.equal(init.redirect, "error");
    return http(origin + "/service", init);
  });
  t.after(() => {
    proxy.close();
    app.close();
    for (const store of stores.values()) store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const browser = await chromium.launch({
    channel: process.env.RELAY_BROWSER_CHANNEL,
    chromiumSandbox: true,
  });
  t.after(() => browser.close());
  const web = await browser.newPage();
  web.setDefaultTimeout(6000);
  await web.goto(origin);
  await web.fill("#auth input", password);
  await web.click("#auth button");
  await web.click("#automation");
  await web.selectOption("#runner-type", "service");
  await web.fill("#runner-label", "work");
  await web.selectOption("#runner-folder", "Group");
  assert.equal(await web.locator("#runner-accounts input:checked").count(), 2);
  const issue = async () => {
    await web.fill("#runner-password", password);
    await web.click("#issue");
    await web.locator("#runner-token").waitFor();
    return web.inputValue("#runner-token");
  };
  assert.match(await web.innerText("#policy-preview .added"), /추가 2개/);
  const original = await issue();
  assert.match(original, /^rv2_/);
  await web.click("#client-list summary");
  assert.deepEqual(
    (await web.locator("#client-list details small").allTextContents()).sort(),
    roles,
  );
  await web.selectOption("#client-filter", "unreported");
  assert.equal(await web.locator("#client-list article:visible").count(), 1);
  await web.selectOption("#client-filter", "empty");
  assert.equal(await web.locator("#client-list article:visible").count(), 0);
  await web.selectOption("#client-filter", "all");
  const opt = { tokenFile: join(dir, "svc.rvtoken") };
  writeFileSync(opt.tokenFile, bindService(original, vaultOrigin), {
    mode: 0o600,
  });
  const id = db.services()[0].id;
  assert.ok(!JSON.stringify(db.services()).includes(original));
  add("later");
  assert.deepEqual(
    (await listAccounts(opt)).map((a) => a.account).sort(),
    roles,
  );
  await assert.rejects(inspectAccount("later", opt));
  const post = async (token, body, headers = {}) =>
    http(origin + "/service", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    });
  assert.equal(
    (
      await post(original, {
        action: "login",
        account: "manager",
        loginUrl: url + "other",
      })
    ).status,
    403,
  );
  assert.equal(
    (await post(original, { action: "list" }, { Origin: origin })).status,
    403,
  );
  assert.equal(
    (await post("rv1_" + "a".repeat(64), { action: "list" })).status,
    403,
  );
  const pages = new Map();
  const server = await serviceMcp(async (name) => {
    const page = await browser.newPage();
    pages.set(name, page);
    await page.route("**/*", (r) => {
      const req = r.request();
      if (req.url() === url)
        return r.fulfill({
          contentType: "text/html",
          body: '<form method="post" action="/home"><input name=user><input name=pass type=password></form>',
        });
      return r.fulfill({
        contentType: "text/html",
        body:
          req.postData() === "user=" + name + "&pass=fixture-" + name
            ? name
            : "denied",
      });
    });
    return page;
  }, opt);
  const client = new Client({ name: "test", version: "1" }),
    [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  t.after(() => client.close());
  const login = (account) =>
    client.callTool({ name: "login", arguments: { account } });
  assert.ok((await login("later")).isError);
  assert.equal(pages.size, 0);
  for (const role of roles) {
    const result = await login(role);
    assert.deepEqual(JSON.parse(result.content[0].text), {
      account: role,
      status: "submitted",
    });
    await pages
      .get(role)
      .waitForURL("https://fixture.example/home", { timeout: 4000 });
    assert.equal(db.get(role).account.audit.events[0].serviceId, id);
  }
  for (const role of [...roles, ...roles])
    assert.equal(await pages.get(role).innerText("body"), role);
  assert.equal(
    (
      await post(original, {
        action: "login",
        account: "manager",
        loginUrl: url,
      })
    ).status,
    403,
  );
  await web.click("#runner-close");
  await web.click("#logout");
  await web.locator("#auth").waitFor();
  assert.equal((await listAccounts(opt)).length, 2);
  await web.fill("#auth input", password);
  await web.click("#auth button");
  await web.click("#automation");
  await web.getByText("권한 변경 · 토큰 교체").click();
  await web
    .locator("#runner-accounts label")
    .filter({ hasText: "manager" })
    .locator("input")
    .uncheck();
  assert.match(
    await web.innerText("#policy-preview .removed"),
    /제외 1개 · manager/,
  );
  assert.match(
    await web.innerText("#policy-preview .kept"),
    /유지 1개 · member/,
  );
  assert.match(await web.innerText("#audit-summary"), /정보 전달 2건/);
  const next = await issue();
  assert.notEqual(next, original);
  assert.equal(db.services()[0].id, id);
  await assert.rejects(listAccounts(opt));
  writeFileSync(opt.tokenFile, bindService(next, vaultOrigin));
  assert.deepEqual(
    (await listAccounts(opt)).map((a) => a.account),
    ["member"],
  );
  time += 3600000;
  await assert.rejects(listAccounts(opt));
  await web.click("#runner-close");
  await web.reload();
  await web.locator("#auth").waitFor();
  await web.fill("#auth input", password);
  await web.click("#auth button");
  await web.click("#automation");
  await web.locator("#client-list article").waitFor();
  assert.match(await web.innerText("#client-list"), /토큰 만료/);
  assert.equal(await web.locator("#client-list details").count(), 0);
  await web.getByText("권한 변경 · 토큰 교체").click();
  await web
    .locator("#runner-accounts label")
    .filter({ hasText: "member" })
    .locator("input")
    .check();
  writeFileSync(opt.tokenFile, bindService(await issue(), vaultOrigin));
  assert.equal((await listAccounts(opt)).length, 1);
  await web.getByText("서비스 계정 폐기").click();
  const warning = web.locator(".revoke-check");
  assert.match(await warning.innerText(), /모든 기기/);
  assert.match(await warning.innerText(), /work/);
  await warning.getByText("취소").click();
  assert.equal((await listAccounts(opt)).length, 1);
  await web.getByText("서비스 계정 폐기").click();
  await warning.getByText("폐기 확정").click();
  await web.getByText("서비스 계정 폐기").waitFor({ state: "hidden" });
  await assert.rejects(listAccounts(opt));
  assert.deepEqual(db.services(), []);
  assert.equal(db.serviceHistory()[0].kind, "revoked");
  assert.equal(
    db.serviceHistory().filter((e) => e.kind === "delivered").length,
    2,
  );

  // Start without grants, then change policy without replacing the credential.
  await web.click("#automation");
  await web.selectOption("#runner-type", "service");
  await web.selectOption("#runner-hours", "0");
  await web.fill("#runner-label", "empty");
  const permanent = await issue();
  writeFileSync(opt.tokenFile, bindService(permanent, vaultOrigin));
  assert.deepEqual(await listAccounts(opt), []);
  const clientInfo = clientReport("windows", {
    mode: "auto",
    available: { tag: "v0.1.0-beta.2", security: true, compatible: false },
    result: "checked",
  });
  const binding = bindService(permanent, vaultOrigin);
  const report = (client) =>
    deviceRequest({ op: "list", client }, () => binding);
  const revision = db.services()[0].generation;
  const older = { platform: "windows", version: "v0.1.0-alpha.5" };
  // The old MCP can still be running after another process activated the update.
  assert.deepEqual(await report({ ...older, active: clientVersion }), []);
  assert.equal(db.services()[0].client.active, clientVersion);
  await web.click("#client-refresh");
  await web.getByText("Windows · " + older.version, { exact: true }).waitFor();
  assert.match(await web.innerText("#client-list"), /실행 중인 MCP와 다름/);
  assert.ok(
    (await web.innerText("#client-list")).includes(
      "활성 버전 " + clientVersion,
    ),
  );
  await web.selectOption("#client-filter", "attention");
  assert.equal(await web.locator("#client-list article:visible").count(), 1);
  await web.selectOption("#client-filter", "all");
  assert.deepEqual(await report({ ...older, active: "invalid-version" }), []);
  assert.deepEqual(db.services()[0].client, older);
  assert.equal(db.services()[0].transition, undefined);
  time += 1000;
  const transition = { ...older, at: time };
  assert.deepEqual(await report(clientInfo), []);
  assert.deepEqual(db.services()[0].transition, transition);
  assert.equal(db.services()[0].generation, revision);
  assert.equal(db.services()[0].lastSeen, time);
  assert.equal(db.services()[0].lastUsed, undefined);
  assert.deepEqual(await report({ ...clientInfo, hostname: "private" }), []);
  assert.deepEqual(db.services()[0].client, clientInfo);
  await web.click("#client-refresh");
  await web.getByText("Windows · " + clientVersion).waitFor();
  assert.doesNotMatch(
    await web.innerText("#client-list"),
    /실행 중인 MCP와 다름/,
  );
  await web.getByText("직전 버전 보고").click();
  await web.getByText("Windows · " + older.version, { exact: true }).waitFor();
  assert.match(await web.innerText("#client-list"), /버전 변경 감지/);
  assert.match(await web.innerText("#client-list"), /보안 설치 필요/);
  assert.match(await web.innerText("#client-list"), /허용 계정 없음/);
  await web.selectOption("#client-filter", "attention");
  assert.equal(await web.locator("#client-list article:visible").count(), 1);
  assert.equal(await web.inputValue("#runner-token"), permanent);
  await web.setViewportSize({ width: 375, height: 800 });
  assert.ok(
    await web
      .locator("#client-panel")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  );
  await web.setViewportSize({ width: 1280, height: 800 });
  await web.click("#runner-close");
  await web.click("#automation");
  await web.getByText("권한 변경 · 토큰 교체").click();
  await web.selectOption("#policy-mode", "all");
  assert.match(await web.innerText("#policy-preview .added"), /추가 3개/);
  await web.selectOption("#policy-mode", "folders");
  await web.selectOption("#policy-folders", "Group");
  assert.match(await web.innerText("#policy-preview .added"), /추가 3개/);
  await web.selectOption("#audit-filter", id);
  assert.match(await web.innerText("#audit-events"), /권한 폐기/);
  await web.fill("#runner-password", password);
  await web.click("#policy-save");
  await web.locator("#token-page").waitFor({ state: "hidden" });
  assert.equal((await listAccounts(opt)).length, 3);
  const owner = async (action, data = {}, session) =>
    http(origin + "/api", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        Authorization: "Bearer " + session,
      },
      body: JSON.stringify({ action, scope: "qa", ...data }),
    });
  const sign = async () =>
    (await (await owner("login", { password })).json()).token;
  let session = await sign();
  const api = async (action, data) => owner(action, data, session);
  assert.equal((await owner("serviceList")).status, 401);
  assert.equal((await api("serviceList", { scope: "personal" })).status, 403);
  const statusRows = await (await api("serviceList")).json();
  assert.deepEqual(statusRows[0].client, clientInfo);
  assert.deepEqual(statusRows[0].transition, transition);
  assert.equal(statusRows[0].aliases, undefined);
  const detailed = await (
    await api("serviceList", { includeAccess: true })
  ).json();
  assert.deepEqual(
    detailed[0].aliases.sort(),
    (await listAccounts(opt)).map((a) => a.account).sort(),
  );
  assert.doesNotMatch(JSON.stringify(detailed), /rv2_|fixture-|https:|hash/i);
  assert.doesNotMatch(JSON.stringify(statusRows), /rv2_|private|hash/);
  assert.equal((await owner("serviceHistory")).status, 401);
  assert.equal(
    (await api("serviceHistory", { scope: "personal" })).status,
    403,
  );
  const events = await (await api("serviceHistory")).json();
  assert.equal(events[0].kind, "policy");
  assert.doesNotMatch(JSON.stringify(events), /rv2_|fixture-|https:|hash/i);
  const readManager = async () =>
    (await (await api("list")).json()).find((a) => a.name === "manager");
  const prior = await readManager();
  const changeService = (row, serviceUrl) =>
    api("update", {
      name: row.name,
      login: row.login,
      user: row.user,
      pass: "",
      revision: row.revision,
      mcpApproved: true,
      mcpAccess: "fill",
      requireServiceOnly: true,
      serviceUrl,
    });
  assert.equal(
    (await changeService(prior, "https://app.example.org/path")).status,
    400,
  );
  assert.ok((await changeService(prior, "https://app.example.org")).ok);
  const updated = await readManager();
  assert.deepEqual(updated.runners, prior.runners);
  assert.equal(
    (await inspectAccount("manager", opt)).serviceUrl,
    "https://app.example.org/",
  );
  assert.equal((await changeService(prior, "")).status, 409);
  assert.ok((await changeService(updated, "")).ok);
  assert.equal((await inspectAccount("manager", opt)).serviceUrl, undefined);
  const config = async () => (await (await api("serviceList")).json())[0];
  const change = async (config, data) =>
    api("issueService", {
      password,
      label: "empty",
      id: config.id,
      generation: config.generation,
      hours: 2160,
      entries: [],
      ...data,
    });
  const oldConfig = await config();
  assert.equal(oldConfig.until, 8640000000000000);
  const make = async (name, folder, approved = true) =>
    assert.ok(
      (
        await api("create", {
          name,
          folder,
          user: name,
          pass: "dummy",
          login: url,
          autofill: true,
          mcpApproved: approved,
          mcpAccess: "fill",
        })
      ).ok,
    );
  for (const to of ["Group/Sub", "Group2"])
    assert.ok((await api("folder", { from: null, to })).ok);
  await make("child", "Group/Sub");
  await make("excluded", "Group2");
  await make("locked", "Group", false);
  assert.deepEqual(
    (await listAccounts(opt)).map((a) => a.account),
    ["child", "later", "manager", "member"],
  );
  const tx = db.transaction;
  const beforeRename = db.services();
  const logBeforeRename = db.serviceHistory();
  db.transaction = (fn) =>
    tx(() => {
      fn();
      throw Error("simulated commit failure");
    });
  const failed = await api("folder", { from: "Group", to: "Renamed" });
  db.transaction = tx;
  assert.equal(failed.status, 503);
  assert.deepEqual(db.services(), beforeRename);
  assert.deepEqual(db.serviceHistory(), logBeforeRename);
  assert.ok((await api("folder", { from: "Group", to: "Renamed" })).ok);
  assert.deepEqual((await config()).folders, ["Renamed"]);
  assert.equal((await listAccounts(opt)).length, 4);
  assert.equal(
    (await change(oldConfig, { all: true, keepToken: true })).status,
    400,
  );
  const historyBefore = db.serviceHistory();
  assert.equal(
    (
      await api("revokeRunner", {
        id: oldConfig.id,
        generation: oldConfig.generation,
      })
    ).status,
    409,
  );
  assert.deepEqual(db.serviceHistory(), historyBefore);
  assert.equal((await listAccounts(opt)).length, 4);
  const move = async (name, folder) => {
    const row = (await (await api("list")).json()).find((r) => r.name === name);
    assert.ok((await api("move", { name, revision: row.revision, folder })).ok);
  };
  await move("child", "Group2");
  assert.equal((await listAccounts(opt)).length, 3);
  await move("excluded", "Renamed");
  assert.equal((await listAccounts(opt)).length, 4);
  assert.equal(
    (await change(await config(), { all: true, grace: true })).status,
    400,
  );
  const before = db.serviceHistory();
  assert.equal(
    (
      await change(await config(), {
        all: true,
        keepToken: true,
        previewNames: [],
      })
    ).status,
    409,
  );
  assert.deepEqual(db.serviceHistory(), before);
  const policy = await change(await config(), { all: true, keepToken: true });
  assert.equal((await policy.json()).token, undefined);
  assert.equal((await listAccounts(opt)).length, 5);
  // A folder rule must not revive when its deleted path is recreated.
  assert.ok((await api("folder", { from: null, to: "Disposable" })).ok);
  assert.ok(
    (await change(await config(), { folders: ["Disposable"], keepToken: true }))
      .ok,
  );
  assert.ok((await api("folder", { from: "Disposable", to: null })).ok);
  assert.ok((await api("folder", { from: null, to: "Disposable" })).ok);
  await move("manager", "Disposable");
  assert.deepEqual(await listAccounts(opt), []);
  assert.ok((await change(await config(), { all: true, keepToken: true })).ok);
  const replacement = await (
    await change(await config(), { all: true, grace: true })
  ).json();
  assert.equal((await listAccounts(opt)).length, 5);
  assert.equal(db.services()[0].client, undefined);
  assert.equal(db.services()[0].transition, undefined);
  assert.equal((await report(clientInfo)).length, 5);
  assert.equal(db.services()[0].client, undefined);
  assert.equal(db.services()[0].transition, undefined);
  time += 3600000;
  await assert.rejects(listAccounts(opt));
  writeFileSync(opt.tokenFile, bindService(replacement.token, vaultOrigin));
  assert.equal((await listAccounts(opt)).length, 5);
  session = await sign();
  assert.ok((await change(await config(), { keepToken: true })).ok);
  assert.deepEqual(await listAccounts(opt), []);
  assert.ok((await api("revokeRunner", { id: replacement.id })).ok);
  await assert.rejects(listAccounts(opt));

  const pairing = (body) =>
    http(origin + "/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const begin = async () => (await pairing({ action: "begin" })).json();
  const stale = await begin();
  const claim = ({ id, proof }) => pairing({ action: "claim", id, proof });
  assert.equal((await claim(stale)).status, 202);
  assert.equal((await claim({ ...stale, proof: "bad" })).status, 403);
  time += 300000;
  assert.equal((await claim(stale)).status, 403);
  session = await sign();
  const denied = await begin();
  assert.ok((await api("pairDeny", { id: denied.id })).ok);
  assert.equal((await claim(denied)).status, 403);
  let approval, claimBody;
  const installed = await pair(
    (link, code) => {
      approval = (async () => {
        const id = link.split("=")[1];
        assert.equal(
          (await api("pairApprove", { id, code: "WRONG", password })).status,
          422,
        );
        await web.goto("about:blank");
        await web.goto(origin + "/#pair=" + id);
        if (await web.locator("#auth").isVisible()) {
          await web.fill("#auth input", password);
          await web.click("#auth button");
        }
        await web.fill("#pair-form [name=label]", "Office");
        const field = web.locator("#pair-form [name=code]");
        await field.fill(code + "0");
        assert.equal(await field.evaluate((el) => el.checkValidity()), false);
        await field.selectText();
        await web
          .context()
          .grantPermissions(["clipboard-read", "clipboard-write"], { origin });
        await web.evaluate(
          (text) => navigator.clipboard.writeText(text),
          "  " +
            code.slice(0, 4).toLowerCase() +
            "\u00a0\t" +
            code.slice(4) +
            " \n",
        );
        await field.press("ControlOrMeta+v");
        assert.equal(await field.inputValue(), code.toUpperCase());
        await web.fill("#pair-form [name=password]", password);
        await web.click("#pair-approve");
        await web.locator("#pair").waitFor({ state: "hidden" });
      })();
    },
    async (target, init) => {
      assert.equal(target, vaultOrigin + "/pair");
      assert.equal(init.redirect, "error");
      claimBody = JSON.parse(init.body);
      return pairing(claimBody);
    },
    async () => await approval,
    vaultOrigin,
  );
  assert.equal((await pairing(claimBody)).status, 403);
  assert.deepEqual(
    await listAccounts({
      credential: () => bindService(installed, vaultOrigin),
    }),
    [],
  );
  assert.equal((await config()).label, "Office");
  const deviceId = (await config()).id;
  assert.deepEqual(
    await (
      await post(installed, { action: "identity", id: "unrelated" })
    ).json(),
    { id: deviceId.slice(0, 12), label: "Office" },
  );
  assert.ok((await api("revokeRunner", { id: (await config()).id })).ok);
  assert.equal((await post(installed, { action: "identity" })).status, 403);
  await assert.rejects(
    listAccounts({ credential: () => bindService(installed, vaultOrigin) }),
  );
});
