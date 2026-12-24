import test from "node:test";
import assert from "node:assert/strict";
import {
  realpathSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  chmodSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { randomBytes } from "node:crypto";

test("stdio login attaches only to approved isolated Chrome profiles and leaves both tabs under agent control", async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "rv-stdio-")));
  const tokenFile = join(dir, "test.rvtoken"),
    preload = join(dir, "fixture.mjs");
  writeFileSync(
    tokenFile,
    "rv2_" +
      randomBytes(16).toString("hex") +
      "_" +
      randomBytes(32).toString("hex") + "@https://vault.example.org",
    { mode: 0o600 },
  );
  // Only the child under test gets this fake service. No network credentials.
  writeFileSync(
    preload,
    `
const loginUrl="https://fixture.example/login";
const rows=["admin","member"].map(account=>({account,loginUrl}));
globalThis.fetch=async(url,init)=>{
 if(url!=="https://vault.example.org/service"||init.redirect!=="error")throw Error();
 const {action,account,loginUrl:target}=JSON.parse(init.body);
 if(action==="list")return Response.json(rows);
 const row=rows.find(r=>r.account===account);
 if(!row)throw Error();
 if(action==="inspect")return Response.json(row);
 if(action!=="login"||target!==loginUrl)throw Error();
 return Response.json({login:loginUrl,user:account,pass:"fixture-only"});
};`,
  );
  const contexts = [];
  const client = new Client({ name: "fixture", version: "1" });
  t.after(async () => {
    await client.close();
    for (const c of contexts) await c.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        "--import",
        preload,
        fileURLToPath(new URL("./scripts/browser-mcp.mjs", import.meta.url)),
      ],
      env: {
        HOME: process.env.HOME,
        RELAY_BROWSER_DIR: dir,
        RELAY_TOKEN_FILE: tokenFile,
      },
    }),
  );
  assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), [
    "list_accounts",
    "login",
    "prepare_login",
  ]);
  const submit = (account) =>
    client.callTool({ name: "login", arguments: { account } });
  for (const alias of ["../admin", "other", "admin"])
    assert.ok((await submit(alias)).isError);
  const pages = [];
  for (const alias of ["admin", "member"]) {
    const prep = await client.callTool({
      name: "prepare_login",
      arguments: { account: alias },
    });
    const { browser } = JSON.parse(prep.content[0].text);
    assert.equal(browser.mode, "auto");
    const path = browser.userDataDir;
    assert.ok(path.startsWith(dir + "/"));
    assert.ok(browser.chromiumSandbox);
    mkdirSync(path, { mode: 0o700 });
    const context = await chromium.launchPersistentContext(path, {
      channel: process.env.RELAY_BROWSER_CHANNEL,
      chromiumSandbox: true,
      args: browser.args,
    });
    contexts.push(context);
    const page = context.pages()[0];
    pages.push(page);
    const other = await context.newPage();
    assert.ok((await submit(alias)).isError);
    await other.close();
    chmodSync(path, 0o755);
    assert.ok((await submit(alias)).isError);
    chmodSync(path, 0o700);
    await page.route("**/*", (route) => {
      const req = route.request();
      if (req.url() === "https://fixture.example/login")
        return route.fulfill({
          contentType: "text/html",
          body: '<form method="post" action="/home"><input name=user><input name=pass type=password></form>',
        });
      const ok =
        req.url() === "https://fixture.example/home" &&
        req.postData() === "user=" + alias + "&pass=fixture-only";
      return route.fulfill({
        contentType: "text/html",
        body: ok ? alias : "denied",
      });
    });
    const result = await submit(alias);
    assert.deepEqual(JSON.parse(result.content[0].text), {
      account: alias,
      status: "submitted",
      verification: "required",
      flow: "form",
    });
    assert.doesNotMatch(JSON.stringify(result), /fixture-only|rv2_|devtools/i);
    await page.waitForURL("https://fixture.example/home", { timeout: 5000 });
  }
  for (const i of [0, 1, 0, 1])
    assert.equal(await pages[i].innerText("body"), ["admin", "member"][i]);
  await pages[0].goto("about:blank");
  assert.ok((await submit("admin")).isError);
});
