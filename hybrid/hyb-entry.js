// Hybrid entry: load the ANT polyfill, then run the official 2.1.337 CLI.
//
// Why an entry module instead of `bun --preload`: Bun 1.4.0's CLI preload
// path performs a directory scan up the cwd ancestry during startup. On
// HarmonyOS, /storage/Users is root-owned 711 (traversable, not listable),
// so that scan prints `error: Cannot read directory "/storage/Users/":
// EPERM` and carries on. Importing the polyfill from a normal entry module
// runs it in the same "before the CLI" order without triggering the scan.
// The bundle lives in a per-user cache prepared by tools/setup-cache.js, so
// the install prefix stays free of Anthropic artifacts (bottle-safe). The
// polyfill stays next to this entry module in the install prefix.
const here = import.meta.dir;
const dir = process.env.CLAUDE_HYB_DIR || here;
const cli = dir + "/bundle/cli.js";
process.argv[1] = cli; // keep argv looking like a direct cli.js invocation
await import(here + "/ant-polyfill.js");
await import(cli);
