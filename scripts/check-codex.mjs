// Optional integration check. Only a disposable localhost issuer and isolated CLI home.
import { execFileSync, spawn } from "node:child_process";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openStores } from "../persistent.js";
import { listenQa } from "../broker.js";
import { adminServer } from "../admin.js";
import { remoteMcp } from "../remote.js";
process.umask(0o077);
const root = mkdtempSync(join(tmpdir(), "rv-codex-"));
const stores = openStores(join(root, "data"), join(root, "keys"), true);
const db = stores.get("qa"),
  owner = join(root, "owner.sock");
db.save("sample", {
  login: "https://example.org/login",
  target: "https://example.org/login",
  autofill: true,
  user: "fixture",
  content: "autofill",
  pass: "fake",
  mcpApproved: "fill",
});
const broker = await listenQa(join(root, "read.sock"), db, owner);
let remote, child, browser;
const server = adminServer(stores, "fixture-admin", Date.now, "QA", null, {
  route: (...a) => remote.route(...a),
  manage: (...a) => remote.manage(...a),
});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  remote = remoteMcp(origin, owner);
  const opts = {
    cwd: root,
    env: {
      HOME: root,
      CODEX_HOME: root,
      PATH: process.env.PATH,
      BROWSER: "/bin/false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  };
  const connector = fileURLToPath(
    new URL("./browser-mcp.mjs", import.meta.url),
  );
  execFileSync(
    "codex",
    ["mcp", "add", "relayvault-browser", "--", process.execPath, connector],
    opts,
  );
  const local = JSON.parse(
    execFileSync("codex", ["mcp", "get", "relayvault-browser", "--json"], opts),
  );
  assert.equal(local.transport.type, "stdio");
  assert.deepEqual(local.transport.args, [connector]);
  console.log("Codex local browser MCP registration succeeded");
  const args = ["-c", 'mcp_oauth_credentials_store="file"', "mcp"];
  execFileSync(
    "codex",
    [...args, "add", "fixture", "--url", origin + "/mcp"],
    opts,
  );
  child = spawn("codex", [...args, "login", "fixture"], {
    ...opts,
    timeout: 30000,
  });
  const exit = once(child, "exit");
  let output = "";
  const ready = Promise.withResolvers();
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      output += chunk;
      const link = output.match(
        /https?:\/\/127\.0\.0\.1:\d+\/authorize\?[^\s]+/,
      );
      if (link && link[0].startsWith(origin + "/authorize?"))
        ready.resolve(link[0]);
    });
  const url = await Promise.race([
    ready.promise,
    exit.then(() => {
      throw Error("Codex did not initiate OAuth");
    }),
  ]);
  browser = await chromium.launch({
    channel: process.env.RELAY_BROWSER_CHANNEL,
    chromiumSandbox: true,
  });
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  page.setDefaultTimeout(8000);
  await page.goto(url);
  await page.fill("#auth input", "fixture-admin");
  await page.click("#auth button");
  await page.fill("#remote-label", "Test laptop");
  await page.selectOption("#remote-account", "sample");
  await page.click("#allow");
  assert.equal((await exit)[0], 0);
  console.log("Codex OAuth callback succeeded");
  await page.goto(origin);
  await page.fill("#auth input", "fixture-admin");
  await page.click("#auth button");
  await page.click("#connections");
  await page.getByText("Test laptop", { exact: true }).waitFor();
  await page.selectOption("#client-kind", "project");
  assert.match(await page.innerText("#instructions"), /mcp_servers.relayvault/);
  assert(
    await page.evaluate(
      () =>
        document.querySelector("#remote").scrollWidth <=
        document.querySelector("#remote").clientWidth,
    ),
  );
  await page.click("#remote-list button");
  await page.getByText("연결된 기기가 없습니다.").waitFor();
  await page.click("#remote-close");
  await page.click("#logout");
  await page.locator("#auth").waitFor();
  console.log("Mobile connection settings, revocation and logout succeeded");
} finally {
  child?.kill();
  await browser?.close();
  server.close();
  broker.close();
  for (const s of stores.values()) s.close();
  rmSync(root, { recursive: true, force: true });
}
