import test from "node:test";
import assert from "node:assert/strict";
import { workerEnv, runWorker } from "./scripts/device-worker.mjs";
import { browserMcp } from "./scripts/browser-mcp.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, rmSync } from "node:fs";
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
