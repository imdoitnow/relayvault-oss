import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { serverOrigin } from "../client-origin.js";
const marker = "export const vaultOrigin = null;";

export function buildExtension(host, dir) {
  const origin = serverOrigin(host);
  const source = (file) => new URL("../extension/" + file, import.meta.url);
  const manifest = JSON.parse(readFileSync(source("manifest.json"), "utf8"));
  manifest.host_permissions = [origin + "/*"];
  const form = readFileSync(source("form.js"), "utf8");
  if (form.split(marker).length !== 2) throw Error();
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  writeFileSync(
    join(dir, "form.js"),
    form.replace(
      marker,
      () => `export const vaultOrigin = ${JSON.stringify(origin)};`,
    ),
  );
  for (const name of ["login.html", "login.js", "worker.js"])
    copyFileSync(source(name), join(dir, name));
}
if (import.meta.main) buildExtension(process.argv[2], process.argv[3]);
