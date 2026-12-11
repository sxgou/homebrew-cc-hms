// Prepare or finish a Claude Code version bump for the cc-hms formula.
//
//   bun tools/bump.js                     # dry run: resolve, download, print the diff
//   bun tools/bump.js --write             # phase 1: update setup-cache.js, tag HEAD
//   bun tools/bump.js --finish            # phase 2: hash the pushed tag archive, update the formula
//
// A bump touches two files and needs one remote tag:
//
//   * tools/setup-cache.js pins VERSION / URL / SHA256 of the npm tarball.
//   * Formula/c/cc-hms.rb pins this tap's own tag archive (url/sha256/version).
//
// The tap archive can only be hashed after the tag exists on GitHub, and it must
// not contain the formula that references its own hash, so the tag is created on
// HEAD *before* the bump commit (cc-hms-2.1.337 works the same way). That forces
// two phases, and this tool never commits or pushes anything:
//
//   --write   updates tools/setup-cache.js and creates cc-hms-<version> at HEAD
//   (push the tag)
//   --finish  downloads that tag's archive, hashes it, rewrites the formula
//
// Both download phases also verify that the build still ships an extractable JS
// module graph. 2.1.339+ is compiled to an AOT image ("BUNAOT01") and cannot be
// run by the hybrid launcher, so bumping to it is refused.
//
// Options:
//   --version=X      target version (default: npm latest)
//   --tarball=PATH   use a local npm tarball instead of downloading (still hashed)
//   --archive=PATH   --finish: hash a local tag archive instead of fetching it
//   --fresh          re-download even if a cached tarball exists
//   --no-download    skip the tarball entirely (dry run only; no sha256 shown)
//   --force          allow redoing the pinned version
//   --root=DIR       operate on another checkout (testing)
//   --help

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const NPM_NAME = "@anthropic-ai/claude-code-linux-arm64-musl";
const REGISTRY = "https://registry.npmjs.org";
const TAG_PREFIX = "cc-hms-";

const argv = process.argv.slice(2);
const flag = (name) => argv.includes("--" + name);
const opt = (name) => {
  const a = argv.find((x) => x.startsWith("--" + name + "="));
  return a === undefined ? undefined : a.slice(name.length + 3);
};

const ROOT = path.resolve(opt("root") || path.join(__dirname, ".."));
const SETUP = path.join(ROOT, "tools", "setup-cache.js");
const FORMULA = path.join(ROOT, "Formula", "c", "cc-hms.rb");
const FORCE = flag("force");
const FRESH = flag("fresh");
const NO_DOWNLOAD = flag("no-download");

const log = (s) => process.stderr.write("bump: " + s + "\n");
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const mb = (n) => (n / 1048576).toFixed(1) + " MB";
const short = (h) => (h ? h.slice(0, 8) + "…" + h.slice(-4) : "(none)");

function usage() {
  console.log(`usage:
  bun tools/bump.js [--version=X] [--tarball=PATH] [--fresh] [--no-download]
  bun tools/bump.js --write [same options]
  bun tools/bump.js --finish [--version=X] [--archive=PATH]`);
}

// ---------------------------------------------------------------- file edits

function replaceLine(text, re, build, what) {
  const flags = re.flags.includes("g") ? re.flags : re.flags + "g";
  const hits = [...text.matchAll(new RegExp(re.source, flags))];
  if (hits.length !== 1) throw new Error(what + ": expected 1 match, found " + hits.length);
  const m = hits[0];
  return text.slice(0, m.index) + build(m) + text.slice(m.index + m[0].length);
}

function patchSetup(src, v) {
  let out = src;
  out = replaceLine(
    out,
    /^([ \t]*)const VERSION = "[^"]*";[ \t]*$/m,
    (m) => m[1] + 'const VERSION = "' + v.version + '";',
    "setup-cache.js VERSION"
  );
  out = replaceLine(
    out,
    /^([ \t]*)const URL =[ \t]*\r?\n[ \t]*"[^"]*";[ \t]*$/m,
    (m) => m[1] + "const URL =\n" + m[1] + '  "' + v.url + '";',
    "setup-cache.js URL"
  );
  out = replaceLine(
    out,
    /^([ \t]*)const SHA256 = "[0-9a-f]{64}";[ \t]*$/m,
    (m) => m[1] + 'const SHA256 = "' + v.sha256 + '";',
    "setup-cache.js SHA256"
  );
  return out;
}

