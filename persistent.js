import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { vaultPaths } from "./scope.js";
import { open, init } from "./vault.js";
import { adminServer } from "./admin.js";

import { initializePassword, passwordStore } from "./credentials.js";

export const scopes = ["qa", "work", "personal"];

export function openStores(home, keys, initialize = false) {
  const stores = new Map();
  try {
    for (const scope of scopes) {
      const { root, key } = vaultPaths({
        RELAY_HOME: home,
        RELAY_KEY_DIR: keys,
        RELAY_SCOPE: scope,
      });
      const file = join(root, "vault.sqlite");
      if (initialize) {
        if (existsSync(file) || existsSync(key)) throw Error("Existing vault");
        init(key);
      } else if (!existsSync(file) || !existsSync(key))
        throw Error("Missing vault or key");
      const db = open(file, key);
      stores.set(scope, db);
      for (const name of db.list()) db.get(name);
    }
    return stores;
  } catch (error) {
    for (const db of stores.values()) db.close();
    throw error;
  }
}

if (import.meta.main) {
  process.umask(0o077);
  const file = "/auth/admin.scrypt";
  if (process.argv[2] === "--init-auth") {
    initializePassword(
      file,
      readFileSync("/run/secrets/admin_password", "utf8").trim(),
    );
  } else if (process.argv[2] === "--init") {
    const stores = openStores("/data", "/keys", true);
    for (const db of stores.values()) db.close();
  } else {
    const url = new URL(process.env.VAULT_URL);
    const credentials = passwordStore(file);
    const stores = openStores("/data", "/keys");
    const owner = "/data/scopes/qa/owner.sock";
    const { remoteMcp } = await import("./remote.js");
    adminServer(
      stores,
      credentials,
      Date.now,
      "테스트",
      url,
      remoteMcp(url.origin, owner),
      true, // Only reachable via the dedicated Traefik network.
    ).listen(4317, "0.0.0.0");
  }
}
