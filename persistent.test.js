import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, renameSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { openStores } from "./persistent.js";
import { adminServer } from "./admin.js";
import { listenQa } from "./broker.js";
import { open } from "./vault.js";
import { backup, restore } from "./backup.js";

test("persistent web scopes, restart, scoped QA consent, revocation and backup", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-web-"));
  const data = join(dir, "db"),
    keys = join(dir, "keys"),
    socket = join(dir, "qa.sock");
  const secret = "fixture-only-password";
  let stores = openStores(data, keys, true);
  const closeStores = () => {
    for (const db of stores.values()) db.close();
  };
  let server, token;
  async function start() {
    server = adminServer(stores, secret);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  }
  await start();
  const post = async (action, scope, fields = {}) => {
    const origin = "http://127.0.0.1:" + server.address().port;
    return fetch(origin + "/api", {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        authorization: "Bearer " + token,
      },
      body: JSON.stringify({ action, scope, ...fields }),
    });
  };
  async function login() {
    const result = await (
      await post("login", undefined, { password: secret })
    ).json();
    assert.deepEqual(result.scopes, ["qa", "work", "personal"]);
    token = result.token;
  }
  const list = async (scope) => (await post("list", scope)).json();
  const row = {
    name: "stg-shop_reader2",
    pass: "fixture-only",
    login: "https://example.org/login",
    mcpAccess: "fill",
  };
  const brokerDb = open(
    join(data, "scopes/qa/vault.sqlite"),
    join(keys, "qa.key"),
  );
  const broker = await listenQa(socket, brokerDb);
  t.after(() => {
    server.close();
    broker.close();
    brokerDb.close();
    closeStores();
    rmSync(dir, { recursive: true, force: true });
  });
  const client = new Client({ name: "web-qa", version: "1" });
  t.after(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["cli.js", "proxy", socket, "--web-qa"],
    }),
  );
  const approved = async () =>
    (await client.callTool({ name: "list_accounts", arguments: {} }))
      .structuredContent.accounts;
  await login();
  for (const scope of [undefined, "../qa", "default", "constructor"])
    assert.equal((await post("list", scope)).status, 403);
  for (const scope of ["qa", "work", "personal"]) {
    assert.equal(
      (await post("create", scope, { ...row, user: scope })).status,
      200,
    );
  }
  assert.deepEqual(await approved(), []);
  assert.equal(
    (
      await post("create", "work", {
        ...row,
        name: "qa-admin",
        user: "a",
        mcpApproved: true,
      })
    ).status,
    400,
  );
  const change = async (mcpApproved) =>
    post("update", "qa", {
      ...(await list("qa"))[0],
      pass: "",
      mcpAccess: "fill",
      mcpApproved,
    });
  assert.equal((await change(true)).status, 200);
  assert.deepEqual(await approved(), [
    { account: row.name, loginUrl: row.login },
  ]);
  server.close();
  closeStores();
  stores = openStores(data, keys);
  await start();
  assert.equal((await post("list", "qa")).status, 401);
  await login();
  for (const scope of ["qa", "work", "personal"]) {
    const rows = await list(scope);
    assert.equal(rows[0].user, scope);
    assert.equal(rows[0].mcpApproved, scope === "qa");
    assert.equal(rows[0].pass, undefined);
  }
  const archive = join(dir, "qa.rvb"),
    dest = join(dir, "new");
  backup(archive, secret, {
    RELAY_HOME: data,
    RELAY_KEY_DIR: keys,
    RELAY_SCOPE: "qa",
  });
  restore(archive, secret, dest, { RELAY_SCOPE: "qa" });
  const restored = open(
    join(dest, "scopes/qa/vault.sqlite"),
    join(dest, "keys/qa.key"),
  );
  assert.equal(restored.get(row.name).account.mcpApproved, undefined);
  restored.close();
  assert.equal((await change(false)).status, 200);
  assert.deepEqual(await approved(), []);
  assert.equal((await post("logout")).status, 200);
  assert.equal((await post("list", "personal")).status, 401);
  closeStores();
  renameSync(join(keys, "work.key"), join(keys, "missing.key"));
  assert.throws(() => openStores(data, keys), /Missing/);
  renameSync(join(keys, "missing.key"), join(keys, "work.key"));
  stores = openStores(data, keys);
});
