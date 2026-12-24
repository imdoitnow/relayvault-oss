import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { setTimeout as sleep } from "node:timers/promises";
import { serverOrigin, serviceBinding } from "../client-origin.js";
import { isolatedLogin } from "../isolated.js";
import { listAccounts } from "../agent-login.js";
import { chromium } from "playwright";
const valid = /^rv2_[a-f0-9]{32}_[a-f0-9]{64}$/;
export async function pair(open, send = fetch, wait = sleep, host) {
  const vaultOrigin = serverOrigin(host);
  async function post(body) {
    return send(vaultOrigin + "/pair", {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
  }
  const start = await post({ action: "begin" });
  if (start.status !== 200) throw Error();
  const { id, code, proof } = await start.json();
  if (
    typeof id !== "string" ||
    typeof code !== "string" ||
    typeof proof !== "string" ||
    !/^[a-f0-9]{64}$/.test(id) ||
    !/^[A-F0-9]{8}$/.test(code) ||
    !/^[a-f0-9]{64}$/.test(proof)
  )
    throw Error();
  open(vaultOrigin + "/#pair=" + id, code);
  const deadline = Date.now() + 300000;
  while (Date.now() < deadline) {
    await wait(2000);
    const response = await post({ action: "claim", id, proof });
    if (response.status === 202) continue;
    if (response.status !== 200) throw Error();
    const { token } = await response.json();
    if (typeof token !== "string" || !valid.test(token)) throw Error();
    return token;
  }
  throw Error();
}
// Included in signed runtime updates, including on older bootstraps.
export const clientVersion = "v0.1.0-beta.3";
export const clientBuild = 8;

export function clientReport(platform, status) {
  const info = { platform, version: clientVersion };
  if (!status) return info;
  const available = status.available;
  return {
    ...info,
    mode: status.mode,
    ...(platform === "windows" &&
    status.active &&
    status.active !== clientVersion
      ? { active: status.active }
      : {}),
    ...(status.pending ? { pending: status.pending } : {}),
    ...(available
      ? {
          available: available.tag,
          compatible: available.compatible,
          security: available.security,
        }
      : {}),
    ...(status.result ? { result: status.result } : {}),
  };
}

export async function deviceRequest(
  { op, account, selected, request, client, auto = false },
  load,
  channel = "chrome",
) {
  if (op !== "list" && op !== "login") throw Error();
  if (
    op === "login" &&
    (typeof account !== "string" ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(account) ||
      !selected?.loginUrl ||
      selected.account !== account ||
      typeof auto !== "boolean" ||
      (auto && request !== undefined) ||
      (request !== undefined &&
        (typeof request !== "string" || !request || request.length > 8192)))
  )
    throw Error();
  const binding = load();
  serviceBinding(binding);
  const options = { credential: () => binding, privateChannel: channel };
  if (op === "list") return listAccounts({ ...options, client });
  return isolatedLogin(account, options, { chromium, selected, request, auto });
}

export async function checkDevice(script) {
  const client = new Client({ name: "relayvault-setup", version: "1" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [script, "serve"],
      }),
    );
    const tools = (await client.listTools()).tools;
    if (!tools.some((t) => t.name === "login")) throw Error();
    const list = await client.callTool({
      name: "list_accounts",
      arguments: {},
    });
    if (list.isError) throw Error();
    if (!Array.isArray(list.structuredContent?.accounts)) throw Error();
    return list.structuredContent.accounts;
  } finally {
    await client.close();
  }
}
