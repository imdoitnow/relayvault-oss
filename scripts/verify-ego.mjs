// Exercise the CLI's Node runtime and real pipe, without calling a browser API.
// No installed profiles, vault, tokens, pages or remote services are accessed.
import { runEgo, launchEgo } from "./ego.mjs";
import { lookupProfiles } from "./setup-ego.mjs";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, isAbsolute } from "node:path";
import assert from "node:assert/strict";

function fixture(busy = false) {
  let space,
    current,
    checks = 0;
  return {
    profiles: async () => [
      { id: "Test 1", name: "RV-mock", isDefault: false },
      { id: "Default", isDefault: true },
    ],
    listTaskSpaces: async () => [
      {
        profileId: "Default",
        name: busy ? "RelayVault-Sequential-existing" : "unrelated",
      },
      ...(space ? [space] : []),
    ],
    createTaskSpace: async (name, { profileId }) => {
      space = { id: 42, name, profileId, ownership: "agent" };
      const page = {
        goto: async (url) => {
          if (url === "https://login.example.org/")
            current =
              "https://login.example.org/auth?client_id=fixture&redirect_uri=https%3A%2F%2Fwork.example.org%2Ffinish&response_type=code&code_challenge_method=S256&code_challenge=" +
              "a".repeat(43) +
              "&state=synthetic";
          else if (
            url ===
            "https://work.example.org/finish?code=fixture&state=synthetic"
          )
            current = "https://work.example.org/home";
          else throw Error();
        },
        evaluate: async () => !name.endsWith("changed") || ++checks < 2,
        url: async () => current,
      };
      return {
        spaceId: 42,
        ownership: "agent",
        page: (label) => (label === "p1" ? page : null),
        pages: async () => [page],
        finish: async () => {},
      };
    },
  };
}
export async function verifyEgo(executable) {
  const root = mkdtempSync(join(tmpdir(), "rv-ego-"));
  try {
    const ids = lookupProfiles(executable, ["mock"], (exe, args, options) => {
      const key = "{profiles,listTaskSpaces}";
      assert.ok(options.input.includes(key));
      const input = options.input.replace(
        key,
        () => "(" + fixture.toString() + ")()",
      );
      return spawnSync(exe || process.execPath, exe ? args : [], {
        ...options,
        input,
      });
    });
    assert.deepEqual(ids, ["Test 1"]);
    let busy = false;
    const launch = (exe, script) => {
      const key = "{profiles,listTaskSpaces,createTaskSpace}";
      assert.ok(script.includes(key));
      const code = script.replace(
        key,
        () => "(" + fixture.toString() + ")(" + busy + ")",
      );
      if (exe)
        return launchEgo(
          exe,
          'if ([typeof profiles, typeof listTaskSpaces, typeof createTaskSpace].some(t=>t!=="function")) throw Error("Ego API unavailable");\n' +
            code,
        );
      const child = spawn(process.execPath, ["--input-type=module"], {
        stdio: ["pipe", "ignore", "ignore"],
      });
      child.stdin.end(code);
      return child;
    };
    let calls = 0;
    const attempt = (profileId, sequential = false, suffix = "test") =>
      runEgo(
        { profileId, executable, sequential },
        sequential ? "RelayVault-Sequential-" + suffix : "mock",
        {
          loginUrl: "https://login.example.org/",
          serviceUrl: "https://work.example.org/",
        },
        async (request) => {
          calls++;
          assert.equal(new URL(request).searchParams.get("state"), "synthetic");
          return {
            origin: "https://work.example.org",
            callback:
              "https://work.example.org/finish?code=fixture&state=synthetic",
          };
        },
        root,
        launch,
      );
    await attempt("Test 1");
    await assert.rejects(attempt("Default"));
    assert.equal(calls, 1);
    busy = true;
    await assert.rejects(attempt(undefined, true), { stage: "ego" });
    busy = false;
    await attempt(undefined, true);
    await assert.rejects(attempt(undefined, true, "changed"), {
      stage: "signed-out-check",
    });
    assert.equal(calls, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
if (import.meta.main) {
  const exe = process.argv[2];
  if (
    !exe ||
    !isAbsolute(exe) ||
    (process.platform === "win32" && !/\\ego-browser\.exe$/i.test(exe))
  )
    throw Error("Pass absolute Ego CLI path");
  await verifyEgo(exe);
  console.log(
    "Ego Node runtime, local pipe and simulated profile isolation passed. No real tabs used.",
  );
}
