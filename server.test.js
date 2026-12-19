import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdtempSync, rmSync, existsSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initialize, start } from "./scripts/server.mjs";

test(
  "standalone server refuses overwrite and validates proxy, login, logout and restart",
  { skip: process.platform !== "linux" },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), "rv-setup-"));
    const dir = join(root, "vault"),
      origin = "https://vault.example.org",
      password = "only-for-local-tests";
    let app;
    t.after(() => {
      app?.close();
      rmSync(root, { recursive: true, force: true });
    });
    assert.throws(() => initialize(dir, "http://vault.example.org", password));
    assert.throws(() => initialize(dir, origin, "short"));
    assert.equal(existsSync(dir), false);
  chmodSync(root, 0o777);
  assert.throws(() => initialize(dir, origin, password));
  chmodSync(root, 0o700);
    initialize(dir, origin, password);
    assert.throws(() => initialize(dir, origin, "another-password-for-test"));
    chmodSync(dir, 0o755);
    await assert.rejects(start(dir, 0));
    chmodSync(dir, 0o700);
    chmodSync(join(dir, "admin.scrypt"), 0o644);
  await assert.rejects(start(dir, 0));
  chmodSync(join(dir, "admin.scrypt"), 0o600);
  let token = "";
    function post(action, fields = {}, headers = {}) {
      return new Promise((resolve, reject) => {
        const req = request(
          {
            hostname: "127.0.0.1",
            port: app.web.address().port,
            path: "/api",
            method: "POST",
            headers: {
              host: "vault.example.org",
              origin,
              "x-forwarded-proto": "https",
              "content-type": "application/json",
              authorization: "Bearer " + token,
              ...headers,
            },
          },
          (res) => {
            let body = "";
            res.on("data", (c) => (body += c));
            res.on("end", () =>
              resolve({ status: res.statusCode, ...JSON.parse(body) }),
            );
          },
        );
        req.on("error", reject);
        req.end(JSON.stringify({ action, ...fields }));
      });
    }
    for (let i = 0; i < 2; i++) {
      app = await start(dir, 0);
      assert.equal(app.web.address().address, "127.0.0.1");
      assert.equal(
        (await post("login", { password }, { host: "outside.example" })).status,
        403,
      );
      assert.equal(
        (await post("login", { password }, { "x-forwarded-proto": "http" }))
          .status,
        403,
      );
      assert.equal((await post("list", { scope: "qa" })).status, 401);
      const session = await post("login", { password });
      assert.equal(session.status, 200);
      token = session.token;
      assert.equal((await post("list", { scope: "qa" })).status, 200);
      if (i) {
        assert.equal((await post("logout")).status, 200);
        assert.equal((await post("list", { scope: "qa" })).status, 401);
      }
      app.close();
      app = null;
    }
  },
);
