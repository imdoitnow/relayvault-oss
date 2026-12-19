import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { collectNotices } from "./scripts/notices.mjs";
function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), "rv-report-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
test("notice collection covers locked runtime packages and preserves bundled notices without overwriting", (t) => {
  const root = workspace(t),
    output = join(root, "notices.txt");
  const rows = collectNotices();
  const pins = JSON.parse(readFileSync("package-lock.json", "utf8")).packages;
  assert.equal(
    rows.length,
    Object.entries(pins).filter(([p, pin]) => p && !pin.dev).length,
  );
  const run = () =>
    execFileSync(process.execPath, ["scripts/notices.mjs", output], {
      stdio: "pipe",
    });
  run();
  const content = readFileSync(output, "utf8");
  for (const row of rows) {
    assert.ok(content.includes(row.name + "@" + row.version));
    for (const n of row.notices) assert.ok(content.includes(n.text));
  }
  for (const name of ["playwright", "playwright-core"]) {
    assert.deepEqual(
      rows.find((r) => r.name === name).notices.map((n) => n.file),
      ["LICENSE", "NOTICE", "ThirdPartyNotices.txt"],
    );
  }
  assert.throws(run, /EEXIST/);
  assert.equal(readFileSync(output, "utf8"), content);
});
