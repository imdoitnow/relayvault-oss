// Run in the extracted ZIP. Resolve all imports from that copy, never the checkout.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { existsSync } from "node:fs";
import { root, pack } from "./scripts/windows-update.mjs";
import "./scripts/windows.mjs";

pack(root);
for (const path of ["node.exe", "RelayVaultHost.exe", "scripts/pc-service.mjs",
  "scripts/pc-client.mjs", "vault.js", "admin.js", "web"]) {
  if (existsSync(path)) throw Error("Unexpected PC component: " + path);
}
const client = new Client({ name: "remote-zip-check", version: "1" });
try {
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ["--input-type=module", "-e", `
      import { browserMcp } from "./scripts/browser-mcp.mjs";
      import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
      await browserMcp(process.cwd(), { windows: true, worker: async ({ op }) => {
        if (op !== "list") throw Error();
        return [];
      }}).connect(new StdioServerTransport());
    `],
  }));
  const reply = await client.callTool({ name: "list_accounts", arguments: {} });
  const rows = reply.structuredContent?.accounts;
  if (reply.isError || !Array.isArray(rows) || rows.length) throw Error("MCP list");
} finally {
  await client.close();
}
const { plan } = await import("./scripts/remove-connect.mjs");
const { files } = await import("./scripts/windows-update.mjs");
plan(root, files)();
if (existsSync(root)) throw Error("Removal incomplete");
