// The Ego CLI owns the work tab. Its script receives neither a vault token
// nor a password. Exchange navigation messages over a one-use local pipe.
import { randomUUID, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { readFileSync, lstatSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { once } from "node:events";

import { continueInBrowser } from "../continuation.js";

export function egoConfig(path, account) {
  if (
    !path ||
    !isAbsolute(path) ||
    !lstatSync(path).isFile() ||
    lstatSync(path).size > 16384
  )
    throw Error();
  const { executable, profiles } = JSON.parse(
    readFileSync(path, "utf8").replace(/^\uFEFF/, ""),
  );
  if (
    !isAbsolute(executable) ||
    !lstatSync(executable).isFile() ||
    (process.platform === "win32" &&
      !/\\ego-browser\.exe$/i.test(executable)) ||
    !profiles ||
    Array.isArray(profiles) ||
    !Object.hasOwn(profiles, account)
  )
    throw Error();
  const ids = Object.values(profiles);
  if (
    ids.some(
      (x) =>
        typeof x !== "string" ||
        !x.trim() ||
        x !== x.trim() ||
        x.length > 128 ||
        /^default$/i.test(x),
    ) ||
    new Set(ids.map((x) => x.toLowerCase())).size !== ids.length
  )
    throw Error();
  return { executable, profileId: profiles[account] };
}

// Serialized as a standalone script for ego-browser nodejs. Use only its
// documented TaskSpace and Page APIs. Never print page URLs or SDK exceptions.
export async function egoRound(api, pipe, ticket) {
  const { createConnection } = await import("node:net");
  const { createInterface } = await import("node:readline");
  const socket = createConnection(pipe);
  socket.on("error", () => {});
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  const send = (value) => socket.write(JSON.stringify(value) + "\n");
  let task,
    keep = false;
  try {
    send(ticket);
    const {
      profileId: requested,
      name,
      sequential,
    } = JSON.parse((await lines.next()).value);
    const entries = await api.profiles();
    const p = entries.filter((p) =>
      sequential ? p.isDefault === true : p.id === requested,
    );
    if (p.length !== 1 || p[0].isDefault !== sequential || !p[0].id)
      throw Error();
    const profileId = p[0].id;
    const relevant = (s) =>
      s.profileId === profileId &&
      (!sequential || s.name?.startsWith("RelayVault-Sequential-"));
    if ((await api.listTaskSpaces()).some(relevant)) throw Error();
    task = await api.createTaskSpace(name, { profileId });
    const page = task.page("p1");
    async function check() {
      const spaces = (await api.listTaskSpaces()).filter(relevant);
      if (
        spaces.length !== 1 ||
        spaces[0].id !== task.spaceId ||
        spaces[0].name !== name ||
        spaces[0].ownership !== "agent" ||
        (await task.pages()).length !== 1
      )
        throw Error();
    }
    await check();
    send("ready");
    for (;;) {
      const { op, url } = JSON.parse((await lines.next()).value);
      await check();
      if (op === "finish") {
        keep = true;
        send("done");
        break;
      }
      if (op === "signed-out" && sequential) {
        // No input values or page content leave the work tab.
        const visible = await page.evaluate(
          () =>
            [...document.querySelectorAll('input[type="password"]')].filter(
              (el) =>
                !el.disabled &&
                !el.readOnly &&
                el.checkVisibility({
                  visibilityProperty: true,
                  opacityProperty: true,
                }) &&
                el.getClientRects().length,
            ).length === 1,
        );
        send(visible === true ? "visible" : "absent");
        continue;
      }
      if (op === "goto")
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
      else if (op !== "url") throw Error();
      send(await page.url());
    }
  } catch {
    if (!socket.destroyed) send(null);
  } finally {
    if (!keep && task && task.ownership === "agent")
      await task.finish({ keep: [] }).catch(() => {});
    socket.end();
  }
}

export function launchEgo(executable, script) {
  const child = spawn(executable, ["nodejs"], {
    windowsHide: true,
    shell: false,
    stdio: ["pipe", "ignore", "ignore"],
  });
  child.stdin.on("error", () => {});
  child.stdin.end(script);
  return child;
}
export async function runEgo(
  { executable, profileId, sequential = false },
  name,
  selected,
  authenticate,
  root,
  launch = launchEgo,
) {
  const ticket = randomBytes(32).toString("hex");
  const pipe =
    process.platform === "win32"
      ? "\\\\.\\pipe\\relayvault-" + randomUUID()
      : join(root, randomUUID() + ".sock");
  const server = createServer();
  let child, socket, timer;
  const fail = () => Object.assign(Error("Ego unavailable"), { stage: "ego" });
  try {
    server.listen(pipe);
    await once(server, "listening");
    const connected = once(server, "connection");
    child = launch(
      executable,
      "(async()=>{await (" +
        egoRound.toString() +
        ")({profiles,listTaskSpaces,createTaskSpace}," +
        JSON.stringify(pipe) +
        "," +
        JSON.stringify(ticket) +
        ");})();\n",
    );
    const ended = new Promise((_, reject) => {
      child.once("error", () => reject(fail()));
      child.once("exit", () => reject(fail()));
    });
    const watchdog = new Promise((_, reject) => {
      timer = setTimeout(() => reject(fail()), 80000);
    });
    const run = async () => {
      [socket] = await connected;
      server.close();
      socket.on("error", () => {});
      const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
      const read = async () => {
        const { value } = await lines.next();
        if (!value || value.length > 16000) throw fail();
        const data = JSON.parse(value);
        if (typeof data !== "string") throw fail();
        return data;
      };
      if ((await read()) !== ticket) throw fail();
      const send = async (data) => {
        socket.write(JSON.stringify(data) + "\n");
        return read();
      };
      if ((await send({ profileId, name, sequential })) !== "ready")
        throw fail();
      await continueInBrowser(
        {
          goto: (url) => send({ op: "goto", url }),
          url: () => send({ op: "url" }),
        },
        selected,
        sequential
          ? async (request) => {
              const check = async () => {
                if (
                  (await send({ op: "url" })) !== request ||
                  (await send({ op: "signed-out" })) !== "visible" ||
                  (await send({ op: "url" })) !== request
                )
                  throw Object.assign(Error(), { stage: "signed-out-check" });
              };
              // Wait for SPA hydration before requiring a stable login screen.
              const end = Date.now() + 5000;
              while (
                (await send({ op: "signed-out" })) === "absent" &&
                Date.now() < end
              )
                await new Promise((resolve) => setTimeout(resolve, 200));
              await check();
              const result = await authenticate(request);
              await check();
              return result;
            }
          : authenticate,
      );
      if ((await send({ op: "finish" })) !== "done") throw fail();
    };

    await Promise.race([run(), ended, watchdog]);
  } catch (e) {
    throw e?.stage ? e : fail();
  } finally {
    clearTimeout(timer);
    socket?.destroy();
    server.close();
  }
}
