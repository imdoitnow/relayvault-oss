import {
  parseServiceHeader,
  authenticateService,
  serviceAccess,
  inheritedAccess,
  inheritedNames,
  serviceSummary,
  recordClient,
} from "./service-access.js";
import { recordEvent, history } from "./audit.js";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { password } from "@inquirer/prompts";
import { join } from "node:path";
import { vaultPaths } from "./scope.js";

import { z } from "zod";
import { open, folderTransaction } from "./vault.js";
import { folderPath, site, approved, serviceOrigin } from "./account.js";
const digest = (value) => createHash("sha256").update(value).digest();
class StalePreview extends Error {}
const forever = 8640000000000000;
const generation = () => randomBytes(16).toString("hex");
const field = z.string().trim().min(1).max(2048);
const record = z.object({
  login: field,
  target: field,
  content: field,
  user: z.union([field, z.literal("")]),
  pass: z.string().max(4096),
});
function deviceLabel(agent = "") {
  const os = /Android/.test(agent)
    ? "Android"
    : /iPhone|iPad/.test(agent)
      ? "iOS"
      : /Windows/.test(agent)
        ? "Windows"
        : /Macintosh/.test(agent)
          ? "macOS"
          : /Linux/.test(agent)
            ? "Linux"
            : "기기 미상";
  const browser = /Edg[eiA]*\//.test(agent)
    ? "Edge"
    : /Firefox|FxiOS/.test(agent)
      ? "Firefox"
      : /Chrome|CriOS/.test(agent)
        ? "Chrome"
        : /Safari/.test(agent)
          ? "Safari"
          : "브라우저 미상";
  return os + " · " + browser;
}
const assets = new Map(
  ["index.html", "app.js", "style.css"].map((file) => [
    file === "index.html" ? "/" : "/" + file,
    readFileSync(new URL("./web/" + file, import.meta.url)),
  ]),
);

