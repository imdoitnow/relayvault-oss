import { createHash, timingSafeEqual } from "node:crypto";
import { approved } from "./account.js";

// Validate the header before loading the encrypted registry.
export function parseServiceHeader(header) {
  if (typeof header !== "string") return;
  const auth = /^Bearer (rv2_([a-f0-9]{32})_[a-f0-9]{64})$/.exec(header);
  if (auth) return { id: auth[2], token: auth[1] };
}

export function authenticateService(auth, registry, now) {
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
}) {
  return {
    folders,
    all,
    lastUsed,
    changed,
    graceUntil: previous?.until,
    id,
    label,
    until,
    generation,
  };
}
