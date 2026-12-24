import { chromium } from "playwright";
import test from "node:test";
import assert from "node:assert/strict";
import { authorization, webSession, loginPolicy } from "./web-login.js";
const id = "https://identity.example.org/",
  destination = "https://service.example.net",
  policy = loginPolicy(id, destination);
const url =
  id +
  "login?client_id=demo&redirect_uri=" +
  encodeURIComponent(destination + "/callback") +
  "&code_challenge=demo&code_challenge_method=S256&state=expected&response_type=code";
test("generic sign-in checks exact origins and optional OAuth callback bindings", () => {
  assert.equal(authorization(id + "login", policy), null);
  assert.ok(authorization(url, policy));
  for (const bad of [
    id + "login#response_type=code",
    id + "login?state=partial",
    url.replace("service.example.net", "example.com"),
    url.replace("S256", "plain"),
    url + "&redirect_uri=x",
    url.replace("identity.example.org", "another.example.org"),
  ])
    assert.throws(() => authorization(bad, policy));
  for (const bad of [
    "http://service.example.net",
    "https://127.0.0.1/",
    destination + "/path",
    destination + "?foo",
  ])
    assert.throws(() => loginPolicy(id, bad));
});
test("Generic private SPA session transfers only fresh HTTPS cookies and keeps two agents separate", async (t) => {
  const browser = await chromium.launch({
    channel: "chrome",
    chromiumSandbox: true,
  });
  t.after(() => browser.close());
  let submissions = 0;
  const session = async (role, mode = "ok") => {
    const worker = await chromium.launch({
      channel: "chrome",
      chromiumSandbox: true,
    });
    try {
      return await webSession(
        worker,
        id,
        destination,
        () => ({
          login: id,
          user: role === "single" ? "" : role + "@example.org",
          pass: "fixture-only",
        }),
        async (request) => {
          const u = new URL(request.url());
          let body = "",
            headers = { "content-type": "text/html" };
          if (u.href === id)
            return {
              status: 307,
              headers: { location: url },
              body: Buffer.alloc(0),
            };
          else if (u.href === url)
            body = `<form id="authentication">${mode === "single" ? "" : "<input type=email autocomplete=email>"}<input type=password autocomplete=current-password></form>
 <button type=submit form="authentication" disabled>Login</button>
 <script>document.oninput=()=>document.querySelector('button').disabled=false;
 document.querySelector("form").onsubmit=async e=>{e.preventDefault();const fields=document.querySelectorAll("input");
 const result=await fetch("/session",{method:"POST",body:JSON.stringify(Array.from(fields,f=>f.value))});if(result.ok) location.replace("${destination}/callback?code=demo&state=expected");}</script>`;
          else if (u.href === id + "session") {
            assert.equal(request.method(), "POST");
            assert.deepEqual(
              request.postDataJSON(),
              role === "single"
                ? ["fixture-only"]
                : [role + "@example.org", "fixture-only"],
            );
            submissions++;
            body = "ok";
          } else if (u.pathname === "/callback") {
            headers["set-cookie"] =
              "sid=" +
              role +
              "; Secure; Path=/; " +
              (mode !== "unsafe" ? "HttpOnly" : "");
            body = '<script>location.replace("/")</script>';
          } else if (u.href === destination + "/") body = "signed in";
          else throw Error();
          return {
            headers,
            status: 200,
            body: Buffer.from(body),
          };
        },
      );
    } finally {
      await worker.close();
    }
  };
  const agents = [];
  for (const role of ["admin", "member"]) {
    const state = await session(role);
    assert.equal(state.origin, destination);
    assert.deepEqual(
      state.cookies.map((c) => c.name),
      ["sid"],
    );
    const agent = await browser.newContext();
    await agent.addCookies(
      state.cookies.map((c) => ({
        ...c,
        url: destination,
        secure: true,
        httpOnly: true,
      })),
    );
    const page = await agent.newPage();
    page.setDefaultTimeout(4000);
    await page.route("**/*", async (r) =>
      r.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          "<button>Dashboard</button><p>" +
          (await r.request().headerValue("cookie")) +
          "</p>",
      }),
    );
    await page.goto(destination);
    agents.push(page);
  }
  for (const i of [0, 1, 0]) {
    await agents[i].getByText("Dashboard").click();
    assert.equal(
      await agents[i].innerText("p"),
      "sid=" + ["admin", "member"][i],
    );
  }
  await assert.rejects(session("missing", "unsafe"));
  await assert.rejects(session("single"), { stage: "submit" });
  await assert.rejects(session("member", "single"), { stage: "submit" });
  assert.equal((await session("single", "single")).cookies[0].value, "single");
  assert.equal(submissions, 4);
});

test("auto routes only validated requests before credentials, never resubmits after a challenge or rejection", async (t) => {
  const browser = await chromium.launch({
    channel: "chrome",
    chromiumSandbox: true,
  });
  t.after(() => browser.close());
  const request = url.replace(
    "code_challenge=demo",
    "code_challenge=" + "a".repeat(43),
  );
  let grants = 0,
    posts = 0;
  async function signIn(mode, service = destination) {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const otp = '<input autocomplete="one-time-code" name="code">';
    const form =
      '<form method="post" action="/submit"><input type="password" name="p" autocomplete="current-password"><button>Enter</button></form>';
    try {
      return await webSession(
        { newContext: async () => context },
        id,
        service,
        async () => {
          grants++;
          return { login: id, user: "", pass: "fixture-only" };
        },
        async (req) => {
          const html = (body, headers = {}, status = 200) => ({
            status,
            headers: { "content-type": "text/html", ...headers },
            body: Buffer.from(body),
          });
          if (req.method() === "POST") {
            assert.equal(req.url(), id + "submit");
            assert.equal(req.postData(), "p=fixture-only");
            posts++;
            if (mode === "rejected") return html("denied", {}, 401);
            if (mode === "challenge") return html(otp);
            return html("", { location: new URL("/home", service).href }, 303);
          }
          if (req.url() === id) {
            if (mode === "otp") return html(form + otp);
            if (mode === "stripped")
              return html("", { location: request }, 302);
            if (mode.startsWith("https:"))
              return html("", { location: mode }, 302);
            return html(form);
          }
          if (mode === "stripped" && req.url() === request)
            return html("", { location: id + "form" }, 302);
          if (req.url() === id + "form") return html(form);
          if (req.url() === mode) return html(form);
          if (req.url() === new URL("/home", service).href)
            return html("member", {
              "set-cookie": "sid=ok; Secure; HttpOnly; Path=/",
            });
          throw Error();
        },
        undefined,
        true,
      );
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(await signIn(request), { next: "oauth" });
  for (const bad of [
    "stripped",
    id + "login?code_challenge=partial",
    request.replace("S256", "plain"),
    request.replace("a".repeat(43), "bad"),
    request.replace("service.example.net", "other.example.org"),
  ])
    await assert.rejects(signIn(bad), { stage: "authorization" });
  await assert.rejects(signIn("otp"), { stage: "additional-auth" });
  assert.deepEqual([grants, posts], [0, 0]);
  await assert.rejects(signIn("rejected"), { stage: "rejected" });
  assert.deepEqual([grants, posts], [1, 1]);
  await assert.rejects(signIn("challenge"), { stage: "additional-auth" });
  assert.deepEqual([grants, posts], [2, 2]);
  for (const service of [destination, id]) {
    const result = await signIn("plain", service);
    assert.equal(result.origin, new URL(service).origin);
    assert.equal(result.cookies[0].name, "sid");
  }
  assert.deepEqual([grants, posts], [4, 4]);
});
