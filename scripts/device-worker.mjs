// One IPC request per process. Do not inherit CLI debugging flags, stdio,
// NODE_OPTIONS, proxy variables, API keys or the agent's working directory.
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
const entry = fileURLToPath(
  new URL(
    process.platform === "darwin" ? "./mac.mjs" : "./windows.mjs",
    import.meta.url,
  ),
);
export function workerEnv(env, platform = process.platform) {
  if (platform === "darwin")
    return {
      HOME: env.HOME,
      TMPDIR: env.TMPDIR,
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    };
  const allowed =
    /^(SystemRoot|windir|SystemDrive|TEMP|TMP|LOCALAPPDATA|APPDATA|USERPROFILE|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|ProgramData|ComSpec|PATHEXT|USERNAME|USERDOMAIN|HOMEDRIVE|HOMEPATH|OS|PROCESSOR_ARCHITECTURE)$/i;
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => allowed.test(key)),
  );
}

export function runWorker(command) {
  return new Promise((resolve, reject) => {
    const child = fork(entry, ["worker"], {
      execArgv: [],
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      env: workerEnv(process.env),
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      windowsHide: true,
    });
    const timeout = setTimeout(
      () => child.kill(),
      command.op === "login" ? 65000 : 30000,
    );
    let result;
    child.once("message", (reply) => {
      result = reply;
    });
    child.once("error", () => {
      clearTimeout(timeout);
      reject(Error("Worker unavailable"));
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      if (code === 0 && result?.ok === true) resolve(result.value);
      else
        reject(
          Object.assign(Error("Worker refused request"), {
            stage: result?.stage,
          }),
        );
    });
    child.send(command, (err) => {
      if (err) child.kill();
    });
  });
}

export function serveWorker(handle) {
  if (!process.send) throw Error();
  process.once("message", async (command) => {
    try {
      const value = await handle(command);
      process.send({ ok: true, value });
    } catch (e) {
      process.send({
        ok: false,
        stage: typeof e?.stage === "string" ? e.stage : undefined,
      });
    } finally {
      process.disconnect();
    }
  });
}
