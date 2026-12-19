// Single-host configuration. Only a local HTTPS reverse proxy should reach this port.
import {
  mkdirSync,
  lstatSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { homedir, tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { password } from "@inquirer/prompts";
import { serverOrigin } from "../client-origin.js";
import { openStores } from "../persistent.js";
import { initializePassword, passwordStore } from "../credentials.js";
import { adminServer } from "../admin.js";
import { remoteMcp } from "../remote.js";
import { listenQa } from "../broker.js";

function checkDir(dir) {
  const st = lstatSync(dir);
  if (
    !st.isDirectory() ||
    st.uid !== process.getuid() ||
    st.mode & 0o077 ||
    realpathSync(dir) !== dir
  )
    throw Error("Private directory required");
}

export function initialize(dir, host, secret) {
  const origin = serverOrigin(host);
  if (
    secret.trim().length < 16 ||
    secret.length > 1024 ||
    secret.trim() !== secret
  )
    throw Error("Invalid password");
  const source = fileURLToPath(new URL("../", import.meta.url));
  if ((resolve(dir) + sep).startsWith(source))
    throw Error("Choose a directory outside the source tree");
  const parent = dirname(dir);
  if (realpathSync(parent) !== parent || (lstatSync(parent).mode & 0o022))
    throw Error("Use a trusted parent directory");
  mkdirSync(dir, { mode: 0o700 });
  try {
    checkDir(dir);
    initializePassword(join(dir, "admin.scrypt"), secret);
    const stores = openStores(join(dir, "data"), join(dir, "keys"), true);
    for (const db of stores.values()) db.close();
    writeFileSync(join(dir, "origin"), origin, { flag: "wx", mode: 0o600 });
    return origin;
  } catch (error) {
    // Never remove an existing installation. This directory was just created.
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

export async function start(dir, port = 4317) {
  checkDir(dir);
  for (const name of ["data", "keys"]) checkDir(join(dir, name));
  for (const name of ["origin", "admin.scrypt"]) {
    const info = lstatSync(join(dir, name));
    if (!info.isFile() || info.uid !== process.getuid() || info.mode & 0o077)
      throw Error("Private server files required");
  }
  const url = new URL(serverOrigin(readFileSync(join(dir, "origin"), "utf8")));
  const credentials = passwordStore(join(dir, "admin.scrypt"));
  const runtime = mkdtempSync(join(tmpdir(), "rv-web-"));
  let stores, broker, web;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    web?.close();
    web?.closeAllConnections();
    broker?.close();
    if (stores) for (const db of stores.values()) db.close();
    rmSync(runtime, { recursive: true, force: true });
  }
  try {
    stores = openStores(join(dir, "data"), join(dir, "keys"));
    const socket = join(runtime, "metadata.sock");
    broker = await listenQa(socket, stores.get("qa"));
    web = adminServer(
      stores,
      credentials,
      Date.now,
      "RelayVault",
      url,
      remoteMcp(url.origin, socket),
      true,
    );
    web.listen(port, "127.0.0.1");
    await once(web, "listening");
    return { web, close, origin: url.origin };
  } catch (error) {
    close();
    throw error;
  }
}

async function main() {
  process.umask(0o077);
  if (
    process.platform !== "linux" ||
    !process.getuid() ||
    process.versions.node.split(".")[0] !== "24"
  )
    throw Error("Linux, non-root, Node 24 required");
  const dir = resolve(
    process.env.RELAY_SERVER_DIR || join(homedir(), ".relayvault-server"),
  );
  const [action, host, ...extra] = process.argv.slice(2);
  if (extra.length) throw Error();
  if (action === "init" && host) {
    const origin = serverOrigin(host);
    console.log("관리 서버 " + origin + " · " + dir);
    const secret = await password({ message: "관리 비밀번호 (16자 이상)" });
    if (secret !== (await password({ message: "비밀번호 확인" })))
      throw Error();
    initialize(dir, origin, secret);
    console.log("초기화 완료. node scripts/server.mjs start");
  } else if (action === "start" && !host) {
    const app = await start(dir);
    console.log(app.origin + " → http://127.0.0.1:4317");
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, app.close);
  } else throw Error();
}
if (import.meta.main)
  main().catch((error) => {
    console.error(
      error.code === "EEXIST"
        ? "기존 설치 경로는 덮어쓰지 않습니다."
        : "Linux 일반 사용자와 Node 24, HTTPS 주소, 저장 경로 권한, 비밀번호 및 포트 4317을 확인하세요.",
    );
    process.exitCode = 1;
  });
