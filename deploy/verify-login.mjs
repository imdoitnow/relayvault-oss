import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const url = new URL(process.argv[2]);
assert.equal(url.protocol, "https:");
assert.equal(url.pathname, "/");
const password = readFileSync(process.argv[3], "utf8").trim();
const page = await fetch(url, { redirect: "error" });
assert.equal(page.status, 200);
assert.equal(page.headers.has("www-authenticate"), false);
assert.match(await page.text(), /관리 비밀번호/);
for (const asset of ["app.js", "style.css"]) {
  const res = await fetch(new URL(asset, url), { redirect: "error" });
  assert.equal(res.status, 200);
  assert.doesNotMatch(res.headers.get("content-type"), /text\/html/);
}
let token = "";
async function call(action, password, scope) {
  return fetch(new URL("api", url), {
    method: "POST",
    redirect: "error",
    headers: {
      Origin: url.origin,
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
    },
    body: JSON.stringify({ action, password, scope }),
  });
}
assert.equal((await call("list")).status, 401);
assert.equal((await call("login", "")).status, 401);
const login = await call("login", password);
assert.equal(login.status, 200);
const data = await login.json();
token = data.token;
try {
  assert.deepEqual(data.scopes, ["qa", "work", "personal"]);
  assert.equal((await call("list")).status, 403);
  for (const scope of data.scopes)
    assert.equal((await call("list", undefined, scope)).status, 200);
} finally {
  assert.equal((await call("logout")).status, 200);
}
assert.equal((await call("list")).status, 401);
console.log("HTTPS login, list, logout and token revocation verified");
