import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, lstatSync, realpathSync, rmdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { chromium } from "playwright";
import { bindService, serviceBinding, serverOrigin } from "../client-origin.js";
import { browserMcp } from "./browser-mcp.mjs";
import { pair, deviceRequest, checkDevice, clientReport } from "./device.mjs";
import { runWorker, serveWorker } from "./device-worker.mjs";

const script = fileURLToPath(import.meta.url);
const name = "relayvault-browser";
function keychain(account = "device-v1") {
  if (process.platform !== "darwin" || process.env.NAPI_RS_NATIVE_LIBRARY_PATH)
    throw Error();
  const { Entry } = createRequire(
    new URL("./mac/package.json", import.meta.url),
  )("@napi-rs/keyring");
  return new Entry("RelayVault", account);
}

export function probe(entry) {
  const sample = bindService(
    "rv2_" + "0".repeat(32) + "_" + "0".repeat(64),
    "https://vault.example.org",
  );
  if (entry.getPassword() !== null) throw Error();
  entry.setPassword(sample);
  try {
    if (entry.getPassword() !== sample) throw Error();
  } finally {
    if (!entry.deleteCredential()) throw Error();
  }
  if (entry.getPassword() !== null) throw Error();
}

export async function connect(entry, host, approve) {
  const origin = serverOrigin(host);
  const current = entry.getPassword();
  if (current !== null) {
    if (serviceBinding(current).origin !== origin)
      throw Error("Different issuer");
    return;
  }
  const binding = bindService(await approve(origin), origin);
  if (entry.getPassword() !== null) throw Error("Already paired");
  entry.setPassword(binding);
  if (entry.getPassword() !== binding)
    throw Error("Keychain verification failed");
}

function codex(...args) {
  return execFileSync("codex", ["mcp", ...args], {
    encoding: "utf8",
    timeout: 20000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}
export function registered(items, { removing = false } = {}) {
  const current = items.find((item) => item.name === name);
  if (!current) return false;
  const t = current.transport;
  if (
    (!removing && current.enabled === false) ||
    t?.type !== "stdio" ||
    realpathSync(t.command) !== realpathSync(process.execPath) ||
    JSON.stringify(t.args) !== JSON.stringify([script, "serve"])
  )
    throw Error("Conflicting MCP");
  return true;
}
function privateDir(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const st = lstatSync(path);
  if (
    !st.isDirectory() ||
    st.uid !== process.getuid() ||
    st.mode & 0o077 ||
    realpathSync(path) !== path
  )
    throw Error();
}
async function main([action, host, ...extra]) {
  process.umask(0o077);
  if (
    process.platform !== "darwin" ||
    !process.getuid() ||
    process.versions.node.split(".")[0] !== "24" ||
    extra.length ||
    (action !== "setup" && host !== undefined)
  )
    throw Error();
  if (action === "worker")
    return serveWorker((command) => {
      if (command.op === "probe") {
        probe(keychain("test-" + randomUUID()));
        return true;
      }
      return deviceRequest({ ...command, client: clientReport("macos") }, () =>
        keychain().getPassword(),
      );
    });
  if (action === "selftest") {
    if ((await runWorker({ op: "probe" })) !== true) throw Error();
    console.log("Temporary Keychain and IPC test passed");
    return;
  }
  const dir = join(homedir(), "Library", "Application Support", "RelayVault");
  const root = join(dir, "browsers");
  privateDir(dir);
  if (action === "serve") {
    privateDir(root);
    return browserMcp(root, { worker: runWorker }).connect(
      new StdioServerTransport(),
    );
  }
  if (action === "status") {
    const accounts = await checkDevice(script);
    console.log("승인 계정 " + accounts.length + "개");
    return;
  }
  if (!["setup", "disconnect"].includes(action)) throw Error();
  const lock = join(dir, "setup.lock");
  mkdirSync(lock, { mode: 0o700 });
  try {
    const installed = registered(JSON.parse(codex("list", "--json")), {
      removing: action === "disconnect",
    });
    if (action === "disconnect") {
      if (installed) codex("remove", name);
      const entry = keychain();
      if (entry.getPassword() !== null && !entry.deleteCredential())
        throw Error();
      console.log(
        "로컬 연결 해제 완료. 서버의 기기 권한과 사이트 세션도 별도로 종료하세요.",
      );
      return;
    }
    const origin = serverOrigin(host);
    privateDir(root);
    if ((await runWorker({ op: "probe" })) !== true) throw Error();
    const browser = await chromium.launch({
      channel: "chrome",
      chromiumSandbox: true,
    });
    await browser.close();
    await connect(keychain(), origin, (issuer) =>
      pair(
        (url, code) => {
          console.log(issuer + " · 5분 내에 기기 승인 · " + code);
          execFileSync("/usr/bin/open", [url], {
            stdio: "ignore",
            timeout: 10000,
          });
        },
        fetch,
        undefined,
        issuer,
      ),
    );
    const accounts = await checkDevice(script);
    if (!installed) codex("add", name, "--", process.execPath, script, "serve");
    if (!registered(JSON.parse(codex("list", "--json")))) throw Error();
    console.log(
      "등록 확인 · 승인 계정 " +
        accounts.length +
        "개. Codex를 다시 시작하세요.",
    );
  } finally {
    rmdirSync(lock);
  }
}
if (import.meta.main)
  main(process.argv.slice(2)).catch(() => {
    console.error(
      "Mac 연결 실패. 키체인 접근, 발급 서버, Chrome과 기존 MCP 등록을 확인하세요. 승인 후 중단됐다면 서버의 기기 권한도 확인하세요.",
    );
    process.exitCode = 1;
  });
