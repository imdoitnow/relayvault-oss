// No HTTP listener or bearer-token endpoint. Only the Windows owner opens this store.
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { pageAlias, site, serviceOrigin } from "../account.js";
import { serviceAccess } from "../service-access.js";
import { isolatedLogin } from "../isolated.js";

import { peers } from "./pc-pipe.mjs";

const command = z.discriminatedUnion("op", [
  z.object({ op: z.literal("list") }).strict(),
  z
    .object({
      op: z.literal("login"),
      account: pageAlias,
      auto: z.boolean().optional(),
      request: z.string().min(1).max(8192).optional(),
      selected: z
        .object({
          account: pageAlias,
          loginUrl: z.string().max(2048),
          serviceUrl: z.string().max(512).optional(),
        })
        .strict(),
    })
    .strict(),
]);
export function addTestAccount(db, name, login, user, pass, serviceUrl) {
  pageAlias.parse(name);
  const field = z.string().min(1).max(1024);
  const account = {
    ...(serviceUrl ? { serviceUrl: serviceOrigin(serviceUrl) + "/" } : {}),
    login: field.parse(login),
    target: login,
    user: field.parse(user),
    pass: field.parse(pass),
    content: "autofill",
    autofill: true,
  };
  site(account);
  const url = new URL(login);
  if (url.port || url.hostname.endsWith(".")) throw Error();
  db.save(name, account);
}
export function approveDevice(db, owner, agent, now = Date.now()) {
  peers(owner, agent);
  const device = {
    owner,
    agent,
    id: randomBytes(16).toString("hex"),
    label: "Local PC",
    until: now + 86400000,
  };
  db.transaction(() => {
    if (db.services().length) throw Error("Revoke existing device first");
    db.services([device]);
    db.recordService(now, "paired", device);
  });
}
export function setGrants(db, names, now = Date.now(), expectedId) {
  db.transaction(() => {
    const [device] = db.services();
    if (
      !device ||
      (expectedId && expectedId !== device.id) ||
      device.until <= now ||
      names.some((n) => !db.list().includes(n))
    )
      throw Error();
    for (const name of db.list()) {
      const { account, version } = db.get(name);
      const grant = names.includes(name);
      account.runners = grant
        ? [
            {
              id: device.id,
              service: true,
              until: device.until,
              login: account.login,
            },
          ]
        : [];
      account.mcpApproved = grant
        ? { mode: "fill", until: device.until }
        : false;
      db.save(name, account, version);
    }
    db.recordService(now, "policy", device);
  });
}
export function revokeDevice(db, expectedId) {
  db.transaction(() => {
    const [device] = db.services();
    if (!device || (expectedId && device.id !== expectedId)) throw Error();
    db.services([]);
    db.recordService(Date.now(), "revoked", device);
  });
}

export function pcBroker(db, owner, agent, dependencies, clock = Date.now) {
  peers(owner, agent);
  function current() {
    dependencies.signal?.throwIfAborted();
    const [d] = db.services();
    if (
      !d ||
      !Number.isSafeInteger(d.until) ||
      d.owner !== owner ||
      d.agent !== agent ||
      d.until <= clock()
    )
      throw Error();
    return d;
  }
  const id = current().id;
  function allowed(name) {
    const d = current();
    if (d.id !== id) throw Error();
    const { account } = db.get(name);
    if (!serviceAccess(d, account, clock())) return;
    site(account);
    return account;
  }
  let busy = false;
  return async (input) => {
    const op = command.parse(input);
    if (current().id !== id || busy) throw Error();
    const rows = [];
    for (const name of db.list()) {
      const a = allowed(name);
      if (a)
        rows.push({
          account: name,
          loginUrl: a.login,
          ...(a.serviceUrl ? { serviceUrl: a.serviceUrl } : {}),
        });
    }
    if (op.op === "list") return rows;
    const name = op.account;
    const selected = rows.find((row) => row.account === name);
    if (
      !selected ||
      op.selected.account !== name ||
      selected.loginUrl !== op.selected.loginUrl ||
      selected.serviceUrl !== op.selected.serviceUrl ||
      (op.auto && op.request)
    )
      throw Error();
    // A standalone PC only permits a bound authorization across origins.
    // Never request credentials for a cross-origin cookie transfer.
    if (
      selected.serviceUrl &&
      new URL(selected.loginUrl).origin !== new URL(selected.serviceUrl).origin &&
      !op.request
    ) {
      if (op.auto) return { next: "oauth" };
      throw Error();
    }
    const version = db.get(name).version;
    const localQuery = (alias, action, { loginUrl, serviceUrl }) =>
      db.transaction(() => {
        const a = allowed(name);
        if (!a || name !== alias || !version.equals(db.get(name).version))
          throw Error();
        if (action === "inspect") return selected;
        if (
          action !== "login" ||
          loginUrl !== a.login ||
          serviceUrl !== a.serviceUrl
        )
          throw Error();
        const device = current(),
          now = clock();
        const recent = (device.recent || []).filter((r) => now - r.at < 60000);
        if (
          recent.length >= 30 ||
          recent.some((r) => r.name === name && now - r.at < 5000)
        )
          throw Error();
        device.recent = [...recent, { name, at: now }];
        db.services([device]);
        db.recordService(now, "delivered", device, name);
        return { login: a.login, user: a.user, pass: a.pass };
      });
    busy = true;
    try {
      const session = await isolatedLogin(
        name,
        { localQuery, privateChannel: dependencies.channel },
        { ...dependencies, selected, request: op.request, auto: op.auto },
      );
      localQuery(name, "inspect", {});
      return session;
    } finally {
      busy = false;
    }
  };
}
