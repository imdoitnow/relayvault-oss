// Invoked only by the installed service host. No passwords in argv or environment.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { z } from "zod";
import { pageAlias } from "../account.js";
import { init, open } from "../vault.js";
import { initializePassword, passwordStore } from "../credentials.js";
import {
  pcBroker,
  approveDevice,
  revokeDevice,
  setGrants,
  addTestAccount,
} from "./pc-broker.mjs";
import { peers, servePC, serviceIdentity } from "./pc-pipe.mjs";
import { privateChannel } from "./pc.mjs";

const change = z.discriminatedUnion("action", [
  ...["review", "approve", "revoke"].map((action) =>
    z.object({ action: z.literal(action) }).strict(),
  ),
  z
    .object({
      action: z.literal("grant"),
      id: z.string().length(32),
      names: z.array(pageAlias).max(128),
    })
    .strict(),
  z
    .object({
      action: z.literal("add"),
      name: pageAlias,
      login: z.string(),
      serviceUrl: z.string().max(512).optional(),
      user: z.string(),
      pass: z.string(),
    })
    .strict(),
  z.object({ action: z.literal("remove"), name: pageAlias }).strict(),
]);
export function localService(
  db,
  credentials,
  owner,
  agent,
  browser,
  now = Date.now,
) {
  peers(owner, agent);
  let failures = [];
  return async function dispatch(message) {
    if (message?.op !== "manage") {
      return pcBroker(db, owner, agent, browser, now)(message);
    }
    const time = now();
    failures = failures.filter((t) => time - t < 60000);
    if (failures.length >= 5) throw Error();
    if (!credentials.verify(message.password)) {
      failures.push(time);
      throw Error();
    }
    const m = change.parse(message.change);
    switch (m.action) {
      case "approve":
        approveDevice(db, owner, agent, time);
        break;
      case "revoke":
        revokeDevice(db);
        break;
      case "grant":
        setGrants(db, m.names, time, m.id);
        break;
      case "add":
        if (db.list().length >= 128) throw Error();
        addTestAccount(db, m.name, m.login, m.user, m.pass, m.serviceUrl);
        break;
      case "remove":
        if (!db.remove(m.name)) throw Error();
        break;
    }
    const [device] = db.services();
    const active = device?.until > time;
    const rows = active
      ? await pcBroker(db, owner, agent, browser, now)({ op: "list" })
      : [];
    return {
      device: device && { id: device.id, until: device.until },
      accounts: db.list().map((name) => ({
        name,
        login: db.get(name).account.login,
        serviceUrl: db.get(name).account.serviceUrl,
        allowed: rows.some((row) => row.account === name),
      })),
    };
  };
}
async function main() {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const { owner, agent } = JSON.parse(
    readFileSync(join(root, "identity.json"), "utf8"),
  );
  peers(owner, agent);
  const dir = join(root, "store"),
    key = join(dir, "key"),
    file = join(dir, "vault.sqlite"),
    auth = join(dir, "admin.scrypt");
  if (process.argv[2] === "init") {
    if (existsSync(auth) || existsSync(key) || existsSync(file)) throw Error();
    const secret = readFileSync(0, "utf8");
    if (secret.length > 1024) throw Error();
    initializePassword(auth, secret);
    init(key);
    open(file, key).close();
    return;
  }
  if (serviceIdentity(owner) !== owner || !existsSync(file)) throw Error();
  const db = open(file, key);
  const controller = new AbortController();
  process.stdin.on("end", () => controller.abort()).resume();
  try {
    const dispatch = localService(db, passwordStore(auth), owner, agent, {
      chromium,
      channel: privateChannel(),
      signal: controller.signal,
    });
    await servePC(owner, agent, dispatch, controller.signal, () =>
      process.stdout.write("READY\n"),
    );
  } finally {
    db.close();
  }
}
if (import.meta.main)
  main().catch(() => {
    process.exitCode = 1;
    process.stdin.destroy();
  });
