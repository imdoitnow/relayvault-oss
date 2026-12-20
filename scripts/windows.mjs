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
} from "node:fs";
import { join, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { browserMcp } from "./browser-mcp.mjs";
import { chromium } from "playwright";
import { serverOrigin, bindService, serviceBinding } from "../client-origin.js";

const script = fileURLToPath(import.meta.url);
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
      env: { ...process.env, ...env },
    },
  );
  if (result.status !== 0) throw Error("Windows 작업에 실패했습니다.");
  return result.stdout.trim();
}
function protect(value) {
  serviceBinding(value);
  const blob = powershell(
    "$s=ConvertTo-SecureString -AsPlainText -Force -String ([Console]::In.ReadToEnd()); [Console]::Write((ConvertFrom-SecureString -SecureString $s))",
    value,
  );
  if (!/^[a-f0-9]{200,8192}$/i.test(blob)) throw Error();
  return blob;
}
function unprotect(path) {
  if (!lstatSync(path).isFile()) throw Error();
  const data = readFileSync(path, "ascii");
  if (!/^[a-f0-9]{200,8192}$/i.test(data)) throw Error();
  const value = powershell(
    '$s=ConvertTo-SecureString -String ([Console]::In.ReadToEnd()); [Console]::Write(([Net.NetworkCredential]::new("",$s)).Password)',
    data,
  );
  serviceBinding(value);
  return value;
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
 if($env:RV_ACTION -eq "check"){return}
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

async function workerCommand({ op, account, selected, request, client }) {
  if (op === "selftest") {
    const scratch = mkdtempSync(join(tmpdir(), "rv-probe-"));
    try {
      testProtection(scratch, "https://vault.example.org");
      return true;
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  return deviceRequest(
    { op, account, selected, request, client },
    () => {
      const dir = join(process.env.LOCALAPPDATA, "RelayVault");
      if (
        !lstatSync(dir).isDirectory() ||
        realpathSync(dir).toLowerCase() !== dir.toLowerCase()
      )
        throw Error();
      return unprotect(join(dir, "device.dpapi"));
    },
    privateChannel(),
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
  if (action === "disconnect") {
    codex("disconnect");
    if (existsSync(file)) unlinkSync(file);
    console.log(
      "로컬 연결을 제거했습니다. 관리 화면에서도 기기 서비스 계정을 폐기하세요.",
    );
    return;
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
    powershell(
      `$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
   $acl=Get-Acl -LiteralPath $env:RV_DIR
   $acl.SetAccessRuleProtection($true,$false)
   foreach($rule in @($acl.Access)){$acl.RemoveAccessRuleSpecific($rule)}
   $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
   Set-Acl -LiteralPath $env:RV_DIR -AclObject $acl`,
      "",
      { RV_DIR: dir },
    );
    mkdirSync(root, { recursive: true });
    if (!existsSync(file)) {
      testProtection(dir, origin);
      const value = await pair(
        (url, code) => {
          console.log("브라우저에서 5분 내에 승인하세요. 확인 코드 " + code);
          powershell("Start-Process -FilePath $env:RV_URL", "", {
            RV_URL: url,
          });
        },
        fetch,
        sleep,
        origin,
      );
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
  console.log("RelayVault 연결 확인 · 허용된 계정 " + accounts.length + "개");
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
