// Fixed bootstrap. Updates contain runtime source only, never installers or dependencies.
import { createHash, verify, createPublicKey } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  lstatSync,
  rmSync,
  mkdtempSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { spawn } from "node:child_process";
import { workerEnv } from "./device-worker.mjs";
import { clientVersion, clientBuild as baseline } from "./device.mjs";
import { publicKey } from "./windows-trust.mjs";

export const root = fileURLToPath(new URL("../", import.meta.url));
export const files = [
  "account.js",
  "client-origin.js",
  "agent-login.js",
  "continuation.js",
  "isolated.js",
  "mcp.js",
  "web-login.js",
  "extension/form.js",
  "scripts/browser-mcp.mjs",
  "scripts/device.mjs",
  "scripts/device-worker.mjs",
  "scripts/ego.mjs",
  "scripts/setup-ego.mjs",
  "scripts/windows.mjs",
];
const repo = "imdoitnow/relayvault-oss";
const interval = 6 * 3600000;
export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const lockHash = (dir) =>
  hash(
    readFileSync(join(dir, "package-lock.json"), "utf8").replaceAll(
      "\r\n",
      "\n",
    ),
  );
export const pack = (dir) =>
  JSON.stringify(files.map((f) => readFileSync(join(dir, f), "utf8")));
const tagPattern = /^v\d{1,6}\.\d{1,6}\.\d{1,6}(?:-(alpha|beta|rc)\.\d{1,6})?$/;
// The installer fixes the update channel. Experiments never enter this feed.
export function allowsUpdate(tag, installed = clientVersion) {
  const candidate = typeof tag === "string" && tagPattern.exec(tag);
  const base = typeof installed === "string" && tagPattern.exec(installed);
  if (!candidate || !base || candidate[1] === "alpha") return false;
  if (!candidate[1]) return true;
  if (candidate[1] === "rc") return !!base[1];
  return base[1] === "beta" || base[1] === "alpha";
}

const ensure = (value) => {
  if (!value) throw Error("Update rejected");
};

export function inspect(envelope, key, tag, now) {
  const { message, signature } = JSON.parse(envelope);
  const signer = createPublicKey(key);
  ensure(
    signer.asymmetricKeyType === "ed25519" &&
      typeof message === "string" &&
      typeof signature === "string" &&
      verify(
        null,
        Buffer.from(message),
        signer,
        Buffer.from(signature, "base64"),
      ),
  );
  const m = JSON.parse(message);
  ensure(
    m.product === repo + "/windows/1" &&
      typeof m.tag === "string" &&
      allowsUpdate(m.tag) &&
      m.tag === tag &&
      Number.isSafeInteger(m.build) &&
      m.build > 0 &&
      typeof m.security === "boolean" &&
      Number.isSafeInteger(m.expires) &&
      m.expires > now &&
      /^[a-f0-9]{64}$/.test(m.digest) &&
      /^[a-f0-9]{64}$/.test(m.lock),
  );
  return m;
}

async function download(url, limit) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(15000),
    credentials: "omit",
    headers: { "User-Agent": "RelayVault-Windows" },
  });
  ensure(
    response.ok &&
      new URL(response.url).protocol === "https:" &&
      Number(response.headers.get("content-length")) <= limit,
  );
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    ensure(size <= limit);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
function notify(security, automatic) {
  if (process.platform !== "win32" || !process.env.SystemRoot) return;
  const ps = join(
    process.env.SystemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const title = security ? "RelayVault security update" : "RelayVault update";
  const message = automatic
    ? "Checking a signed release for the next MCP start."
    : "Run Install-Windows.cmd update status for details.";
  const command = `Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  $icon=New-Object System.Windows.Forms.NotifyIcon
  try {
    $icon.Icon=[Drawing.SystemIcons]::Information
    $icon.Visible=$true
    $icon.ShowBalloonTip(5000,'${title}','${message}',[Windows.Forms.ToolTipIcon]::Info)
    Start-Sleep -Seconds 6
  } finally { $icon.Dispose() }`;
  const child = spawn(
    ps,
    ["-NoProfile", "-NonInteractive", "-Command", command],
    {
      env: workerEnv(process.env),
      windowsHide: true,
      stdio: "ignore",
      timeout: 10000,
    },
  );
  child.on("error", () => {});
}
function probe(entry) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, "selftest"], {
      cwd: root,
      env: workerEnv(process.env),
      stdio: "ignore",
      windowsHide: true,
      timeout: 45000,
    });
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(Error("Selftest failed")),
    );
  });
}

