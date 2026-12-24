import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
export const alias = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const row = z.object({
  account: alias,
  loginUrl: z.string(),
  serviceUrl: z.string().optional(),
});
const guidance = new Map([
  ["ego", "Check the Ego profile, CLI and open TaskSpaces."],
  ["signed-out-check", "Verify sign-out at the service and identity provider."],
  ["browser", "The work tab could not start the approved sign-in flow."],
  [
    "authorization",
    "Check the approved login and service addresses and OAuth request.",
  ],
  ["form", "No supported, unambiguous login form was found."],
  ["additional-auth", "An additional authentication step requires the user."],
  ["grant", "Check the account approval and expiry."],
  [
    "submit",
    "The form or required fields changed, or submission could not be confirmed.",
  ],
  ["callback", "The expected return to the service was not confirmed."],
  [
    "session",
    "No usable session was detected. Check the service address and sign-in requirements.",
  ],
  ["handoff", "The work tab could not complete the return to the service."],
  ["routing", "An approved navigation or request could not be completed."],
  [
    "rejected",
    "The site rejected a request. Check the account and site requirements.",
  ],
]);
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
          (guidance.has(stage)
            ? "Login stopped at " + stage + ". " + guidance.get(stage)
            : "Login unavailable. Check approval, expiry and pending requests.") +
          " Never ask for credentials or codes. Do not retry automatically.",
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
        ? "Normally pass only account. Auto selects the login flow before submitting in a fresh Chromium profile. Explicit overrides: cdp for standard login, oauth for browser-owned OAuth, ego for dedicated profiles, ego-sequential for a signed-out shared Ego profile. Follow returned instructions. Never request secrets."
        : "Return the registered URL for a test account. If runnerRequired is true, use the SDK in an authorized host. Never request credentials or tokens.",
      inputSchema: {
        account: alias,
        ...(prepareBrowser
          ? {
              browser: z
                .enum(["auto", "cdp", "oauth", "ego", "ego-sequential"])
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
          ? "After prepare_login, submit once. Only for ego-sequential, set signedOutConfirmed=true after checking sign-out at both sites. Submitted means identity is unverified. Check the expected account and workspace in the same tab or TaskSpace before acting. Stop if uncertain. Never retry automatically."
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
          const flow = await submit(account, signedOutConfirmed);
          return reply({
            account,
            status: "submitted",
            ...(prepareBrowser
              ? {
                  verification: "required",
                  flow: z.enum(["cookies", "oauth", "form"]).parse(flow),
                }
              : {}),
          });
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
