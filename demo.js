import { randomBytes } from "node:crypto";
import { adminServer } from "./admin.js";
import { init, open } from "./vault.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

process.umask(0o077);
const dir = mkdtempSync(join(tmpdir(), "relay-demo-"));
const key = join(dir, "key");
init(key);
const db = open(":memory:", key);
rmSync(dir, { recursive: true });
for (const name of ["qa-admin", "qa-member", "qa-review"]) {
  db.save(name, {
    user: name,
    pass: randomBytes(24).toString("hex"),
    login: "https://example.org/login",
    target: "https://example.org/login",
    content: "autofill",
    autofill: true,
  });
}
const secret = randomBytes(15).toString("base64url");
const server = adminServer(db, secret, Date.now, "데모");
server.listen(4317, "127.0.0.1", () => {
  console.log("http://127.0.0.1:4317 · 2시간 후 종료 · 테스트 전용");
  console.log(secret);
});
setTimeout(
  () => {
    server.close();
    server.closeAllConnections();
    db.close();
  },
  2 * 60 * 60 * 1000,
);
