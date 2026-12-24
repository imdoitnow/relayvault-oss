import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import {
  mkdtempSync,
  rmSync,
  copyFileSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { clientReport, clientVersion, clientBuild } from "./scripts/device.mjs";
import { release } from "./scripts/sign-windows.mjs";
import {
  root,
  updater,
  inspect,
  allowsUpdate,
} from "./scripts/windows-update.mjs";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const pem = publicKey.export({ type: "spki", format: "pem" });
function setup(t, { nativeProbe = false } = {}) {
  const dir = mkdtempSync(join(root, ".update-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(join(root, "package-lock.json"), join(dir, "package-lock.json"));
  let now = Date.now();
  const env = {
    dir,
    requests: [],
    probes: 0,
    clock: () => now,
    advance: (hours = 7) => (now += hours * 3600000),
  };
  env.publish = (build, security = false) => {
    env.tag = "v0.1.0-beta." + build;
    Object.assign(
      env,
      release(root, privateKey, env.tag, build, security, now),
    );
  };
  env.publish(clientBuild + 1);
  const simulatedProbe = async (entry) => {
    env.probes++;
    if (env.fail) throw Error("probe");
    assert.equal(typeof (await import(pathToFileURL(entry))).main, "function");
  };
  env.u = updater(
    dir,
    pem,
    async (url) => {
      env.requests.push(url);
      if (url.includes("api.github.com"))
        return JSON.stringify([
          ...(env.earlier ?? []),
          { tag_name: env.tag, assets: [{ name: "windows-update-v2.json" }] },
        ]);
      if (url.endsWith("windows-update-v2.json")) return env.manifest;
      assert.ok(url.endsWith("/" + env.tag + "/windows-runtime-v2.json"));
      return env.runtime;
    },
    nativeProbe ? undefined : simulatedProbe,
    () => now,
    () => {
      env.notified = true;
    },
  );
  return env;
}
test(
  "Windows verifies the staged runtime with the isolated DPAPI worker before promotion",
  { skip: process.platform !== "win32", timeout: 60000 },
  async (t) => {
    const { u, tag } = setup(t, { nativeProbe: true });
    await u.check();
    assert.equal(u.status().active, clientVersion);
    assert.equal(u.status().pending, tag);
    await u.launch(async (entry) => assert.ok(entry));
    assert.equal(u.status().active, tag);
  },
);
test("signed runtime is deferred to next start, coalesces checks and preserves local files", async (t) => {
  const e = setup(t),
    u = e.u;
  for (const f of ["device.dpapi", "ego.json"])
    writeFileSync(join(e.dir, f), "fixture");
  await Promise.all([u.check(), u.check()]);
  assert.equal(e.requests.length, 3);
  assert.equal(u.status().active, clientVersion);
  assert.equal(u.status().pending, e.tag);
  const before = clientReport("windows", u.status());
  assert.equal(before.pending, e.tag);
  assert.equal(before.active, undefined);
  const start = async (entry) => assert.ok(entry);
  await u.launch(start);
  assert.equal(u.status().active, e.tag);
  const running = clientReport("windows", u.status());
  assert.equal(running.version, clientVersion);
  assert.equal(running.active, e.tag);
  assert.equal(running.pending, undefined);
  assert.equal(clientReport("macos", u.status()).active, undefined);
  await u.check();
  assert.equal(e.probes, 1);
  for (const f of ["device.dpapi", "ego.json"])
    assert.equal(readFileSync(join(e.dir, f), "utf8"), "fixture");
});
test("invalid signatures, wrong tag, expired metadata and modified runtime never run", async (t) => {
  const e = setup(t);
  const other = generateKeyPairSync("ed25519").publicKey.export({
    type: "spki",
    format: "pem",
  });
  assert.throws(() => inspect(e.manifest, other, e.tag, Date.now()));
  assert.throws(() => inspect(e.manifest, pem, "v1.0.0", Date.now()));
  assert.throws(() =>
    inspect(e.manifest, pem, e.tag, Date.now() + 91 * 86400000),
  );
  e.manifest = e.manifest.replace("beta.", "rc.");
  await assert.rejects(e.u.check("apply"));
  e.publish(clientBuild + 1);
  e.runtime += " ";
  await assert.rejects(e.u.check("apply"));
  assert.equal(e.probes, 0);
  assert.equal(e.u.status().pending, undefined);
});
test("manual, notify, explicit apply and incompatible dependency policy", async (t) => {
  const e = setup(t),
    u = e.u;
  u.mode("manual");
  await u.check();
  assert.equal(e.requests.length, 0);
  u.mode("notify");
  e.publish(clientBuild + 2, true);
  await u.check();
  assert.equal(e.requests.length, 2);
  assert.equal(u.status().available.security, true);
  assert.ok(e.notified);
  await u.check("apply");
  assert.equal(u.status().pending, e.tag);
  e.publish(clientBuild + 3);
  writeFileSync(join(e.dir, "package-lock.json"), "{}");
  await u.check("apply");
  assert.equal(u.status().available.compatible, false);
  assert.equal(e.probes, 1);
});
test("probe failure, startup failure, replay and local damage recover safely", async (t) => {
  const e = setup(t),
    u = e.u;
  e.fail = true;
  await assert.rejects(u.check("apply"));
  assert.equal(u.status().pending, undefined);
  e.fail = false;
  await u.check("apply");
  let first;
  await u.launch(async (entry) => {
    first = entry;
  });
  e.publish(clientBuild + 3);
  await u.check("apply");
  const attempts = [];
  await u.launch(async (entry) => {
    attempts.push(entry);
    if (entry !== first) throw Error("startup");
  });
  assert.equal(attempts.length, 2);
  assert.equal(u.status().result, "rollback");
  assert.equal(u.status().active, "v0.1.0-beta." + (clientBuild + 1));
  e.publish(clientBuild + 2);
  await u.check("apply");
  assert.equal(u.status().pending, undefined);
  writeFileSync(first, "tampered");
  await u.launch(async (entry) => assert.equal(entry, null));
  assert.equal(u.status().active, clientVersion);
});

test("manual mode cancels unattended activation, later explicit apply still works", async (t) => {
  const e = setup(t);
  await e.u.check();
  e.u.mode("manual");
  assert.equal(e.u.status().pending, undefined);
  await e.u.check("apply");
  assert.equal(e.u.status().pending, e.tag);
  e.advance(91 * 24);
  await e.u.launch(async (entry) => assert.equal(entry, null));
  assert.equal(e.u.status().pending, undefined);
});
test("offline and unprovisioned clients keep the installed runtime", async (t) => {
  const e = setup(t);
  let calls = 0;
  const offline = async () => {
    calls++;
    throw Error("offline");
  };
  const disabled = updater(e.dir, "", offline);
  await disabled.check();
  assert.equal(calls, 0);
  assert.equal(disabled.status().configured, false);
  const u = updater(e.dir, pem, offline, undefined, e.clock);
  await assert.rejects(u.check());
  await u.check();
  assert.equal(calls, 1);
  await u.launch(async (entry) => assert.equal(entry, null));
  e.advance();
  await assert.rejects(u.check());
  assert.equal(calls, 2);
});

test("installed build, same tag and older releases never fetch a runtime", async (t) => {
  const e = setup(t);
  for (const build of [clientBuild - 1, clientBuild, clientBuild + 1]) {
    e.publish(build);
    if (build > clientBuild) {
      e.tag = clientVersion;
      Object.assign(
        e,
        release(root, privateKey, clientVersion, build, false, e.clock()),
      );
    }
    await e.u.check("apply");
    assert.equal(e.u.status().pending, undefined);
    assert.equal(e.u.status().active, clientVersion);
  }
  assert.equal(e.requests.length, 6);
  assert.equal(e.probes, 0);
});

test("release channel follows the installed bootstrap and excludes experiments", () => {
  const tags = ["v0.2.0-alpha.1", "v0.2.0-beta.1", "v0.2.0-rc.1", "v0.2.0"];
  for (const [stage, installed] of tags.entries()) {
    assert.deepEqual(
      tags.map((tag) => allowsUpdate(tag, installed)),
      tags.map((_, i) => i > 0 && i >= stage),
    );
  }
  for (const tag of [null, "", "v1.0.0-dev.1", "v1.0.0-beta.1/path"])
    assert.equal(allowsUpdate(tag), false);
  assert.throws(
    () => release(root, privateKey, tags[0], clientBuild + 1, false),
    /channel excluded/,
  );
});

test("automatic and manual checks skip a newer experimental artifact", async (t) => {
  for (const action of ["background", "check", "apply"]) {
    const e = setup(t);
    e.earlier = [
      {
        tag_name: "v99.0.0-alpha.1",
        assets: [{ name: "windows-update-v2.json" }],
      },
    ];
    await e.u.check(action);
    assert.ok(e.requests.every((url) => !url.includes("alpha")));
    assert.equal(
      action === "check" ? e.u.status().available?.tag : e.u.status().pending,
      e.tag,
    );
  }
});

test("a beta install ignores an experimental update left in its local cache", async (t) => {
  const e = setup(t);
  await e.u.check();
  const db = new DatabaseSync(
    join(e.dir, ".relayvault-updates", "state.sqlite"),
  );
  try {
    const state = JSON.parse(
      db.prepare("SELECT data FROM settings WHERE id=1").get().data,
    );
    state.pending.tag = "v0.2.0-alpha.1";
    db.prepare("UPDATE settings SET data=? WHERE id=1").run(
      JSON.stringify(state),
    );
  } finally {
    db.close();
  }
  assert.equal(e.u.status().pending, undefined);
  await e.u.launch(async (entry) => assert.equal(entry, null));
  assert.equal(e.u.status().active, clientVersion);
});
