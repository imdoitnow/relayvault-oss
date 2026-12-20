import { join } from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { password, input, select, confirm, checkbox } from "@inquirer/prompts";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { browserMcp } from "./browser-mcp.mjs";
import { directory } from "./pc.mjs";
import { serviceIdentity, pcWorker } from "./pc-pipe.mjs";
import { spawnSync } from "node:child_process";
const script = fileURLToPath(import.meta.url);
function codex(args) {
  // No arbitrary shell text from MCP inputs. PowerShell handles npm's codex.cmd shim.
  const command = String.raw`
    $ErrorActionPreference='Stop'
    [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
    $bin=Get-Command codex.exe,codex.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if(!$bin){exit 1}
    $argv=ConvertFrom-Json -InputObject $env:RV_CODEX_ARGS
    $exe=$bin.Source
    & $exe @argv
    exit $LASTEXITCODE
  `;
  const result = spawnSync(
    join(
      process.env.SystemRoot,
      "System32/WindowsPowerShell/v1.0/powershell.exe",
    ),
    ["-NoProfile", "-NonInteractive", "-Command", command],
    {
      env: { ...process.env, RV_CODEX_ARGS: JSON.stringify(args) },
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
    },
  );
  if (result.status !== 0) throw Error();
  return result.stdout;
}
export function registration(rows, node, entry, remove) {
  const name = "relayvault-pc";
  const row = rows.find((item) => item.name === name);
  if (!row)
    return remove ? [] : ["mcp", "add", name, "--", node, entry, "serve"];
  const { type, command, args } = row.transport;
  if (
    type !== "stdio" ||
    command !== node ||
    args?.length !== 2 ||
    args[0] !== entry ||
    args[1] !== "serve"
  )
    throw Error();
  return remove ? ["mcp", "remove", name] : [];
}
async function main(action) {
  const { owner, agent } = JSON.parse(
    readFileSync(new URL("../identity.json", import.meta.url), "utf8"),
  );
  if (serviceIdentity(owner) !== agent) throw Error();
  const worker = pcWorker(owner, agent);
  if (action === "serve")
    return browserMcp(directory("RelayVault-PC-Profiles", owner), {
      windows: true,
      worker,
    }).connect(new StdioServerTransport());
  if (action === "register" || action === "unregister") {
    const args = registration(
      JSON.parse(codex(["mcp", "list", "--json"])),
      process.execPath,
      script,
      action === "unregister",
    );
    if (args.length) codex(args);
    console.log("Codex MCP 설정 완료");
    return;
  }
  if (action !== "manage") throw Error();
  const secret = await password({ message: "관리 비밀번호" });
  const signal = AbortSignal.timeout(300000);
  const ask = (fn, message, options = {}) =>
    fn({ message, ...options }, { signal });
  const manage = (change) => {
    signal.throwIfAborted();
    return worker({ op: "manage", password: secret, change });
  };
  let view = await manage({ action: "review" });
  while (!signal.aborted) {
    const { device, accounts } = view;
    console.log(
      "테스트 전용 ·",
      device
        ? "기기 만료 " + new Date(device.until).toLocaleString()
        : "기기 미승인",
    );
    for (const a of accounts)
      console.log(a.allowed ? "[허용]" : "[차단]", a.name, a.login);
    const action = await ask(select, "작업", {
      choices: [
        "계정 추가",
        ...(accounts.length ? ["계정 삭제"] : []),
        ...(device
          ? [
              "기기 폐기",
              ...(device.until > Date.now() && accounts.length
                ? ["권한 변경"]
                : []),
            ]
          : ["이 PC 승인"]),
        "종료",
      ],
    });
    if (action === "종료") return;
    if (action === "계정 추가") {
      view = await manage({
        action: "add",
        name: await ask(input, "별칭"),
        login: await ask(input, "HTTPS 로그인 폼 주소"),
        user: await ask(password, "테스트 사용자명"),
        pass: await ask(password, "테스트 비밀번호"),
      });
    } else if (action === "계정 삭제") {
      const name = await ask(select, "삭제할 계정", {
        choices: accounts.map((a) => a.name),
      });
      if (await ask(confirm, name + " 삭제", { default: false }))
        view = await manage({ action: "remove", name });
    } else if (action === "권한 변경") {
      const names = await ask(checkbox, "허용할 계정", {
        choices: accounts.map((a) => ({
          name: a.name + " · " + a.login,
          value: a.name,
          checked: a.allowed,
        })),
      });
      view = await manage({ action: "grant", names, id: device.id });
    } else if (
      await ask(
        confirm,
        device
          ? "기기 폐기"
          : "현재 Windows 사용자에게 24시간 기기 승인 (초기 권한 0개)",
        { default: false },
      )
    ) {
      view = await manage({ action: device ? "revoke" : "approve" });
    }
  }
}
if (import.meta.main)
  main(process.argv[2]).catch(() => {
    console.error(
      "서비스 연결, 관리 암호, 입력값 또는 Codex 등록 상태를 확인하세요.",
    );
    process.exitCode = 1;
  });
