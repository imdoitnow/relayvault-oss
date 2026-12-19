import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyEgo } from "./scripts/verify-ego.mjs";
import { egoConfig } from "./scripts/ego.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { browserMcp } from "./scripts/browser-mcp.mjs";

test("Ego simulation exchanges browser navigation only over a one-shot pipe", () =>
  verifyEgo());
test("MCP requires dedicated Ego profiles, never accepts executable, endpoint or login URL from tool arguments", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "rv-host-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "ego.json"),
    executable = join(root, "ego-browser.exe");
  writeFileSync(executable, "");
  const configure = (profiles) =>
    writeFileSync(path, JSON.stringify({ executable, profiles }));
  for (const profiles of [
    { qa: "Default" },
    { qa: "Test", other: "test" },
    { qa: "" },
    { other: "ok" },
  ]) {
    configure(profiles);
    assert.throws(() => egoConfig(path, "qa"));
  }
  configure({ qa: "Test 1", other: "Test 2" });
  t.mock.method(globalThis, "fetch", async (_, init) => {
    assert.equal(JSON.parse(init.body).action, "list");
    return Response.json(
      ["qa", "other"].map((account) => ({
        account,
        loginUrl: "https://login.example.org/",
        serviceUrl: "https://work.example.net/",
      })),
    );
  });
  const host = browserMcp(root, {
    egoConfig: path,
    egoExecutable: () => executable,
    windows: true,
    credential: () =>
      "rv2_" +
      "b".repeat(32) +
      "_" +
      "c".repeat(64) +
      "@https://vault.example.org",
  });
  const client = new Client({ name: "fixture", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await host.connect(a);
  await client.connect(b);
  t.after(() => client.close());
  const prepare = async (account, browser) =>
    client.callTool({ name: "prepare_login", arguments: { account, browser } });
  const space = async (account) => {
    const result = await prepare(account, "ego");
    assert.ok(!result.isError);
    assert.doesNotMatch(
      JSON.stringify(result),
      /Test 1|Test 2|ego-browser.exe|userDataDir|rv2_/,
    );
    return JSON.parse(result.content[0].text).browser.taskSpace;
  };
  assert.notEqual(await space("qa"), await space("other"));
  rmSync(path);
  assert.ok((await prepare("qa", "ego")).isError);
  const seq = await prepare("qa", "ego-sequential");
  assert.match(
    JSON.parse(seq.content[0].text).browser.taskSpace,
    /^RelayVault-Sequential-/,
  );
  const blocked = await client.callTool({
    name: "login",
    arguments: { account: "qa" },
  });
  assert.ok(blocked.isError);
  assert.match(blocked.content[0].text, /signed-out-check/);
  assert.ok(
    (
      await client.callTool({
        name: "login",
        arguments: { account: "qa", signedOutConfirmed: true },
      })
    ).isError,
  );
  assert.ok((await prepare("other", "http://example.org")).isError);
  assert.equal(
    JSON.parse((await prepare("qa", "oauth")).content[0].text).browser.mode,
    "oauth",
  );
});

import {
  connectEgo,
  lookupProfiles,
  resolveDedicated,
} from "./scripts/setup-ego.mjs";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";

test("Ego first setup uses exact dedicated names and never rewrites an existing mapping", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "rv-setup-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const exe = join(root, "ego-browser.exe");
  writeFileSync(exe, "");
  const names = ["manager", "member"];
  const allowed = names.map((account) => ({
    account,
    loginUrl: "https://login.example.org/",
    serviceUrl: "https://work.example.org/",
  }));
  const entries = names.map((name, i) => ({
    id: "Profile " + (i + 1),
    name: "RV-" + name,
    isDefault: false,
  }));
  const run = (_, args, options) => {
    assert.deepEqual(args, ["nodejs"]);
    return spawnSync(process.execPath, [], {
      ...options,
      input:
        "const profiles=async()=>" +
        JSON.stringify(entries) +
        ";const listTaskSpaces=async()=>[];\n" +
        options.input,
    });
  };
  const lookup = (exe, names) => lookupProfiles(exe, names, run);
  for (const ids of [["Default", "B"], ["A", "a"], ["A"], [null, "B"]]) {
    assert.throws(() => connectEgo(root, exe, names, allowed, () => ids));
    assert.deepEqual(readdirSync(root), ["ego-browser.exe"]);
  }
  for (const aliases of [
    [],
    ["manager", "manager"],
    ["unknown"],
    ["manager;"],
  ]) {
    assert.throws(() => connectEgo(root, exe, aliases, allowed, lookup));
  }
  assert.equal(connectEgo(root, exe, names, allowed, lookup), "created");
  assert.equal(connectEgo(root, exe, names, allowed, lookup), "verified");
  assert.throws(() => connectEgo(root, exe, names, allowed, () => ["B", "A"]));
  assert.equal(
    egoConfig(join(root, "ego.json"), names[0]).profileId,
    "Profile 1",
  );
  for (const rows of [
    [],
    [...entries, entries[0]],
    [{ ...entries[0], isDefault: true }, entries[1]],
  ]) {
    await assert.rejects(
      resolveDedicated(
        { profiles: async () => rows, listTaskSpaces: async () => [] },
        names,
      ),
    );
  }
  await assert.rejects(
    resolveDedicated(
      {
        profiles: async () => entries,
        listTaskSpaces: async () => [{ profileId: "Profile 2" }],
      },
      names,
    ),
  );
});

test("Ego accepts one tagged reply on stderr and rejects ambiguous or failed output", () => {
  const reply = 'RV_IDS=["Test 1"]\r\n';
  const read = (stdout, stderr, status = 0) =>
    lookupProfiles("mock", ["test"], () => ({ stdout, stderr, status }));
  assert.deepEqual(read("info", "notice\r\n" + reply), ["Test 1"]);
  assert.throws(() => read(reply, reply));
  assert.throws(() => read("", reply, 1));
  assert.throws(() => read("", "notice only"));
});
