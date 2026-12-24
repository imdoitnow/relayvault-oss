import { runWorker, serveWorker } from "./device-worker.mjs";
import { deviceRequest, pair, checkDevice, clientReport } from "./device.mjs";
export { pair };
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { connectEgo } from "./setup-ego.mjs";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  lstatSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  realpathSync,
  renameSync,
} from "node:fs";
import { join, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { browserMcp } from "./browser-mcp.mjs";
import { chromium } from "playwright";
import { serverOrigin, bindService, serviceBinding } from "../client-origin.js";

import { serviceIdentity } from "../agent-login.js";

const script = fileURLToPath(import.meta.url);
// Windows PowerShell must discover its own modules even under PowerShell 7.
export function powershellEnv(parent, extra) {
  const env = { ...parent, ...extra };
  for (const key of Object.keys(env))
    if (key.toLowerCase() === "psmodulepath") delete env[key];
  return env;
}
function powershell(command, input = "", env = {}) {
  const exe = join(
    process.env.SystemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const result = spawnSync(
    exe,
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$ErrorActionPreference='Stop';" + command,
    ],
    {
      encoding: "utf8",
      windowsHide: true,
      input,
      timeout: 20000,
      env: powershellEnv(process.env, env),
    },
  );
  if (result.status !== 0) throw Error("Windows 작업에 실패했습니다.");
  return result.stdout.trim();
}
// Module discovery can stall in the isolated worker. Use the inbox module
// from the running Windows PowerShell installation for both ACLs and DPAPI.
function securityPowerShell(command, input, env) {
  return powershell(
    "Import-Module ($PSHOME + '/Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1');" +
      command,
    input,
    env,
  );
}
function protect(value) {
  serviceBinding(value);
  return encrypt(value);
}
function encrypt(value) {
  const blob = securityPowerShell(
    "$s=ConvertTo-SecureString -AsPlainText -Force -String ([Console]::In.ReadToEnd()); [Console]::Write((ConvertFrom-SecureString -SecureString $s))",
    value,
  );
  if (!/^[a-f0-9]{200,8192}$/i.test(blob)) throw Error();
  return blob;
}
function decrypt(path) {
  if (!lstatSync(path).isFile()) throw Error();
  const data = readFileSync(path, "ascii");
  if (!/^[a-f0-9]{200,8192}$/i.test(data)) throw Error();
  const value = securityPowerShell(
    '$s=ConvertTo-SecureString -String ([Console]::In.ReadToEnd()); [Console]::Write(([Net.NetworkCredential]::new("",$s)).Password)',
    data,
  );
  return value;
}
function unprotect(path) {
  const value = decrypt(path);
  serviceBinding(value);
  return value;
}

export function bindingState(value) {
  if (
    typeof value === "string" &&
    /^rv2_[a-f0-9]{32}_[a-f0-9]{64}$/.test(value)
  )
    return "legacy";
  serviceBinding(value);
  return "bound";
}

// Never attach a user-supplied origin to an old secret.
export async function reconnect(
  dir,
  host,
  {
    read = decrypt,
    seal = protect,
    authorize = approveDevice,
    verify = (binding) => deviceRequest({ op: "list" }, () => binding),
  } = {},
) {
  const origin = serverOrigin(host);
  const file = join(dir, "device.dpapi");
  const original = read(file);
  if (bindingState(original) !== "legacy") throw Error();
  const stage = mkdtempSync(join(dir, "pair-"));
  try {
    const pending = join(stage, "device.dpapi");
    const token = await authorize(origin);
    if (token === original) throw Error();
    const candidate = bindService(token, origin);
    writeFileSync(pending, seal(candidate), { flag: "wx" });
    if (read(pending) !== candidate) throw Error();
    const accounts = await verify(candidate);
    if (!Array.isArray(accounts) || read(file) !== original) throw Error();
    renameSync(pending, file);
    return accounts.length;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function approveDevice(origin) {
  return pair(
    (url, code) => {
      console.log("브라우저에서 5분 내에 승인하세요. 확인 코드 " + code);
      powershell("Start-Process -FilePath $env:RV_URL", "", { RV_URL: url });
    },
    fetch,
    sleep,
    origin,
  );
}
function codex(action) {
  return powershell(
    String.raw`
 [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
 $exe=Get-Command codex.exe,codex.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
 if($exe){$c=$exe.Source}else{$c=Join-Path $env:LOCALAPPDATA "RelayVault\tools\node_modules\.bin\codex.cmd"}
 if(!(Test-Path -LiteralPath $c)){throw "Codex CLI"}
 $items=(& $c mcp list --json | Out-String | ConvertFrom-Json)
 if($LASTEXITCODE -ne 0){throw "Codex list"}
 $m=$items | Where-Object {$_.name -eq "relayvault-browser"}
 if($m -and ($m.transport.type -ne "stdio" -or $m.transport.args[0] -ne $env:RV_SCRIPT -or $m.transport.args[1] -ne "serve")){throw "Conflict"}
 if($env:RV_ACTION -in @("remove-connect","identity")){
   if($m -and ($m.transport.command -ne $env:RV_NODE -or $m.transport.args.Count -ne 2)){throw "Conflict"}
   if(!$m -and (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'RelayVault\device.dpapi'))){throw "Unowned device"}
 }
 if($env:RV_ACTION -in @("check","identity")){return}
 if($env:RV_ACTION -eq "register"){
   & $c mcp add relayvault-browser -- $env:RV_NODE $env:RV_SCRIPT serve | Out-Null
 }elseif($m){
   & $c mcp remove relayvault-browser | Out-Null
 }
 if($LASTEXITCODE -ne 0){throw "Codex"}
 `,
    "",
    { RV_ACTION: action, RV_SCRIPT: script, RV_NODE: process.execPath },
  );
}
function privateChannel() {
  const roots = [
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.LOCALAPPDATA,
  ].filter(Boolean);
  if (
    roots.some((root) =>
      existsSync(join(root, "Google", "Chrome", "Application", "chrome.exe")),
    )
  )
    return "chrome";
  if (
    roots.some((root) =>
      existsSync(join(root, "Microsoft", "Edge", "Application", "msedge.exe")),
    )
  )
    return "msedge";
  return "chromium";
}
function egoExecutable() {
  return powershell(
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Console]::Write((Get-Command ego-browser.exe -CommandType Application | Select-Object -First 1).Source)",
  );
}
// Set only the access rules. Set-Acl may request audit privileges on reinstall.
function restrictDirectory(dir) {
  securityPowerShell(
    `$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
   $acl=Get-Acl -LiteralPath $env:RV_DIR
   $acl.SetAccessRuleProtection($true,$false)
   foreach($rule in @($acl.Access)){$acl.RemoveAccessRuleSpecific($rule)}
   $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
   ([IO.DirectoryInfo]::new($env:RV_DIR)).SetAccessControl($acl)`,
    "",
    { RV_DIR: dir },
  );
}

function testProtection(dir, origin) {
  const probe = bindService(
    "rv2_" + "0".repeat(32) + "_" + "0".repeat(64),
    origin,
  );
  const check = join(dir, "check-" + process.pid + ".dpapi");
  writeFileSync(check, protect(probe), { flag: "wx" });
  try {
    if (unprotect(check) !== probe) throw Error();
  } finally {
    unlinkSync(check);
  }
}

// Only the public prefix used in the admin UI leaves the worker.
export async function deviceDisplay(binding, cache, lookup = serviceIdentity) {
  const { secret, origin } = serviceBinding(binding);
  const id = secret.slice(4, 16);
  const valid = (row) =>
    row?.id === id &&
    typeof row.label === "string" &&
    row.label.trim() &&
    row.label.length <= 48 &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(row.label);
  try {
    const row = await lookup(binding);
    if (valid(row)) {
      const result = { id, label: row.label };
      try {
        cache.write({ ...result, origin });
      } catch {
        /* Display works without disk cache. */
      }
      return result;
    }
  } catch {
    /* Offline, revoked or older server. */
  }
  try {
    const row = cache.read();
    if (row?.origin === origin && valid(row))
      return { id, label: row.label, cached: true };
  } catch {
    /* No matching label. */
  }
  return { id };
}
export function identityText({ id, label, cached }) {
  return (
    (label ? label + (cached ? " (마지막 확인)" : "") : "이름 확인 불가") +
    " · " +
    id
  );
}
function displayCache(dir) {
  const path = join(dir, "device-label.dpapi");
  return {
    read: () =>
      JSON.parse(Buffer.from(decrypt(path), "base64").toString("utf8")),
    write(row) {
      const stage = mkdtempSync(join(dir, "display-"));
      try {
        const file = join(stage, "metadata");
        writeFileSync(
          file,
          encrypt(Buffer.from(JSON.stringify(row)).toString("base64")),
          { flag: "wx" },
        );
        renameSync(file, path);
      } finally {
        rmSync(stage, { recursive: true, force: true });
      }
    },
  };
}
export async function showDevice() {
  const row = await runWorker({ op: "identity" });
  console.log("서비스 계정 · " + identityText(row));
}
async function workerCommand({ op, account, selected, request, client, auto }) {
  if (op === "selftest") {
    const scratch = mkdtempSync(join(tmpdir(), "rv-probe-"));
    try {
      const host = "https://vault.example.org";
      restrictDirectory(scratch);
      restrictDirectory(scratch);
      testProtection(scratch, host);
      const file = join(scratch, "device.dpapi");
      const old = "rv2_" + "0".repeat(32) + "_" + "0".repeat(64);
      const fresh = "rv2_" + "1".repeat(32) + "_" + "1".repeat(64);
      writeFileSync(file, encrypt(old), { flag: "wx" });
      await reconnect(scratch, host, {
        authorize: async () => fresh,
        verify: async () => [],
      });
      if (unprotect(file) !== bindService(fresh, host)) throw Error();
      const sample = { id: "1".repeat(12), label: "테스트 PC" };
      const cache = displayCache(scratch);
      const binding = unprotect(file);
      await deviceDisplay(binding, cache, async () => sample);
      const last = await deviceDisplay(binding, cache, async () => null);
      if (!last.cached || last.label !== sample.label || last.id !== sample.id)
        throw Error();
      return true;
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  const dir = join(process.env.LOCALAPPDATA, "RelayVault");
  if (
    !lstatSync(dir).isDirectory() ||
    realpathSync(dir).toLowerCase() !== dir.toLowerCase()
  )
    throw Error();
  const file = join(dir, "device.dpapi");
  if (op === "identity")
    return deviceDisplay(unprotect(file), displayCache(dir));
  if (op === "binding") return bindingState(decrypt(file));
  return deviceRequest(
    { op, account, selected, request, client, auto },
    () => unprotect(file),
    privateChannel(),
  );
}

export function checkAccess(accounts, expected) {
  if (
    !expected.length ||
    new Set(expected).size !== expected.length ||
    expected.some((name) => !/^[a-zA-Z0-9_-]{1,64}$/.test(name))
  )
    throw Error();
  const actual = new Set(accounts.map((row) => row.account));
  const missing = expected.filter((name) => !actual.has(name)).length;
  const extra = accounts.length - (expected.length - missing);
  return { missing, extra, ok: missing === 0 && extra === 0 };
}

function accessMessage(count) {
  return (
    "허용된 계정 " +
    count +
    "개" +
    (count
      ? ""
      : " · 관리 화면의 서비스 계정에서 필요한 계정 권한을 지정하세요.")
  );
}

export async function main(action, updateStatus) {
  if (process.platform !== "win32" || !isAbsolute(process.env.LOCALAPPDATA))
    throw Error();
  if (action === "worker") return serveWorker(workerCommand);
  if (action === "selftest") {
    if ((await runWorker({ op: "selftest" })) !== true) throw Error();
    console.log("DPAPI and worker IPC passed");
    return;
  }
  const dir = join(process.env.LOCALAPPDATA, "RelayVault"),
    file = join(dir, "device.dpapi"),
    root = join(dir, "browsers");
  mkdirSync(dir, { recursive: true });
  if (
    !lstatSync(dir).isDirectory() ||
    realpathSync(dir).toLowerCase() !== dir.toLowerCase()
  )
    throw Error();
  if (action === "identity") {
    codex("identity");
    await showDevice().catch(() => console.log("기기 정보 확인 불가"));
    return;
  }
  if (action === "disconnect" || action === "remove-connect") {
    codex(action);
    if (existsSync(file)) unlinkSync(file);
    const cache = join(dir, "device-label.dpapi");
    if (existsSync(cache)) unlinkSync(cache);
    console.log(
      "로컬 연결을 제거했습니다. 관리 화면에서도 기기 서비스 계정을 폐기하세요.",
    );
    return;
  }
  if (action === "reconnect") {
    const origin = serverOrigin(process.env.RELAY_SETUP_ORIGIN);
    console.log("새 기기 승인 대상 " + origin);
    const count = await reconnect(dir, origin);
    await showDevice().catch(() => console.log("기기 정보 확인 불가"));
    console.log("재연결 완료 · " + accessMessage(count));
    console.log(
      "새 기기의 권한을 확인한 다음 이전 기기 권한을 폐기하고 Codex를 재시작하세요.",
    );
    return;
  }
  if (action === "setup" || action === "status") {
    if (existsSync(file) && (await runWorker({ op: "binding" })) === "legacy") {
      console.error(
        "발급 서버 주소가 없는 구형 기기입니다. Install-Windows.cmd reconnect 를 실행하세요.",
      );
      process.exitCode = 1;
      return;
    }
  }
  if (action === "setup") {
    const requested = process.env.RELAY_SETUP_ORIGIN;
    const origin = existsSync(file)
      ? serviceBinding(unprotect(file)).origin
      : serverOrigin(requested);
    if (requested && serverOrigin(requested) !== origin)
      throw Error("Different server");
    console.log("연결 대상 " + origin);
    console.log("Codex CLI와 Windows 암호화 저장소를 확인합니다.");
    codex("check");
    console.log("격리 로그인 브라우저 실행 확인 · " + privateChannel());
    const chrome = await chromium.launch({
      channel: privateChannel(),
      chromiumSandbox: true,
      timeout: 12000,
    });
    await chrome.close();
    console.log("Windows 사용자 전용 저장소를 준비합니다.");
    restrictDirectory(dir);
    mkdirSync(root, { recursive: true });
    if (!existsSync(file)) {
      testProtection(dir, origin);
      const value = await approveDevice(origin);
      writeFileSync(file, protect(bindService(value, origin)), { flag: "wx" });
    }
  }
  if (action === "setup")
    console.log("기기 연결과 허용된 계정 목록을 검사합니다.");
  if (action === "serve") {
    return browserMcp(root, {
      windows: true,
      egoExecutable,
      worker: (command) => {
        if (command.op !== "list") return runWorker(command);
        let status;
        try {
          status = updateStatus?.();
        } catch {
          /* status is optional */
        }
        return runWorker({
          ...command,
          client: clientReport("windows", status),
        });
      },
      egoConfig: join(dir, "ego.json"),
    }).connect(new StdioServerTransport());
  }
  if (!["status", "setup", "ego"].includes(action)) throw Error();
  const args = process.argv.slice(3);
  if (action === "status" && args.length) {
    if (args[0] !== "--expect" || args.length === 1) {
      console.error(
        "사용법 · node scripts/windows.mjs status --expect 별칭 [별칭 ...]",
      );
      process.exitCode = 1;
      return;
    }
    const result = checkAccess(await checkDevice(script), args.slice(1));
    console.log(
      "기기 권한 검사 · 누락 " +
        result.missing +
        "개 · 추가 " +
        result.extra +
        "개",
    );
    if (!result.ok) process.exitCode = 2;
    return;
  }
  const accounts = await checkDevice(script);
  if (action === "ego") {
    const exe = egoExecutable();
    const names = process.argv.slice(3);
    try {
      const result = connectEgo(dir, exe, names, accounts);
      console.log(
        result === "created"
          ? "Ego 전용 프로필 연결 완료"
          : "기존 Ego 연결 확인 완료",
      );
    } catch {
      console.error(
        "허용된 별칭, 별도 서비스 주소, RV-별칭 프로필 이름과 사용 여부를 확인하세요. 기존 설정은 변경하지 않았습니다.",
      );
      process.exitCode = 1;
    }
    return;
  }
  if (action === "setup") codex("register");
  await showDevice().catch(() => console.log("기기 정보 확인 불가"));
  console.log("RelayVault 연결 확인 · " + accessMessage(accounts.length));
}
async function boot(action) {
  if (process.platform === "win32" && ["serve", "update"].includes(action)) {
    const { run } = await import("./windows-update.mjs");
    return run(action, main);
  }
  return main(action);
}
if (import.meta.main)
  boot(process.argv[2]).catch(() => {
    console.error(
      "RelayVault 연결 실패. Windows 사용자, Codex CLI, 기기 승인 상태와 기존 MCP 이름을 확인하세요.",
    );
    process.exitCode = 1;
  });