function patchFormula(src, v) {
  const shaRe = /^([ \t]*)sha256 "[0-9a-f]{64}"[ \t]*$/m;
  const shaHit = src.match(shaRe);
  if (!shaHit) throw new Error("formula sha256: expected 1 match, found 0");
  // The `livecheck do` block also has a `url` line. The source url is the only
  // one before the top-level sha256, so patch the two halves separately.
  const head = src.slice(0, shaHit.index);
  let out =
    replaceLine(
      head,
      /^([ \t]*)url "[^"]*"[ \t]*$/m,
      (m) =>
        m[1] + 'url "' + v.homepage + "/archive/refs/tags/" + TAG_PREFIX + v.version + '.tar.gz"',
      "formula url"
    ) +
    replaceLine(
      src.slice(shaHit.index),
      shaRe,
      (m) => m[1] + 'sha256 "' + v.sha256 + '"',
      "formula sha256"
    );
  out = replaceLine(
    out,
    /^([ \t]*)version "[^"]*"[ \t]*$/m,
    (m) => m[1] + 'version "' + v.version + '"',
    "formula version"
  );
  out = out.replace(/^[ \t]*revision [0-9]+[ \t]*\r?\n/m, "");
  return out;
}

function readState() {
  if (!fs.existsSync(SETUP)) throw new Error("missing " + SETUP);
  if (!fs.existsSync(FORMULA)) throw new Error("missing " + FORMULA);
  const setup = fs.readFileSync(SETUP, "utf8");
  const formula = fs.readFileSync(FORMULA, "utf8");
  const grab = (re, what) => {
    const m = formula.match(re);
    if (!m) throw new Error("cannot parse " + what + " from " + FORMULA);
    return m[1];
  };
  const sv = setup.match(/^[ \t]*const VERSION = "([^"]+)";/m);
  const su = setup.match(/^[ \t]*const URL =[ \t]*\r?\n[ \t]*"([^"]+)";/m);
  const ss = setup.match(/^[ \t]*const SHA256 = "([0-9a-f]{64})";/m);
  if (!sv || !su || !ss) throw new Error("cannot parse VERSION/URL/SHA256 from " + SETUP);
  return {
    setup,
    formula,
    setupVersion: sv[1],
    setupUrl: su[1],
    setupSha: ss[1],
    version: grab(/^[ \t]*version "([^"]+)"/m, "version"),
    url: grab(/^[ \t]*url "([^"]+)"/m, "url"),
    sha256: grab(/^[ \t]*sha256 "([0-9a-f]{64})"/m, "sha256"),
    revision: (formula.match(/^[ \t]*revision ([0-9]+)/m) || [])[1],
    homepage: grab(/^[ \t]*homepage "([^"]+)"/m, "homepage").replace(/\/+$/, ""),
  };
}

// ---------------------------------------------------------------------- git

function git(args) {
  const p = Bun.spawnSync({ cmd: ["git", ...args], cwd: ROOT, stdout: "pipe", stderr: "pipe" });
  return {
    code: p.exitCode,
    out: p.stdout ? new TextDecoder().decode(p.stdout).trim() : "",
    err: p.stderr ? new TextDecoder().decode(p.stderr).trim() : "",
  };
}

function requireGitTag(tag, { create }) {
  const top = git(["rev-parse", "--show-toplevel"]);
  if (top.code !== 0) throw new Error(ROOT + " is not a git checkout: " + top.err);
  const existing = git(["tag", "--list", tag]);
  if (existing.code !== 0) throw new Error("git tag failed: " + existing.err);
  if (existing.out) throw new Error("tag " + tag + " already exists; delete it first if it is a leftover");
  if (!create) return;
  const r = git(["tag", tag]);
  if (r.code !== 0) throw new Error("git tag " + tag + " failed: " + r.err);
  log("created tag " + tag + " at HEAD (" + git(["rev-parse", "--short", "HEAD"]).out + ")");
}

// ------------------------------------------------------------------ network

async function fetchJson(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { redirect: "follow" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } catch (e) {
      if (attempt >= 3) throw new Error("cannot read " + url + ": " + (e.message || e));
      log("registry request failed (" + (e.message || e) + "); retrying");
      sleep(2000 * attempt);
    }
  }
}

