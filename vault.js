import { DatabaseSync } from "node:sqlite";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";

// Private metadata for the synchronous cross-store folder operation only.
const bindings = new WeakMap();

export function folderTransaction(stores, change) {
  const main = stores.has("qa") ? "qa" : stores.keys().next().value;
  const primary = stores.get(main);
  if (stores.size === 1) return primary.transaction(() => change(stores));
  const { db } = bindings.get(primary);
  const views = new Map([[main, primary]]);
  const attached = [];
  try {
    for (const [scope, store] of stores) {
      if (store === primary) continue;
      const binding = bindings.get(store);
      const schema = "area" + attached.length;
      const location = binding.db.location();
      if (!location) throw Error("Persistent store required");
      db.prepare("ATTACH DATABASE ? AS " + schema).run(location);
      attached.push(schema);
      views.set(scope, binding.folderView(db, schema));
    }
    // SQLite's multi-file commit requires a disk main database and rollback journals.
    return primary.transaction(() => {
      if (!db.location()) throw Error("Persistent store required");
      for (const schema of ["main", ...attached]) {
        const mode = db
          .prepare("PRAGMA " + schema + ".journal_mode")
          .get().journal_mode;
        const sync = db
          .prepare("PRAGMA " + schema + ".synchronous")
          .get().synchronous;
        if (!["delete", "truncate", "persist"].includes(mode) || sync < 2)
          throw Error("Unsupported folder transaction mode");
      }
      return change(views);
    });
  } finally {
    for (const schema of attached.reverse())
      db.exec("DETACH DATABASE " + schema);
  }
}

function prepare(path) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
}
export function init(path) {
  prepare(path);
  writeFileSync(path, randomBytes(32), { flag: "wx", mode: 0o600 });
}

export function open(path, file, { readOnly = false } = {}) {
  if (process.platform !== "win32" && statSync(file).mode & 0o077)
    throw Error("Unsafe key mode");
  const key = readFileSync(file);
  if (key.length !== 32) throw Error("Invalid key");
  if (!readOnly) prepare(path);
  const db = new DatabaseSync(path, { readOnly });
  db.exec("PRAGMA busy_timeout=5000");
  if (!readOnly)
    db.exec(
      "CREATE TABLE IF NOT EXISTS accounts(name TEXT PRIMARY KEY,data BLOB NOT NULL)",
    );
  function seal(aad, account) {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", key, iv);
    c.setAAD(Buffer.from(aad));
    const encrypted = Buffer.concat([
      c.update(JSON.stringify(account)),
      c.final(),
    ]);
    const data = Buffer.concat([iv, c.getAuthTag(), encrypted]);
    return data;
  }
  function unseal(aad, data) {
    const c = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    c.setAAD(Buffer.from(aad));
    c.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([c.update(data.subarray(28)), c.final()]));
  }
  function ensureLog() {
    db.exec(
      "CREATE TABLE IF NOT EXISTS main.service_log(seq INTEGER PRIMARY KEY, data BLOB NOT NULL)",
    );
  }
  function folderView(db, schema) {
    return {
      folders(paths) {
        db.exec(
          `CREATE TABLE IF NOT EXISTS ${schema}.folders(id INTEGER PRIMARY KEY, data BLOB NOT NULL)`,
        );
        if (paths)
          db.prepare(
            `INSERT OR REPLACE INTO ${schema}.folders VALUES(1,?)`,
          ).run(seal("folders:v1", paths));
        const row = db
          .prepare(`SELECT data FROM ${schema}.folders WHERE id=1`)
          .get();
        return row ? unseal("folders:v1", Buffer.from(row.data)) : [];
      },
      list: () =>
        db
          .prepare(`SELECT name FROM ${schema}.accounts ORDER BY name`)
          .all()
          .map((r) => r.name),
      get(name) {
        const data = Buffer.from(
          db
            .prepare(`SELECT data FROM ${schema}.accounts WHERE name=?`)
            .get(name).data,
        );
        return { account: unseal("v1:" + name, data), version: data };
      },
      save(name, account, version) {
        const data = seal("v1:" + name, account);
        if (!version)
          return db
            .prepare(`INSERT INTO ${schema}.accounts VALUES (?,?)`)
            .run(name, data);
        // Reject writes if another reader refreshed or removed this account.
        if (
          !db
            .prepare(
              `UPDATE ${schema}.accounts SET data=? WHERE name=? AND data=?`,
            )
            .run(data, name, version).changes
        )
          throw Error("Stale account");
        return data;
      },
    };
  }
  const store = {
    // Call within the same write transaction as the grant or disclosure.
    recordService(at, kind, { id, label }, account) {
      if (
        ![
          "paired",
          "issued",
          "rotated",
          "policy",
          "delivered",
          "revoked",
          "folder",
        ].includes(kind) ||
        !Number.isSafeInteger(at) ||
        !/^[a-f0-9]{32}$/.test(id) ||
        typeof label !== "string" ||
        label.length > 48 ||
        (account !== undefined && !/^[a-zA-Z0-9_-]{1,64}$/.test(account))
      )
        throw Error("Invalid service event");
      ensureLog();
      const { seq } = db
        .prepare("SELECT COALESCE(MAX(seq),0)+1 AS seq FROM main.service_log")
        .get();
      db.prepare("INSERT INTO main.service_log VALUES(?,?)").run(
        seq,
        seal("service-log:v1:" + seq, { at, kind, id, label, account }),
      );
      db.prepare("DELETE FROM main.service_log WHERE seq<=?").run(seq - 500);
    },
    serviceHistory() {
      ensureLog();
      return db
        .prepare(
          "SELECT seq,data FROM main.service_log ORDER BY seq DESC LIMIT 500",
        )
        .all()
        .map(({ seq, data }) =>
          unseal("service-log:v1:" + seq, Buffer.from(data)),
        );
    },
    transaction(fn) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    services(value) {
      db.exec(
        "CREATE TABLE IF NOT EXISTS main.services(id INTEGER PRIMARY KEY, data BLOB NOT NULL)",
      );
      if (value)
        db.prepare("INSERT OR REPLACE INTO main.services VALUES(1,?)").run(
          seal("services:v1", value),
        );
      const row = db.prepare("SELECT data FROM main.services WHERE id=1").get();
      return row ? unseal("services:v1", Buffer.from(row.data)) : [];
    },
    ...folderView(db, "main"),
    remove: (name, version) =>
      version
        ? db
            .prepare("DELETE FROM accounts WHERE name=? AND data=?")
            .run(name, version).changes
        : db.prepare("DELETE FROM accounts WHERE name=?").run(name).changes,
    close() {
      db.close();
      key.fill(0);
    },
    insertNew(entries) {
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const { name, account } of entries) this.save(name, account);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    snapshot() {
      db.exec("BEGIN");
      try {
        return this.list().map((name) => ({
          name,
          account: this.get(name).account,
        }));
      } finally {
        db.exec("ROLLBACK");
      }
    },
  };
  bindings.set(store, { db, folderView });
  return store;
}
