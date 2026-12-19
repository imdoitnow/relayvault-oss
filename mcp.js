import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
export const alias = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const row = z.object({
  account: alias,
  loginUrl: z.string(),
  serviceUrl: z.string().optional(),
});
export function createMcp(names, submit, prepareBrowser) {
  const server = new McpServer({ name: "relayvault", version: "0.7.0" });
  const list = async () => z.array(row).parse(await names());
  const reply = (data) => ({
    content: [{ type: "text", text: JSON.stringify(data) }],
  });
  const failed = (stage) => ({
    isError: true,
    content: [
      {
        type: "text",
        text:
          ([
            "ego",
            "signed-out-check",
            "browser",
            "authorization",
            "handoff",
            "form",
            "grant",
            "submit",
            "callback",
            "session",
            "routing",
            "rejected",
          ].includes(stage)
            ? "Private web login stopped at " + stage + ". "
            : "") +
          "Login unavailable. Check approval, expiry and pending requests. Never ask for credentials. Do not retry automatically.",
      },
    ],
  });
  server.registerTool(
    "list_accounts",
    {
      description:
        "List disclosed account aliases and login URLs. Use only an authorized host for login.",
      inputSchema: {},
      outputSchema: { accounts: z.array(row) },
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const data = { accounts: await list() };
        return { ...reply(data), structuredContent: data };
      } catch {
        return failed();
      }
    },
  );
  server.registerTool(
    "prepare_login",
    {
      description: prepareBrowser
        ? "Choose browser: ego-sequential for one account at a time on the shared default Ego profile after checking sign-out, ego for dedicated profiles, oauth for a fresh Chromium-compatible CDP profile with browser-owned OAuth, or cdp (default) for standard login. Follow returned instructions. Never request secrets."
        : "Return the registered URL for a test account. If runnerRequired is true, use the SDK in an authorized host. Never request credentials or tokens.",
      inputSchema: {
        account: alias,
        ...(prepareBrowser
          ? {
              browser: z
                .enum(["cdp", "oauth", "ego", "ego-sequential"])
                .optional(),
            }
          : {}),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ account, browser }) => {
      try {
        const a = (await list()).find((a) => a.account === account);
        if (!a) throw Error();
        return reply({
          account,
          loginUrl: a.loginUrl,
          runnerRequired: !submit,
          ...(prepareBrowser
            ? { browser: prepareBrowser(account, browser, a) }
            : {}),
        });
      } catch (e) {
        return failed(e?.stage);
      }
    },
  );
  if (submit)
    server.registerTool(
      "login",
      {
        description: prepareBrowser
          ? "After prepare_login, submit the approved alias. For ego-sequential only, set signedOutConfirmed=true after verifying both service and identity provider are signed out. Keep its profile or Ego TaskSpace for follow-up. Submission does not prove login. Never retry automatically."
          : "Submit the approved account in a fresh page supplied by this browser host. Submission does not confirm site login. Do not retry automatically.",
        inputSchema: {
          account: alias,
          ...(prepareBrowser
            ? { signedOutConfirmed: z.literal(true).optional() }
            : {}),
        },
        annotations: { readOnlyHint: false, idempotentHint: false },
      },
      async ({ account, signedOutConfirmed }) => {
        try {
          await submit(account, signedOutConfirmed);
          return reply({ account, status: "submitted" });
        } catch (error) {
          return failed(error?.stage);
        }
      },
    );
  return server;
}
export async function serve(...args) {
  return createMcp(...args).connect(new StdioServerTransport());
}