async function download(url, dest) {
  log("downloading " + url);
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error("download failed: HTTP " + res.status);
  const total = Number(res.headers.get("content-length")) || 0;
  const part = dest + ".part";
  const fd = fs.openSync(part, "w");
  const reader = res.body.getReader();
  let got = 0;
  let last = -1;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      fs.writeSync(fd, value);
      got += value.length;
      if (total) {
        const pct = Math.floor((got * 100) / total);
        if (pct >= last + 10 || pct === 100) {
          last = pct;
          log("download " + pct + "% (" + mb(got) + ")");
        }
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(part, dest);
  return got;
}

async function ensureTarball(version, tarballUrl) {
  if (opt("tarball")) {
    const p = path.resolve(opt("tarball"));
    if (!fs.existsSync(p)) throw new Error("no such tarball: " + p);
    log("using local tarball " + p);
    return p;
  }
  const dir = path.join(os.tmpdir(), "cc-hms-bump");
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, version + ".tgz");
  if (fs.existsSync(dest) && !FRESH) {
    log("using cached tarball " + dest + " (--fresh to re-download)");
    return dest;
  }
  for (let attempt = 1; ; attempt++) {
    try {
      await download(tarballUrl, dest);
      return dest;
    } catch (e) {
      fs.rmSync(dest, { force: true });
      fs.rmSync(dest + ".part", { force: true });
      if (attempt >= 3) throw e;
      log("download failed (" + (e.message || e) + "); retrying");
      sleep(2000 * attempt);
    }
  }
}

function verifyTarball(tgz) {
  const p = Bun.spawnSync({
    cmd: ["tar", "-tzf", tgz, "package/claude"],
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = p.stdout ? new TextDecoder().decode(p.stdout) : "";
  const err = p.stderr ? new TextDecoder().decode(p.stderr).trim() : "";
  if (p.exitCode !== 0 || !out.split("\n").includes("package/claude")) {
    throw new Error("tarball does not contain package/claude" + (err ? ": " + err : ""));
  }
  return fs.statSync(tgz).size;
}

// Since 2.1.339 the official builds compile the whole program to an AOT image
// ("BUNAOT01", near the .bun section) and keep only entry stubs plus assets in
// the bunfs module table. There is no JS module graph to extract, so the hybrid
// route cannot run those builds. Detect it before writing anything.
const AOT_MARKER = Buffer.from("BUNAOT01");
const AOT_SCAN_BYTES = 160 * 1048576;

async function assertHybridRunnable(tgz) {
  log("checking the bundled module graph");
  const proc = Bun.spawn({
    cmd: ["tar", "-xzOf", tgz, "package/claude"],
    stdout: "pipe",
    stderr: "ignore",
  });
  const reader = proc.stdout.getReader();
  let seen = 0;
  let carry = Buffer.alloc(0);
  let found = false;
  try {
    while (seen < AOT_SCAN_BYTES && !found) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      const probe = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      found = probe.indexOf(AOT_MARKER) !== -1;
      carry = Buffer.from(chunk.subarray(Math.max(0, chunk.length - AOT_MARKER.length + 1)));
      seen += chunk.length;
    }
  } catch (e) {
    if (!found) throw new Error("cannot inspect the packaged binary: " + (e.message || e));
  } finally {
    // Stop tar once the marker is found or the scan window is exhausted;
    // otherwise it keeps writing into an unread pipe and never exits.
    if (found || seen >= AOT_SCAN_BYTES) proc.kill();
    try {
      reader.releaseLock();
    } catch {}
    try {
      await proc.exited;
    } catch {}
  }
  if (found) {
    throw new Error(
      "this build is an AOT image, not an extractable JS module graph.\n" +
        "  The hybrid route can only run builds that still ship the bunfs JS bundle\n" +
        "  (2.1.337 is the last known one). Do not bump the formula to this version."
    );
  }
}

function hashFile(file) {
  const h256 = crypto.createHash("sha256");
  const h512 = crypto.createHash("sha512");
  const fd = fs.openSync(file, "r");
  const buf = Buffer.alloc(1 << 20);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      const chunk = buf.subarray(0, n);
      h256.update(chunk);
      h512.update(chunk);
    }
  } finally {
    fs.closeSync(fd);
  }
  return { sha256: h256.digest("hex"), sha512: h512.digest("base64") };
}

