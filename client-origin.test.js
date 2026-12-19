import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { serverOrigin, bindService, serviceBinding } from "./client-origin.js";
import { buildExtension } from "./scripts/build-extension.mjs";
import { adminServer } from "./admin.js";
import { listAccounts } from "./agent-login.js";
import { pair } from "./scripts/windows.mjs";
const host = "https://vault.example.org";
test("self-hosted pairing and service requests use only the bound HTTPS server", async (t) => {
  const secret = "rv2_" + "c".repeat(32) + "_" + "b".repeat(64);
  const binding = bindService(secret, host + "/");
  assert.equal(serviceBinding(binding).origin, host);
  for (const invalid of [
    "http://vault.example.org",
    "https://guest@vault.example.org",
    host + "/action",
    host + "?a=b",
    host + "#redirect",
    "https://127.0.0.1",
    host + "\\extra",
  ])
    assert.throws(() => serverOrigin(invalid));
  let count = 0;
  const installed = await pair(
    (url, code) => {
      assert.ok(url.startsWith(host + "/#pair="));
      assert.equal(code, "0123ABCD");
    },
    async (url, init) => {
      assert.equal(url, host + "/pair");
      assert.equal(init.redirect, "error");
      return ++count === 1
        ? Response.json({
            id: "1".repeat(64),
            proof: "2".repeat(64),
            code: "0123ABCD",
          })
        : Response.json({ token: secret });
    },
    async () => {},
    host,
  );
  assert.equal(installed, secret);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, host + "/service");
    assert.equal(init.redirect, "error");
    assert.ok(init.headers.Authorization === "Bearer " + secret);
    count++;
    return Response.json([]);
  });
  assert.deepEqual(await listAccounts({ credential: () => binding }), []);
  await assert.rejects(
    listAccounts({ credential: () => binding + "@https://other.example" }),
  );
  await assert.rejects(listAccounts({ credential: () => secret }));
  assert.throws(() => serviceBinding(secret));
  assert.equal(count, 3);
  const dir = mkdtempSync(join(tmpdir(), "rv-extension-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, "extension");
  buildExtension(host, out);
  assert.deepEqual(
    JSON.parse(readFileSync(join(out, "manifest.json"))).host_permissions,
    [host + "/*"],
  );
  assert.ok(
    readFileSync(join(out, "form.js"), "utf8").includes(JSON.stringify(host)),
  );
  assert.throws(() => buildExtension(host, out));
});
test("login and pending pairing limits separate proxy clients without trusting the first forwarded entry", async (t) => {
  let now = 0;
  const server = adminServer(
    new Map([["qa", {}]]),
    { verify: (p) => p === "fixture" },
    () => now,
    "fixture",
    new URL(host),
    undefined,
    true,
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const { request } = await import("node:http");
  const call = (ip, begin = false, password = "bad") =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: server.address().port,
          path: begin ? "/pair" : "/api",
          method: "POST",
          headers: {
            host: new URL(host).host,
            "x-forwarded-proto": "https",
            "x-forwarded-for": ip,
            "content-type": "application/json",
            ...(begin ? {} : { origin: host }),
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify({ action: begin ? "begin" : "login", password }));
    });
  const a = "192.0.2.1",
    b = "192.0.2.2";
  for (let i = 0; i < 3; i++) assert.equal(await call(a), 401);
  assert.equal(await call(b + ", " + a), 429);
  assert.equal(await call(b, false, "fixture"), 200);
  assert.equal(await call(a), 429);
  for (let i = 0; i < 4; i++) assert.equal(await call(a, true), 200);
  assert.equal(await call(a, true), 429);
  assert.equal(await call(b, true), 200);
  now += 300001;
  assert.equal(await call(a, true), 200);
  assert.equal(await call(a, false, "fixture"), 200);
});

test("unconfigured extension has no server permissions and cannot submit", async (t) => {
  const { post, vaultOrigin } = await import("./extension/form.js");
  assert.equal(vaultOrigin, null);
  assert.deepEqual(
    JSON.parse(readFileSync("extension/manifest.json")).host_permissions,
    [],
  );
  const network = t.mock.method(globalThis, "fetch", async () =>
    Response.json({}),
  );
  await assert.rejects(post({}), /Configure/);
  assert.equal(network.mock.callCount(), 0);
  assert.throws(() => buildExtension(undefined, "unused"));
});
