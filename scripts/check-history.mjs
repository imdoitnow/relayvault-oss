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
// Reviewed demo captures only. Changed bytes require a new review.
const reviewedMedia = new Set([
  "72e7152c976eb4819c8c955d3764062f6550f57c", // docs/media/login.gif
  "45b85f000b386d5221a44d6337d280267df44b9e", // docs/media/login.mp4
  "e600d05a3092cb2fdc42262e3267d81025236271", // docs/media/qa-en.gif
  "84f94252f45ac69acced4d1913e37cabcd11feb1", // docs/media/qa-en.mp4
  "27ee62d76f57a81724d2d2f0466e386543e483da", // docs/media/qa-ko.gif
  "40f8161aa35e3bdd4ec734b01930242302b4fdc7", // docs/media/qa-ko.mp4
]);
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
  if (content.includes("\0") && !reviewedMedia.has(oid)) {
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