// The registry publishes the publisher's own digest; check it before pinning
// the sha256 we computed locally.
function verifyIntegrity(hash, integrity) {
  if (!integrity) return;
  const dash = integrity.indexOf("-");
  const alg = integrity.slice(0, dash);
  const expected = integrity.slice(dash + 1);
  if (alg !== "sha512") {
    log("note: registry integrity uses " + alg + "; skipping the check");
    return;
  }
  if (hash.sha512 !== expected) {
    throw new Error("tarball sha512 does not match the registry integrity value");
  }
}

// ------------------------------------------------------------------- phases

function printDiff(plan) {
  console.log("cc-hms bump");
  console.log("  pinned:  " + plan.current);
  console.log("  target:  " + plan.version);
  console.log("  tarball: " + (plan.tgz || "(not downloaded)"));
  console.log("  sha256:  " + (plan.sha256 || "(unknown until the tarball is hashed)"));
  console.log("");
  console.log("planned changes:");
  console.log("  tools/setup-cache.js");
  console.log("    VERSION " + plan.current + " -> " + plan.version);
  console.log("    URL     " + plan.setupUrl);
  console.log("         -> " + plan.tarballUrl);
  console.log("    SHA256  " + short(plan.setupSha) + " -> " + short(plan.sha256));
  console.log("  Formula/c/cc-hms.rb");
  console.log("    version " + plan.formulaVersion + " -> " + plan.version);
  console.log("    url     " + plan.formulaUrl);
  console.log("         -> " + plan.formulaNextUrl);
  console.log("    sha256  " + short(plan.formulaSha) + " -> (set by --finish)");
  console.log(
    "    revision " + (plan.revision || "(none)") + (plan.revision ? " -> removed" : "")
  );
}

async function resolve(target) {
  let meta;
  try {
    meta = await fetchJson(REGISTRY + "/" + NPM_NAME + "/latest");
  } catch (e) {
    if (!target) throw new Error("cannot resolve the latest version: " + (e.message || e));
    log("warning: cannot read npm latest (" + (e.message || e) + "); using --version");
  }
  const version = target || (meta && meta.version);
  if (!version) throw new Error("cannot determine the target version");
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error("implausible version: " + version);
  }
  // Registry metadata describes the *latest* version; only trust its tarball
  // URL when it is the version we were asked for.
  const same = meta && meta.version === version;
  const tarball =
    (same && meta.dist && meta.dist.tarball) ||
    REGISTRY + "/" + NPM_NAME + "/-/" + NPM_NAME.split("/")[1] + "-" + version + ".tgz";
  return {
    version,
    latest: meta && meta.version,
    tarball,
    integrity: same && meta.dist ? meta.dist.integrity : undefined,
  };
}

async function dryRun(state, target) {
  const { version, latest, tarball, integrity } = await resolve(target || opt("version"));
  if (version === state.version && !FORCE) {
    log("formula already pins " + version + " (use --force to redo)");
    return;
  }
  let tgz = null;
  let sha = null;
  let size = 0;
  if (!NO_DOWNLOAD) {
    tgz = await ensureTarball(version, tarball);
    size = verifyTarball(tgz);
    await assertHybridRunnable(tgz);
    const hash = hashFile(tgz);
    verifyIntegrity(hash, integrity);
    sha = hash.sha256;
  }
  printDiff({
    current: state.version,
    version,
    tgz: tgz ? tgz + " (" + mb(size) + ")" : null,
    sha256: sha,
    setupUrl: state.setupUrl,
    setupSha: state.setupSha,
    tarballUrl: tarball,
    formulaVersion: state.version,
    formulaUrl: state.url,
    formulaNextUrl: state.homepage + "/archive/refs/tags/" + TAG_PREFIX + version + ".tar.gz",
    formulaSha: state.sha256,
    revision: state.revision,
  });
  if (latest && latest !== version) log("note: npm latest is " + latest + ", target is " + version);
  if (!sha) {
    log("tarball not hashed; drop --no-download or pass --tarball to see the sha256");
  }
  console.log("");
  console.log("nothing written; re-run with --write to apply phase 1");
}

