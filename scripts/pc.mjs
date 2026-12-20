import {
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  readdirSync,
  unlinkSync,
  rmdirSync,
} from "node:fs";
import { join, isAbsolute } from "node:path";
import { password, input, select, checkbox, confirm } from "@inquirer/prompts";
import { chromium } from "playwright";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { init, open } from "../vault.js";
import { initializePassword, passwordStore } from "../credentials.js";
import { browserMcp } from "./browser-mcp.mjs";
import { windowsCheck, pcWorker, servePC, peers } from "./pc-pipe.mjs";
import {
  addTestAccount,
  approveDevice,
  setGrants,
  revokeDevice,
  pcBroker,
} from "./pc-broker.mjs";

export function directory(name, serviceOwner) {
  if (!["RelayVault-PC-Owner", "RelayVault-PC-Profiles"].includes(name))
    throw Error();
  const base = process.env.LOCALAPPDATA;
  if (!isAbsolute(base)) throw Error();
  const dir = join(base, name);
  if (!existsSync(dir)) mkdirSync(dir);
  if (
    !lstatSync(dir).isDirectory() ||
    realpathSync(dir).toLowerCase() !== dir.toLowerCase()
  )
    throw Error();
  windowsCheck(
    String.raw`
    $dir=[IO.DirectoryInfo]::new($env:RV_DIR)
    $acl=$dir.GetAccessControl()
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) {throw 'Folder owner'}
    $acl.SetAccessRuleProtection($true,$false)
    foreach($r in $acl.Access){$acl.RemoveAccessRuleSpecific($r)}
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    $dir.SetAccessControl($acl)
    foreach($f in $dir.GetFiles()){
      $a=$f.GetAccessControl()
      if($a.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value){throw 'Owner'}
      foreach($r in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
        if($r.IdentityReference.Value -ne $sid.Value){throw 'File ACL'}
      }
    }
  `,
    { RV_DIR: dir, ...(serviceOwner ? { RV_OWNER: serviceOwner } : {}) },
  );
  return dir;
}
export function privateChannel() {
  for (const [channel, exe] of [
    ["chrome", "Google/Chrome/Application/chrome.exe"],
    ["msedge", "Microsoft/Edge/Application/msedge.exe"],
  ])
    if (
      [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].some(
        (root) => root && existsSync(join(root, exe)),
      )
    )
      return channel;
  throw Error("System Chrome or Edge required");
}
async function ownerMenu(owner) {
  const dir = directory("RelayVault-PC-Owner");
  const key = join(dir, "key"),
    file = join(dir, "vault.sqlite"),
    auth = join(dir, "admin.scrypt");
  const files = [key, file, auth];
  console.log("테스트 계정 전용 · 운영자 SID", owner);
  const fresh = readdirSync(dir).length === 0;
  if (fresh) {
    const first = await password({ message: "새 관리 비밀번호 (16~1024자)" });
    if (
      first.length > 1024 ||
      first !== (await password({ message: "비밀번호 확인" }))
    )
      throw Error();
    initializePassword(auth, first);
    init(key);
    open(file, key).close();
  }
  if (!files.every((f) => lstatSync(f).isFile())) throw Error();
  const credentials = passwordStore(auth);
  if (
    !fresh &&
    !credentials.verify(await password({ message: "관리 비밀번호" }))
  )
    throw Error();
  const db = open(file, key);
  let remove = false;
  try {
    const signal = AbortSignal.timeout(5 * 60 * 1000);
    const ask = async (prompt, options) => {
      signal.throwIfAborted();
      const answer = await prompt(options, { signal });
      signal.throwIfAborted();
      return answer;
    };
    for (;;) {
      const [device] = db.services();
      if (device)
        console.log(
          "승인 사용자",
          device.agent,
          "만료",
          new Date(device.until).toLocaleString(),
        );
      const choices = [
        "계정 추가",
        ...(db.list().length ? ["계정 삭제"] : []),
        ...(device
          ? [
              ...(db.list().length && device.until > Date.now()
                ? ["허용 계정 변경", "로그인 대기"]
                : []),
              "기기 폐기",
            ]
          : ["기기 승인"]),
        "로컬 볼트 삭제",
        "종료",
      ];
      const action = await ask(select, {
        message: "관리 작업",
        choices,
      });
      if (action === "종료") break;
      if (action === "계정 추가") {
        const name = await ask(input, { message: "별칭 (영문·숫자·_·-)" });
        const login = await ask(input, {
          message: "직접 확인한 표준 HTTPS 로그인 폼 주소",
        });
        const user = await ask(password, { message: "테스트 사용자명" });
        const pass = await ask(password, { message: "테스트 계정 비밀번호" });
        addTestAccount(db, name, login, user, pass);
      } else if (action === "계정 삭제") {
        const name = await ask(select, {
          message: "삭제할 계정",
          choices: db.list(),
        });
        if (await ask(confirm, { message: name + " 삭제", default: false }))
          db.remove(name);
      } else if (action === "기기 승인") {
        const agent = await ask(input, {
          message: "이 PC의 Codex 표준 사용자 SID",
        });
        peers(owner, agent);
        if (
          await ask(confirm, {
            message: agent + " 사용자에게 24시간 연결 허용 · 초기 계정 0개",
            default: false,
          })
        )
          approveDevice(db, owner, agent);
      } else if (action === "허용 계정 변경") {
        const list = pcBroker(db, owner, device.agent, {});
        const active = await list({ op: "list" });
        const names = await ask(checkbox, {
          message: "체크한 계정만 허용 · 모두 해제 가능",
          choices: db.list().map((name) => ({
            name: name + " · " + db.get(name).account.login,
            value: name,
            checked: active.some((a) => a.account === name),
          })),
        });
        setGrants(db, names, Date.now(), device.id);
      } else if (action === "기기 폐기") {
        revokeDevice(db, device.id);
      } else if (action === "로그인 대기") {
        const controller = new AbortController();
        const broker = pcBroker(db, owner, device.agent, {
          signal: controller.signal,
          chromium,
          channel: privateChannel(),
        });
        const stop = () => controller.abort();
        process.once("SIGINT", stop);
        const expiry = setTimeout(stop, device.until - Date.now());
        try {
          await servePC(owner, device.agent, broker, controller.signal, () =>
            console.log(
              "연결 준비됨 · 사용자 전환 후 Codex에서 사용 · Ctrl+C로 중지",
            ),
          );
        } finally {
          clearTimeout(expiry);
          process.removeListener("SIGINT", stop);
        }
      } else if (action === "로컬 볼트 삭제") {
        if (device) {
          console.log("먼저 기기를 폐기하세요.");
          continue;
        }
        remove = await ask(confirm, {
          message: "복구할 수 없습니다. 로컬 계정과 키를 모두 삭제할까요?",
          default: false,
        });
      }
      if (remove || action === "로그인 대기") break;
    }
  } finally {
    db.close();
  }
  if (remove) {
    for (const f of files) unlinkSync(f);
    rmdirSync(dir);
  }
}
async function main([action, owner]) {
  const me = windowsCheck();
  if (action === "owner") return ownerMenu(me);
  if (action === "id") return console.log("Windows 사용자 SID", me);
  peers(owner, me);
  const worker = pcWorker(owner, me);
  if (action === "serve") {
    return browserMcp(directory("RelayVault-PC-Profiles"), {
      windows: true,
      worker,
    }).connect(new StdioServerTransport());
  }
  if (action === "check") {
    console.log("허용된 테스트 계정", (await worker({ op: "list" })).length);
    return;
  }
  throw Error();
}
if (import.meta.main)
  main(process.argv.slice(2)).catch(() => {
    console.error(
      "로컬 연결 실패 · 두 표준 사용자, 승인·만료, 저장 경로, 실행 중인 운영자 창을 확인하세요.",
    );
    process.exitCode = 1;
  });
