import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserMcp } from "./scripts/browser-mcp.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { serveIsolated, exchange } from "./isolated.js";
test("isolated broker rejects unsafe origins and releases only a scoped session", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rv-iso-")),
    tokenFile = join(dir, "token"),
    socket = join(dir, "socket");
  writeFileSync(
    tokenFile,
    "rv2_" +
      "a".repeat(32) +
      "_" +
      "b".repeat(64) +
      "@https://vault.example.org",
    {
      mode: 0o600,
    },
  );
  let mode = "ok",
    reveals = 0;
  const loginUrl = "https://site.example/login";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://vault.example.org/service");
    const { account, action } = JSON.parse(init.body);
    if (action === "list") return Response.json([{ account: "qa", loginUrl }]);
    if (account !== "qa") return new Response("", { status: 403 });
    if (action === "inspect") return Response.json({ account, loginUrl });
    assert.equal(action, "login");
    reveals++;
    return Response.json({
      login: loginUrl,
      user: ["single", "unexpected-user"].includes(mode) ? "" : "member",
      pass: "fake-password",
    });
  });
  const server = await serveIsolated(
    socket,
    { tokenFile },
    {
      chromium,
      resolve: async () => "203.0.113.1",
      send: async (r) => {
        if (r.method() === "GET")
          return {
            status: 200,
            headers: { "content-type": "text/html" },
            body: ["single", "missing-user", "reset"].includes(mode)
              ? `<form method="post" action="/login"><input type=password name=password autocomplete="${mode === "reset" ? "new-password" : "current-password"}"><button>Login</button></form>`
              : '<form method="post" action="' +
                (mode === "wrong" ? "https://other.example/login" : "/home") +
                '"><input name=user><input type=password name=pass></form>',
          };
        assert.equal(await r.headerValue("origin"), "https://site.example");
        assert.equal(
          r.postData(),
          mode === "single"
            ? "password=fake-password"
            : "user=member&pass=fake-password",
        );
        return {
          status: mode === "redirect" ? 307 : 302,
          headers: {
            location: "/",
            "set-cookie": [
              "test=only; Secure; HttpOnly; Path=/",
              "unsafe=value; Path=/",
              "parent=no; Secure; HttpOnly; Domain=site.example; Path=/",
            ],
          },
        };
      },
    },
  );
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal((await exchange("/accounts", socket)).length, 1);
  for (const path of [
    "/login/other",
    "/login/qa?url=https://evil.example",
    "/token",
    "/login/../qa",
  ])
    await assert.rejects(exchange(path, socket));
  mode = "wrong";
  await assert.rejects(exchange("/login/qa", socket));
  assert.equal(reveals, 0);
  mode = "reset";
  await assert.rejects(exchange("/login/qa", socket));
  assert.equal(reveals, 0);
  for (mode of ["missing-user", "unexpected-user"])
    await assert.rejects(exchange("/login/qa", socket));
  mode = "single";
  assert.equal((await exchange("/login/qa", socket)).cookies[0].name, "test");
  mode = "redirect";
  await assert.rejects(exchange("/login/qa", socket));
  mode = "ok";
  const state = await exchange("/login/qa", socket);
  assert.equal(state.origin, "https://site.example");
  assert.deepEqual(
    state.cookies.map((c) => c.name),
    ["test"],
  );
  assert.doesNotMatch(JSON.stringify(state), /fake-password|rv2_|member/);

  const mcp = browserMcp(dir, { isolated: true, socket }),
    client = new Client({ name: "isolated-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.connect(a);
  await client.connect(b);
  t.after(() => client.close());
  const run = (name) => client.callTool({ name, arguments: { account: "qa" } });
  const prep = JSON.parse((await run("prepare_login")).content[0].text).browser;
  mkdirSync(prep.userDataDir, { mode: 0o700 });
  const ctx = await chromium.launchPersistentContext(prep.userDataDir, {
    channel: "chrome",
    chromiumSandbox: true,
    args: prep.args,
  });
  try {
    const requests = [];
    await ctx.route("**/*", (route) => {
      requests.push(route.request().method());
      return route.fulfill({ contentType: "text/html", body: "ready" });
    });
    const result = await run("login");
    assert.deepEqual(JSON.parse(result.content[0].text), {
      account: "qa",
      status: "submitted",
      verification: "required",
      flow: "cookies",
    });
    assert.doesNotMatch(
      JSON.stringify(result),
      /fake-password|only|rv2_|member/,
    );
    assert.deepEqual(requests, ["GET"]);
    assert.deepEqual(
      (await ctx.cookies()).map((c) => c.name),
      ["test"],
    );
  } finally {
    await ctx.close();
  }
});