export function adminServer(
  store,
  secret,
  now = Date.now,
  label = "기본",
  publicUrl = null,
  remote,
  trustedProxy = false,
) {
  if (
    publicUrl &&
    (publicUrl.protocol !== "https:" || publicUrl.pathname !== "/")
  )
    throw Error("Invalid HTTPS base URL");
  const multi = store instanceof Map;
  const mutable = typeof secret !== "string";
  const expected = mutable ? null : digest(secret);
  const matches = (value) =>
    mutable
      ? secret.verify(value)
      : typeof value === "string" && timingSafeEqual(digest(value), expected);
  const sessions = new Map();
  const previews = new Map();
  const pairs = new Map();
  // No credentials or extension proof stored here. Each approval is tied to
  // one owner session and the exact encrypted account revision it reviewed.
  const fills = new Map();
  function pruneFills(time) {
    for (const [code, f] of fills)
      if (f.until <= time || !(sessions.get(f.owner)?.expires > time))
        fills.delete(code);
  }
  const maxArchive = 1024 * 1024;
  let attempts = [];
  function sourceOf(req) {
    // Only the final hop, appended by the dedicated reverse proxy. The
    // overall ceilings remain in effect even if the proxy is misconfigured.
    const last =
      trustedProxy && req.headers["x-forwarded-for"]?.split(",").at(-1).trim();
    const ip = ipaddr.process(
      last && isIP(last) ? last : req.socket.remoteAddress,
    );
    return ip.kind() === "ipv6"
      ? ip.parts.slice(0, 4).join(":")
      : ip.toString();
  }
  return createServer(async (req, res) => {
    const host = publicUrl?.host ?? "127.0.0.1:" + req.socket.localPort;
    const origin = publicUrl?.origin ?? "http://" + host;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'",
    );
    function send(status, data = {}) {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    }
    if (req.headers.host !== host) return send(403);
    if (publicUrl) {
      if (req.headers["x-forwarded-proto"] !== "https") return send(403);
    }
    res.setHeader("Referrer-Policy", "no-referrer");
    if (remote?.route(req, res)) return;
    if (req.method === "GET" && assets.has(req.url)) {
      const type =
        req.url === "/"
          ? "text/html"
          : req.url.endsWith(".js")
            ? "text/javascript"
            : "text/css";
      res.writeHead(200, { "Content-Type": type + "; charset=utf-8" });
      return res.end(assets.get(req.url));
    }
    const pairing = multi && mutable && publicUrl && req.url === "/pair";
    const service =
      pairing || (multi && mutable && publicUrl && req.url === "/service");
    const redeem = multi && publicUrl && req.url === "/autofill";
    const archiveRequest = req.url === "/archive";
    if (
      req.method !== "POST" ||
      (!service && !redeem && !archiveRequest && req.url !== "/api") ||
      (service
        ? req.headers.origin !== undefined ||
          req.headers["sec-fetch-site"] !== undefined
        : redeem
          ? !/^chrome-extension:\/\/[a-p]{32}$/.test(req.headers.origin ?? "")
          : req.headers.origin !== origin) ||
      req.headers["content-type"] !== "application/json"
    )
      return send(403);
    try {
      const bearer = req.headers.authorization?.match(
        /^Bearer ([a-f0-9]{64})$/,
      )?.[1];
      if (
        archiveRequest &&
        (!multi || !mutable || !(sessions.get(bearer)?.expires > now()))
      )
        return send(401);
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if (
          (size += chunk.length) >
          (archiveRequest ? 1500000 : service || redeem ? 4096 : 131072)
        )
          return send(413);
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const { action } = body;
      const time = now();
      for (const [token, end] of sessions)
        if (time >= end.expires) {
          sessions.delete(token);
          previews.delete(token);
        }
      pruneFills(time);
      for (const [id, p] of pairs) if (time >= p.until) pairs.delete(id);
      if (pairing) {
        if (action === "begin") {
          const source = sourceOf(req);
          if (
            pairs.size >= 64 ||
            [...pairs.values()].filter((p) => p.source === source).length >= 4
          )
            return send(429);
          const id = randomBytes(32).toString("hex"),
            proof = randomBytes(32).toString("hex"),
            code = randomBytes(4).toString("hex").toUpperCase();
          pairs.set(id, {
            source,
            hash: digest(proof),
            code,
            until: time + 300000,
            tries: 0,
          });
          return send(200, { id, proof, code });
        }
        const p = pairs.get(body.id);
        if (
          action !== "claim" ||
          !p ||
          typeof body.proof !== "string" ||
          !timingSafeEqual(digest(body.proof), p.hash)
        )
          return send(403);
        if (!p.owner) return send(202);
        pairs.delete(body.id);
        if (!sessions.has(p.owner)) return send(403);
        const db = store.get("qa"),
          id = generation(),
          credential = "rv2_" + id + "_" + randomBytes(32).toString("hex");
        db.transaction(() => {
          const services = db.services();
          if (
            services.length >= 128 ||
            services.some((s) => s.label === p.label)
          )
            throw Error();
          db.recordService(time, "paired", { id, label: p.label });
          db.services([
            ...services,
            {
              id,
              label: p.label,
              until: p.hours ? time + p.hours * 3600000 : forever,
              changed: time,
              generation: generation(),
              all: false,
              folders: [],
              names: [],
              hash: digest(credential).toString("hex"),
            },
          ]);
        });
        return send(200, { token: credential });
      }
      if (service) {
        const auth = parseServiceHeader(req.headers.authorization);
        if (!auth || !["list", "inspect", "login", "identity"].includes(action))
          return send(403);
        const db = store.get("qa");
        const registry = db.services();
        const principal = authenticateService(auth, registry, time);
        if (!principal) return send(403);
        if (action === "identity")
          return send(200, { id: principal.id.slice(0, 12), label: principal.label });
        const rows = [];
        const aliases = new Set(db.list());
        for (const name of action === "list" ? aliases : [body.account]) {
          if (action !== "list" && name !== body.account) continue;
          if (!aliases.has(name)) continue;
          const { account: a, version } = db.get(name);
          const access = serviceAccess(principal, a, time);
          if (!access) continue;
          const { grant } = access;
          site(a);
          const info = {
            account: name,
            loginUrl: a.login,
            serviceUrl: a.serviceUrl,
          };
          if (action === "list") {
            rows.push(info);
            continue;
          }
          if (action === "inspect") return send(200, info);
          const recent = (principal.recent ?? []).filter(
            (e) => time - e.at < 60000,
          );
          if (
            body.loginUrl !== a.login ||
            body.serviceUrl !== a.serviceUrl ||
            grant?.next > time ||
            recent.some((e) => e.name === name && time - e.at < 5000)
          )
            return send(403);
          if (recent.length >= 30) return send(429);
          principal.recent = [...recent, { name, at: time }];
          principal.lastUsed = time;
          recordEvent(a, "cli", "runnerUsed", undefined, principal.id);
          db.transaction(() => {
            db.save(name, a, version);
            db.services(registry);
            db.recordService(time, "delivered", principal, name);
          });
          return send(200, { login: a.login, user: a.user, pass: a.pass });
        }
        if (action !== "list") return send(403);
        if (body.client) {
          try {
            recordClient(
              db,
              auth,
              principal,
              body.client,
              time,
              body.activeVersion,
            );
          } catch {
            // Optional telemetry must never block an authorized list request.
          }
        }
        return send(200, rows);
      }
      if (redeem) {
        if (
          typeof body.proof !== "string" ||
          !/^[a-f0-9]{64}$/.test(body.proof) ||
          typeof body.login !== "string"
        )
          return send(403);
        const code = digest(body.proof + "\n" + body.login)
          .toString("hex")
          .slice(0, 16);
        const f = fills.get(code);
        if (!f) return send(403);
        fills.delete(code);
        const db = store.get("qa");
        const { account, version } = db.get(f.name);
        if (
          !version.equals(f.version) ||
          !approved(account, time) ||
          account.login !== body.login
        )
          return send(403);
        site(account);
        if (body.pair) return send(403);
        recordEvent(account, "web", "fillReleased");
        db.save(f.name, account, version);
        return send(200, {
          login: account.login,
          user: account.user,
          pass: account.pass,
        });
      }
      const tokenHeader = bearer;
      const stores = multi ? [...store] : [[undefined, store]];
      const catalogOf = (areas) =>
        areas.get("personal") ?? areas.values().next().value;
      function paths(areas = new Map(stores)) {
        const catalog = catalogOf(areas);
        const set = new Set(catalog.folders());
        for (const [, db] of areas)
          for (const name of db.list()) {
            let p = db.get(name).account.folder;
            while (p) {
              set.add(p);
              p = p.split("/").slice(0, -1).join("/");
            }
          }
        return [...set].sort();
      }
      const changing = action === "changePassword";
      const issuing =
        action === "pairApprove" ||
        action === "issueRunner" ||
        action === "issueService";
      if (archiveRequest || action === "login" || changing || issuing) {
        if (
          (archiveRequest || changing || issuing) &&
          (!mutable || !sessions.has(tokenHeader))
        )
          return send(401);
        const source = sourceOf(req);
        attempts = attempts.filter((t) => time - t.at < 60000);
        if (
          attempts.length >= 5 ||
          (trustedProxy &&
            attempts.filter((t) => t.source === source).length >= 3)
        )
          return send(429);
        if (!matches(body.password)) {
          attempts.push({ at: time, source });
          return send(changing || archiveRequest || issuing ? 403 : 401);
        }
        attempts = attempts.filter((t) => t.source !== source);
        if (archiveRequest) {
          const { scope, phrase } = body;
          const db = store.get(scope);
          if (!db) return send(403);
          if (
            typeof phrase !== "string" ||
            phrase.trim().length < 16 ||
            phrase.length > 1024 ||
            phrase === body.password
          )
            return send(422);
          const { encodeArchive, decodeArchive } = await import("./backup.js");
          if (!(sessions.get(bearer)?.expires > now())) return send(401);
          if (action === "export") {
            if (!db.list().length) return send(404);
            const { bytes, info } = encodeArchive(
              db.snapshot(),
              phrase,
              scope,
              maxArchive,
            );
            return send(200, { ...info, file: bytes.toString("base64") });
          }
          if (
            !["preview", "restore"].includes(action) ||
            typeof body.file !== "string"
          )
            return send(400);
          const bytes = Buffer.from(body.file, "base64");
          if (bytes.length > maxArchive) return send(413);
          const { entries, created } = decodeArchive(bytes, phrase, scope);
          const existing = new Set(db.list());
          const pending = entries.filter(({ name }) => !existing.has(name));
          for (const { account } of pending) {
            record.parse(account);
            if (
              new URL(account.login).protocol !== "https:" ||
              account.login !== account.login.trim() ||
              account.user !== account.user.trim()
            )
              return send(400);
          }
          const aliases = pending.map((e) => e.name);
          const fingerprint = digest(
            JSON.stringify([scope, digest(bytes).toString("hex"), aliases]),
          ).toString("hex");
          if (action === "preview") {
            const ticket = randomBytes(24).toString("hex");
            previews.set(bearer, {
              ticket,
              fingerprint,
              expires: now() + 120000,
            });
            return send(200, {
              created,
              aliases,
              skipped: entries.length - pending.length,
              ticket,
            });
          }
          const check = previews.get(bearer);
          previews.delete(bearer);
          if (
            !pending.length ||
            !check ||
            check.ticket !== body.ticket ||
            check.fingerprint !== fingerprint ||
            check.expires <= now()
          )
            return send(409);
          for (const { account } of pending)
            recordEvent(account, "web", "restored");
          db.insertNew(pending);
          return send(200, { count: pending.length });
        }
        if (action === "pairApprove") {
          const p = pairs.get(body.id);
          if (!p || p.owner || !multi || !publicUrl || body.scope !== "qa")
            return send(403);
          if (p.code !== body.code) {
            if (++p.tries >= 5) pairs.delete(body.id);
            return send(422);
          }
          const label = z.string().trim().min(1).max(48).parse(body.label);
          if (
            store
              .get("qa")
              .services()
              .some((s) => s.label === label)
          )
            return send(409);
          p.hours = z
            .union([24, 168, 720, 2160, 0].map((n) => z.literal(n)))
            .parse(body.hours);
          p.label = label;
          p.owner = tokenHeader;
          return send(200);
        }
        if (issuing) {
          if (!multi) return send(403);
          const isService = action === "issueService";
          const { label, hours, entries, all, folders, keepToken, grace } = z
            .object({
              label: z.string().trim().min(1).max(48),
              remoteRun: z.literal(false).optional(),
              all: z.boolean().default(false),
              folders: z.array(folderPath).max(32).default([]),
              keepToken: z.boolean().default(false),
              grace: z.boolean().default(false),
              hours: z.union(
                (isService
                  ? [1, 8, 24, 168, 720, 2160, 0]
                  : [1, 8, 24, 168]
                ).map((n) => z.literal(n)),
              ),
              entries: z
                .array(
                  z.object({
                    name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
                    revision: z.string().regex(/^[a-f0-9]{64}$/),
                  }),
                )
                .min(isService ? 0 : 1)
                .max(32),
            })
            .parse(body);
          if (new Set(entries.map((e) => e.name)).size !== entries.length)
            return send(400);
          if (
            (!isService && (keepToken || grace || all || folders.length)) ||
            (all && (folders.length || entries.length)) ||
            (folders.length && entries.length) ||
            (grace && keepToken)
          )
            return send(400);
          if (folders.length) {
            const known = new Set(paths());
            if (folders.some((f) => !known.has(f))) return send(409);
          }
          if (isService && (!publicUrl || body.scope !== "qa"))
            return send(403);
          const db = store.get("qa"),
            id =
              isService && body.id !== undefined
                ? z
                    .string()
                    .regex(/^[a-f0-9]{32}$/)
                    .parse(body.id)
                : randomBytes(16).toString("hex"),
            token =
              (isService ? "rv2_" + id + "_" : "rv1_") +
              randomBytes(32).toString("hex");
          let until = hours === 0 ? forever : time + hours * 3600000;
          db.transaction(() => {
            if (isService) {
              if (body.previewNames !== undefined) {
                const effective = inheritedNames(db, { all, folders }, time);
                if (
                  JSON.stringify(effective) !==
                  JSON.stringify(body.previewNames)
                )
                  throw new StalePreview();
              }
              const services = db.services();
              const previous = services.find((s) => s.id === id);
              if (
                (body.id !== undefined &&
                  (!previous || previous.generation !== body.generation)) ||
                services.some((s) => s.label === label && s.id !== id) ||
                (!previous && services.length >= 128)
              )
                throw Error();
              const names = entries.map((e) => e.name);
              if (keepToken || grace) {
                if (!previous || previous.until <= time) throw Error();
                if (keepToken) until = previous.until;
                if (
                  grace &&
                  (!!previous.all !== all ||
                    JSON.stringify(previous.folders ?? []) !==
                      JSON.stringify(folders) ||
                    JSON.stringify(previous.names.slice().sort()) !==
                      JSON.stringify(names.slice().sort()))
                )
                  throw Error();
              }
              if (previous)
                for (const name of db.list()) {
                  if (names.includes(name)) continue;
                  const { account: a, version } = db.get(name);
                  if (!a.runners?.some((g) => g.id === id)) continue;
                  a.runners = a.runners.filter((g) => g.id !== id);
                  recordEvent(a, "web", "runnerRevoked", undefined, id);
                  db.save(name, a, version);
                }
              db.recordService(
                time,
                !previous ? "issued" : keepToken ? "policy" : "rotated",
                { id, label },
              );
              db.services([
                ...services.filter((s) => s.id !== id),
                {
                  id,
                  label,
                  names,
                  until,
                  all,
                  folders,
                  generation: generation(),
                  changed: time,
                  lastUsed: previous?.lastUsed,
                  ...(keepToken && previous.client
                    ? {
                        client: previous.client,
                        lastSeen: previous.lastSeen,
                        transition: previous.transition,
                      }
                    : {}),
                  recent: previous?.recent,
                  previous: grace
                    ? {
                        hash: previous.hash,
                        until: Math.min(previous.until, time + 3600000),
                      }
                    : undefined,
                  hash: keepToken
                    ? previous.hash
                    : digest(token).toString("hex"),
                },
              ]);
            }
            for (const { name, revision } of entries) {
              const { account: a, version } = db.get(name);
              if (
                !approved(a, time) ||
                revision !== digest(version).toString("hex")
              )
                throw Error();
              site(a);
              const grants = (a.runners ?? []).filter(
                (g) => g.until > time && g.id !== id,
              );
              if (grants.length >= 16) throw Error();
              grants.push({
                id,
                label,
                ...(isService
                  ? { service: true }
                  : { hash: digest(token).toString("hex") }),
                login: a.login,
                until: Math.min(until, a.mcpApproved?.until ?? Infinity),
              });
              a.runners = grants;
              recordEvent(
                a,
                "web",
                "runnerIssued",
                undefined,
                isService ? id : undefined,
              );
              db.save(name, a, version);
            }
          });
          return send(200, keepToken ? { id } : { id, token });
        }
        if (changing) {
          const next = body.newPassword;
          if (
            typeof next !== "string" ||
            next.trim().length < 16 ||
            next.length > 1024 ||
            next === body.password
          )
            return send(422);
          // Stage the password before touching grants. Never resurrect a
          // committed revocation if the final filesystem rename fails.
          let revoked = false;
          try {
            secret.replaceAfter(next, () => {
              if (multi) {
                const db = store.get("qa");
                db.transaction(() => {
                  for (const service of db.services())
                    db.recordService(time, "revoked", service);
                  db.services([]);
                  for (const name of db.list()) {
                    const { account, version } = db.get(name);
                    if (!account.link && !account.runners) continue;
                    delete account.runners;
                    delete account.link;
                    recordEvent(account, "web", "runnerRevoked");
                    db.save(name, account, version);
                  }
                });
              }
              revoked = true;
              pairs.clear();
              sessions.clear();
              previews.clear();
              fills.clear();
              remote?.reset();
            });
          } catch {
            return send(503, { rotation: revoked ? "revoked" : "unchanged" });
          }
          return send(200);
        }
        const token = randomBytes(32).toString("hex");
        sessions.set(token, {
          id: randomBytes(16).toString("hex"),
          device: deviceLabel(req.headers["user-agent"]),
          started: time,
          expires: time + 900000,
        });
        return send(200, { token, ...sessionInfo(token) });
      }
      function sessionInfo(id) {
        return {
          label,
          remaining: sessions.get(id).expires - now(),
          canChangePassword: mutable,
          canArchive: mutable && multi,
          ...(remote ? { canConnect: true } : {}),
          ...(multi && mutable && publicUrl ? { canService: true } : {}),
          ...(multi ? { scopes: [...store.keys()] } : {}),
        };
      }
      const token = tokenHeader;
      if (!sessions.has(token)) return send(401);
      if (action === "pairDeny") {
        if (!pairs.has(body.id)) return send(403);
        pairs.delete(body.id);
        return send(200);
      }
      if (action === "resume") return send(200, sessionInfo(token));
      if (
        remote &&
        [
          "remoteList",
          "remoteRequest",
          "remoteApprove",
          "remoteDeny",
          "remoteRevoke",
        ].includes(action)
      ) {
        const result = await remote.manage(
          action,
          body,
          () => sessions.has(token) && sessions.get(token).expires > now(),
        );
        if (!sessions.has(token) || sessions.get(token).expires <= now())
          return send(401);
        return send(200, result);
      }
      if (action === "ping") return send(200);
      if (action === "sessions")
        return send(
          200,
          Array.from(sessions, ([key, info]) => ({
            ...info,
            current: key === token,
          })),
        );
      if (action === "revokeSession" || action === "revokeOthers") {
        let count = 0;
        for (const [key, info] of sessions) {
          if (
            key === token ||
            (action === "revokeSession" && info.id !== body.id)
          )
            continue;
          sessions.delete(key);
          previews.delete(key);
          count++;
        }
        if (!count && action === "revokeSession") return send(404);
        return send(200, { count });
      }
      if (action === "logout") {
        sessions.delete(token);
        previews.delete(token);
        return send(200);
      }
      function rows(db, mayApprove) {
        const policies =
          mayApprove && mutable && publicUrl
            ? db.services().filter((s) => s.until > time)
            : [];
        return db.list().map((name) => {
          const { account: a, version } = db.get(name);
          return {
            name,
            folder: a.folder,
            autofill: a.autofill,
            fillPending:
              a.autofill &&
              [...fills.values()].some(
                (f) => f.name === name && f.version.equals(version),
              ),
            legacyMail: !!a.mail,
            runners:
              mayApprove && approved(a, time)
                ? [
                    ...(a.runners ?? []),
                    ...policies
                      .filter((s) => inheritedAccess(s, a))
                      .map((s) => ({
                        id: s.id,
                        label: s.label,
                        until: Math.min(
                          s.until,
                          a.mcpApproved?.until ?? forever,
                        ),
                        service: true,
                        inherited: true,
                      })),
                  ]
                    .filter((g) => g.until > time)
                    .map(
                      ({ label, id, until, remote, service, inherited }) => ({
                        inherited,
                        service,
                        label,
                        id,
                        until,
                        remote,
                      }),
                    )
                : undefined,
            mcpApproved: mayApprove && approved(a, time),
            mcpUntil: mayApprove ? a.mcpApproved?.until : undefined,
            hasSession: !!a.state,
            login: a.login,
            serviceUrl: a.serviceUrl,
            user: a.user,
            revision: digest(version).toString("hex"),
          };
        });
      }
      if (action === "library")
        return send(200, {
          folders: paths(),
          accounts: stores.flatMap(([area, db]) =>
            rows(db, area === "qa").map((a) => ({ ...a, area })),
          ),
        });
      if (action === "folder") {
        const from = body.from === null ? null : folderPath.parse(body.from);
        const to = body.to === null ? null : folderPath.parse(body.to);
        const inside = (p) =>
          from !== null && (p === from || p?.startsWith(from + "/"));
        function change(areas) {
          const catalog = catalogOf(areas);
          const list = paths(areas);
          if (
            (!from && !to) ||
            (from && !list.includes(from)) ||
            (to && (list.includes(to) || inside(to))) ||
            (!from && list.length >= 512)
          )
            return 409;
          if (
            to?.includes("/") &&
            !list.includes(to.slice(0, to.lastIndexOf("/")))
          )
            return 409;
          if (!to && list.some((p) => p.startsWith(from + "/"))) return 409;
          const replace = (p) => folderPath.parse(to + p.slice(from.length));
          const next = from
            ? list.flatMap((p) => (!inside(p) ? [p] : to ? [replace(p)] : []))
            : [...list, to];
          if (from)
            for (const [, db] of areas)
              for (const name of db.list()) {
                const { account, version } = db.get(name);
                if (!inside(account.folder)) continue;
                if (!to) return 409;
                account.folder = replace(account.folder);
                db.save(name, account, version);
              }
          if (from && multi && mutable && publicUrl) {
            const qa = store.get("qa");
            const services = qa.services();
            for (const s of services) {
              if (!s.folders?.some(inside)) continue;
              s.folders = s.folders.flatMap((p) =>
                !inside(p) ? [p] : to ? [replace(p)] : [],
              );
              s.generation = generation();
              s.changed = time;
              qa.recordService(time, "folder", s);
              delete s.previous;
            }
            qa.services(services);
          }
          catalog.folders(next);
          return 200;
        }
        try {
          return send(folderTransaction(new Map(stores), change));
        } catch {
          return send(503);
        }
      }
      const db = multi ? store.get(body.scope) : store;
      if (!db || (!multi && body.scope !== undefined)) return send(403);
      const mayApprove = multi && body.scope === "qa";
      if (action === "serviceHistory") {
        if (!mayApprove || !mutable || !publicUrl) return send(403);
        return send(200, db.serviceHistory());
      }
      if (action === "serviceList") {
        if (!mayApprove || !mutable || !publicUrl) return send(403);
        const services = db.services();
        const summaries = services.map(serviceSummary);
        if (body.includeAccess === true) {
          const active = [];
          for (const [i, service] of services.entries()) {
            const row = summaries[i];
            row.expired =
              !Number.isSafeInteger(service.until) || service.until <= time;
            row.aliases = [];
            if (!row.expired) active.push([service, row]);
          }
          // Decrypt each account once, using the same access rules as /service.
          if (active.length) {
            for (const name of db.list()) {
              const { account } = db.get(name);
              for (const [service, row] of active)
                if (serviceAccess(service, account, time))
                  row.aliases.push(name);
            }
          }
        }
        return send(200, summaries);
      }
      if (action === "revokeRunner") {
        if (
          !mayApprove ||
          typeof body.id !== "string" ||
          !/^[a-f0-9]{32}$/.test(body.id)
        )
          return send(403);
        db.transaction(() => {
          const services = db.services();
          const service = services.find((s) => s.id === body.id);
          if (
            body.generation !== undefined &&
            (!service || service.generation !== body.generation)
          )
            throw new StalePreview();
          if (service) {
            db.recordService(time, "revoked", service);
            db.services(services.filter((s) => s.id !== body.id));
          }
          for (const name of db.list()) {
            const { account: a, version } = db.get(name);
            if (!a.runners?.some((g) => g.id === body.id)) continue;
            a.runners = a.runners.filter((g) => g.id !== body.id);
            recordEvent(
              a,
              "web",
              "runnerRevoked",
              undefined,
              service ? body.id : undefined,
            );
            db.save(name, a, version);
          }
        });
        return send(200);
      }
      if (action === "list") return send(200, rows(db, mayApprove));
      const name = z
        .string()
        .regex(/^[a-zA-Z0-9_-]{1,64}$/)
        .parse(body.name);
      function assignFolder(a) {
        if (body.folder === undefined) return;
        if (body.folder === "") {
          delete a.folder;
          return;
        }
        const folder = folderPath.parse(body.folder);
        if (!paths().includes(folder)) throw Error();
        a.folder = folder;
      }
      function parseAccount(previous) {
        if (
          body.mail ||
          body.browserControl ||
          body.qaMode ||
          body.options ||
          (body.target && body.target !== body.login) ||
          previous?.mail
        )
          throw Error();
        if (previous && !previous.autofill && body.convert !== true)
          throw Error();
        const login = new URL(field.parse(body.login)).href;
        if (new URL(login).origin === publicUrl?.origin) throw Error();
        const a = record.parse({
          login,
          target: login,
          user: body.user,
          pass: body.pass,
          content: "autofill",
        });
        if (previous?.folder) a.folder = previous.folder;
        assignFolder(a);
        a.autofill = true;
        if (body.serviceUrl !== undefined && body.serviceUrl !== "") {
          const origin = serviceOrigin(field.parse(body.serviceUrl));
          if (origin === publicUrl?.origin || new URL(login).port)
            throw Error();
          a.serviceUrl = origin + "/";
        }
        site(a);
        if (body.mcpApproved === true) {
          if (!mayApprove || body.mcpAccess !== "fill") throw Error();
          const until = body.mcpUntil;
          if (
            until != null &&
            (!Number.isSafeInteger(until) ||
              until <= time ||
              until > 8640000000000000)
          )
            throw Error();
          a.mcpApproved = until == null ? "fill" : { mode: "fill", until };
        }
        return a;
      }
      if (action === "create") {
        const a = parseAccount();
        if (!a.pass) return send(400);
        if (db.list().includes(name)) return send(409);
        recordEvent(a, "web", "created");
        if (a.mcpApproved) recordEvent(a, "web", "approved");
        if (a.mcpApproved?.until) recordEvent(a, "web", "expirySet");
        db.save(name, a);
      } else {
        const { account, version } = db.get(name);
        if (body.revision !== digest(version).toString("hex")) return send(409);
        if (action === "move") {
          assignFolder(account);
          db.save(name, account, version);
          return send(200);
        }
        if (action === "allowFill" || action === "cancelFill") {
          if (
            !publicUrl ||
            !mayApprove ||
            !approved(account, time) ||
            new URL(account.login).origin === publicUrl.origin
          )
            return send(403);
          const approve = action === "allowFill";
          if (body.hours) return send(400);
          if (
            approve &&
            (typeof body.code !== "string" ||
              !/^[a-f0-9]{16}$/.test(body.code) ||
              fills.has(body.code) ||
              fills.size >= 32)
          )
            return send(400);
          for (const [key, f] of fills) if (f.name === name) fills.delete(key);
          recordEvent(
            account,
            "web",
            approve ? "fillApproved" : "fillCancelled",
          );
          const saved = db.save(name, account, version);
          if (approve)
            fills.set(body.code, {
              name,
              version: saved,
              owner: token,
              until: time + 60000,
            });
          return send(200);
        }
        if (action === "history") return send(200, history(account));
        if (action === "resetSession") {
          if (!account.state) return send(409);
          delete account.state;
          recordEvent(account, "web", "reset");
          db.save(name, account, version);
          return send(200);
        }
        if (action === "delete") {
          if (!db.remove(name, version)) return send(409);
          if (mayApprove) remote?.invalidate(name);
        } else if (action === "update") {
          const a = parseAccount(account);
          if (!a.pass) {
            if (a.login !== account.login || a.user !== account.user)
              return send(422);
            a.pass = account.pass;
          }
          // An address-only change does not grant password access to another
          // login host. Preserve existing grants only if all other fields match.
          const serviceOnly =
            account.autofill &&
            a.serviceUrl !== account.serviceUrl &&
            body.pass === "" &&
            a.folder === account.folder &&
            a.login === account.login &&
            a.user === account.user &&
            JSON.stringify(a.mcpApproved) ===
              JSON.stringify(account.mcpApproved);
          if (body.requireServiceOnly === true && !serviceOnly)
            return send(409);
          if (serviceOnly) {
            if (a.serviceUrl) account.serviceUrl = a.serviceUrl;
            else delete account.serviceUrl;
            recordEvent(account, "web", "updated");
            db.save(name, account, version);
            return send(200);
          }
          a.audit = account.audit;
          recordEvent(a, "web", "updated");
          if (account.runners?.length) recordEvent(a, "web", "runnerRevoked");
          if (approved(a, time) !== approved(account, time))
            recordEvent(a, "web", approved(a, time) ? "approved" : "revoked");
          if (account.state) recordEvent(a, "web", "reset");
          db.save(name, a, version);
          if (mayApprove) remote?.invalidate(name);
        } else return send(400);
      }
      return send(200);
    } catch (error) {
      if (error instanceof StalePreview) return send(409);
      send(archiveRequest && error instanceof RangeError ? 413 : 400);
    }
  });
}

if (import.meta.main) {
  process.umask(0o077);
  const { root, key, label } = vaultPaths();
  const db = open(join(root, "vault.sqlite"), key);
  const secret = await password({
    message: "이번 실행의 관리 비밀번호 (12자 이상)",
    validate: (s) => s.trim().length >= 12,
  });
  const server = adminServer(db, secret, Date.now, label);
  server.listen(4317, "127.0.0.1", () => console.log("http://127.0.0.1:4317"));
}
