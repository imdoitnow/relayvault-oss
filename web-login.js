// The owner designates the credential origin and the service separately.
// This page is short-lived and never attached to an agent's CDP connection.
import { serviceOrigin } from "./account.js";
import { setTimeout as delay } from "node:timers/promises";

export function loginPolicy(loginUrl, serviceUrl) {
  const u = new URL(loginUrl);
  if (u.href !== loginUrl || u.href !== u.origin + u.pathname) throw Error();
  return {
    identity: serviceOrigin(u.origin),
    destination: serviceOrigin(serviceUrl),
  };
}

const authorizationFields = [
  "client_id",
  "state",
  "code_challenge",
  "redirect_uri",
  "response_type",
  "code_challenge_method",
];
const hasAuthorizationFields = (params) =>
  authorizationFields.some((k) => params.has(k));

export function authorization(url, { identity, destination }) {
  const u = new URL(url),
    q = u.searchParams;
  if (u.origin !== identity || u.username || u.password) throw Error();
  const fragment = new URLSearchParams(u.hash.slice(1).split("?").at(-1));
  if (hasAuthorizationFields(fragment)) throw Error();
  if (!hasAuthorizationFields(q)) return null;
  const one = (k) => q.getAll(k).length === 1 && q.get(k);
  if (
    u.hash ||
    !authorizationFields.every(one) ||
    q.get("response_type") !== "code" ||
    q.get("code_challenge_method") !== "S256"
  )
    throw Error();
  const redirect = new URL(q.get("redirect_uri"));
  if (
    redirect.origin !== destination ||
    redirect.username ||
    redirect.password ||
    redirect.hash
  )
    throw Error();
  return { path: redirect.pathname, state: q.get("state") };
}

// Inspect presence only. Never read or return challenge values.
const challengeField = 'input[autocomplete~="one-time-code" i]:visible';
export async function checkChallenge(page) {
  if (await page.locator(challengeField).first().isVisible())
    throw Object.assign(Error("Additional authentication required"), {
      stage: "additional-auth",
    });
}

// Revalidate in the top-level document both before and after requesting credentials.
function form({ expected, pair, submit = false, passwordOnly }) {
  if (
    window !== top ||
    location.href !== expected ||
    document.querySelector("base[target]")
  )
    return false;
  const visible = (s) =>
    [...document.querySelectorAll(s)].filter(
      (e) =>
        e.getClientRects().length &&
        getComputedStyle(e).visibility === "visible",
    );
  const passwords = visible("input[type=password]");
  const password = passwords[0],
    f = password?.form;
  if (
    passwords.length !== 1 ||
    visible('input[autocomplete~="one-time-code" i]').length ||
    !f ||
    password.autocomplete === "new-password" ||
    !["", "_self"].includes(f.target)
  )
    return false;
  const action = new URL(
    f.getAttribute("action") || location.href,
    document.baseURI,
  );
  if (
    action.origin !== location.origin ||
    action.username ||
    action.password ||
    f.method === "dialog"
  )
    return false;
  const users = visible("input").filter(
    (e) =>
      e.form === f &&
      ["email", "text"].includes(e.type) &&
      !["one-time-code", "new-password"].includes(e.autocomplete),
  );
  const buttons = visible("button,input").filter(
    (e) => e.type === "submit" && e.form === f,
  );
  if (
    users.length > 1 ||
    (passwordOnly !== undefined && passwordOnly !== (users.length === 0)) ||
    (!users.length &&
      (password.autocomplete !== "current-password" ||
        [...f.elements].some(
          (e) =>
            e !== password &&
            e.matches("input,textarea,select") &&
            !["hidden", "submit", "button", "reset"].includes(e.type),
        ))) ||
    buttons.length !== 1 ||
    [...users, password].some((e) => e.disabled || e.readOnly) ||
    ["formaction", "formtarget", "formmethod"].some((k) =>
      buttons[0].hasAttribute(k),
    )
  )
    return false;
  if (submit) {
    if (
      buttons[0].disabled ||
      !password.value ||
      (users.length && !users[0].value)
    )
      return false;
    if (f.method !== "post")
      f.addEventListener("submit", (e) => e.preventDefault(), { once: true });
    buttons[0].click();
    return true;
  }
  if (!pair) return true;
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  ).set;
  for (const [field, value] of [
    ...(users.length ? [[users[0], pair.user]] : []),
    [password, pair.pass],
  ]) {
    setter.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return true;
}

