// Preserve legacy settings for encrypted archive import only.
import { z } from "zod";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
export function validateOrigin(url) {
  if (url.protocol === "http:" && url.hostname === "127.0.0.1") return;
  if (url.protocol !== "https:") throw Error("HTTPS required");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    if (!isPublic(host)) throw Error("Private address");
  } else if (
    !/^[a-z0-9.-]+$/i.test(host) ||
    !host.includes(".") ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  ) {
    throw Error("Invalid host");
  }
}

function isPublic(address) {
  const ip = ipaddr.parse(address);
  return (
    ip.range() === "unicast" &&
    (ip.kind() === "ipv4" || ip.match(ipaddr.parse("2000::"), 3))
  );
}

const selector = z.string().trim().min(1).max(512).optional();
export const loginOptions = z
  .object({
    flow: z.enum(["single", "sequential"]),
    username: selector,
    password: selector,
    authenticated: selector,
    deviceApproval: z.literal(true).optional(),
  })
  .strict()
  .refine((o) => !o.deviceApproval || !!o.authenticated);

export const pageAlias = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
export const extraPages = z
  .array(
    z
      .object({
        name: pageAlias.refine((name) => name !== "default"),
        target: z.string().trim().min(1).max(2048),
        content: z.string().trim().min(1).max(512),
      })
      .strict(),
  )
  .max(8)
  .refine((rows) => new Set(rows.map((row) => row.name)).size === rows.length);
export const mailEndpoint = "https://imap.naver.com:993/";
export function serviceOrigin(value) {
  if (typeof value !== "string" || value.length > 512)
    throw Error("Invalid service URL");
  const url = new URL(value);
  validateOrigin(url);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.hostname.endsWith(".") ||
    (value !== url.origin && value !== url.origin + "/")
  )
    throw Error("Invalid service URL");
  return url.origin;
}
export function site(a) {
  if (
    a.serviceUrl !== undefined &&
    (!a.autofill || serviceOrigin(a.serviceUrl) + "/" !== a.serviceUrl)
  )
    throw Error("Invalid service URL");
  if (
    a.mail &&
    (a.login !== mailEndpoint ||
      a.target !== mailEndpoint ||
      a.browserControl ||
      a.qaMode ||
      a.content !== "INBOX" ||
      a.pages?.length ||
      a.options ||
      a.sessionHours ||
      !/^[-a-zA-Z0-9._]{1,64}(@naver\.com)?$/.test(a.user) ||
      /[\r\n\0]/.test(a.pass))
  )
    throw Error("Invalid mail account");
  const login = new URL(a.login),
    target = new URL(a.target);
  validateOrigin(login);
  if (
    a.autofill &&
    (a.mail ||
      a.browserControl ||
      a.qaMode ||
      a.pages ||
      a.options ||
      a.sessionHours ||
      a.state ||
      login.protocol !== "https:" ||
      login.href !== a.login ||
      login.href !== login.origin + login.pathname ||
      a.target !== a.login ||
      a.content !== "autofill")
  )
    throw Error("Invalid autofill site");
  if (
    login.origin !== target.origin ||
    login.username ||
    login.password ||
    target.username ||
    target.password
  )
    throw Error("Invalid target");
  for (const page of a.pages ?? []) {
    const url = new URL(page.target);
    if (
      url.origin !== login.origin ||
      url.username ||
      url.password ||
      url.protocol !== login.protocol
    )
      throw Error("Invalid page");
  }
  return login.origin;
}
export const sessionHours = z.union(
  [1, 24, 72, 168].map((value) => z.literal(value)),
);

export function approved(a, time = Date.now()) {
  return (
    a.autofill === true &&
    (a.mcpApproved === "fill" ||
      (a.mcpApproved?.mode === "fill" &&
        Number.isSafeInteger(a.mcpApproved.until) &&
        a.mcpApproved.until > time))
  );
}
// Paths are display metadata. They never select a key or confer agent access.
export const folderPath = z
  .string()
  .max(327)
  .refine((path) => {
    const parts = path.split("/");
    return (
      parts.length <= 8 &&
      parts.every(
        (p) =>
          p &&
          p.length <= 40 &&
          p === p.trim() &&
          p !== "." &&
          p !== ".." &&
          !/[\\\p{Cc}\p{Cf}]/u.test(p) &&
          p === p.normalize("NFC"),
      )
    );
  });
