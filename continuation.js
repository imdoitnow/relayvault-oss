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
export function bindRequest(template, request, policy) {
  const original = unique(template),
    target = unique(request);
  const a = authorization(original.href, policy),
    b = authorization(target.href, policy);
  if (
    !a ||
    !b ||
    policy.identity === policy.destination ||
    original.pathname !== target.pathname
  )
    throw Error();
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
    if (
      !before ||
      !after ||
      before === after ||
      !/^[A-Za-z0-9._~-]{8,1024}$/.test(after)
    )
      throw Error();
  }
  if (!/^[\w-]{43}$/.test(target.searchParams.get("code_challenge")))
    throw Error();
  const callback = unique(target.searchParams.get("redirect_uri"));
  if (callback.search) throw Error();
  return b;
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
      if (u.origin === policy.identity && authorization(href, policy)) {
        request = href;
        break;
      }
      await wait(150);
    } while (Date.now() < stop);
    if (!request) throw Error();
    stage = "authorization";
    const expected = authorization(request, policy);
    const result = await authenticate(request);
    if (result.origin !== policy.destination || (await page.url()) !== request)
      throw Error();
    const next = validReturn(result.callback, policy, expected);
    stage = "handoff";
    await page.goto(next, { waitUntil: "domcontentloaded", timeout: 15000 });
    const end = Date.now() + 12000;
    do {
      const current = new URL(await page.url());
      if (current.origin !== policy.destination) throw Error();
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
