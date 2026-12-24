// Local stdio adapter. Only the trusted launcher chooses paths. Tool arguments
// can select an approved alias, never a URL, debugging port or filesystem path.
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { homedir } from "node:os";
import { join, isAbsolute } from "node:path";
import {
  constants,
  openSync,
  fstatSync,
  closeSync,
  readFileSync,
  lstatSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { listAccounts, login } from "../agent-login.js";
import { exchange, isolatedLogin } from "../isolated.js";
import { serviceOrigin } from "../account.js";
import { egoConfig, runEgo } from "./ego.mjs";
import { continueInBrowser } from "../continuation.js";
import { checkChallenge } from "../web-login.js";
import { alias, createMcp } from "../mcp.js";

function unsafe(stat) {
  return (
    process.platform !== "win32" &&
    (stat.uid !== process.getuid() || stat.mode & 0o077)
  );
}
function privateDir(path) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || unsafe(stat)) throw Error();
}

function endpoint(profile) {
  if (!lstatSync(join(profile, "DevToolsActivePort")).isFile()) throw Error();
  const fd = openSync(
    join(profile, "DevToolsActivePort"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      (process.platform !== "win32" &&
        (stat.uid !== process.getuid() || stat.mode & 0o022)) ||
      stat.size > 128
    )
      throw Error();
    const match =
      /^([1-9][0-9]{3,4})\r?\n(\/devtools\/browser\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\r?\n?$/.exec(
        readFileSync(fd, "utf8"),
      );
    if (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535)
      throw Error();
    return "ws://127.0.0.1:" + match[1] + match[2];
  } finally {
    closeSync(fd);
  }
}

export function browserMcp(root, options) {
  const names = () =>
    options.worker
      ? options.worker({ op: "list" })
      : options.isolated
        ? exchange("/accounts", options.socket)
        : listAccounts(options);
  const pending = new Map();
  const prepare = (account, mode = "auto", selected) => {
    pending.delete(account);
    if (!isAbsolute(root)) throw Error();
    privateDir(root);
    const record = {
      mode,
      loginUrl: selected.loginUrl,
      serviceUrl: selected.serviceUrl,
      expires: Date.now() + 120000,
    };
    if (
      mode !== "cdp" &&
      mode !== "auto" &&
      (!selected.serviceUrl ||
        new URL(selected.loginUrl).origin ===
          new URL(selected.serviceUrl).origin)
    )
      throw Object.assign(Error(), { stage: "authorization" });
    if (mode === "ego-sequential") {
      try {
        const executable = options.egoExecutable();
        if (
          !isAbsolute(executable) ||
          !/[\\/]ego-browser\.exe$/i.test(executable) ||
          !lstatSync(executable).isFile()
        )
          throw Error();
        const name = "RelayVault-Sequential-" + randomUUID();
        pending.set(account, {
          ...record,
          config: { executable, sequential: true },
          name,
        });
        return {
          mode,
          taskSpace: name,
          instructions:
            "Shares the default Ego profile. Before login verify both service and identity provider are signed out in a fresh agent tab. If uncertain or another user is signed in, stop. Never log out an unrelated user. Call login once with signedOutConfirmed=true. Use useTaskSpace(taskSpace) and page('p1'), verify identity, then log out the test account and verify sign-out before finish({keep:[]}). Finish before preparing the next alias. Closing a space does not log out.",
        };
      } catch {
        throw Object.assign(Error(), { stage: "ego" });
      }
    }
    if (mode === "ego") {
      try {
        const config = egoConfig(options.egoConfig, account);
        const name = "RelayVault-" + randomUUID();
        pending.set(account, { ...record, config, name });
        return {
          mode,
          taskSpace: name,
          instructions:
            "Call login once. The installed Ego CLI creates a dedicated TaskSpace. After success use useTaskSpace(taskSpace) and page('p1') in Ego. Do not launch Chrome or create another space. Verify the account, then finish the space when done.",
        };
      } catch {
        throw Object.assign(Error(), { stage: "ego" });
      }
    }
    const profile = join(realpathSync(root), randomUUID());
    pending.set(account, { ...record, profile });
    return {
      mode,
      userDataDir: profile,
      args: [
        "--remote-debugging-address=127.0.0.1",
        "--remote-debugging-port=0",
      ],
      chromiumSandbox: true,
      instructions:
        "Use a sandboxed Chromium-compatible work browser (Chrome, Edge or Playwright Chromium). Background/headless is supported. " +
        "Use Playwright chromium.launchPersistentContext with this new private directory (0700) and args. Keep exactly one empty about:blank tab. Call login once for this alias. Verify the expected account and workspace in that tab before acting. Stop if uncertain. Close and remove only this disposable profile when finished.",
    };
  };
  return createMcp(
    names,
    async (account, signedOutConfirmed) => {
      alias.parse(account);
      const selected = (await names()).find((a) => a.account === account);
      if (!selected) throw Error();
      if (!isAbsolute(root)) throw Error();
      privateDir(root);
      const job = pending.get(account);
      if (
        !job ||
        job.expires <= Date.now() ||
        job.loginUrl !== selected.loginUrl ||
        job.serviceUrl !== selected.serviceUrl
      )
        throw Error();
      const authenticate = (request) => {
        const auto =
          job.mode === "auto" && !!selected.serviceUrl && request === undefined;
        if (options.worker)
          return options.worker({
            op: "login",
            account,
            selected,
            request,
            auto,
          });
        if (options.isolated) {
          const op =
            request !== undefined ? "continue" : auto ? "auto" : "login";
          return exchange(
            "/" + op + "/" + account,
            options.socket,
            request,
            selected,
          );
        }
        return isolatedLogin(account, options, {
          chromium,
          request,
          selected,
          auto,
        });
      };
      if (job.mode === "ego" || job.mode === "ego-sequential") {
        pending.delete(account);
        if (job.mode === "ego-sequential" && signedOutConfirmed !== true)
          throw Object.assign(Error(), { stage: "signed-out-check" });
        await runEgo(job.config, job.name, selected, authenticate, root);
        return "oauth";
      }
      const profile = job.profile;
      privateDir(profile);
      if (realpathSync(profile) !== profile) throw Error();
      const address = endpoint(profile);
      const browser = await chromium.connectOverCDP(address, {
        noDefaults: true,
        timeout: 5000,
      });
      try {
        const contexts = browser.contexts();
        if (contexts.length !== 1) throw Error();
        const pages = contexts[0].pages();
        if (
          pages.length !== 1 ||
          pages[0].url() !== "about:blank" ||
          (await pages[0].opener()) ||
          (await contexts[0].cookies()).length
        )
          throw Error();
        if (endpoint(profile) !== address) throw Error();
        if (pending.get(account) !== job) throw Error();
        pending.delete(account);
        // Consume this profile before submitting.
        writeFileSync(join(profile, ".relayvault-used"), "", {
          flag: "wx",
          mode: 0o600,
        });
        const page = pages[0];
        if (
          !options.worker &&
          !options.isolated &&
          !options.windows &&
          (job.mode === "cdp" || !selected.serviceUrl)
        ) {
          await login(page, account, options);
          return "form";
        }
        const destination = selected.serviceUrl
          ? serviceOrigin(selected.serviceUrl)
          : new URL(selected.loginUrl).origin;
        const result = job.mode === "oauth" ? null : await authenticate();
        const continuation =
          job.mode === "oauth" ||
          (job.mode === "auto" && result?.next === "oauth");
        if (continuation) {
          await continueInBrowser(page, selected, authenticate);
        } else {
          const { origin, cookies } = result;
          if (
            origin !== destination ||
            !origin.startsWith("https://") ||
            !cookies?.length
          )
            throw Object.assign(Error(), { stage: "session" });
          await contexts[0].addCookies(
            cookies.map(({ name, value, sameSite }) => ({
              name,
              value,
              sameSite,
              domain: new URL(origin).hostname,
              path: "/",
              secure: true,
              httpOnly: true,
            })),
          );
          const response = await page.goto(origin + "/", {
            waitUntil: "domcontentloaded",
            timeout: 12000,
          });
          if (!response?.ok())
            throw Object.assign(Error(), { stage: "handoff" });
        }
        // These checks can rule out a session, never attest to the user's identity.
        await checkChallenge(page);
        if (
          new URL(page.url()).origin !== destination ||
          (await page.locator('input[type="password"]:visible').count())
        )
          throw Object.assign(Error(), { stage: "session" });
        return continuation ? "oauth" : "cookies";
      } finally {
        // For a CDP attachment close disconnects this client only.
        await browser.close();
      }
    },
    prepare,
  );
}
if (import.meta.main) {
  process.umask(0o077);
  const root =
    process.env.RELAY_BROWSER_DIR ??
    join(homedir(), ".cache", "relayvault", "browsers");
  const tokenFile =
    process.env.RELAY_TOKEN_FILE ??
    join(homedir(), ".config", "relayvault", "service.rvtoken");
  await browserMcp(root, {
    tokenFile,
    egoConfig: join(homedir(), ".config", "relayvault", "ego.json"),
    isolated: process.argv[2] === "--isolated",
  }).connect(new StdioServerTransport());
}
