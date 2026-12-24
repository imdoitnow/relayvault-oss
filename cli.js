import { recordEvent } from "./audit.js";
import { listFromBroker } from "./broker.js";
import { input, password } from "@inquirer/prompts";
import { alias, serve } from "./mcp.js";
import { vaultPaths } from "./scope.js";
import { join } from "node:path";
import { init, open } from "./vault.js";
import { site } from "./account.js";

process.umask(0o077);
const [cmd, name, ...rest] = process.argv.slice(2);
const archiveCommand = ["backup", "verify", "restore"].includes(cmd);
async function run() {
  if (archiveCommand) {
    if (!name || rest.length !== (cmd === "restore" ? 1 : 0)) throw Error();
    const { backup, verify, restore } = await import("./backup.js");
    const passphrase = await password({
      message: "백업 암호 (16자 이상)",
      validate: (v) => v.trim().length >= 16,
    });
    if (
      cmd === "backup" &&
      (await password({ message: "백업 암호 확인" })) !== passphrase
    )
      throw Error();
    const info =
      cmd === "restore"
        ? restore(name, passphrase, rest[0])
        : cmd === "backup"
          ? backup(name, passphrase)
          : verify(name, passphrase);
    console.log(
      cmd +
        " 완료 · " +
        info.scope +
        " · " +
        info.count +
        "개 · " +
        info.created,
    );
    return;
  }
  if (cmd === "proxy") {
    if (!name || rest.length !== 1 || rest[0] !== "--web-qa") throw Error();
    return serve(() => listFromBroker(name));
  }
  if (cmd === "service-list" || cmd === "service-mcp") {
    if (name || rest.length) throw Error();
    const { listAccounts } = await import("./agent-login.js");
    if (cmd === "service-mcp") return serve(() => listAccounts());
    console.log(JSON.stringify(await listAccounts()));
    return;
  }
  if (cmd === "automation-install") {
    if (
      process.platform === "win32" ||
      name ||
      rest.length ||
      !process.stdin.isTTY
    )
      throw Error();
    const { writeFileSync } = await import("node:fs");
    const { isAbsolute } = await import("node:path");
    const path = process.env.RELAY_TOKEN_FILE;
    if (!path || !isAbsolute(path) || !path.endsWith(".rvtoken")) throw Error();
    const secret = (await password({ message: "자동화 토큰" })).trim();
    if (!/^rv(?:1_|2_[a-f0-9]{32}_)[a-f0-9]{64}$/.test(secret)) throw Error();
    const { bindService } = await import("./client-origin.js");
    const binding = secret.startsWith("rv2_")
      ? bindService(
          secret,
          (await input({ message: "토큰을 발급한 볼트 HTTPS 주소" })).trim(),
        )
      : secret;
    writeFileSync(path, binding, { flag: "wx", mode: 0o600 });
    return;
  }
  if (cmd === "automation-check") {
    if (!name || rest.length) throw Error();
    const { inspectAccount } = await import("./agent-login.js");
    console.log(JSON.stringify(await inspectAccount(name)));
    return;
  }
  const { root, key } = vaultPaths();
  if (cmd === "init") return init(key);
  if (!["list", "add", "remove"].includes(cmd)) throw Error();
  const db = open(join(root, "vault.sqlite"), key);
  try {
    if (cmd === "list") return console.log(db.list().join("\n"));
    alias.parse(name);
    if (cmd === "remove") return db.remove(name);
    const ask = (message) => input({ message, required: true });
    const login = new URL(await ask("로그인 URL")).href;
    const a = { autofill: true, login, target: login, content: "autofill" };
    site(a);
    a.user = (
      await input({ message: "아이디 (비밀번호만 사용하면 비우세요)" })
    ).trim();
    a.pass = await password({
      message: "비밀번호",
      validate: (v) => v.length > 0,
    });
    recordEvent(a, "cli", "created");
    db.save(name, a);
  } finally {
    db.close();
  }
}
run().catch((error) => {
  if (archiveCommand) {
    console.error(
      "백업 작업 실패. 암호, 영역, 파일 상태와 경로를 확인하세요. 백업 파일과 복구 폴더는 새 경로여야 합니다.",
    );
    process.exitCode = 1;
    return;
  }
  console.error("작업 실패. 키 파일, 계정 별칭, 로그인 설정을 확인하세요.");
  process.exitCode = 1;
});
