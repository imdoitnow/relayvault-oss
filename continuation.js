// A browser-owned authorization code flow. Neither side handles the service's
// verifier, token response, local storage or cookies. No URL is an MCP input.
import { authorization, loginPolicy } from "./web-login.js";
import { setTimeout as wait } from "node:timers/promises";

const unique = (url) => {
  if (typeof url !== "string" || url.length > 8192) throw Error();
  const u = new URL(url);
  if (
    u.hash ||
    u.username ||
    u.password ||
    new Set(u.searchParams.keys()).size !== u.searchParams.size
  )
    throw Error();
  return u;
};
export function checkRequest(href, policy) {
  const u = unique(href);
  const expected = authorization(u.href, policy);
  if (
    !expected ||
    (u.searchParams.has("response_mode") &&
      u.searchParams.get("response_mode") !== "query") ||
    !/^[\w-]{43}$/.test(u.searchParams.get("code_challenge")) ||
    unique(u.searchParams.get("redirect_uri")).search
  )
    throw Error();
  for (const key of ["state", "nonce"])
    if (
      u.searchParams.has(key) &&
      !/^[A-Za-z0-9._~-]{8,1024}$/.test(u.searchParams.get(key))
    )
      throw Error();
  return { url: u, expected };
}

export function bindRequest(template, request, policy) {
  if (policy.identity === policy.destination) throw Error();
  const { url: original } = checkRequest(template, policy);
  const { url: target, expected } = checkRequest(request, policy);
  if (original.pathname !== target.pathname) throw Error();
  const dynamic = ["state", "nonce", "code_challenge"];
  for (const k of new Set([
    ...original.searchParams.keys(),
    ...target.searchParams.keys(),
  ])) {
    const before = original.searchParams.get(k),
      after = target.searchParams.get(k);
    if (!dynamic.includes(k)) {
      if (before !== after) throw Error();
      continue;
    }
    if (!before || !after || before === after) throw Error();
  }
  return expected;
}

export function validReturn(href, policy, expected) {
  const u = unique(href);
  if (
    u.origin !== policy.destination ||
    u.pathname !== expected.path ||
    u.searchParams.get("state") !== expected.state ||
    !u.searchParams.get("code") ||
    [...u.searchParams.keys()].some(
      (k) => !["code", "state", "iss", "session_state"].includes(k),
    )
  )
    throw Error();
  return u.href;
}

export async function continueInBrowser(page, selected, authenticate) {
  const policy = loginPolicy(selected.loginUrl, selected.serviceUrl);
  if (policy.identity === policy.destination) throw Error();
  let stage = "browser";
  try {
    await page.goto(selected.loginUrl, {
      waitUntil: "domcontentloaded",
      timeout: 15000,
    });
    const stop = Date.now() + 15000;
    let request;
    do {
      const href = await page.url(),
        u = unique(href);
      if (![policy.identity, policy.destination].includes(u.origin))
        throw Error();
      if (u.origin === policy.identity) {
        stage = "authorization";
        if (authorization(href, policy)) {
          request = href;
          break;
        }
        stage = "browser";
      }
      await wait(150);
    } while (Date.now() < stop);
    if (!request) throw Error();
    stage = "authorization";
    const { expected } = checkRequest(request, policy);
    const result = await authenticate(request);
    if (result.origin !== policy.destination || (await page.url()) !== request)
      throw Error();
    const next = validReturn(result.callback, policy, expected);
    stage = "handoff";
    const response = await page.goto(next, {
      waitUntil: "domcontentloaded",
      timeout: 15000,
    });
    if (response?.status?.() >= 400) throw Error();
    const end = Date.now() + 12000;
    do {
      const current = new URL(await page.url());
      if (
        current.origin !== policy.destination ||
        current.searchParams.has("error")
      )
        throw Error();
      if (
        !current.searchParams.has("code") &&
        !current.searchParams.has("state")
      )
        return;
      await wait(150);
    } while (Date.now() < end);
    throw Error();
  } catch (e) {
    throw Object.assign(Error("Browser login incomplete"), {
      stage: e?.stage || stage,
    });
  }
}
