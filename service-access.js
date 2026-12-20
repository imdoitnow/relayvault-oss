import { z } from "zod";
import { createHash, timingSafeEqual } from "node:crypto";
import { approved } from "./account.js";

// Validate the header before loading the encrypted registry.
export function parseServiceHeader(header) {
  if (typeof header !== "string") return;
  const auth = /^Bearer (rv2_([a-f0-9]{32})_[a-f0-9]{64})$/.exec(header);
  if (auth) return { id: auth[2], token: auth[1] };
}

export function authenticateService(auth, registry, now, allowPrevious = true) {
  const service = registry.find((item) => item.id === auth.id);
  if (!Number.isSafeInteger(service?.until) || service.until <= now) return;
  const digest = createHash("sha256").update(auth.token).digest();
  const matches = (hash) =>
    typeof hash === "string" &&
    /^[a-f0-9]{64}$/.test(hash) &&
    timingSafeEqual(digest, Buffer.from(hash, "hex"));
  if (matches(service.hash)) return service;
  const previous = service.previous;
  if (
    allowPrevious &&
    Number.isSafeInteger(previous?.until) &&
    previous.until > now &&
    matches(previous.hash)
  )
    return service;
}

export function inheritedAccess(service, account) {
  return (
    service.all === true ||
    service.folders?.some(
      (path) =>
        account.folder === path || account.folder?.startsWith(path + "/"),
    )
  );
}

export function serviceAccess(service, account, now) {
  if (!approved(account, now)) return;
  const grant = account.runners?.find(
    (item) =>
      item.service === true &&
      item.id === service.id &&
      item.until > now &&
      item.login === account.login,
  );
  if (grant || inheritedAccess(service, account)) return { grant };
}

export function inheritedNames(db, policy, now) {
  return db
    .list()
    .filter((name) => {
      const { account } = db.get(name);
      return approved(account, now) && inheritedAccess(policy, account);
    })
    .sort();
}

// The sender describes its own installation. This is display metadata only.
const version = z
  .string()
  .regex(/^v\d{1,6}\.\d{1,6}\.\d{1,6}(?:-(?:alpha|beta|rc)\.\d{1,6})?$/);
const clientSchema = z
  .object({
    platform: z.enum(["windows", "macos"]),
    version,
    mode: z.enum(["auto", "manual", "notify"]).optional(),
    active: version.optional(),
    pending: version.optional(),
    available: version.optional(),
    security: z.boolean().optional(),
    compatible: z.boolean().optional(),
    result: z.enum(["checked", "failed", "rollback"]).optional(),
  })
  .strict();

// Keep only the last observed transition, never a device identifier.
const transitionSchema = z
  .object({
    platform: clientSchema.shape.platform,
    version,
    at: z.number().int().min(0).max(8640000000000000),
  })
  .strict();

export function recordClient(db, auth, principal, report, time, activeVersion) {
  const parsed = clientSchema.safeParse(report);
  if (!parsed.success) return;
  const client = parsed.data;
  const active = version.safeParse(activeVersion);
  if (
    client.platform === "windows" &&
    active.success &&
    active.data !== client.version
  )
    client.active = active.data;
  else delete client.active;
  if (
    principal.lastSeen > time - 60000 &&
    JSON.stringify(principal.client) === JSON.stringify(client)
  )
    return;
  db.transaction(() => {
    const registry = db.services();
    const current = authenticateService(auth, registry, time, false);
    // A previous token in its rotation grace period must not replace the new device's report.
    if (!current) return;
    const prior = clientSchema.safeParse(current.client);
    if (
      prior.success &&
      (prior.data.platform !== client.platform ||
        prior.data.version !== client.version)
    ) {
      current.transition = {
        platform: prior.data.platform,
        version: prior.data.version,
        at: time,
      };
    }
    current.client = client;
    current.lastSeen = time;
    db.services(registry);
  });
}

// Only these fields may cross the admin API boundary, including during rotation.
export function serviceSummary({
  id,
  label,
  until,
  generation,
  folders = [],
  all = false,
  lastUsed,
  changed,
  previous,
  client,
  lastSeen,
  transition,
}) {
  const parsed = clientSchema.safeParse(client);
  const change = transitionSchema.safeParse(transition);
  return {
    folders,
    all,
    lastUsed,
    changed,
    graceUntil: previous?.until,
    ...(parsed.success && Number.isSafeInteger(lastSeen)
      ? {
          client: parsed.data,
          lastSeen,
          ...(change.success && change.data.at <= lastSeen
            ? { transition: change.data }
            : {}),
        }
      : {}),
    id,
    label,
    until,
    generation,
  };
}
