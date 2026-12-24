import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { openStores } from "./persistent.js";
import { adminServer } from "./admin.js";
import { listenQa, listFromBroker } from "./broker.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const vault = "https://vault.example",
  login = "https://fixture.example/login";
const record = {
  name: "fixture",
  autofill: true,
  login,
  user: "test-user",
  pass: "fake-only",
  mcpApproved: true,
  mcpAccess: "fill",
};
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "rv-fill-"));
  const stores = openStores(join(dir, "db"), join(dir, "keys"), true);
  let time = Date.now();
  const server = adminServer(
    stores,
    "fixture-admin",
    () => time,
    "QA",
    new URL(vault),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const socket = join(dir, "read");
  const broker = await listenQa(
    socket,
    stores.get("qa"),
    undefined,
    () => time,
  );
  t.after(() => {
    broker.close();
    server.close();
    for (const db of stores.values()) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const root = "http://127.0.0.1:" + server.address().port;
  const send = async (path, method, headers, data) => {
    const { request } = await import("node:http");
    return new Promise((resolve, reject) => {
      const req = request(
        root + path,
        {
          method,
          headers: {
            ...headers,
            host: new URL(vault).host,
            "x-forwarded-proto": "https",
          },
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (v) => (body += v));
          res.on("end", () =>
            resolve({
              status: res.statusCode,
              contentType: res.headers["content-type"],
              body,
            }),
          );
        },
      );
      req.on("error", reject);
      req.end(data);
    });
  };
  let token;
  const call = async (action, fields = {}, origin = vault, path = "/api") => {
    const r = await send(
      path,
      "POST",
      {
        origin,
        "content-type": "application/json",
        authorization: "Bearer " + token,
      },
      JSON.stringify({ action, scope: "qa", ...fields }),
    );
    return { status: r.status, data: JSON.parse(r.body) };
  };
  token = (await call("login", { password: "fixture-admin" })).data.token;
  return { stores, send, dir, call, socket, advance: (ms) => (time += ms) };
}
test("login-only MCP has no read or control, grants are exact, single-use, short-lived and revocable", async (t) => {
  const { call, advance, socket } = await fixture(t);
  for (const extra of [
    { login: login + "?token=bad" },
    { browserControl: true },
    { mcpAccess: "login" },
    { scope: "work" },
    { login: "http://fixture.example/login" },
  ])
    assert.equal((await call("create", { ...record, ...extra })).status, 400);
  assert.equal((await call("create", record)).status, 200);
  const row = async () => (await call("list")).data[0];
  assert.equal((await row()).mcpApproved, true);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["cli.js", "proxy", socket, "--web-qa"],
    }),
  );
  t.after(() => client.close());
  const result = await client.callTool({
    name: "prepare_login",
    arguments: { account: "fixture" },
  });
  assert.deepEqual(JSON.parse(result.content[0].text), {
    account: "fixture",
    loginUrl: login,
    runnerRequired: true,
  });
  assert.doesNotMatch(
    JSON.stringify(await listFromBroker(socket)),
    /test-user|fake-only/,
  );
  assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), [
    "list_accounts",
    "prepare_login",
  ]);
  const proof = randomBytes(32).toString("hex");
  const code = createHash("sha256")
    .update(proof + "\n" + login)
    .digest("hex")
    .slice(0, 16);
  const grant = async (action = "allowFill") =>
    assert.equal(
      (
        await call(action, {
          name: record.name,
          revision: (await row()).revision,
          code,
        })
      ).status,
      200,
    );
  const redeem = (
    url = login,
    origin = "chrome-extension://" + "a".repeat(32),
  ) => call("redeem", { proof, login: url }, origin, "/autofill");
  assert.equal((await redeem()).status, 403);
  await grant();
  assert.equal((await redeem(login, vault)).status, 403);
  assert.equal((await redeem(login + "/wrong")).status, 403);
  const both = await Promise.all([redeem(), redeem()]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 403]);
  assert.equal(both.find((r) => r.status === 200).data.pass, record.pass);
  await grant();
  advance(60000);
  assert.equal((await redeem()).status, 403);
  await grant();
  await grant("cancelFill");
  assert.equal((await redeem()).status, 403);
  await grant();
  const before = await row();
  assert.equal(
    (await call("update", { ...record, pass: "", revision: before.revision }))
      .status,
    200,
  );
  assert.equal((await redeem()).status, 403);
  await grant();
  await call("logout");
  assert.equal((await redeem()).status, 403);
});

