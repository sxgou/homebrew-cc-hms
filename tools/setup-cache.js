// One-time runtime setup for the cc-hybrid launcher.
//
//   bun setup-cache.js <cache-dir>
//
// Downloads Claude Code's official npm tarball from the public registry,
// verifies its sha256, extracts the JS module graph (bunfs) from the
// standalone binary, and rewrites the virtual module paths to
// <cache-dir>/bundle. Nothing is executed from the official binary.
//
// This deliberately runs outside the Homebrew prefix: the install prefix and
// any bottle contain only our own code, never Anthropic artifacts. The tarball
// is fetched from the publisher on the user's machine.
//
// Env overrides for testing/offline use:
//   CC_HYBRID_TARBALL  path to an already-downloaded tgz (still verified)
//   CC_HYBRID_FORCE=1  re-extract even if the cache looks complete

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const VERSION = "2.1.337";
const URL =
  "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64-musl/-/claude-code-linux-arm64-musl-2.1.337.tgz";
const SHA256 = "6459d3fa255f3e5807a9a084e9e190b93f6bf56320dc77082214af558f76e392";

const DST = path.resolve(process.argv[2] || process.env.CLAUDE_HYB_DIR || "");
if (!DST) {
  console.error("usage: bun setup-cache.js <cache-dir>");
  process.exit(1);
}

const bundle = path.join(DST, "bundle");
const done = path.join(bundle, "cli.js");
const lock = path.join(DST, ".setup.lock");
const tgz = path.join(DST, "claude-code-" + VERSION + ".tgz");
const tmp = path.join(DST, "tmp-" + process.pid);

const log = (s) => process.stderr.write("cc-hybrid: " + s + "\n");
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

if (fs.existsSync(done) && process.env.CC_HYBRID_FORCE !== "1") process.exit(0);

fs.mkdirSync(DST, { recursive: true, mode: 0o700 });

// Serialize concurrent first runs (two terminals starting at once).
for (let attempt = 0; ; attempt++) {
  try {
    fs.mkdirSync(lock);
    break;
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    if (fs.existsSync(done)) process.exit(0);
    if (attempt > 300) {
      console.error("cc-hybrid: another setup is stuck; remove " + lock);
      process.exit(1);
    }
    sleep(1000);
  }
}

function run(cmd) {
  const p = Bun.spawnSync({ cmd, stdout: "inherit", stderr: "inherit" });
  if (p.exitCode !== 0) throw new Error("command failed (" + p.exitCode + "): " + cmd.join(" "));
}

async function downloadOnce() {
  log("downloading Claude Code " + VERSION + " from the npm registry (about 185 MB)");
  const res = await fetch(URL, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error("download failed: HTTP " + res.status);
  const total = Number(res.headers.get("content-length")) || 0;
  const fd = fs.openSync(tgz, "w");
  const reader = res.body.getReader();
  let got = 0;
  let lastPct = -1;
  try {
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      fs.writeSync(fd, value);
      got += value.length;
      if (total) {
        const pct = Math.floor((got * 100) / total);
        if (pct !== lastPct && pct % 5 === 0) {
          lastPct = pct;
          log("download " + pct + "% (" + Math.round(got / 1048576) + " MB)");
        }
      }
    }
  } finally {
    fs.closeSync(fd);
  }
}

async function download() {
  if (process.env.CC_HYBRID_TARBALL) {
    log("using local tarball " + process.env.CC_HYBRID_TARBALL);
    fs.copyFileSync(process.env.CC_HYBRID_TARBALL, tgz);
    return;
  }
  for (let attempt = 1; ; attempt++) {
    try {
      return await downloadOnce();
    } catch (e) {
      fs.rmSync(tgz, { force: true });
      if (attempt >= 3) throw e;
      log("download failed (" + (e && e.message ? e.message : String(e)) + "); retrying");
      sleep(2000 * attempt);
    }
  }
}

function verify() {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(tgz, "r");
  const buf = Buffer.alloc(1 << 20);
  let n;
  while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  fs.closeSync(fd);
  const got = hash.digest("hex");
  if (got !== SHA256) {
    fs.rmSync(tgz, { force: true });
    throw new Error("sha256 mismatch: expected " + SHA256 + ", got " + got);
  }
}

async function main() {
  try {
    await download();
    verify();
    log("extracting the JS bundle (this takes a few seconds)");
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
    run(["tar", "-xzf", tgz, "-C", tmp, "package/claude"]);
    run([process.execPath, path.join(__dirname, "extract337.js"), path.join(tmp, "package", "claude"), bundle, "--auto"]);
    run([process.execPath, path.join(__dirname, "rewrite-hyb.js"), DST]);
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(tgz, { force: true });
    log("ready");
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

main().catch((e) => {
  log("setup failed: " + (e && e.message ? e.message : String(e)));
  process.exit(1);
});