test("OAuth via the isolated MCP keeps the code off MCP and rejects unregistered targets before any grant", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "rv-flow-")),
    socket = join(root, "broker");
  const loginUrl = "https://identity.example.org/",
    serviceUrl = "https://service.example.org/";
  const selected = { account: "fixture", loginUrl, serviceUrl };
  const start = (c) =>
    loginUrl +
    "authorize?" +
    new URLSearchParams({
      client_id: "client",
      redirect_uri: serviceUrl + "finish",
      state: "flowtest" + c,
      response_type: "code",
      scope: "read",
      code_challenge_method: "S256",
      code_challenge: c.repeat(43),
    });
  const work = start("b"),
    local = start("a");
  let grants = 0,
    submissions = 0,
    scenario;
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const body = JSON.parse(init.body);
    if (body.action === "list") return Response.json([selected]);
    if (body.action === "inspect") return Response.json(selected);
    if (
      body.action !== "login" ||
      body.serviceUrl !== serviceUrl ||
      body.loginUrl !== loginUrl
    )
      throw Error();
    grants++;
    return Response.json({
      login: loginUrl,
      user: "fixture",
      pass: "test-only",
    });
  });
  const server = await serveIsolated(
    socket,
    {
      credential: () =>
        "rv2_" +
        "a".repeat(32) +
        "_" +
        "b".repeat(64) +
        "@https://vault.example.org",
    },
    {
      chromium,
      resolve: async () => "192.0.2.1",
      send: async (req) => {
        const html = (s) => ({
          status: 200,
          headers: { "content-type": "text/html" },
          body: Buffer.from(s),
        });
        if (req.url() === loginUrl)
          return html(
            "<script>location.replace(" + JSON.stringify(local) + ")</script>",
          );
        if ([work, local].includes(req.url()))
          return html(
            `<form><input type=text><input type=password><button>Log in</button></form><script>document.querySelector("form").onsubmit=async e=>{e.preventDefault();await fetch('/submit',{method:'POST'});location.replace("${serviceUrl}finish?code=synthetic-auth&state=flowtestb")}</script>`,
          );
        if (req.url() === loginUrl + "submit") {
          submissions++;
          if (scenario === "rejected")
            return { ...html("test-only"), status: 401 };
          return html("ok");
        }
        throw Error();
      },
    },
  );
  t.after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  for (const bad of [
    work.replace("service.example.org", "another.example.org"),
    work.replace("identity.example.org", "other.example.org"),
    "x".repeat(8193),
  ])
    await assert.rejects(exchange("/continue/fixture", socket, bad));
  assert.equal(grants, 0);
  await assert.rejects(
    exchange("/auto/fixture", socket, "", {
      ...selected,
      serviceUrl: "https://changed.example.org/",
    }),
  );
  await assert.rejects(
    exchange(
      "/continue/fixture",
      socket,
      work.replace("scope=read", "scope=write"),
    ),
    { stage: "authorization" },
  );
  assert.equal(grants, 0);
  const client = new Client({ name: "work", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await browserMcp(root, { isolated: true, socket }).connect(a);
  await client.connect(b);
  t.after(() => client.close());
  for (const [browser, kind] of [
    [undefined, "storage"],
    [undefined, "cookie"],
    ["auto", "language"],
    ["oauth", "storage"],
    [undefined, "rejected"],
  ]) {
    scenario = kind;
    const before = grants;
    const r = await client.callTool({
      name: "prepare_login",
      arguments: { account: "fixture", browser },
    });
    const config = JSON.parse(r.content[0].text).browser;
    assert.equal(config.mode, browser ?? "auto");
    assert.equal(grants, before);
    mkdirSync(config.userDataDir, { mode: 0o700 });
    const ctx = await chromium.launchPersistentContext(config.userDataDir, {
      channel: "chrome",
      chromiumSandbox: true,
      args: config.args,
    });
    try {
      const page = ctx.pages()[0];
      await page.route("**/*", (route) => {
        const href = route.request().url();
        const html = (body) =>
          route.fulfill({ contentType: "text/html", body });
        if (href === loginUrl)
          return html(
            "<script>location.replace(" + JSON.stringify(work) + ")</script>",
          );
        if (href === work) return html("login");
        if (
          href ===
          serviceUrl + "finish?code=synthetic-auth&state=flowtestb"
        ) {
          const headers = { "content-type": "text/html" };
          if (kind === "cookie" || kind === "language")
            headers["set-cookie"] =
              (kind === "cookie" ? "sid=member" : "lang=en") +
              "; Secure; HttpOnly; Path=/";
          return route.fulfill({
            headers,
            body:
              "<script>" +
              (kind === "cookie"
                ? ""
                : "localStorage.setItem('role','member');") +
              "location.replace('/workspace')</script>",
          });
        }
        if (href === serviceUrl + "workspace") {
          if (kind === "cookie")
            return route
              .request()
              .headerValue("cookie")
              .then((value) =>
                html(value === "sid=member" ? "member" : "guest"),
              );
          return html(
            '<body><script>document.body.textContent=localStorage.role || "guest"</script>',
          );
        }
        return route.abort();
      });
      const submit = () =>
        client.callTool({ name: "login", arguments: { account: "fixture" } });
      const reply = await submit();
      assert.doesNotMatch(
        JSON.stringify(reply),
        /test-only|synthetic-auth|flowtest|client_id|rv2_|sid=|member/,
      );
      if (kind === "rejected") {
        assert.ok(reply.isError);
        assert.match(
          reply.content[0].text,
          /rejected.*Do not retry automatically/,
        );
      } else {
        assert.deepEqual(JSON.parse(reply.content[0].text), {
          account: "fixture",
          status: "submitted",
          verification: "required",
          flow: "oauth",
        });
        await page.reload();
        assert.equal(await page.innerText("body"), "member");
      }
      assert.ok((await submit()).isError);
      assert.equal(grants, before + 1);
      assert.equal(submissions, grants);
    } finally {
      await ctx.close();
    }
  }
});
