// Maintainer-only tooling. Keep the private key outside the source tree.
import {
  generateKeyPairSync,
  sign,
  createPrivateKey,
  createPublicKey,
} from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import { password } from "@inquirer/prompts";
import {
  root,
  pack,
  hash,
  lockHash,
  inspect,
  allowsUpdate,
} from "./windows-update.mjs";
import { clientVersion, clientBuild } from "./device.mjs";
import { publicKey } from "./windows-trust.mjs";

export function release(
  dir,
  privateKey,
  tag,
  build,
  security,
  now = Date.now(),
) {
  if (!allowsUpdate(tag)) throw Error("Release channel excluded");
  const runtime = pack(dir);
  const message = JSON.stringify({
    product: "imdoitnow/relayvault-oss/windows/1",
    tag,
    build,
    security,
    digest: hash(runtime),
    lock: lockHash(dir),
    expires: now + 90 * 86400000,
  });
  const manifest = JSON.stringify({
    message,
    signature: sign(null, Buffer.from(message), privateKey).toString("base64"),
  });
  inspect(
    manifest,
    createPublicKey(privateKey).export({ type: "spki", format: "pem" }),
    tag,
    now,
  );
  return { manifest, runtime };
}

async function main([action, path, tag, number, priority, out, ...extra]) {
  process.umask(0o077);
  const file = resolve(path);
  const rel = relative(root, file);
  if (
    !isAbsolute(path) ||
    (!isAbsolute(rel) &&
      !rel.startsWith(".." + (process.platform === "win32" ? "\\" : "/"))) ||
    extra.length
  )
    throw Error();
  if (action === "init" && !tag && !publicKey) {
    const passphrase = await password({
      message: "New signing key passphrase (20+ characters)",
    });
    if (
      passphrase.trim().length < 20 ||
      passphrase !== (await password({ message: "Confirm passphrase" }))
    )
      throw Error();
    const keys = generateKeyPairSync("ed25519");
    const pem = keys.publicKey.export({ type: "spki", format: "pem" });
    writeFileSync(
      file,
      keys.privateKey.export({
        type: "pkcs8",
        format: "pem",
        cipher: "aes-256-cbc",
        passphrase,
      }),
      { flag: "wx", mode: 0o600 },
    );
    writeFileSync(
      join(root, "scripts/windows-trust.mjs"),
      "export const publicKey = " + JSON.stringify(pem) + ";\n\n",
    );
    console.log(
      "Review and distribute windows-trust.mjs. Public key SHA-256:",
      hash(pem),
    );
    return;
  }
  if (
    action !== "sign" ||
    !publicKey ||
    Number(number) !== clientBuild ||
    tag !== clientVersion ||
    !allowsUpdate(tag) ||
    !["security", "normal"].includes(priority) ||
    !out
  )
    throw Error();
  const key = createPrivateKey({
    key: readFileSync(file),
    passphrase: await password({ message: "Signing key passphrase" }),
  });
  const { manifest, runtime } = release(
    root,
    key,
    tag,
    Number(number),
    priority === "security",
  );
  inspect(manifest, publicKey, tag, Date.now());
  mkdirSync(out);
  writeFileSync(join(out, "windows-runtime-v2.json"), runtime, { flag: "wx" });
  writeFileSync(join(out, "windows-update-v2.json"), manifest, { flag: "wx" });
}
if (import.meta.main)
  main(process.argv.slice(2)).catch(() => {
    console.error("Signing failed. Check the key, version and destination.");
    process.exitCode = 1;
  });