test(
  "Chrome MV3 and mobile owner approval submit to a local fixture, no account session saved",
  { skip: process.env.RELAY_BROWSER_CHANNEL !== "chrome", timeout: 45000 },
  async (t) => {
    const { dir, send, call } = await fixture(t);
    const path = join(dir, "extension");
    const { buildExtension } = await import("./scripts/build-extension.mjs");
    buildExtension(vault, path);
    const file = join(path, "manifest.json"),
      manifest = JSON.parse(readFileSync(file));
    assert.deepEqual(manifest.permissions, ["activeTab", "scripting"]);
    manifest.host_permissions = [vault + "/*", "https://fixture.example/*"];
    writeFileSync(file, JSON.stringify(manifest));
    const ctx = await chromium.launchPersistentContext("", {
      channel: "chrome",
      chromiumSandbox: true,
      args: ["--enable-unsafe-extension-debugging"],
      ignoreDefaultArgs: ["--disable-extensions"],
      viewport: { width: 375, height: 812 },
    });
    t.after(() => ctx.close());
    ctx.setDefaultTimeout(12000);
    let submitted,
      external = false;
    await ctx.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.protocol === "chrome-extension:") return route.continue();
      if (url.origin === vault) {
        const h = req.headers();
        const r = await send(
          url.pathname,
          req.method(),
          {
            origin: h.origin || "",
            authorization: h.authorization || "",
            "content-type": h["content-type"] || "",
          },
          req.postData(),
        );
        return route.fulfill(r);
      }
      if (url.origin === "https://fixture.example") {
        if (url.pathname === "/submit") submitted = req.postData();
        return route.fulfill({
          contentType: "text/html",
          body:
            '<form method=post action="' +
            (external ? "https://other.example" : "") +
            '/submit"><input name=user><input type=password name=pass></form>',
        });
      }
      return route.abort();
    });
    const cdp = await ctx.browser().newBrowserCDPSession();
    const { id } = await cdp.send("Extensions.loadUnpacked", { path });
    if (!ctx.serviceWorkers().length) await ctx.waitForEvent("serviceworker");
    const admin = ctx.pages()[0];
    await admin.goto(vault);
    await admin.fill("#auth input", "fixture-admin");
    await admin.click("#auth button");
    await admin.click("#add");
    for (const key of ["login", "user", "pass", "name"])
      await admin.fill('#editor [name="' + key + '"]', record[key]);
    await admin.check("#approve");
    await admin.click("#save");
    const approve = admin.getByRole("button", {
      name: "로그인 승인",
      exact: true,
    });
    await approve.waitFor();
    const target = await ctx.newPage();
    await target.goto(login);
    const action = async () => {
      await target.bringToFront();
      const { targetInfos } = await cdp.send("Target.getTargets", {
        filter: [{ type: "tab" }],
      });
      const tab = targetInfos.find((t) => t.type === "tab" && t.url === login);
      const [popup] = await Promise.all([
        ctx.waitForEvent("page"),
        cdp.send("Extensions.triggerAction", { id, targetId: tab.targetId }),
      ]);
      return popup;
    };
    {
      const registration = await action();
      const opened = ctx.waitForEvent("page");
      await registration.click("#register");
      const page = await opened;
      if (!registration.isClosed()) await registration.waitForEvent("close");
      await page.fill("#auth input", "fixture-admin");
      await page.click("#auth button");
      await page.locator("#editor").waitFor();
      assert.equal(await page.inputValue("[name=login]"), login);
      assert.equal(await page.inputValue("[name=pass]"), "");
      assert.equal(await page.inputValue("#editor [name=user]"), "");
      assert.equal(await page.isChecked("#approve"), false);
      await page.click("#cancel");
      await page.click("#logout");
      await page.close();
    }
    const panel = await action();
    await panel.locator("#submit:enabled").waitFor();
    const code = await panel.locator("#code").innerText();
    await approve.click();
    await admin.fill("#fill-code", code);
    await admin.click("#fill-form .primary");
    await admin
      .locator("#notice")
      .filter({ hasText: /60초 안에 확장/ })
      .waitFor();
    await panel.click("#submit");
    await target.waitForURL("https://fixture.example/submit");
    assert.equal(submitted, "user=test-user&pass=fake-only");
    assert.equal((await call("list")).data[0].hasSession, false);
    external = true;
    await target.goto(login);
    const denied = await action();
    await denied.getByText(/지원하는 양식을 찾지/).waitFor();
    assert.equal(await denied.locator("#submit").isDisabled(), true);
    await admin.click("#logout");
    await admin.locator("#auth").waitFor();
  },
);

