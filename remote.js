import { randomBytes, createHash } from "node:crypto";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import {
  mcpAuthRouter,
  getOAuthProtectedResourceMetadataUrl,
} from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidTokenError,
  InvalidRequestError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcp } from "./mcp.js";
import { listFromBroker } from "./broker.js";

const random = () => randomBytes(32).toString("hex");
const digest = (s) => createHash("sha256").update(s).digest("hex");
const minute = 60000,
  week = 7 * 86400000;
function callback(uri) {
  const u = new URL(uri);
  return (
    u.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) &&
    !u.username &&
    !u.password &&
    !u.search &&
    !u.hash &&
    /^\/(?:oauth\/)?callback(?:\/[A-Za-z0-9_-]{1,128})?$/.test(u.pathname)
  );
}
export function remoteMcp(origin, socket, now = Date.now) {
  const issuer = new URL(origin),
    resource = new URL("/mcp", issuer);
  const clients = new Map(),
    pending = new Map(),
    codes = new Map(),
    devices = new Map();
  function prune() {
    for (const map of [clients, pending, codes, devices])
      for (const [k, v] of map)
        if (v.until <= now()) {
          if (map === devices) revoke(v);
          else map.delete(k);
        }
  }
  const byToken = (token, field) => {
    prune();
    const hash = digest(token);
    return [...devices.values()].find((d) => d[field] === hash);
  };
  function issue(d) {
    const access = random(),
      refresh = random();
    d.access = digest(access);
    d.refresh = digest(refresh);
    d.accessUntil = Math.min(now() + 15 * minute, d.until);
    return {
      access_token: access,
      token_type: "Bearer",
      expires_in: Math.floor((d.accessUntil - now()) / 1000),
      refresh_token: refresh,
      scope: "qa",
    };
  }
  function lookup(client, code) {
    prune();
    const item = codes.get(digest(code));
    if (!item || item.clientId !== client.client_id)
      throw new InvalidGrantError("Invalid code");
    return item;
  }
  const provider = {
    clientsStore: {
      async getClient(id) {
        prune();
        return clients.get(id)?.info;
      },
      async registerClient(info) {
        prune();
        if (
          clients.size >= 256 ||
          info.redirect_uris.length !== 1 ||
          !callback(info.redirect_uris[0])
        )
          throw new InvalidClientMetadataError("Use a loopback callback");
        clients.set(info.client_id, {
          info,
          until: now() + week + 10 * minute,
        });
        return info;
      },
    },
    async authorize(client, params, res) {
      prune();
      if (
        !callback(params.redirectUri) ||
        !new URL(params.redirectUri).port ||
        !params.state ||
        params.state.length > 1024 ||
        !/^[-_a-zA-Z0-9]{43}$/.test(params.codeChallenge) ||
        params.scopes.some((s) => s !== "qa") ||
        (params.resource && params.resource.href !== resource.href) ||
        pending.size >= 64
      )
        throw new InvalidRequestError("Invalid request");
      const id = random();
      pending.set(id, {
        clientId: client.client_id,
        clientName: (client.client_name || "MCP").slice(0, 64),
        params,
        until: now() + 5 * minute,
      });
      res.redirect(303, "/#connect=" + id);
    },
    async challengeForAuthorizationCode(client, code) {
      return lookup(client, code).params.codeChallenge;
    },
    async exchangeAuthorizationCode(client, code, _, redirect, target) {
      const item = lookup(client, code);
      codes.delete(digest(code));
      if (
        item.params.redirectUri !== redirect ||
        (target && target.href !== resource.href) ||
        devices.size >= 32
      )
        throw new InvalidGrantError("Invalid grant");
      const d = {
        id: random(),
        clientId: item.clientId,
        label: item.label,
        account: item.account,
        accounts: item.accounts,
        created: now(),
        until: now() + week,
      };
      devices.set(d.id, d);
      return issue(d);
    },
    async exchangeRefreshToken(client, token, scopes, target) {
      const d = byToken(token, "refresh");
      if (
        !d ||
        d.clientId !== client.client_id ||
        scopes?.some((s) => s !== "qa") ||
        (target && target.href !== resource.href)
      )
        throw new InvalidGrantError("Invalid grant");
      return issue(d);
    },
    async verifyAccessToken(token) {
      const d = byToken(token, "access");
      if (!d || d.accessUntil <= now())
        throw new InvalidTokenError("Expired or revoked");
      return {
        token,
        clientId: d.clientId,
        expiresAt: Math.floor(d.accessUntil / 1000),
        scopes: ["qa"],
        resource,
        extra: { id: d.id },
      };
    },
    async revokeToken(client, { token }) {
      const d = byToken(token, "access") || byToken(token, "refresh");
      if (d && d.clientId === client.client_id) revoke(d);
    },
  };
  function revoke(d) {
    devices.delete(d.id);
  }
  const app = createMcpExpressApp({ allowedHosts: [issuer.hostname] });
  app.disable("x-powered-by");
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: issuer,
      resourceServerUrl: resource,
      scopesSupported: ["qa"],
      resourceName: "RelayVault QA",
    }),
  );
  app.post(
    "/mcp",
    requireBearerAuth({
      verifier: provider,
      expectedResource: resource,
      resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resource),
    }),
    async (req, res) => {
      const d = devices.get(req.auth.extra.id);
      if (!d) return res.sendStatus(401);
      const check = () => {
        if (byToken(req.auth.token, "access") !== d || d.accessUntil <= now())
          throw Error("Revoked");
      };
      const names = async () => {
        check();
        const rows = await listFromBroker(socket);
        check();
        return rows.filter((r) => d.accounts.includes(r.account));
      };
      const server = createMcp(names);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.once("close", () => server.close().catch(() => {}));
      try {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } catch {
        if (!res.headersSent) res.sendStatus(400);
        else res.end();
      }
    },
  );
  app.use((_req, res) => res.status(405).end());
  app.use((_err, _req, res, _next) => res.status(400).end());
  return {
    route(req, res) {
      if (
        !/^\/(?:mcp|authorize|register|token|revoke|\.well-known\/oauth-(?:authorization-server|protected-resource\/mcp))(?:\?|$)/.test(
          req.url,
        )
      )
        return false;
      if (req.headers.origin && req.headers.origin !== issuer.origin) {
        res.writeHead(403).end();
        return true;
      }
      delete req.headers["x-forwarded-for"];
      delete req.headers.forwarded;
      app(req, res);
      return true;
    },
    reset() {
      for (const d of devices.values()) revoke(d);
      pending.clear();
      codes.clear();
      clients.clear();
    },
    invalidate(account) {
      for (const d of devices.values())
        if (d.accounts.includes(account)) revoke(d);
      for (const [id, c] of codes)
        if (c.accounts.includes(account)) codes.delete(id);
    },
    async manage(action, body, active) {
      prune();
      if (action === "remoteList")
        return {
          url: resource.href,
          devices: [...devices.values()].map(
            ({ id, account, accounts, label, created, until }) => ({
              accounts,
              id,
              account,
              label,
              created,
              until,
            }),
          ),
        };
      if (action === "remoteRevoke") {
        const d = devices.get(body.id);
        if (!d) throw Error();
        revoke(d);
        return {};
      }
      const item = pending.get(body.id);
      if (!item) throw Error();
      if (action === "remoteRequest")
        return {
          client: item.clientName,
          callback: item.params.redirectUri,
          accounts: await listFromBroker(socket),
        };
      const redirect = new URL(item.params.redirectUri);
      redirect.searchParams.set("state", item.params.state);
      if (action === "remoteDeny")
        redirect.searchParams.set("error", "access_denied");
      else if (action === "remoteApprove") {
        const rows = await listFromBroker(socket);
        const a = rows.find((r) => r.account === body.account);
        if (
          !active() ||
          !a ||
          pending.get(body.id) !== item ||
          item.until <= now() ||
          typeof body.label !== "string" ||
          !body.label.trim() ||
          body.label.length > 64 ||
          a.loginUrl !== body.loginUrl ||
          body.control ||
          body.allowLogin
        )
          throw Error();
        const extra = body.extra ?? [];
        if (
          !Array.isArray(extra) ||
          extra.length > 31 ||
          (body.run !== undefined && body.run !== false)
        )
          throw Error();
        const accounts = [a.account];
        for (const e of extra) {
          if (
            !rows.some(
              (r) => r.account === e.account && r.loginUrl === e.loginUrl,
            ) ||
            accounts.includes(e.account)
          )
            throw Error();
          accounts.push(e.account);
        }
        const code = random();
        codes.set(digest(code), {
          ...item,
          label: body.label.trim(),
          account: a.account,
          accounts,
          until: now() + minute,
        });
        redirect.searchParams.set("code", code);
      } else throw Error();
      pending.delete(body.id);
      return { redirect: redirect.href };
    },
  };
}
