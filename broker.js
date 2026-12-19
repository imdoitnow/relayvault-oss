// Metadata is public to the MCP caller. Only a separately authorized local runner can redeem a grant.
import { createServer, request } from "node:http";
import { statSync, chmodSync } from "node:fs";
import { dirname, join, isAbsolute } from "node:path";
import { once } from "node:events";
import { createHash, timingSafeEqual } from "node:crypto";
import { approved, site } from "./account.js";
import { recordEvent } from "./audit.js";
import { vaultPaths } from "./scope.js";
import { open } from "./vault.js";

function info(name, a) {
  site(a);
  return {
    account: name,
    loginUrl: a.login,
  };
}
export async function listenQa(
  socketPath,
  db,
  ownerPath,
  now = Date.now,
  runnerPath,
) {
  async function listen(path, owner, runner = false) {
    const parent = statSync(dirname(path));
    if (
      !isAbsolute(path) ||
      Buffer.byteLength(path) > 100 ||
      parent.uid !== process.getuid() ||
      parent.mode & (owner ? 0o077 : runner ? 0o027 : 0o026)
    )
      throw Error("Private socket path required");
    const server = createServer(
      { maxHeaderSize: 2048, requestTimeout: 5000 },
      (req, res) => {
        res.setHeader("Connection", "close");
        try {
          if (
            req.method !== "POST" ||
            req.headers["content-length"] !== "0" ||
            req.headers["transfer-encoding"]
          )
            throw Error();
          const time = now();
          if (!runner && req.url === "/accounts")
            return res.end(
              JSON.stringify(
                db.list().flatMap((name) => {
                  const { account: a } = db.get(name);
                  return approved(a, time) ? [info(name, a)] : [];
                }),
              ),
            );
          // Never allow the owner socket used by the web/OAuth proxy to redeem runner tokens.
          const name = /^\/automation\/([a-zA-Z0-9_-]{1,64})$/.exec(
            req.url,
          )?.[1];
          const secret = /^Bearer (rv1_[a-f0-9]{64})$/.exec(
            req.headers.authorization ?? "",
          )?.[1];
          if (!runner || !name || !secret) throw Error();
          const { account: a, version } = db.get(name);
          const hash = createHash("sha256").update(secret).digest();
          const grant = a.runners?.find(
            (g) =>
              !g.service &&
              !g.remote &&
              g.until > time &&
              timingSafeEqual(hash, Buffer.from(g.hash, "hex")),
          );
          if (!grant || !approved(a, time) || grant.login !== a.login)
            throw Error();
          site(a);
          const operation = req.headers["x-relay-action"];
          if (operation === "inspect")
            return res.end(JSON.stringify(info(name, a)));
          if (req.headers["x-relay-action"] !== "login" || grant.next > time)
            throw Error();
          grant.next = time + 5000;
          recordEvent(a, "cli", "runnerUsed");
          db.save(name, a, version);
          res.setHeader("Cache-Control", "no-store");
          res.end(
            JSON.stringify({ login: a.login, user: a.user, pass: a.pass }),
          );
        } catch {
          res.writeHead(403).end();
        }
      },
    );
    server.maxConnections = 16;
    server.listen(path);
    await once(server, "listening");
    chmodSync(path, owner ? 0o600 : 0o660);
    return server;
  }
  const server = await listen(socketPath, false);
  if (ownerPath)
    try {
      const priv = await listen(ownerPath, true);
      server.once("close", () => priv.close());
    } catch (e) {
      server.close();
      throw e;
    }
  if (runnerPath) {
    try {
      const worker = await listen(runnerPath, false, true);
      server.once("close", () => worker.close());
    } catch (e) {
      server.close();
      throw e;
    }
  }
  return server;
}
function query(socketPath, path) {
  if (!isAbsolute(socketPath)) throw Error();
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path,
        method: "POST",
        agent: false,
        headers: { "Content-Length": 0 },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("error", reject);
        res.on("data", (s) => {
          text += s;
          if (text.length > 1048576) res.destroy(Error());
        });
        res.on("end", () => {
          try {
            if (res.statusCode !== 200) throw Error();
            resolve(JSON.parse(text));
          } catch {
            reject(Error("Unavailable"));
          }
        });
      },
    );
    req.setTimeout(5000, () => req.destroy(Error("Timed out")));
    req.on("error", reject);
    req.end();
  });
}
export const listFromBroker = (socket) => query(socket, "/accounts");
if (import.meta.main) {
  process.umask(0o077);
  if (process.env.RELAY_SCOPE !== "qa" || process.argv[3] !== "--web-qa")
    throw Error("QA only");
  const { root, key } = vaultPaths();
  const db = open(join(root, "vault.sqlite"), key);
  const runner = join(dirname(process.argv[2]), "runner", "exec.sock");
  const { unlinkSync } = await import("node:fs");
  try {
    unlinkSync(runner);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const server = await listenQa(
    process.argv[2],
    db,
    join(root, "owner.sock"),
    Date.now,
    runner,
  );
  const stop = () => server.close(() => db.close());
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
