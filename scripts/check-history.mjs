// Read only reachable local publication refs. Never print file contents or matches.
import { execFileSync } from "node:child_process";
const git = (...args) =>
  execFileSync("git", args, { maxBuffer: 32 * 1024 * 1024, encoding: "utf8" });
if (git("rev-parse", "--is-shallow-repository").trim() !== "false")
  throw Error("Full history required");
const refs = ["HEAD", "--branches", "--remotes", "--tags"];
const revisions = git("rev-list", ...refs)
  .trim()
  .split("\n");
const objects = git("rev-list", "--objects", "--no-object-names", ...refs)
  .trim()
  .split("\n");
const sensitivePath =
  /(^|\/)(?:\.env(?:\..*)?|\.npmrc|id_(?:rsa|ed25519)|admin_password|demo_password|[^/]*\.(?:pem|key|p12|rvtoken|dpapi|sqlite(?:-\w+)?|rvb|zip|har|pfx|kdbx|rvbackup))$/i;
const patterns = {
  runnerToken: /\brv(?:1_|2_[a-f0-9]{32}_)[a-f0-9]{64}\b/,
  privateKey: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/,
  providerToken:
    /\b(?:gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[\w]{40,}|AKIA[A-Z0-9]{16}|sk-(?:proj-)?[\w-]{32,})\b/,
  credentialUrl: /https?:\/\/[^\s/@:]+:[^\s/@]+@/i,
  bearer: /\bBearer\s+[\w.-]{24,}/i,
};
const paths = new Set();
for (const rev of revisions) {
  for (const path of git("ls-tree", "-rz", "--name-only", rev).split("\0")) {
    if (sensitivePath.test(path)) paths.add(path);
  }
}
let blobs = 0,
  flags = paths.size;
for (const oid of objects) {
  const type = git("cat-file", "-t", oid).trim();
  if (type === "tree") continue;
  if (type === "blob") blobs++;
  const content = git("cat-file", type, oid);
  for (const [category, re] of Object.entries(patterns)) {
    if (re.test(content)) {
      console.error(category, oid.slice(0, 12));
      flags++;
    }
  }
  if (content.includes("\0")) {
    console.error("binary review", oid.slice(0, 12));
    flags++;
  }
}
console.log({
  commits: revisions.length,
  blobs,
  sensitivePaths: paths.size,
  flags,
});
if (flags) process.exitCode = 1;