test("folder tree spans stores without moving credentials or sharing folder names with agents", async (t) => {
  const { call, socket, dir } = await fixture(t);
  const folder = (from, to) => call("folder", { from, to });
  for (const path of ["회사", "회사/개발", "회사/개발/서울"])
    assert.equal((await folder(null, path)).status, 200);
  for (const path of ["회사", "../a", "x/y", "회사//a", "회사/..", "회사/\n"])
    assert.notEqual((await folder(null, path)).status, 200);
  assert.equal(
    (await call("create", { ...record, folder: "회사/개발/서울" })).status,
    200,
  );
  assert.equal(
    (
      await call("create", {
        ...record,
        scope: "work",
        mcpApproved: false,
        mcpAccess: undefined,
        folder: "회사/개발",
      })
    ).status,
    200,
  );
  assert.equal((await folder("회사", "회사/개발/하위")).status, 409);
  assert.equal((await folder("회사/개발/서울", null)).status, 409);
  assert.equal((await folder("회사", "프로젝트")).status, 200);
  const rows = async () => (await call("library")).data.accounts;
  const [qa, work] = await rows();
  assert.equal(qa.folder, "프로젝트/개발/서울");
  assert.equal(work.folder, "프로젝트/개발");
  assert.equal(work.mcpApproved, false);
  assert.equal(
    (await call("move", { name: qa.name, revision: qa.revision, folder: "" }))
      .status,
    200,
  );
  assert.equal(
    (
      await call("move", {
        name: qa.name,
        revision: qa.revision,
        folder: "프로젝트",
      })
    ).status,
    409,
  );
  assert.equal((await folder("프로젝트/개발/서울", null)).status, 200);
  assert.equal((await rows())[1].folder, work.folder);
  const list = await listFromBroker(socket);
  assert.equal(list.length, 1);
  assert.doesNotMatch(
    JSON.stringify(list),
    /프로젝트|서울|test-user|fake-only/,
  );
  assert.doesNotMatch(
    readFileSync(join(dir, "db/scopes/personal/vault.sqlite")).toString(),
    /프로젝트/,
  );
});

test("folder rename rolls back every store before commit, survives reopening and retries", async (t) => {
  const { call, stores, dir } = await fixture(t);
  assert.equal(
    (await call("folder", { from: null, to: "Before" })).status,
    200,
  );
  for (const scope of stores.keys()) {
    assert.equal(
      (
        await call("create", {
          ...record,
          scope,
          folder: "Before",
          mcpApproved: false,
          mcpAccess: undefined,
        })
      ).status,
      200,
    );
  }
  const qa = stores.get("qa");
  const original = qa.transaction;
  qa.transaction = (fn) =>
    original(() => {
      assert.equal(fn(), 200);
      throw Error("simulated failure before commit");
    });
  const rename = () => call("folder", { from: "Before", to: "After" });
  assert.equal((await rename()).status, 503);
  qa.transaction = original;
  function check(folder) {
    const opened = openStores(join(dir, "db"), join(dir, "keys"));
    try {
      assert.deepEqual(opened.get("personal").folders(), [folder]);
      for (const db of opened.values())
        assert.equal(db.get("fixture").account.folder, folder);
    } finally {
      for (const db of opened.values()) db.close();
    }
  }
  check("Before");
  assert.equal((await rename()).status, 200);
  check("After");
});

test("multi-store folder writes refuse WAL without changing the journal mode", async (t) => {
  const { call, dir } = await fixture(t);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(
    join(dir, "db", "scopes", "work", "vault.sqlite"),
  );
  try {
    assert.equal(
      db.prepare("PRAGMA journal_mode=WAL").get().journal_mode,
      "wal",
    );
    assert.equal(
      (await call("folder", { from: null, to: "Blocked" })).status,
      503,
    );
    assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
    assert.deepEqual((await call("library")).data.folders, []);
  } finally {
    db.close();
  }
});

test("password-only accounts require explicit empty ID and fresh password on mode change", async (t) => {
  const { call } = await fixture(t);
  assert.equal(
    (await call("create", { ...record, user: undefined })).status,
    400,
  );
  assert.equal((await call("create", { ...record, user: "" })).status, 200);
  const [row] = (await call("list")).data;
  assert.equal(row.user, "");
  assert.equal(
    (await call("update", { ...record, revision: row.revision, pass: "" }))
      .status,
    422,
  );
  assert.equal(
    (await call("update", { ...record, revision: row.revision })).status,
    200,
  );
});
