// Private Unix socket. The caller is authorized to use the site session,
// never to choose a destination, obtain the service token or read a password.
import { createServer, request } from "node:http";
import { createHash } from "node:crypto";
import { chmodSync, unlinkSync } from "node:fs";
import { request as https } from "node:https";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { once } from "node:events";
import { authorization, loginPolicy } from "./web-login.js";
import { validateOrigin, serviceOrigin } from "./account.js";

import {
  inspectAccount,
  listAccounts,
  login,
  privateWebLogin,
} from "./agent-login.js";

export const socketPath = "/run/relayvault-login/login.sock";
// Bind a prepared profile to both approved addresses without letting the
// socket client supply a navigation target. Only the vault sets these URLs.
function siteTag({ loginUrl, serviceUrl }) {
  return createHash("sha256")
    .update(JSON.stringify([loginUrl, serviceUrl]))
    .digest("hex");
}
const webStages = new Set([
  "authorization",
  "form",
  "grant",
  "submit",
  "callback",
  "session",
  "routing",
  "rejected",
  "additional-auth",
]);
async function resolveSite(host) {
  if (isIP(host) || host.startsWith("[")) throw Error();
  const { address } = await lookup(host, { family: 4 });
  validateOrigin(new URL("https://" + address));
  return address;
}

