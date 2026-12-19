import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { openStores } from "./persistent.js";
import { listenQa } from "./broker.js";
import { adminServer } from "./admin.js";
import { remoteMcp } from "./remote.js";

for (const multiple of [false, true])
  test(
    "OAuth loopback PKCE device approval and revocation: " +
      (multiple ? "two accounts read only" : "read only"),
    async (t) => {
      const root = mkdtempSync(join(tmpdir(), "rv-remote-"));
      const stores = openStores(join(root, "data"), join(root, "keys"), true);
      const db = stores.get("qa");
      const owner = join(root, "owner.sock");
      for (const name of ["approved", "other"])
        db.save(name, {
          login: "https://example.org/login",
          target: "https://example.org/login",
          autofill: true,
          content: "autofill",
          user: "fixture",
          pass: "fake",
          mcpApproved: "fill",
        });
      const broker = await listenQa(
        join(root, "read.sock"),
        db,
        owner,
        Date.now,
      );
      let remote;
      const server = adminServer(
        stores,
        "fixture-admin",
        Date.now,
        "QA",
        null,
        {
          route: (...a) => remote.route(...a),
          manage: (...a) => remote.manage(...a),
        },
      );
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const origin = "http://127.0.0.1:" + server.address().port;
      remote = remoteMcp(origin, owner);
      t.after(() => {
        server.close();
        broker.close();
        for (const d of stores.values()) d.close();
        rmSync(root, { recursive: true, force: true });
      });
      const request = (url, body, token = "") =>
        fetch(origin + url, {
          method: "POST",
          headers: {
            origin,
            "Content-Type": "application/json",
            Authorization: "Bearer " + token,
          },
          body: JSON.stringify(body),
        });
      const challenge = await request("/mcp", {});
      assert.equal(challenge.status, 401);
      assert.match(
        challenge.headers.get("www-authenticate"),
        /resource_metadata/,
      );
      assert.equal(
        (
          await (
            await fetch(origin + "/.well-known/oauth-protected-resource/mcp")
          ).json()
        ).resource,
        origin + "/mcp",
      );
      const redirect_uri = "http://127.0.0.1:9876/callback";
      const reg = (uri) =>
        request("/register", {
          client_name: "local test",
          redirect_uris: [uri],
          token_endpoint_auth_method: "none",
        });
      assert.equal((await reg("https://example.org/callback")).status, 400);
      const { client_id } = await (await reg(redirect_uri)).json();
      assert.ok(client_id);
      const verifier = randomBytes(32).toString("base64url");
      const params = new URLSearchParams({
        client_id,
        redirect_uri,
        state: "fixture",
        response_type: "code",
        code_challenge_method: "S256",
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        resource: origin + "/mcp",
      });
      const auth = await fetch(origin + "/authorize?" + params, {
        redirect: "manual",
      });
      assert.equal(auth.status, 303);
      const id = auth.headers.get("location").split("=")[1];
      const body = {
        action: "remoteApprove",
        id,
        account: "approved",
        label: "Laptop",
        extra: multiple
          ? [{ account: "other", loginUrl: "https://example.org/login" }]
          : [],
        loginUrl: "https://example.org/login",
      };
      assert.equal((await request("/api", body)).status, 401);
      const { token } = await (
        await request("/api", { action: "login", password: "fixture-admin" })
      ).json();
      const api = (b) => request("/api", b, token);
      assert.equal((await api({ ...body, control: true })).status, 400);
      assert.equal(
        (
          await api({
            ...body,
            account: "other",
            control: true,
            qaMode: "explore",
          })
        ).status,
        400,
      );
      assert.equal((await api({ ...body, run: true })).status, 400);
      const grant = await (await api(body)).json();
      const redirect = new URL(grant.redirect);
      assert.equal(redirect.searchParams.get("state"), "fixture");
      assert.equal((await api(body)).status, 400);
      const exchange = (fields) =>
        fetch(origin + "/token", {
          method: "POST",
          body: new URLSearchParams({ client_id, ...fields }),
        });
      const code = {
        code: redirect.searchParams.get("code"),
        redirect_uri,
        grant_type: "authorization_code",
        code_verifier: verifier,
      };
      assert.equal(
        (await exchange({ ...code, code_verifier: "x".repeat(43) })).status,
        400,
      );
      const tokens = await (await exchange(code)).json();
      assert.ok(tokens.access_token);
      assert.equal((await exchange(code)).status, 400);
      const refresh = {
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
      };
      const renewed = await (await exchange(refresh)).json();
      assert.ok(renewed.access_token);
      assert.equal((await exchange(refresh)).status, 400);
      assert.equal(
        (await request("/mcp", {}, tokens.access_token)).status,
        401,
      );
      const client = new Client({ name: "qa", version: "1" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(origin + "/mcp"), {
          requestInit: {
            headers: { Authorization: "Bearer " + renewed.access_token },
          },
        }),
      );
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name).sort(),
        ["list_accounts", "prepare_login"],
      );
      const list = await client.callTool({
        name: "list_accounts",
        arguments: {},
      });
      assert.deepEqual(
        list.structuredContent.accounts.map((a) => a.account),
        multiple ? ["approved", "other"] : ["approved"],
      );
      assert.equal(
        (
          await client.callTool({
            name: "request_login",
            arguments: { account: "other" },
          })
        ).isError,
        true,
      );
      const execute = (account) =>
        client.callTool({ name: "run_qa", arguments: { account } });
      assert.ok((await execute("not-a-grant")).isError);
      assert.ok((await execute("approved")).isError);
      await client.close();
      const { devices } = await (await api({ action: "remoteList" })).json();
      assert.equal(devices.length, 1);
      assert.equal(devices[0].label, "Laptop");
      assert.equal(
        (await api({ action: "remoteRevoke", id: devices[0].id })).status,
        200,
      );
      assert.equal(
        (await request("/mcp", {}, renewed.access_token)).status,
        401,
      );
      assert.equal(
        (await exchange({ ...refresh, refresh_token: renewed.refresh_token }))
          .status,
        400,
      );
    },
  );
