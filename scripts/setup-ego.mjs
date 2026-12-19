import { spawnSync } from "node:child_process";
import { existsSync, linkSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { egoConfig } from "./ego.mjs";
import { alias } from "../mcp.js";

// Serialized for Ego stdin. Return only IDs of explicitly requested profiles.
export async function resolveDedicated(api, accounts) {
  const entries = await api.profiles();
  const spaces = await api.listTaskSpaces();
  return accounts.map((account) => {
    const matches = entries.filter((p) => p.name === "RV-" + account);
    if (matches.length !== 1) throw Error();
    const [{ id, isDefault }] = matches;
    if (
      isDefault !== false ||
      typeof id !== "string" ||
      entries.filter((p) => p.id === id).length !== 1 ||
      spaces.some((s) => s.profileId === id)
    )
      throw Error();
    return id;
  });
}

export function lookupProfiles(executable, accounts, run = spawnSync) {
  const input = `(async()=>{try {
    const ids = await (${resolveDedicated.toString()})({profiles,listTaskSpaces},${JSON.stringify(accounts)});
    console.log("RV_IDS="+JSON.stringify(ids));
  } catch { process.exitCode=1; }})();\n`;
  const result = run(executable, ["nodejs"], {
    input,
    encoding: "utf8",
    windowsHide: true,
    timeout: 20000,
    maxBuffer: 65536,
  });
  if (result.status !== 0 || result.error) throw Error();
  // Ego can route console.log to stderr. Accept exactly one tagged reply.
  const lines = [result.stdout, result.stderr].join("\n")
    .split(/\r?\n/)
    .filter((s) => s.startsWith("RV_IDS="));
  if (lines.length !== 1) throw Error();
  return JSON.parse(lines[0].slice(7));
}

export function connectEgo(
  dir,
  executable,
  names,
  allowed,
  lookup = lookupProfiles,
) {
  if (
    !isAbsolute(executable) ||
    !/[\\/]ego-browser\.exe$/i.test(executable) ||
    !names.length ||
    new Set(names).size !== names.length
  )
    throw Error();
  for (const name of names) {
    alias.parse(name);
    const matches = allowed.filter((a) => a.account === name);
    if (
      matches.length !== 1 ||
      !matches[0].serviceUrl ||
      new URL(matches[0].serviceUrl).origin ===
        new URL(matches[0].loginUrl).origin
    )
      throw Error();
  }
  const ids = lookup(executable, names);
  if (!Array.isArray(ids) || ids.length !== names.length) throw Error();
  const path = join(dir, "ego.json");
  if (existsSync(path)) {
    names.forEach((name, i) => {
      const current = egoConfig(path, name);
      if (current.executable !== executable || current.profileId !== ids[i])
        throw Error();
    });
    return "verified";
  }
  const profiles = Object.fromEntries(names.map((name, i) => [name, ids[i]]));
  const tmp = join(dir, randomUUID() + ".tmp");
  writeFileSync(tmp, JSON.stringify({ executable, profiles }, null, 2), {
    flag: "wx",
    mode: 0o600,
  });
  try {
    for (const name of names) egoConfig(tmp, name);
    // Publish the complete file only if no concurrent setup created it.
    linkSync(tmp, path);
    return "created";
  } finally {
    unlinkSync(tmp);
  }
}
