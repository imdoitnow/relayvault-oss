import { readFileSync, readdirSync, writeFileSync, lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
function read(file) {
  if (!lstatSync(file).isFile()) throw Error("Expected a regular file");
  return readFileSync(file, "utf8");
}
export function collectNotices(dir = root) {
  const { packages } = JSON.parse(read(join(dir, "package-lock.json")));
  const rows = [];
  for (const path of Object.keys(packages).sort()) {
    const pin = packages[path];
    if (!path || pin.dev) continue;
    if (
      !path.startsWith("node_modules/") ||
      !path
        .slice("node_modules/".length)
        .split("/node_modules/")
        .every((name) => /^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name))
    )
      throw Error("Invalid package path");
    const folder = join(dir, path);
    const manifest = JSON.parse(read(join(folder, "package.json")));
    const name = path.split("node_modules/").at(-1);
    if (
      !pin.license ||
      pin.license !== manifest.license ||
      pin.version !== manifest.version ||
      manifest.name !== name
    )
      throw Error("Package metadata mismatch: " + path);
    const files = readdirSync(folder)
      .filter((file) =>
        /^(?:licen[sc]e|copying|notice|third[-_ ]?party[-_ ]?notices?)(?:\.(?:md|txt))?$/i.test(
          file,
        ),
      )
      .sort();
    if (!files.some((f) => /^(licen[sc]e|copying)/i.test(f)))
      throw Error("Missing license: " + path);
    const notices = files.map((file) => {
      const text = read(join(folder, file));
      if (!text.trim()) throw Error("Empty notice: " + path);
      return { file, text };
    });
    rows.push({
      name,
      version: pin.version,
      license: pin.license,
      path,
      notices,
    });
  }
  if (!rows.length) throw Error("No production packages");
  return rows;
}
if (import.meta.main) {
  const rows = collectNotices();
  const output = process.argv[2];
  if (output) {
    const text = rows
      .map((row) =>
        [
          row.name + "@" + row.version + " (" + row.license + ")",
          row.path,
          ...row.notices.map((n) => "--- " + n.file + " ---\n" + n.text),
        ].join("\n"),
      )
      .join("\n\n");
    writeFileSync(resolve(output), text, { flag: "wx", mode: 0o600 });
  }
  console.log(
    JSON.stringify({
      packages: rows.length,
      files: rows.reduce((n, r) => n + r.notices.length, 0),
      licenses: Object.fromEntries(
        Object.entries(Object.groupBy(rows, (r) => r.license)).map(([k, v]) => [
          k,
          v.length,
        ]),
      ),
    }),
  );
}