export function updater(
  dir = root,
  key = publicKey,
  read = download,
  test = probe,
  clock = Date.now,
  alert = notify,
) {
  const cache = join(dir, ".relayvault-updates");
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  ensure(
    lstatSync(cache).isDirectory() &&
      realpathSync(cache) === join(realpathSync(dir), ".relayvault-updates"),
  );
  const database = join(cache, "state.sqlite");
  function access(fn) {
    const db = new DatabaseSync(database, { timeout: 1000 });
    try {
      db.exec(
        "CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY, data TEXT)",
      );
      if (fn) db.exec("BEGIN IMMEDIATE");
      const s = JSON.parse(
        db.prepare("SELECT data FROM settings WHERE id=1").get()?.data ??
          '{"mode":"auto"}',
      );
      ensure(["auto", "manual", "notify"].includes(s.mode));
      // A full install may supersede a cached runtime, including a staged one.
      for (const field of ["active", "previous", "pending", "available"]) {
        if (
          s[field] &&
          (s[field].build <= baseline ||
            s[field].tag === clientVersion ||
            !allowsUpdate(s[field].tag))
        )
          delete s[field];
      }
      if (fn) {
        fn(s);
        db.prepare("INSERT OR REPLACE INTO settings VALUES(1,?)").run(
          JSON.stringify(s),
        );
        db.exec("COMMIT");
      }
      return s;
    } finally {
      db.close();
    }
  }
  const state = () => access();
  const edit = (fn) => access(fn);
  const base = "https://github.com/" + repo + "/releases/download/";
  const entryFor = (item, pending = false) => {
    const m = inspect(item.envelope, key, item.tag, pending ? clock() : 0);
    ensure(
      m.build === item.build &&
        item.build > baseline &&
        m.lock === lockHash(dir) &&
        /^build-[A-Za-z0-9]{6}$/.test(item.folder),
    );
    const folder = join(cache, item.folder);
    ensure(hash(pack(folder)) === m.digest);
    return join(folder, "scripts/windows.mjs");
  };
  function mode(value) {
    ensure(["auto", "notify", "manual"].includes(value));
    edit((s) => {
      s.mode = value;
      s.checked = 0;
      if (value !== "auto" && !s.pending?.explicit) delete s.pending;
    });
  }
  async function check(action = "background") {
    const now = clock();
    const auto = action === "background";
    ensure(auto || action === "check" || action === "apply");
    const previous = state();
    if (
      !key ||
      (auto &&
        (previous.mode === "manual" ||
          (previous.checked > now - interval && previous.checked <= now)))
    )
      return;
    let owner = false;
    edit((s) => {
      if (
        auto &&
        (s.mode === "manual" ||
          (s.checked > now - interval && s.checked <= now))
      )
        return;
      if (s.busy > now && s.busy <= now + 120000) return;
      owner = true;
      s.busy = now + 120000;
      s.checked = now;
    });
    if (!owner) return;
    let folder;
    try {
      const list = JSON.parse(
        await read(
          "https://api.github.com/repos/" + repo + "/releases?per_page=20",
          1024 * 1024,
        ),
      );
      const release = list.find(
        (r) =>
          !r.draft &&
          allowsUpdate(r.tag_name) &&
          r.assets?.some((a) => a.name === "windows-update-v2.json"),
      );
      if (!release) return;
      const tag = release.tag_name;
      const envelope = await read(base + tag + "/windows-update-v2.json", 8192);
      const m = inspect(envelope, key, tag, clock());
      if (
        m.build <=
          Math.max(
            baseline,
            previous.highest || 0,
            previous.pending?.build || 0,
          ) ||
        m.build < previous.seen ||
        m.tag === clientVersion ||
        m.tag === previous.active?.tag ||
        m.tag === previous.pending?.tag
      ) {
        edit((s) => {
          if (s.result !== "rollback") s.result = "checked";
        });
        return;
      }
      if (m.build === previous.seen)
        ensure(previous.signature === hash(envelope));
      const info = { tag, build: m.build, security: m.security };
      const compatible = m.lock === lockHash(dir);
      edit((s) => {
        s.result = "checked";
        s.seen = m.build;
        s.signature = hash(envelope);
        s.available = { ...info, compatible };
      });
      console.error(
        "[RelayVault] " +
          (m.security ? "보안 업데이트 " : "새 버전 ") +
          tag +
          (compatible ? "" : " · 설치 프로그램 갱신 필요"),
      );
      if (
        auto &&
        previous.seen !== m.build &&
        (m.security || previous.mode === "notify" || !compatible)
      )
        alert(m.security, compatible && previous.mode === "auto");
      if (
        !compatible ||
        (action !== "apply" && (!auto || state().mode !== "auto"))
      )
        return;
      const payload = await read(
        base + tag + "/windows-runtime-v2.json",
        2 * 1024 * 1024,
      );
      ensure(hash(payload) === m.digest);
      const sources = JSON.parse(payload);
      ensure(
        Array.isArray(sources) &&
          sources.length === files.length &&
          sources.every((x) => typeof x === "string"),
      );
      folder = mkdtempSync(join(cache, "build-"));
      for (const name of ["scripts", "extension"])
        mkdirSync(join(folder, name));
      files.forEach((f, i) =>
        writeFileSync(join(folder, f), sources[i], { flag: "wx" }),
      );
      const item = {
        ...info,
        folder: folder.slice(cache.length + 1),
        envelope,
        explicit: !auto,
      };
      await test(entryFor(item, true));
      edit((s) => {
        ensure(
          (!auto || s.mode === "auto") &&
            m.build > Math.max(baseline, s.highest || 0) &&
            m.build === s.seen &&
            m.expires > clock(),
        );
        s.pending = item;
        delete s.available;
      });
      folder = undefined;
      console.error("[RelayVault] 검증 완료 · 다음 MCP 시작 시 적용");
    } catch (error) {
      edit((s) => {
        s.result = "failed";
      });
      throw error;
    } finally {
      if (folder) rmSync(folder, { recursive: true, force: true });
      edit((s) => {
        delete s.busy;
      });
    }
  }
  async function launch(start) {
    let initial;
    try {
      initial = state();
    } catch {
      console.error("[RelayVault] 업데이트 상태 오류 · 설치 버전 사용");
      return start(null);
    }
    for (const item of [initial.pending, initial.active, initial.previous]) {
      if (!item) continue;
      try {
        await start(entryFor(item, item === initial.pending));
      } catch {
        console.error("[RelayVault] 업데이트 실행 실패 · 이전 버전으로 복구");
        continue;
      }
      if (item !== initial.active || initial.pending) promote(item);
      return;
    }
    if (initial.pending || initial.active) promote(null);
    await start(null);
    function promote(item) {
      try {
        edit((s) => {
          if (
            s.highest !== initial.highest ||
            s.pending?.folder !== initial.pending?.folder ||
            s.active?.folder !== initial.active?.folder
          )
            return;
          if (item === initial.pending) s.previous = s.active;
          else if (item !== initial.active) delete s.previous;
          s.highest = Math.max(s.highest || 0, s.pending?.build || 0);
          s.result = item && item === initial.pending ? "checked" : "rollback";
          s.active = item;
          delete s.pending;
        });
      } catch {
        console.error("[RelayVault] 버전 상태 저장 실패");
      }
    }
  }
  return {
    mode,
    check,
    launch,
    status: () => {
      const s = state();
      return {
        mode: s.mode,
        configured: !!key,
        active: s.active?.tag ?? clientVersion,
        result: s.result,
        pending: s.pending?.tag,
        available: s.available,
      };
    },
  };
}

export async function run(action, builtin) {
  if (action === "serve" && !publicKey) return builtin("serve");
  let u;
  try {
    u = updater();
  } catch (e) {
    if (action !== "serve") throw e;
    console.error("[RelayVault] 업데이트 폴더 오류 · 설치 버전 사용");
    return builtin("serve");
  }
  if (action === "serve") {
    await u.launch(async (entry) =>
      entry
        ? (await import(pathToFileURL(entry))).main("serve", u.status)
        : builtin("serve", u.status),
    );
    u.check().catch(() =>
      console.error("[RelayVault] 자동 업데이트 확인 실패 · 현재 버전 유지"),
    );
    return;
  }
  const value = process.argv[3] || "status";
  if (["check", "apply"].includes(value)) {
    if (!publicKey) {
      console.error(
        "[RelayVault] 배포 공개키가 없는 설치본입니다. 서명된 업데이트 확인이 비활성화되었습니다.",
      );
      process.exitCode = 1;
      return;
    }
    await u.check(value);
  } else if (value !== "status") u.mode(value);
  console.log(JSON.stringify(u.status()));
}
