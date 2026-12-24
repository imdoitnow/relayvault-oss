import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { chromium } from "playwright";
import { localService } from "./scripts/pc-service.mjs";
import { registration } from "./scripts/pc-client.mjs";
import { initializePassword, passwordStore } from "./credentials.js";
import { init, open } from "./vault.js";
import { browserMcp } from "./scripts/browser-mcp.mjs";
import {
  addTestAccount,
  approveDevice,
  pcBroker,
  setGrants,
  revokeDevice,
} from "./scripts/pc-broker.mjs";

const owner = "S-1-5-21-123-456-789-1010",
  agent = "S-1-5-21-123-456-789-1011";
const loginUrl = "https://pc.example/login";
const selected = { account: "member", loginUrl };
const list = { op: "list" };
const login = { op: "login", account: "member", selected };
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "pc-test-"));
  const key = join(root, "key"),
    file = join(root, "vault.sqlite");
  init(key);
  let db = open(file, key);
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  for (const name of ["member", "admin"])
    addTestAccount(db, name, loginUrl, name, "test-pc-password");
  return {
    root,
    db,
    file,
    restart() {
      db.close();
      db = open(file, key);
      return db;
    },
  };
}

test("PC denies same user, stale pairing, unapproved aliases and destination overrides", async (t) => {
  const f = fixture(t);
  let db = f.db;
  let now = Date.now();
  const run = () => pcBroker(db, owner, agent, {}, () => now);
  assert.throws(run);
  assert.throws(() => approveDevice(db, owner, owner));
  assert.throws(() =>
    approveDevice(db, owner, owner.replace("-1010", "-01010")),
  );
  assert.throws(() =>
    addTestAccount(db, "other", "http://127.0.0.1/", "u", "p"),
  );
  approveDevice(db, owner, agent, now);
  assert.throws(() => pcBroker(db, owner, agent + "2", {}));
  assert.deepEqual(await run()(list), []);
  const controller = new AbortController();
  const stopped = pcBroker(db, owner, agent, { signal: controller.signal });
  controller.abort();
  await assert.rejects(stopped(list));
  await assert.rejects(run()(login));
  setGrants(db, ["member"], now);
  db = f.restart();
  assert.ok(!readFileSync(f.file).includes("test-pc-password"));
  const work = run();
  assert.deepEqual(await work(list), [selected]);
  for (const bad of [
    { op: "credentials" },
    { ...login, request: "https://evil.example/" },
    { ...login, selected: { ...selected, loginUrl: "https://evil.example/" } },
    { ...login, account: "admin" },
  ])
    await assert.rejects(work(bad));
  setGrants(db, [], now);
  await assert.rejects(work(login));
  revokeDevice(db);
  await assert.rejects(work(list));
  approveDevice(db, owner, agent, now);
  await assert.rejects(work(list));
  assert.deepEqual(await run()(list), []);
  const fresh = run();
  now += 86400000;
  await assert.rejects(fresh(list));
});

test("PC vault to isolated Chrome to MCP work browser with loopback test site", async (t) => {
  const { root, db } = fixture(t);
  approveDevice(db, owner, agent);
  setGrants(db, ["member"]);
  let submitted = 0,
    authenticated = 0;
  const site = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/login") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end(
        '<form method="post" action="/auth"><input name=user><input type=password name=pass></form>',
      );
    }
    if (req.method === "POST" && req.url === "/auth") {
      let data = "";
      for await (const chunk of req) data += chunk;
      if (data === "user=member&pass=test-pc-password") {
        submitted++;
        res.writeHead(302, {
          "Set-Cookie": "session=pc-test-session; Secure; HttpOnly; Path=/",
          location: "/",
        });
        return res.end();
      }
    }
    if (req.url === "/" && req.headers.cookie === "session=pc-test-session") {
      authenticated++;
      return res.end("signed in");
    }
    res.writeHead(401);
    res.end();
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  t.after(() => site.close());
  // Only this test routes the reserved HTTPS hostname to an ephemeral HTTP fixture.
  async function send(req) {
    const url = new URL(req.url());
    assert.equal(url.origin, "https://pc.example");
    const res = await fetch(
      "http://127.0.0.1:" + site.address().port + url.pathname,
      {
        method: req.method(),
        redirect: "manual",
        body: req.postDataBuffer() ?? undefined,
        headers: { cookie: (await req.allHeaders()).cookie ?? "" },
      },
    );
    const headers = Object.fromEntries(res.headers);
    if (res.headers.has("set-cookie"))
      headers["set-cookie"] = res.headers.getSetCookie();
    return { status: res.status, headers, body: await res.text() };
  }
  const channel = process.env.RELAY_BROWSER_CHANNEL || "chrome";
  const worker = localService(db, { verify: () => false }, owner, agent, {
    chromium,
    channel,
    resolve: async () => "203.0.113.1",
    send,
  });
  const mcp = browserMcp(root, { windows: true, worker });
  const client = new Client({ name: "pc-check", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.connect(a);
  await client.connect(b);
  t.after(() => client.close());
  async function call(name) {
    const result = await client.callTool({
      name,
      arguments: name === "list_accounts" ? {} : { account: "member" },
    });
    assert.doesNotMatch(
      JSON.stringify(result),
      /test-pc-password|pc-test-session/,
    );
    return result;
  }
  assert.deepEqual((await call("list_accounts")).structuredContent.accounts, [
    selected,
  ]);
  const prep = JSON.parse(
    (await call("prepare_login")).content[0].text,
  ).browser;
  mkdirSync(prep.userDataDir, { mode: 0o700 });
  const ctx = await chromium.launchPersistentContext(prep.userDataDir, {
    channel,
    chromiumSandbox: true,
    args: prep.args,
  });
  try {
    await ctx.route("**/*", async (route) => {
      const req = route.request();
      if (req.method() !== "GET" || req.url() !== "https://pc.example/")
        return route.abort();
      return route.fulfill(await send(req));
    });
    assert.equal(
      JSON.parse((await call("login")).content[0].text).status,
      "submitted",
    );
    assert.equal(submitted, 1);
    assert.equal(authenticated, 1);
    assert.match(await ctx.pages()[0].locator("body").innerText(), /signed in/);
    revokeDevice(db);
    assert.ok((await call("list_accounts")).isError);
    assert.equal(submitted, 1);
  } finally {
    await ctx.close();
  }
});

