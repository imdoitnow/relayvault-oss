import { join } from "node:path";
import { homedir } from "node:os";

// A process opens exactly one store. Never select it from a web or MCP request.
export function vaultPaths(env = process.env) {
  const home = env.RELAY_HOME || join(homedir(), ".relayvault");
  if (env.RELAY_SCOPE === undefined) {
    return {
      root: home,
      key: env.RELAY_KEY_FILE || join(home, "vault.key"),
      label: "기본",
    };
  }
  const labels = new Map([
    ["qa", "QA"],
    ["work", "업무"],
    ["personal", "개인"],
  ]);
  const scope = env.RELAY_SCOPE;
  if (!labels.has(scope) || env.RELAY_KEY_FILE) {
    throw Error(
      "Use personal, work or qa with RELAY_KEY_DIR instead of RELAY_KEY_FILE",
    );
  }
  const root = join(home, "scopes", scope);
  const keys = env.RELAY_KEY_DIR || join(home, "keys");
  return { root, key: join(keys, scope + ".key"), label: labels.get(scope) };
}
