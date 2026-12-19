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
          user: role + "@example.org",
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
            body = `<form id="authentication"><input type=email autocomplete=email><input type=password autocomplete=current-password></form>
 <button type=submit form="authentication" disabled>Login</button>
 <script>document.oninput=()=>document.querySelector('button').disabled=false;
 document.querySelector("form").onsubmit=async e=>{e.preventDefault();const fields=document.querySelectorAll("input");
 const result=await fetch("/session",{method:"POST",body:JSON.stringify([fields[0].value,fields[1].value])});if(result.ok) location.replace("${destination}/callback?code=demo&state=expected");}</script>`;
          else if (u.href === id + "session") {
            assert.equal(request.method(), "POST");
            assert.deepEqual(request.postDataJSON(), [
              role + "@example.org",
              "fixture-only",
            ]);
            submissions++;
            body = "ok";
          } else if (u.pathname === "/callback") {
            headers["set-cookie"] =
              "sid=" +
              role +
              "; Secure; Path=/; " +
              (mode === "ok" ? "HttpOnly" : "");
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
  assert.equal(submissions, 3);
});
