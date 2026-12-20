// Only the standalone Connect ZIP owns this manifest. Never recursively remove
// a user-selected directory or a shared profile.
import { createHash } from "node:crypto";
import {
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";

const hash = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");
const manifest = "connect-files.json";
function requireSafe(value) {
  if (!value) throw Error("Unexpected installation contents");
}
function checkPath(path) {
  const actual = realpathSync.native(path);
  requireSafe(
    process.platform === "win32"
      ? actual.toLowerCase() === path.toLowerCase()
      : actual === path,
  );
}
export function plan(root, runtime) {
  root = resolve(root);
  checkPath(root);
  requireSafe(basename(root) === "RelayVault-Connect");
  const index = join(root, manifest);
  requireSafe(lstatSync(index).isFile());
  const entries = new Map(
    Object.entries(JSON.parse(readFileSync(index, "utf8"))),
  );
  for (const required of [
    "Connect-RelayVault.cmd",
    "Remove-RelayVault.cmd",
    "scripts/windows.mjs",
    "scripts/remove-connect.mjs",
  ])
    requireSafe(entries.has(required));
  const files = [],
    dirs = [];
  function scan(folder) {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      const key = relative(root, path).split(sep).join("/");
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        checkPath(path);
        requireSafe(
          [...entries.keys()].some((f) => f.startsWith(key + "/")) ||
            /^\.relayvault-updates(?:\/build-[a-zA-Z0-9]{6}(?:\/(scripts|extension))?)?$/.test(
              key,
            ),
        );
        scan(path);
        dirs.push(path);
        continue;
      }
      requireSafe(stat.isFile() && stat.nlink === 1);
      if (key === manifest) continue;
      const build = /^\.relayvault-updates\/build-[a-zA-Z0-9]{6}\/(.+)$/.exec(
        key,
      );
      if (build) requireSafe(runtime.includes(build[1]));
      else if (
        !/^\.relayvault-updates\/state\.sqlite(?:-journal|-wal|-shm)?$/.test(
          key,
        )
      )
        requireSafe(entries.has(key) && hash(path) === entries.get(key));
      files.push(path);
    }
  }
  scan(root);
  return () => {
    for (const file of files) unlinkSync(file);
    for (const dir of dirs) rmdirSync(dir);
    unlinkSync(index);
    rmdirSync(root);
  };
}
export function clearEmptyFolders(data) {
  if (!lstatSync(data, { throwIfNoEntry: false })) return;
  checkPath(data);
  for (const path of [join(data, "browsers"), data]) {
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) continue;
    checkPath(path);
    if (readdirSync(path).length === 0) rmdirSync(path);
  }
}
async function remove() {
  requireSafe(process.platform === "win32");
  const root = resolve(fileURLToPath(new URL("../", import.meta.url)));
  const data = join(process.env.LOCALAPPDATA, "RelayVault");
  const { files } = await import("./windows-update.mjs");
  const { main } = await import("./windows.mjs");
  plan(root, files);
  if (lstatSync(join(data, "device.dpapi"), { throwIfNoEntry: false }))
    await main("identity");
  console.log(
    "원격 관리 화면에서 이 시험 기기만 폐기하고 Codex와 작업 브라우저를 닫으세요.",
  );
  console.log("삭제 대상", root, "및 이 연결의 MCP 등록과 기기 토큰");
  console.log("서버 계정, PC 볼트, 개인 프로필과 별도 Ego 설정은 유지합니다.");
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  let answer;
  try {
    answer = await prompt.question("완전 제거하려면 DELETE 입력 (Enter 취소) ");
  } finally {
    prompt.close();
  }
  if (answer !== "DELETE") {
    console.log("취소했습니다.");
    return;
  }
  const erase = plan(root, files);
  await main("remove-connect");
  clearEmptyFolders(data);
  erase();
  console.log("원격 연결 도구를 제거했습니다.");
}
if (import.meta.main)
  remove()
    .catch(() => {
      console.error(
        "제거가 완료되지 않았습니다. 등록 경로, 추가·변경된 파일, 실행 중인 앱을 확인하세요.",
      );
      process.exitCode = 1;
    })
    .finally(async () => {
      if (!process.stdin.isTTY || process.env.RV_NONINTERACTIVE) return;
      const terminal = createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      try {
        await terminal.question("Enter를 누르면 닫힙니다.");
      } finally {
        terminal.close();
      }
    });
