// Trusted Node runner only. The token and credentials never enter MCP.
import { request } from "node:http";
import {
  openSync,
  fstatSync,
  readFileSync,
  closeSync,
  constants,
  lstatSync,
} from "node:fs";
import { isAbsolute, dirname } from "node:path";
import { serviceBinding } from "./client-origin.js";
import { loginForm } from "./extension/form.js";
import { checkChallenge, webSession } from "./web-login.js";

const contexts = new WeakMap();
const denied = () =>
  new Error(
    "RelayVault: check runner access, login URL, form and expiry. Do not retry automatically.",
  );
function token(path) {
  if (!path || !isAbsolute(path)) throw denied();
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const s = fstatSync(fd);
    const privateFile = s.uid === process.getuid() && !(s.mode & 0o077);
    if (!s.isFile() || !privateFile || s.size > 416) throw denied();
    const secret = readFileSync(fd, "utf8").trim();
    if (!/^rv1_[0-9a-f]{64}$/.test(secret)) serviceBinding(secret);
    return secret;
  } finally {
    closeSync(fd);
  }
}
async function serviceRequest(
  binding,
  action,
  { account, loginUrl, serviceUrl, client },
) {
  const { secret, origin } = serviceBinding(binding);
  if (
    !secret.startsWith("rv2_") ||
    !["list", "inspect", "login", "identity"].includes(action)
  )
    throw denied();
  // Older servers validate client strictly but ignore new request fields.
  const activeVersion = client?.active;
  if (activeVersion !== undefined) {
    client = { ...client };
    delete client.active;
  }
  const res = await fetch(origin + "/service", {
    method: "POST",
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(8000),
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + secret,
    },
    body: JSON.stringify({
      action,
      account,
      loginUrl,
      serviceUrl,
      client,
      activeVersion,
    }),
  });
  if (!res.ok) throw denied();
  return res.json();
}
export async function serviceIdentity(binding) {
  return serviceRequest(binding, "identity", {});
}
export async function listAccounts({
  client,
  credential,
  tokenFile = process.env.RELAY_TOKEN_FILE,
} = {}) {
  try {
    const rows = await serviceRequest(
      credential ? credential() : token(tokenFile),
      "list",
      { client },
    );
    return rows.map(({ account, loginUrl, serviceUrl }) => ({
      account,
      loginUrl,
      ...(serviceUrl ? { serviceUrl } : {}),
    }));
  } catch {
    throw denied();
  }
}
async function query(
  name,
  action,
  {
    tokenFile = process.env.RELAY_TOKEN_FILE,
    localQuery,
    credential,
    socket = "/srv/relayvault-pilot/ipc/runner/exec.sock",
    loginUrl,
    serviceUrl,
  } = {},
) {
  try {
    if (
      typeof name !== "string" ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(name) ||
      (!credential && !isAbsolute(socket))
    )
      throw denied();
    // Only an in-process owner can supply this function. Never accept it from IPC.
    if (typeof localQuery === "function")
      return await localQuery(name, action, { loginUrl, serviceUrl });
    const secret = credential ? credential() : token(tokenFile);
    if (credential && !secret.startsWith("rv2_")) throw denied();
    if (secret.startsWith("rv2_"))
      return await serviceRequest(secret, action, {
        account: name,
        loginUrl,
        serviceUrl,
      });
    const dir = lstatSync(dirname(socket)),
      sock = lstatSync(socket);
    if (
      !dir.isDirectory() ||
      dir.mode & 0o022 ||
      !sock.isSocket() ||
      sock.uid !== dir.uid
    )
      throw denied();
    return await new Promise((resolve, reject) => {
      const fail = () => reject(denied());
      const req = request(
        {
          socketPath: socket,
          path: "/automation/" + name,
          method: "POST",
          agent: false,
          headers: {
            "Content-Length": 0,
            Authorization: "Bearer " + secret,
            "X-Relay-Action": action,
          },
        },
        (res) => {
          let data = "";
          res.setEncoding("utf8");
          res.on("error", fail);
          res.on("data", (chunk) => {
            data += chunk;
            if (data.length > 65536) res.destroy(denied());
          });
          res.on("end", () => {
            try {
              if (res.statusCode !== 200) throw denied();
              resolve(JSON.parse(data));
            } catch {
              fail();
            }
          });
        },
      );
      req.on("error", fail);
      req.setTimeout(5000, () => req.destroy(denied()));
      req.end();
    });
  } catch {
    throw denied();
  }
}
export async function inspectAccount(account, options) {
  const { loginUrl, serviceUrl } = await query(account, "inspect", options);
  return { account, loginUrl, ...(serviceUrl ? { serviceUrl } : {}) };
}
export async function privateWebLogin(
  browser,
  account,
  loginUrl,
  serviceUrl,
  options,
  send,
  request,
  auto,
) {
  const session = await webSession(
    browser,
    loginUrl,
    serviceUrl,
    () => query(account, "login", { ...options, loginUrl, serviceUrl }),
    send,
    request,
    auto,
  );
  const current = await inspectAccount(account, options);
  if (current.loginUrl !== loginUrl || current.serviceUrl !== serviceUrl)
    throw denied();
  return session;
}
export async function login(page, account, options) {
  const context = page.context();
  if (contexts.has(context))
    throw new Error("Use a fresh browser context for each login.");
  contexts.set(context, account);
  try {
    const { loginUrl, serviceUrl } = await inspectAccount(account, options);
    if (page.url() === "about:blank")
      await page.goto(loginUrl, { waitUntil: "domcontentloaded" });
    await checkChallenge(page);
    if (
      page.url() !== loginUrl ||
      !(await page.evaluate(loginForm, { expected: loginUrl }))
    )
      throw denied();
    const pair = await query(account, "login", {
      ...options,
      loginUrl,
      serviceUrl,
    });
    if (
      pair.login !== loginUrl ||
      page.url() !== loginUrl ||
      !(await page.evaluate(loginForm, { expected: loginUrl, pair }))
    )
      throw denied();
    return { account, status: "submitted" };
  } catch (error) {
    if (error?.stage === "additional-auth") throw error;
    throw denied();
  }
}

// This host supplies the page and retains ownership after form submission.
export async function serviceMcp(pageForAccount, options) {
  const { createMcp } = await import("./mcp.js");
  return createMcp(
    () => listAccounts(options),
    pageForAccount &&
      (async (account) => {
        const rows = await listAccounts(options);
        if (!rows.some((row) => row.account === account)) throw denied();
        const page = await pageForAccount(account);
        if (page.url() !== "about:blank") throw denied();
        await login(page, account, options);
      }),
  );
}