async function writePhase(state, target) {
  const { version, latest, tarball, integrity } = await resolve(target || opt("version"));
  if (version === state.version && !FORCE) {
    log("formula already pins " + version + " (use --force to redo)");
    return;
  }
  if (latest && latest !== version) log("note: npm latest is " + latest + ", target is " + version);

  const tag = TAG_PREFIX + version;
  requireGitTag(tag, { create: false }); // fail before the 185 MB download

  const dirty = git(["status", "--porcelain"]);
  if (dirty.code === 0 && dirty.out) {
    log("note: working tree has uncommitted changes; the tag will point at HEAD");
  }

  const tgz = await ensureTarball(version, tarball);
  const size = verifyTarball(tgz);
  await assertHybridRunnable(tgz);
  const hash = hashFile(tgz);
  verifyIntegrity(hash, integrity);
  const sha = hash.sha256;
  log("tarball " + mb(size) + ", sha256 " + sha);

  const setupNext = patchSetup(state.setup, {
    version,
    url: tarball,
    sha256: sha,
  });
  fs.writeFileSync(SETUP, setupNext);
  log("updated tools/setup-cache.js");

  requireGitTag(tag, { create: true });

  console.log("");
  console.log("phase 1 done. Next:");
  console.log("  git push origin " + tag + "     # push the tag only; main stays untouched");
  console.log("  bun tools/bump.js --finish");
  console.log("  git add Formula/c/cc-hms.rb tools/setup-cache.js");
  console.log('  git commit -m "formula: ' + version + '"');
  console.log("  git push origin main");
}

async function finishPhase(state, target) {
  const version = target || opt("version") || state.setupVersion;
  const tag = TAG_PREFIX + version;

  if (state.setupVersion !== version || !state.setupUrl.includes(version)) {
    throw new Error(
      "tools/setup-cache.js does not pin " + version + "; run --write (or --write --version=" + version + ") first"
    );
  }
  if (state.version === version && !FORCE) {
    log("formula already pins " + version + " (use --force to redo)");
    return;
  }

  const archiveUrl =
    state.homepage + "/archive/refs/tags/" + tag + ".tar.gz";
  let buf;
  if (opt("archive")) {
    const p = path.resolve(opt("archive"));
    if (!fs.existsSync(p)) throw new Error("no such archive: " + p);
    log("using local archive " + p + " (instead of " + archiveUrl + ")");
    buf = fs.readFileSync(p);
  } else {
    log("fetching " + archiveUrl);
    const res = await fetch(archiveUrl, { redirect: "follow" });
    if (!res.ok) {
      throw new Error(
        "HTTP " + res.status + " for " + archiveUrl + "\n" +
        "push the tag first: git push origin " + tag
      );
    }
    buf = Buffer.from(await res.arrayBuffer());
  }
  const sha = crypto.createHash("sha256").update(buf).digest("hex");
  log("tag archive " + mb(buf.length) + ", sha256 " + sha);

  // If the formula already points at this exact tag, the hash must not have
  // changed (a moved/re-pushed tag would silently break `brew install`).
  const alreadyTargets =
    state.version === version &&
    state.url === state.homepage + "/archive/refs/tags/" + tag + ".tar.gz";
  if (alreadyTargets && state.sha256 !== sha) {
    throw new Error(
      "tag " + tag + " now hashes to " + sha + ", formula pins " + state.sha256 +
      "; the tag moved. Fix the tag or use --force deliberately."
    );
  }

  const formulaNext = patchFormula(state.formula, {
    version,
    homepage: state.homepage,
    sha256: sha,
  });
  fs.writeFileSync(FORMULA, formulaNext);
  log("updated Formula/c/cc-hms.rb");

  console.log("");
  console.log("phase 2 done:");
  console.log("  version " + state.version + " -> " + version);
  console.log("  url     " + state.url);
  console.log("       -> " + state.homepage + "/archive/refs/tags/" + tag + ".tar.gz");
  console.log("  sha256  " + short(state.sha256) + " -> " + short(sha));
  console.log("  revision " + (state.revision || "(none)") + (state.revision ? " -> removed" : ""));
  console.log("");
  console.log("Next:");
  console.log("  git add Formula/c/cc-hms.rb tools/setup-cache.js");
  console.log('  git commit -m "formula: ' + version + '"');
  console.log("  git push origin main");
  console.log("");
  console.log("then verify: brew update && brew upgrade cc-hms && cc-hms --version");
}

async function main() {
  if (flag("help") || argv.includes("-h")) return usage();

  const state = readState();
  const target = opt("version");

  if (flag("finish")) {
    if (argv.includes("--write")) throw new Error("--write and --finish are separate phases; run one at a time");
    return finishPhase(state, target);
  }
  if (flag("write")) return writePhase(state, target);
  return dryRun(state, target);
}

main().catch((e) => {
  log("failed: " + (e && e.message ? e.message : String(e)));
  process.exit(1);
});