test("revocation before session handoff discards the result and stale grants cannot return", async (t) => {
  const { db } = fixture(t);
  approveDevice(db, owner, agent);
  const previous = db.services()[0].id;
  setGrants(db, ["member"]);
  const worker = pcBroker(db, owner, agent, {
    chromium,
    channel: process.env.RELAY_BROWSER_CHANNEL || "chrome",
    resolve: async () => "203.0.113.1",
    send: async (req) => {
      if (req.method() === "GET")
        return {
          status: 200,
          headers: { "content-type": "text/html" },
          body: '<form method="post" action="/auth"><input name=user><input name=pass type=password></form>',
        };
      revokeDevice(db);
      approveDevice(db, owner, agent);
      return {
        status: 200,
        headers: {
          "set-cookie": ["session=discard; Secure; HttpOnly; Path=/"],
        },
        body: "",
      };
    },
  });
  await assert.rejects(worker(login));
  assert.notEqual(db.services()[0].id, previous);
  assert.throws(() => setGrants(db, ["member"], Date.now(), previous));
  assert.throws(() => revokeDevice(db, previous));
  assert.deepEqual(await pcBroker(db, owner, agent, {})(list), []);
});

test("virtual service requires independent management approval and survives restart", async (t) => {
  const f = fixture(t),
    owner = "S-1-5-80-111-222-333-444-555";
  const path = join(f.root, "admin.scrypt"),
    password = "fixture-management-only";
  initializePassword(path, password);
  let now = Date.now();
  const connect = (db) =>
    localService(db, passwordStore(path), owner, agent, {}, () => now);
  let run = connect(f.db);
  const admin = (change) => run({ op: "manage", password, change });
  await assert.rejects(run(list));
  for (let n = 0; n < 5; n++)
    await assert.rejects(
      run({ op: "manage", password: "wrong", change: { action: "approve" } }),
    );
  await assert.rejects(admin({ action: "approve" }));
  now += 60001;
  const state = await admin({ action: "approve" });
  assert.deepEqual(await run(list), []);
  assert.doesNotMatch(
    JSON.stringify(state),
    /test-pc-password|fixture-management-only/,
  );
  await admin({
    action: "add",
    name: "fixture",
    login: loginUrl,
    user: "stub",
    pass: "stub-password",
  });
  await admin({ action: "grant", id: state.device.id, names: ["member"] });
  run = connect(f.restart());
  assert.deepEqual(await run(list), [selected]);
  await assert.rejects(
    run({
      op: "manage",
      change: { action: "grant", id: state.device.id, names: ["admin"] },
    }),
  );
  await assert.rejects(
    run({
      op: "login",
      account: "admin",
      selected: { ...selected, account: "admin" },
    }),
  );
  await admin({ action: "remove", name: "fixture" });
  await admin({ action: "revoke" });
  await assert.rejects(run(list));
});
test("service registration preserves unrelated and conflicting MCP entries", () => {
  const remote = { name: "relayvault-browser" };
  const own = {
    name: "relayvault-pc",
    transport: {
      type: "stdio",
      command: "node.exe",
      args: ["pc-client.mjs", "serve"],
    },
  };
  const check = (rows, remove = false) =>
    registration(rows, "node.exe", "pc-client.mjs", remove);
  assert.deepEqual(check([remote]), [
    "mcp",
    "add",
    "relayvault-pc",
    "--",
    "node.exe",
    "pc-client.mjs",
    "serve",
  ]);
  assert.deepEqual(check([remote, own]), []);
  assert.deepEqual(check([remote, own], true), [
    "mcp",
    "remove",
    "relayvault-pc",
  ]);
  for (const remove of [true, false])
    assert.throws(() =>
      check(
        [{ ...own, transport: { ...own.transport, command: "other" } }],
        remove,
      ),
    );
});

test("standalone PC auto keeps cross-origin logins bound to OAuth", async (t) => {
  const { db } = fixture(t);
  const serviceUrl = "https://service.example.org/";
  addTestAccount(db, "cross", loginUrl, "fixture", "fixture-only", serviceUrl);
  approveDevice(db, owner, agent);
  setGrants(db, ["cross"]);
  const worker = pcBroker(db, owner, agent, {});
  const [target] = await worker(list);
  const op = { op: "login", account: "cross", selected: target };
  await assert.rejects(worker(op));
  assert.deepEqual(await worker({ ...op, auto: true }), { next: "oauth" });
  await assert.rejects(worker({ ...op, auto: true, request: loginUrl }));
  assert.equal(db.services()[0].recent, undefined);
});