export async function webSession(
  browser,
  loginUrl,
  serviceUrl,
  credential,
  send,
  request,
  auto = false,
) {
  const policy = loginPolicy(loginUrl, serviceUrl),
    { identity, destination } = policy;
  const context = await browser.newContext({
    serviceWorkers: "block",
    acceptDownloads: false,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await context.routeWebSocket("**/*", (socket) => socket.close());
  const continuation = request ? await import("./continuation.js") : null;
  let callback;
  let sent = false;
  let sawAuthorization = false;
  let submitted = false,
    returned = false,
    oauth,
    stage = "form",
    problem;
  const allowed = (u) =>
    [identity, destination].includes(u.origin) && !u.username && !u.password;
  const checkReturn = (u) => {
    if (!submitted || returned || u.origin !== destination) return;
    if (
      oauth &&
      (u.pathname !== oauth.path ||
        u.searchParams.getAll("state").length !== 1 ||
        u.searchParams.get("state") !== oauth.state ||
        u.searchParams.getAll("code").length !== 1 ||
        !u.searchParams.get("code"))
    )
      throw Error();
    if (continuation)
      callback = continuation.validReturn(u.href, policy, oauth);
    returned = true;
  };
  await context.route("**/*", async (route) => {
    const req = route.request();
    try {
      const target = new URL(req.url()),
        nav = req.isNavigationRequest(),
        method = req.method();
      if (
        !allowed(target) ||
        req.frame() !== page.mainFrame() ||
        !["GET", "POST", "HEAD"].includes(method)
      )
        return await route.abort();
      if (nav && method === "GET") {
        // A later redirect can hide the original request from the form URL.
        // In that case we cannot bind the login safely as an ordinary form.
        if (
          auto &&
          !submitted &&
          target.origin === identity &&
          hasAuthorizationFields(target.searchParams)
        )
          sawAuthorization = true;
        checkReturn(target);
      }
      if (callback) return await route.abort();
      if (method === "POST") {
        if (
          !submitted ||
          (!returned && (sent || target.origin !== identity)) ||
          (!nav && !["fetch", "xhr"].includes(req.resourceType()))
        )
          return await route.abort();
        if (nav && target.origin !== identity) return await route.abort();
        if (target.origin === identity) sent = true;
      }
      const { headers, status, body } = await send(req);
      for (const key of [
        "transfer-encoding",
        "connection",
        "content-length",
        "keep-alive",
        "alt-svc",
      ])
        delete headers[key];
      if (Array.isArray(headers["set-cookie"]))
        headers["set-cookie"] = headers["set-cookie"].join("\n");
      if (method === "POST" && status >= 400) problem = "rejected";
      if (headers.location && [301, 302, 303, 307, 308].includes(status)) {
        const next = new URL(headers.location, target);
        if (
          !allowed(next) ||
          (method === "POST" && ![302, 303].includes(status))
        )
          return await route.abort();
        // Chromium may follow a 3xx without calling route again. Start a
        // new checked GET instead, never replay a body or forward headers.
        if (continuation && submitted && next.origin === destination) {
          checkReturn(next);
          return await route.abort();
        }
        if (!nav) return await route.abort();
        const href = next.href
          .replaceAll("&", "&amp;")
          .replaceAll('"', "&quot;")
          .replaceAll("<", "&lt;");
        return await route.fulfill({
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy": "default-src 'none'; base-uri 'none'",
            "referrer-policy": "no-referrer",
            ...(headers["set-cookie"]
              ? { "set-cookie": headers["set-cookie"] }
              : {}),
          },
          body: '<meta http-equiv="refresh" content="0;url=' + href + '">',
        });
      }
      if (nav) {
        // A JS-driven form may omit method; never allow browser GET serialization.
        const csp =
          "form-action " +
          (target.origin === identity ? "'self'" : "'none'") +
          "; frame-src 'none'; object-src 'none'; base-uri 'self'; connect-src 'self'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; worker-src 'none'";
        headers["content-security-policy"] = [
          headers["content-security-policy"],
          csp,
        ]
          .filter(Boolean)
          .join(", ");
      }
      await route.fulfill({ status, body, headers });
    } catch {
      if (submitted && (req.isNavigationRequest() || req.method() === "POST"))
        problem = "routing";
      await route.abort().catch(() => {});
    }
  });
  try {
    await page.goto(loginUrl, { waitUntil: "domcontentloaded" });
    // SSR can expose the form before its submit handler is attached. Wait for a
    // settled document and restart discovery if the initial page bounces.
    const fields = page
      .locator("input[type=password]:visible, " + challengeField)
      .first();
    const end = Date.now() + 15000;
    let expected;
    while (Date.now() < end) {
      await fields.waitFor({ timeout: Math.max(1, end - Date.now()) });
      await checkChallenge(page);
      const candidate = page.url();
      await page.waitForLoadState("load");
      await delay(600);
      if (candidate !== page.url() || new URL(candidate).origin !== identity)
        continue;
      stage = "authorization";
      oauth = authorization(candidate, policy);
      if (sawAuthorization && !oauth) throw Error();
      stage = "form";
      if (
        !(await page.evaluate(form, { expected: candidate }).catch(() => false))
      )
        continue;
      expected = candidate;
      break;
    }
    if (!expected) throw Error();
    if (page.url() !== expected) throw Error();
    await checkChallenge(page);
    // Only this pre-grant result permits switching to the work browser.
    // No cookie, URL or request state from this discovery leaves the runner.
    if (auto && !continuation && oauth) {
      stage = "authorization";
      const { checkRequest } = await import("./continuation.js");
      checkRequest(expected, policy);
      if (identity !== destination) return { next: "oauth" };
    }
    if (continuation) {
      stage = "authorization";
      oauth = continuation.bindRequest(expected, request, policy);
      await page.goto(request, { waitUntil: "load" });
      await fields.waitFor();
      await delay(600);
      await checkChallenge(page);
      expected = request;
      if (page.url() !== request || !(await page.evaluate(form, { expected })))
        throw Error();
    }
    const before = await context.cookies(destination);
    stage = "grant";
    const pair = await credential();
    stage = "submit";
    if (
      pair.login !== loginUrl ||
      typeof pair.user !== "string" ||
      !pair.pass ||
      !(await page.evaluate(form, {
        expected,
        passwordOnly: pair.user === "",
        pair: { user: pair.user, pass: pair.pass },
      }))
    )
      throw Error();
    await page
      .locator(
        "button[type=submit]:enabled,button:not([type]):enabled,input[type=submit]:enabled",
      )
      .first()
      .waitFor({ timeout: 3500 });
    submitted = true;
    if (
      !(await page.evaluate(form, {
        expected,
        submit: true,
        passwordOnly: pair.user === "",
      }))
    )
      throw Error();
    stage = "callback";
    const until = Date.now() + 16000;
    while (Date.now() < until) {
      if (problem) throw Error();
      if (callback) return { origin: destination, callback };
      await checkChallenge(page);
      if (continuation) {
        await delay(100);
        continue;
      }
      const current = new URL(page.url());
      if (current.origin === destination && (!oauth || returned)) {
        stage = "session";
        const cookies = (await context.cookies(destination))
          .filter(
            (c) =>
              c.secure &&
              c.httpOnly &&
              !c.partitionKey &&
              c.path === "/" &&
              !before.some(
                (old) => old.name === c.name && old.value === c.value,
              ),
          )
          .map(({ name, value, sameSite }) => ({ name, value, sameSite }));
        if (cookies.length) return { origin: destination, cookies };
      }
      await delay(200);
    }
    throw Error();
  } catch (error) {
    if (stage === "callback" && !sent) stage = "submit";
    if (error?.stage === "additional-auth") stage = error.stage;
    throw Object.assign(Error("Private web login unavailable"), {
      stage: problem ?? stage,
    });
  }
}