// Resolve once, retain TLS hostname validation and never follow redirects.
export async function sendForm(req, address) {
  const headers = await req.allHeaders();
  return new Promise((resolve, reject) => {
    const call = https(
      req.url(),
      {
        agent: false,
        method: req.method(),
        family: 4,
        lookup: (_host, _opts, done) => done(null, address, 4),
        headers: {
          ...headers,
          "accept-encoding": "identity",
          connection: "close",
        },
      },
      (res) => {
        const parts = [];
        let bytes = 0;
        res.on("error", reject);
        res.on("data", (c) => {
          if ((bytes += c.length) > 2097152) res.destroy(Error());
          else parts.push(c);
        });
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            body: Buffer.concat(parts),
            headers: res.headers,
          }),
        );
      },
    );
    call.on("error", reject);
    call.setTimeout(8000, () => call.destroy(Error()));
    call.end(req.postDataBuffer() ?? undefined);
  });
}
export async function isolatedLogin(
  account,
  options,
  {
    chromium,
    resolve = resolveSite,
    send = sendForm,
    request,
    selected,
    auto,
    expectedSite,
  },
) {
  const { loginUrl, serviceUrl } = await inspectAccount(account, options);
  if (
    expectedSite !== undefined &&
    expectedSite !== siteTag({ loginUrl, serviceUrl })
  )
    throw Error();
  if (
    selected &&
    (selected.loginUrl !== loginUrl || selected.serviceUrl !== serviceUrl)
  )
    throw Error();
  if (
    request !== undefined &&
    (!serviceUrl ||
      typeof request !== "string" ||
      request.length > 8192 ||
      !authorization(request, loginPolicy(loginUrl, serviceUrl)))
  )
    throw Error();
  const url = new URL(loginUrl);
  validateOrigin(url);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.href !== url.origin + url.pathname
  )
    throw Error();
  const address = await resolve(url.hostname);
  const serviceHost = serviceUrl
    ? new URL(serviceOrigin(serviceUrl)).hostname
    : null;
  const other = serviceHost && serviceHost !== url.hostname;
  const mainAddress = other ? await resolve(serviceHost) : address;
  const mainRule = other ? ", MAP " + serviceHost + " " + mainAddress : "";
  const browser = await chromium.launch({
    channel: options.privateChannel ?? "chrome",
    chromiumSandbox: true,
    timeout: 12000,
    args: [
      "--no-proxy-server",
      "--disable-background-networking",
      "--disable-quic",
      "--host-resolver-rules=MAP " +
        url.hostname +
        " " +
        address +
        mainRule +
        ", MAP * ~NOTFOUND",
    ],
  });
  try {
    if (serviceUrl)
      return await privateWebLogin(
        browser,
        account,
        loginUrl,
        serviceUrl,
        options,
        (req) =>
          send(
            req,
            new URL(req.url()).hostname === serviceHost ? mainAddress : address,
          ),
        request,
        auto,
      );
    const context = await browser.newContext({
      javaScriptEnabled: false,
      serviceWorkers: "block",
      acceptDownloads: false,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    let phase = 0;
    const issued = new Set();
    const done = Promise.withResolvers();
    await context.route("**/*", async (route) => {
      const req = route.request(),
        target = new URL(req.url());
      const main =
        req.isNavigationRequest() && req.frame() === page.mainFrame();
      if (
        !main ||
        target.origin !== url.origin ||
        target.username ||
        target.password
      )
        return route.abort();
      if (phase === 0 && req.method() === "GET" && target.href === loginUrl)
        phase = 1;
      else if (
        phase === 1 &&
        req.method() === "POST" &&
        !req.redirectedFrom() &&
        target.search === ""
      )
        phase = 2;
      else return route.abort();
      try {
        // No automatic redirect following, in particular no forwarded POST body.
        const { status, headers, body } = await send(req, address);
        const filtered = {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": "default-src 'none'; form-action 'self'",
        };
        if (headers["set-cookie"])
          filtered["set-cookie"] = headers["set-cookie"].join("\n");
        if (phase === 1) {
          if (status !== 200 || !/^text\/html/i.test(headers["content-type"]))
            throw Error();
          return await route.fulfill({ status, body, headers: filtered });
        }
        if (![200, 302, 303].includes(status)) throw Error();
        if (
          headers.location &&
          new URL(headers.location, target).origin !== url.origin
        )
          throw Error();
        if (!headers["set-cookie"]) throw Error();
        for (const field of headers["set-cookie"]) {
          const i = field.indexOf("=");
          if (i > 0) issued.add(field.slice(0, i).trim());
        }
        const committed = page
          .waitForEvent("framenavigated", {
            predicate: (frame) => frame === page.mainFrame(),
            timeout: 8000,
          })
          .catch(() => null);
        await route.fulfill({ status: 200, body: "", headers: filtered });
        done.resolve(!!(await committed));
      } catch {
        done.resolve(false);
        await route.abort().catch(() => {});
      }
    });
    await login(page, account, options);
    const ok = await Promise.race([
      done.promise,
      new Promise((r) => setTimeout(() => r(false), 10000).unref()),
    ]);
    if (!ok) throw Error();
    await page.waitForURL((u) => u.href !== "about:blank", {
      waitUntil: "load",
    });
    const cookies = (await context.cookies()).filter(
      (c) =>
        issued.has(c.name) &&
        c.secure &&
        c.httpOnly &&
        c.domain === url.hostname &&
        !c.partitionKey &&
        c.path === "/",
    );
    if (!cookies.length) throw Error();
    if ((await inspectAccount(account, options)).loginUrl !== loginUrl)
      throw Error();
    return {
      origin: url.origin,
      cookies: cookies.map(({ name, value, sameSite }) => ({
        name,
        value,
        sameSite,
      })),
    };
  } finally {
    await browser.close();
  }
}

export async function serveIsolated(path, options, dependencies) {
  let busy = false;
  const server = createServer(
    { maxHeaderSize: 1024, requestTimeout: 5000 },
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Connection", "close");
      try {
        const continuation = /^\/continue\/([a-zA-Z0-9_-]{1,64})$/.exec(
          req.url,
        )?.[1];
        const length = Number(req.headers["content-length"]);
        if (
          req.method !== "POST" ||
          (continuation
            ? !(
                length > 0 &&
                length <= 8192 &&
                req.headers["content-type"] === "text/plain"
              )
            : req.headers["content-length"] !== "0") ||
          req.headers["transfer-encoding"] ||
          req.headers.origin
        )
          throw Error();
        if (req.url === "/accounts")
          return res.end(JSON.stringify(await listAccounts(options)));
        const start = /^\/(auto|login)\/([a-zA-Z0-9_-]{1,64})$/.exec(req.url);
        const name = continuation ?? start?.[2];
        if (!name || busy) throw Error();
        busy = true;
        try {
          const args = {
            ...dependencies,
            auto: start?.[1] === "auto",
            expectedSite: req.headers["if-match"],
          };
          if (continuation) {
            let text = "";
            req.setEncoding("utf8");
            for await (const chunk of req) text += chunk;
            args.request = text;
          }
          res.end(JSON.stringify(await isolatedLogin(name, options, args)));
        } finally {
          busy = false;
        }
      } catch (error) {
        if (webStages.has(error?.stage))
          res.setHeader("X-Login-Stage", error.stage);
        res.writeHead(403).end();
      }
    },
  );
  server.maxConnections = 8;
  server.listen(path);
  await once(server, "listening");
  chmodSync(path, 0o660);
  return server;
}
export function exchange(path, socket = socketPath, body = "", selected) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(Error("Login unavailable"));
    const req = request(
      {
        socketPath: socket,
        path,
        method: "POST",
        agent: false,
        headers: {
          "Content-Length": Buffer.byteLength(body),
          ...(selected ? { "If-Match": siteTag(selected) } : {}),
          ...(body ? { "Content-Type": "text/plain" } : {}),
        },
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          data += c;
          if (data.length > 1048576) res.destroy(Error());
        });
        res.on("error", fail);
        res.on("end", () => {
          try {
            if (res.statusCode !== 200) {
              const stage = res.headers["x-login-stage"];
              if (webStages.has(stage))
                return reject(
                  Object.assign(Error("Login unavailable"), { stage }),
                );
              throw Error();
            }
            resolve(JSON.parse(data));
          } catch {
            fail();
          }
        });
      },
    );
    req.on("error", fail);
    req.setTimeout(body ? 55000 : 40000, () => req.destroy(Error()));
    req.end(body);
  });
}
if (import.meta.main) {
  process.umask(0o077);
  try {
    unlinkSync(socketPath);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const { chromium } = await import("playwright");
  await serveIsolated(
    socketPath,
    { tokenFile: "/etc/relayvault-login/t3.rvtoken" },
    { chromium },
  );
}
