import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { randomBytes, createHash } from "node:crypto";
import { bindRequest, validReturn, continueInBrowser } from "./continuation.js";
import { webSession, loginPolicy } from "./web-login.js";
const loginUrl = "https://id.example.org/",
  serviceUrl = "https://work.example.net/";
const selected = { loginUrl, serviceUrl };
const policy = loginPolicy(loginUrl, serviceUrl);
const fresh = () => randomBytes(32).toString("base64url");
const challenge = (v) => createHash("sha256").update(v).digest("base64url");
const start = (verifier, state) =>
  loginUrl +
  "authorize?" +
  new URLSearchParams({
    client_id: "browser",
    redirect_uri: serviceUrl + "finish",
    state,
    response_type: "code",
    scope: "read",
    code_challenge_method: "S256",
    code_challenge: challenge(verifier),
  });
test("authorization continuation rejects mutated clients, scope, callbacks, state and replay", () => {
  const a = start(fresh(), fresh()),
    b = start(fresh(), fresh());
  const binding = bindRequest(a, b, policy);
  for (const value of [
    a,
    b + "&scope=read",
    b + "&other=x",
    b.replace("scope=read", "scope=write"),
    b.replace("browser", "other"),
    b.replace("/authorize", "/other"),
    b.replace("work.example.net", "evil.example.net"),
    b.replace("finish", "other"),
    b.replace("S256", "plain"),
    b + "&response_mode=form_post",
    b.replace(/code_challenge=[^&]+/, "code_challenge=invalid"),
  ])
    assert.throws(() => bindRequest(a, value, policy));
  const target = serviceUrl + "finish?code=one&state=" + binding.state;
  assert.equal(validReturn(target, policy, binding), target);
  for (const bad of [
    target + "#x",
    target + "&next=other",
    target + "&code=two",
    target.replace("finish", "other"),
    target.replace("work.example.net", "evil.example.net"),
    target.replace(binding.state, "wrong"),
  ])
    assert.throws(() => validReturn(bad, policy, binding));
});

test("two background work browsers keep their own PKCE verifier and SPA sessions without a cookie transfer", async (t) => {
  const browser = await chromium.launch({
    channel: "chrome",
    chromiumSandbox: true,
  });
  t.after(() => browser.close());
  const pages = [];
  for (const role of ["manager", "member"]) {
    const work = await chromium.launch({
      channel:
        role === "member"
          ? (process.env.RELAY_TEST_SECOND_CHANNEL ?? "chrome")
          : "chrome",
      chromiumSandbox: true,
      headless: true,
    });
    t.after(() => work.close());
    const page = await work.newPage();
    const verifier = fresh(),
      state = fresh(),
      request = start(verifier, state),
      independent = start(fresh(), fresh());
    const code = fresh();
    const privateBrowser = await browser.newContext();
    t.after(() => privateBrowser.close());
    let grants = 0;
    await page.route("**/*", async (route) => {
      const req = route.request(),
        u = new URL(req.url());
      if (req.url() === loginUrl)
        return route.fulfill({
          contentType: "text/html",
          body:
            "<script>location.replace(" +
            JSON.stringify(serviceUrl + "start") +
            ")</script>",
        });
      if (req.url() === serviceUrl + "start")
        return route.fulfill({
          contentType: "text/html",
          body:
            '<script>sessionStorage.setItem("verifier",' +
            JSON.stringify(verifier) +
            ");location.replace(" +
            JSON.stringify(request) +
            ")</script>",
        });
      if (req.url() === request)
        return route.fulfill({
          contentType: "text/html",
          body: "Waiting for authorization",
        });
      if (
        u.origin === policy.destination &&
        u.pathname === "/finish" &&
        u.searchParams.get("code") === code &&
        u.searchParams.get("state") === state
      )
        return route.fulfill({
          contentType: "text/html",
          body: `<script>
 const v=sessionStorage.getItem("verifier");
 fetch("/redeem",{method:"POST",body:v}).then(r=>r.text()).then(role=>{localStorage.setItem("role",role);location.replace("/home")})
 </script>`,
        });
      if (
        req.url() === serviceUrl + "redeem" &&
        req.method() === "POST" &&
        challenge(req.postData()) ===
          new URL(request).searchParams.get("code_challenge")
      )
        return route.fulfill({ body: role });
      if (req.url() === serviceUrl + "home")
        return route.fulfill({
          contentType: "text/html",
          body: `<p></p><button>Sign out</button><script>
          document.querySelector("p").textContent=localStorage.getItem("role") || "guest";
          document.querySelector("button").onclick=()=>{
            localStorage.removeItem("role");
            sessionStorage.removeItem("verifier");
          };
          </script>`,
        });
      return route.abort();
    });
    await continueInBrowser(page, selected, async (href) => {
      assert.equal(href, request);
      return webSession(
        { newContext: async () => privateBrowser },
        loginUrl,
        serviceUrl,
        async () => {
          grants++;
          return {
            login: loginUrl,
            user: "fixture@example.org",
            pass: "fixture-only",
          };
        },
        async (req) => {
          const url = req.url();
          const html = (body) => ({
            status: 200,
            body: Buffer.from(body),
            headers: { "content-type": "text/html" },
          });
          if (url === loginUrl)
            return {
              status: 302,
              headers: { location: independent },
              body: Buffer.alloc(0),
            };
          if ([independent, request].includes(url))
            return html(`<form><input type=email><input type=password><button type=submit>Sign in</button></form>
 <script>document.querySelector("form").onsubmit=async e=>{e.preventDefault();await fetch("/session",{method:"POST"});location.replace("${serviceUrl}finish?state=${state}&code=${code}")}</script>`);
          if (url === loginUrl + "session") return html("ok");
          throw Error("Callback must only be consumed in the work browser");
        },
        href,
      );
    });
    assert.equal(grants, 1);
    assert.equal((await page.context().cookies()).length, 0);
    assert.equal(page.url(), serviceUrl + "home");
    pages.push(page);
  }
  for (const i of [0, 1, 0]) {
    await pages[i].reload();
    assert.equal(await pages[i].innerText("p"), ["manager", "member"][i]);
  }
  for (const [index, page] of pages.entries()) {
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.reload();
    assert.equal(await page.innerText("p"), "guest");
    if (index === 0) {
      await pages[1].reload();
      assert.equal(await pages[1].innerText("p"), "member");
    }
  }
});
