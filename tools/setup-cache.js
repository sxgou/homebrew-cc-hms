// One-time runtime setup for the cc-hms launcher.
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
// The cache directory is expected to be named after the Claude Code version
// (the launcher uses $XDG_CACHE_HOME/cc-hms/<version>), so a stale bundle can
// never be mistaken for the current one.
//
// Env overrides for testing/offline use:
//   CC_HMS_TARBALL       path to an already-downloaded tgz (still verified)
//   CC_HMS_FORCE=1       re-extract even if the cache looks complete
//   CC_HMS_ALLOW_ANY_DIR=1  skip the <version> directory-name check

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const VERSION = "2.1.337";
const URL =
  "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64-musl/-/claude-code-linux-arm64-musl-2.1.337.tgz";
const SHA256 = "6459d3fa255f3e5807a9a084e9e190b93f6bf56320dc77082214af558f76e392";

const DST = path.resolve(process.argv[2] || process.env.CC_HMS_DIR || "");
if (!DST) {
  console.error("usage: bun setup-cache.js <cache-dir>");
  process.exit(1);
}
if (path.basename(DST) !== VERSION && process.env.CC_HMS_ALLOW_ANY_DIR !== "1") {
  console.error(
    "cc-hms: cache directory must be named " + VERSION + " (got " + path.basename(DST) + ")"
  );
  console.error("cc-hms: set CC_HMS_ALLOW_ANY_DIR=1 only for manual testing");
  process.exit(1);
}

const bundle = path.join(DST, "bundle");
const done = path.join(bundle, "cli.js");
const lock = path.join(DST, ".setup.lock");
const tgz = path.join(DST, "claude-code-" + VERSION + ".tgz");
const tmp = path.join(DST, "tmp-" + process.pid);

const log = (s) => process.stderr.write("cc-hms: " + s + "\n");
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

if (fs.existsSync(done) && process.env.CC_HMS_FORCE !== "1") process.exit(0);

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
      console.error("cc-hms: another setup is stuck; remove " + lock);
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
  if (process.env.CC_HMS_TARBALL) {
    log("using local tarball " + process.env.CC_HMS_TARBALL);
    fs.copyFileSync(process.env.CC_HMS_TARBALL, tgz);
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

// Run the freshly extracted bundle once. A missing file is an install bug, but
// a bundle that cannot print its version is a broken cache: fail before the
// launcher records it as ready, instead of failing the user's first session.
function smokeTest() {
  const candidates = [
    path.join(__dirname, "..", "hyb-entry.js"), // installed libexec/
    path.join(__dirname, "..", "hybrid", "hyb-entry.js"), // development checkout
  ];
  const entry = candidates.find((p) => fs.existsSync(p));
  if (!entry) {
    log("smoke test skipped: entry module not found next to setup-cache.js");
    return;
  }

  const env = { ...process.env, CC_HMS_DIR: DST, DISABLE_AUTOUPDATER: "1" };
  for (const k of [
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_PID",
    "CLAUDE_CODE_EXECPATH",
    "CLAUDE_EFFORT",
    "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
  ])
    delete env[k];

  const p = Bun.spawnSync({
    cmd: [process.execPath, entry, "--version"],
    env,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 120000,
  });
  const out = p.stdout ? new TextDecoder().decode(p.stdout).trim() : "";
  const err = p.stderr ? new TextDecoder().decode(p.stderr).trim() : "";
  if (!out.includes(VERSION + " (Claude Code)")) {
    throw new Error(
      "smoke test failed (exit " + p.exitCode + "): " + (err || out || "no output")
    );
  }
  log("smoke test passed: " + out.split("\n")[0]);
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
    // The directory is version-scoped, but a previous attempt may have died
    // half-way; start from a clean bundle so no stale chunk survives.
    fs.rmSync(bundle, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
    run(["tar", "-xzf", tgz, "-C", tmp, "package/claude"]);
    run([process.execPath, path.join(__dirname, "extract337.js"), path.join(tmp, "package", "claude"), bundle, "--auto"]);
    run([process.execPath, path.join(__dirname, "rewrite-hyb.js"), DST]);
    smokeTest();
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
