import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  folderPath,
  site,
  sessionHours,
  extraPages,
  loginOptions,
} from "./account.js";
import { vaultPaths } from "./scope.js";
import { init, open } from "./vault.js";

// RVB1 | 16-byte salt | 12-byte nonce | ciphertext | 16-byte tag
const magic = Buffer.from("RVB1");
const limit = 32 * 1024 * 1024;
const entry = z
  .object({
    name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
    account: z
      .object({
        folder: folderPath.optional(),
        autofill: z.literal(true).optional(),
        mail: z.literal(true).optional(),
        login: z.string().min(1),
        serviceUrl: z.string().max(512).optional(),
        target: z.string().min(1),
        content: z.string().min(1),
        user: z.string(),
        pass: z.string().min(1),
        sessionHours: sessionHours.optional(),
        pages: extraPages.optional(),
        options: loginOptions.optional(),
        loginPaused: z.boolean().optional(),
      })
      .strict(),
  })
  .strict();
const archive = z
  .object({
    scope: z.enum(["personal", "work", "qa", "default"]),
    created: z.iso.datetime(),
    entries: z.array(entry).min(1),
  })
  .strict();

function validate(data, scope) {
  const parsed = archive.parse(data);
  const names = new Set();
  if (parsed.scope !== scope) throw Error("Scope mismatch");
  for (const { name, account } of parsed.entries) {
    if (names.has(name)) throw Error("Duplicate alias");
    names.add(name);
    if (!account.user && !account.autofill) throw Error("Missing username");
    site(account);
  }
  return parsed;
}
function derive(passphrase, salt) {
  if (passphrase.trim().length < 16) throw Error("Short passphrase");
  return scryptSync(passphrase, salt, 32, {
    N: 131072,
    r: 8,
    p: 1,
    maxmem: 192 * 1024 * 1024,
  });
}
function metadata({ scope, created, entries }) {
  return { scope, created, count: entries.length };
}

export function backup(file, passphrase, env = process.env) {
  const { root, key } = vaultPaths(env);
  const scope = env.RELAY_SCOPE ?? "default";
  const db = open(join(root, "vault.sqlite"), key, { readOnly: true });
  let entries;
  try {
    entries = db.snapshot();
  } finally {
    db.close();
  }
  const { bytes, info } = encodeArchive(entries, passphrase, scope);
  writeFileSync(file, bytes, { flag: "wx", mode: 0o600, flush: true });
  return info;
}

export function encodeArchive(entries, passphrase, scope, maxBytes = limit) {
  // Session cookies and local storage must never travel with a backup.
  for (const { account } of entries) {
    delete account.link;
    delete account.runners;
    delete account.state;
    delete account.audit;
    delete account.mcpApproved;
    delete account.browserControl;
    delete account.qaMode;
  }
  const data = validate(
    { entries, scope, created: new Date().toISOString() },
    scope,
  );
  const plaintext = Buffer.from(JSON.stringify(data));
  const header = Buffer.concat([magic, randomBytes(28)]);
  let secret;
  try {
    if (plaintext.length + 48 > maxBytes) throw RangeError("Archive too large");
    secret = derive(passphrase, header.subarray(4, 20));
    const cipher = createCipheriv("aes-256-gcm", secret, header.subarray(20));
    cipher.setAAD(header);
    const bytes = Buffer.concat([
      header,
      cipher.update(plaintext),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    return { bytes, info: metadata(data) };
  } finally {
    plaintext.fill(0);
    secret?.fill(0);
  }
}

function decode(file, passphrase, scope) {
  const stat = statSync(file);
  if (!stat.isFile() || stat.size <= 48 || stat.size > limit)
    throw Error("Invalid archive size");
  return decodeArchive(readFileSync(file), passphrase, scope);
}

export function decodeArchive(bytes, passphrase, scope) {
  if (bytes.length <= 48 || bytes.length > limit)
    throw Error("Invalid archive size");
  if (!bytes.subarray(0, 4).equals(magic)) throw Error("Unknown format");
  const secret = derive(passphrase, bytes.subarray(4, 20));
  let plain;
  try {
    const cipher = createDecipheriv(
      "aes-256-gcm",
      secret,
      bytes.subarray(20, 32),
    );
    cipher.setAAD(bytes.subarray(0, 32));
    cipher.setAuthTag(bytes.subarray(-16));
    plain = cipher.update(bytes.subarray(32, -16));
    cipher.final();
    return validate(JSON.parse(plain.toString("utf8")), scope);
  } finally {
    plain?.fill(0);
    secret?.fill(0);
  }
}

export function verify(file, passphrase, env = process.env) {
  return metadata(decode(file, passphrase, env.RELAY_SCOPE ?? "default"));
}

export function restore(file, passphrase, destination, env = process.env) {
  const data = decode(file, passphrase, env.RELAY_SCOPE ?? "default");
  // Ignore all live vault paths. Only write into a new, exclusive directory.
  const { root, key } = vaultPaths({
    RELAY_HOME: destination,
    RELAY_SCOPE: env.RELAY_SCOPE,
  });
  mkdirSync(destination, { mode: 0o700 });
  try {
    init(key);
    const path = join(root, "vault.sqlite");
    const db = open(path, key);
    try {
      for (const { name, account } of data.entries) db.save(name, account);
    } finally {
      db.close();
    }
    const check = open(path, key, { readOnly: true });
    try {
      if (JSON.stringify(check.snapshot()) !== JSON.stringify(data.entries))
        throw Error("Restore mismatch");
    } finally {
      check.close();
    }
    return metadata(data);
  } catch (error) {
    rmSync(destination, { recursive: true, force: true });
    throw error;
  }
}
