import { validateOrigin } from "./account.js";

export function serverOrigin(value) {
  if (typeof value !== "string" || value.length > 300)
    throw Error("Invalid vault origin");
  const url = new URL(value);
  validateOrigin(url);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (value !== url.origin && value !== url.origin + "/") ||
    url.hostname.endsWith(".")
  )
    throw Error("Invalid vault origin");
  return url.origin;
}
export function serviceBinding(value) {
  if (typeof value !== "string") throw Error();
  const match =
    /^(rv2_[a-f0-9]{32}_[a-f0-9]{64})@(https:\/\/[^@\s]+)$/.exec(value);
  if (!match) throw Error();
  return {
    secret: match[1],
    origin: serverOrigin(match[2]),
  };
}
export function bindService(value, origin) {
  if (!/^rv2_[a-f0-9]{32}_[a-f0-9]{64}$/.test(value)) throw Error();
  return value + "@" + serverOrigin(origin);
}
