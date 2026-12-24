import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { openAdmin } from "./scripts/pc-web.mjs";
import { localService } from "./scripts/pc-service.mjs";
import { init, open } from "./vault.js";
import { browserMcp } from "./scripts/browser-mcp.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

test("local admin login, grants and isolated two-origin MCP handoff", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pc-web-")),
    key = join(root, "key");
  init(key);
  const db = open(":memory:", key);
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const channel = process.env.RELAY_BROWSER_CHANNEL || "chrome";
  const browser = await chromium.launch({ channel, chromiumSandbox: true });
  t.after(() => browser.close());
  const loginUrl = "https://identity.example.org/",
    serviceUrl = "https://service.example.org/";
  const selected = { account: "fixture", loginUrl, serviceUrl };
  let grants = 0,
    now = Date.now();
  const start = (c) =>
    loginUrl +
    "authorize?" +
    new URLSearchParams({
      client_id: "client",
      redirect_uri: serviceUrl + "finish",
      state: "flowtest" + c,
      response_type: "code",
      scope: "read",
      code_challenge_method: "S256",
      code_challenge: c.repeat(43),
    });
  const work = start("b"),
    local = start("a");
  const worker = localService(
    db,
    { verify: (s) => s === "manage-only" },
    "S-1-5-80-1-2-3-4-5",
    "S-1-5-21-1-2-3-1001",
    {
      chromium,
      channel,
      resolve: async () => "192.0.2.1",
      send: async (req) => {
        const html = (s) => ({
          status: 200,
          headers: { "content-type": "text/html" },
          body: Buffer.from(s),
        });
        if (req.url() === loginUrl)
          return html(
            "<script>location.replace(" + JSON.stringify(local) + ")</script>",
          );
        if ([work, local].includes(req.url()))
          return html(
            `<form><input type=text><input type=password><button>Log in</button></form><script>document.querySelector("form").onsubmit=async e=>{e.preventDefault();await fetch('/submit',{method:'POST'});location.replace("${serviceUrl}finish?code=synthetic-auth&state=flowtestb")}</script>`,
          );
        if (req.url() === loginUrl + "submit") {
          grants++;
          return html("ok");
        }
        throw Error();
      },
    },
    () => now,
  );
  const ui = await openAdmin(browser, worker, () => now);
  ui.setDefaultTimeout(12000);
  ui.on("dialog", (dialog) => dialog.accept());
  const click = (name) => ui.getByRole("button", { name, exact: true }).click();
  const auth = async () => {
    await ui.locator("#auth input").fill("manage-only");
    await click("로그인");
    await ui.locator("#dashboard").waitFor();
  };
  await auth();
  await click("이 PC 승인");
  await ui.getByText("승인됨", { exact: true }).waitFor();
  await click("＋ 계정 등록");
  for (const [name, value] of Object.entries({
    name: "fixture",
    login: loginUrl,
    serviceUrl,
    user: "fixture",
    pass: "test-only",
  }))
    await ui.locator("#editor input[name=" + name + "]").fill(value);
  await click("등록");
  await click("로그인 허용");
  await ui.getByText("권한 회수", { exact: true }).waitFor();
  await ui.reload();
  await ui.getByText("권한 회수", { exact: true }).waitFor();
  assert.deepEqual(await worker({ op: "list" }), [selected]);
  assert.equal(
    await ui.evaluate(() => localStorage.length + sessionStorage.length),
    0,
  );
  assert.doesNotMatch(await ui.content(), /manage-only|test-only/);
  await assert.rejects(
    worker({
      op: "login",
      account: "fixture",
      selected: { ...selected, serviceUrl: "https://other.example/" },
      request: work,
    }),
  );
  for (const bad of [
    work.replace("service.example.org", "another.example.org"),
    work.replace("identity.example.org", "other.example.org"),
    "x".repeat(8193),
  ])
    await assert.rejects(
      worker({ op: "login", account: "fixture", selected, request: bad }),
    );
  assert.equal(grants, 0);
  const client = new Client({ name: "work", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await browserMcp(root, { windows: true, worker }).connect(a);
  await client.connect(b);
  t.after(() => client.close());
  const r = await client.callTool({
    name: "prepare_login",
    arguments: { account: "fixture" },
  });
  const config = JSON.parse(r.content[0].text).browser;
  assert.equal(config.mode, "auto");
  mkdirSync(config.userDataDir, { mode: 0o700 });
  const ctx = await chromium.launchPersistentContext(config.userDataDir, {
    channel,
    chromiumSandbox: true,
    args: config.args,
  });
  try {
    const page = ctx.pages()[0];
    await page.route("**/*", (route) => {
      const href = route.request().url();
      const html = (body) => route.fulfill({ contentType: "text/html", body });
      if (href === loginUrl)
        return html(
          "<script>location.replace(" + JSON.stringify(work) + ")</script>",
        );
      if (href === work) return html("login");
      if (href === serviceUrl + "finish?code=synthetic-auth&state=flowtestb")
        return html(
          "<script>history.replaceState(null,'','/workspace');sessionStorage.setItem('role','member')</script>",
        );
      return route.abort();
    });
    const submit = () =>
      client.callTool({ name: "login", arguments: { account: "fixture" } });
    const reply = await submit();
    assert.deepEqual(JSON.parse(reply.content[0].text), {
      account: "fixture",
      status: "submitted",
      verification: "required",
      flow: "oauth",
    });
    assert.equal(
      await page.evaluate(() => sessionStorage.getItem("role")),
      "member",
    );
    assert.ok((await submit()).isError);
    assert.equal(grants, 1);
    await click("권한 회수");
    await ui.getByText("로그인 허용", { exact: true }).waitFor();
    assert.deepEqual(await worker({ op: "list" }), []);
    await click("기기 폐기");
    await ui.getByText("이 PC 승인", { exact: true }).waitFor();
    await assert.rejects(worker({ op: "list" }));
    await click("삭제");
    await ui.getByText(/등록된 계정이 없습니다/).waitFor();
    await click("로그아웃");
    await ui.locator("#auth").waitFor();
    await ui.reload();
    await ui.locator("#auth").waitFor();
    await auth();
    now += 301000;
    await click("새로고침");
    await ui.locator("#auth").waitFor();
  } finally {
    await ctx.close();
  }
});
