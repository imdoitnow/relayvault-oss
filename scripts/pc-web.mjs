import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { privateChannel } from "./pc.mjs";
import { serviceIdentity, pcWorker } from "./pc-pipe.mjs";
const origin = "https://relayvault.invalid";
const assets = new Map(
  [
    ["/", "pc.html"],
    ["/style.css", "style.css"],
    ["/pc.js", "pc.js"],
  ].map(([path, file]) => [
    origin + path,
    readFileSync(new URL("../web/" + file, import.meta.url)),
  ]),
);
const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
// No listening port, browser profile, OS cookie or shared bearer token.
export async function openAdmin(browser, worker, now = Date.now) {
  const context = await browser.newContext({
    serviceWorkers: "block",
    acceptDownloads: false,
  });
  const page = await context.newPage();
  let password,
    expires = 0,
    timer,
    busy = false,
    revision;
  function clear() {
    clearTimeout(timer);
    password = revision = undefined;
    expires = 0;
  }
  page.on("close", clear);
  await context.route("**/*", async (route) => {
    const req = route.request(),
      url = req.url();
    if (req.frame() !== page.mainFrame()) return route.abort();
    if (req.method() === "GET" && assets.has(url))
      return route.fulfill({
        headers,
        contentType: url.endsWith(".css")
          ? "text/css"
          : url.endsWith(".js")
            ? "text/javascript"
            : "text/html; charset=utf-8",
        body: assets.get(url),
      });
    if (
      url !== origin + "/api" ||
      req.method() !== "POST" ||
      req.headers().origin !== origin ||
      req.headers()["content-type"] !== "application/json" ||
      busy
    )
      return route.abort();
    busy = true;
    try {
      const change = req.postDataJSON();
      if (change.action === "logout") {
        clear();
        return await route.fulfill({ headers, json: {} });
      }
      if (change.action === "login") {
        clear();
        password = change.password;
        expires = now() + 300000;
        timer = setTimeout(clear, 300000);
        timer.unref();
        change.action = "review";
        delete change.password;
      }
      if (!password || now() >= expires) {
        clear();
        return await route.fulfill({ headers, json: { locked: true } });
      }
      const call = (change) => worker({ op: "manage", password, change });
      if (change.action !== "review") {
        const latest = await call({ action: "review" });
        if (JSON.stringify(latest) !== revision || now() >= expires)
          throw Error();
      }
      const view = await call(change);
      if (page.isClosed() || now() >= expires) throw Error();
      revision = JSON.stringify(view);
      await route.fulfill({ headers, json: { view, expires } });
    } catch {
      clear();
      await route.fulfill({ headers, status: 403, body: "" }).catch(() => {});
    } finally {
      busy = false;
    }
  });
  await page.goto(origin + "/");
  return page;
}
if (import.meta.main) {
  const { owner, agent } = JSON.parse(
    readFileSync(new URL("../identity.json", import.meta.url), "utf8"),
  );
  if (serviceIdentity(owner) !== agent) throw Error("Different Windows user");
  const browser = await chromium.launch({
    channel: privateChannel(),
    headless: false,
    chromiumSandbox: true,
    args: [
      "--disable-background-networking",
      "--disable-extensions",
      "--host-resolver-rules=MAP * ~NOTFOUND",
    ],
  });
  try {
    const page = await openAdmin(browser, pcWorker(owner, agent));
    await page.waitForEvent("close", { timeout: 0 }).catch(() => {});
  } finally {
    await browser.close();
  }
}
