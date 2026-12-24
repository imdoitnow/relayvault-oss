import test from "node:test";
import assert from "node:assert/strict";
import { workerEnv, runWorker } from "./scripts/device-worker.mjs";
import { browserMcp } from "./scripts/browser-mcp.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { chromium } from "playwright";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("Windows worker drops parent secrets and rejects unknown commands", async () => {
  assert.deepEqual(
    workerEnv(
      {
        PATH: "untrusted",
        NODE_OPTIONS: "debug",
        SystemRoot: "win",
        LOCALAPPDATA: "local",
        HTTPS_PROXY: "proxy",
        RELAY_TOKEN_FILE: "secret",
        OTHER_TOKEN: "value",
      },
      "win32",
    ),
    { SystemRoot: "win", LOCALAPPDATA: "local" },
  );
  await assert.rejects(runWorker({ op: "unsupported" }));
});
test("Windows MCP lists only worker metadata without opening a token file", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "rv-worker-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const host = browserMcp(root, {
    windows: true,
    worker: async (command) => {
      assert.deepEqual(command, { op: "list" });
      return [{ account: "qa", loginUrl: "https://login.example.org/" }];
    },
    credential: () => assert.fail("host must not read a device token"),
  });
  const [server, transport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await host.connect(server);
  await client.connect(transport);
  t.after(() => client.close());
  const result = await client.callTool({
    name: "list_accounts",
    arguments: {},
  });
  assert.deepEqual(
    result.structuredContent.accounts.map((a) => a.account),
    ["qa"],
  );
});

test("device MCP respects forced CDP, rejects login screens and never changes flow on failure", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "rv-device-"));
  const row = {
    account: "qa",
    loginUrl: "https://id.example.org/",
    serviceUrl: "https://service.example.org/",
  };
  const jobs = [];
  const host = browserMcp(root, {
    worker: async (command) => {
      if (command.op === "list") return [row];
      jobs.push(command);
      return {
        origin: new URL(row.serviceUrl).origin,
        cookies: [{ name: "lang", value: "synthetic-cookie" }],
      };
    },
  });
  const [server, transport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "device", version: "1" });
  await host.connect(server);
  await client.connect(transport);
  t.after(async () => {
    await client.close();
    rmSync(root, { recursive: true, force: true });
  });
  for (const [browser, html, failure] of [
    ["cdp", "member", null],
    [undefined, '<input type="password">', "session"],
    ["auto", '<input autocomplete="one-time-code">', "additional-auth"],
  ]) {
    const before = jobs.length;
    const prep = await client.callTool({
      name: "prepare_login",
      arguments: { account: row.account, browser },
    });
    const config = JSON.parse(prep.content[0].text).browser;
    assert.equal(jobs.length, before);
    mkdirSync(config.userDataDir, { mode: 0o700 });
    const context = await chromium.launchPersistentContext(config.userDataDir, {
      channel: "chrome",
      chromiumSandbox: true,
      args: config.args,
    });
    try {
      await context.route("**/*", (route) =>
        route.fulfill({ contentType: "text/html", body: html }),
      );
      const submit = () =>
        client.callTool({ name: "login", arguments: { account: row.account } });
      const reply = await submit();
      assert.doesNotMatch(JSON.stringify(reply), /synthetic-cookie|member/);
      if (failure) {
        assert.ok(reply.isError);
        assert.match(reply.content[0].text, new RegExp(failure));
      } else {
        assert.equal(JSON.parse(reply.content[0].text).flow, "cookies");
      }
      assert.ok((await submit()).isError);
      assert.equal(jobs.length, before + 1);
      assert.deepEqual(jobs.at(-1), {
        op: "login",
        account: row.account,
        selected: row,
        request: undefined,
        auto: browser !== "cdp",
      });
    } finally {
      await context.close();
    }
  }
});
