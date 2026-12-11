// Extract the embedded JS/file graph (Bun "bunfs" virtual filesystem) from
// the Claude Code 2.1.337 linux-arm64-musl standalone binary.
//
//   node extract337.js <path-to-binary> <output-dir> [--inspect] [--auto]
//                      [--sec=N --bc=N --moff=N --mlen=N --rec=N]
//
// The Bun standalone binary embeds its module graph as a metadata table plus a
// payload. The four constants below (SEC/BC/MOFF/MLEN) locate that payload in
// THIS build (2.1.337). For a different version, pass --auto to derive them
// from the ELF ".bun" section (see tools/bunfs-offsets.js), or pass the four
// numbers explicitly. Without them the binary cannot be run on HarmonyOS at
// all (Bun >= 1.4.1 aborts), so this is the only way to get at the JS.
//
// --inspect only prints statistics and does not write files.

const fs = require('fs');
const path = require('path');

const F = process.argv[2] || process.env.CLAUDE_337_BIN;
const OUT = process.argv[3] || '/tmp/claude-337-bundle';
const INSPECT = process.argv.includes('--inspect');
if (!F) {
  console.error('usage: node extract337.js <binary> <outdir> [--inspect]');
  process.exit(1);
}

// offsets in the 2.1.337 linux-arm64-musl binary (defaults; override below)
let SEC = 143130624;   // payload start
let BC = 255327443;    // payload length
let MOFF = 255057384;  // metadata table start
let MLEN = 233272;     // metadata table length
let REC = 52;          // bytes per metadata record

const numOpt = (name) => {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  if (!a) return undefined;
  const n = Number(a.slice(name.length + 3));
  return Number.isFinite(n) ? n : undefined;
};
if (process.argv.includes('--auto')) {
  const o = require('./bunfs-offsets.js').deriveOffsets(F);
  SEC = o.SEC; BC = o.BC; MOFF = o.MOFF; MLEN = o.MLEN; REC = o.REC;
  console.error('auto offsets:', JSON.stringify(o));
}
SEC = numOpt('sec') ?? SEC;
BC = numOpt('bc') ?? BC;
MOFF = numOpt('moff') ?? MOFF;
MLEN = numOpt('mlen') ?? MLEN;
REC = numOpt('rec') ?? REC;

const fd = fs.openSync(F, 'r');
const pay = Buffer.alloc(BC);
let g = 0;
while (g < BC) {
  const n = fs.readSync(fd, pay, g, BC - g, SEC + g);
  if (!n) break;
  g += n;
}
fs.closeSync(fd);
const cnt = MLEN / REC;
const U32 = (o) => pay.readUInt32LE(o);

function decode(p, enc) {
  if (!p.l) return Buffer.alloc(0);
  const raw = pay.subarray(p.o + 8, p.o + 8 + p.l);
  if (enc === 2) return Buffer.from(Buffer.from(raw).toString('utf16le'), 'utf8');
  return Buffer.from(raw);
}

const stats = { files: 0, dup: [], prefixes: {}, exts: {}, nested: [] };
const seen = new Map();
if (!INSPECT) fs.mkdirSync(OUT, { recursive: true });

for (let i = 0; i < cnt; i++) {
  const o = MOFF + 8 + i * REC;
  const P = (k) => ({ o: U32(o + k * 8), l: U32(o + k * 8 + 4) });
  const namePtr = P(0);
  const contentsPtr = P(1);
  const enc = pay[o + 48];
  const name = namePtr.l ? pay.subarray(namePtr.o + 8, namePtr.o + 8 + namePtr.l).toString('latin1') : '';
  const contents = decode(contentsPtr, enc);

  // names are stored as /$bunfs/root/<rel>, B:/~BUN/root/<rel>, etc.
  let rel = name.replace(/^\/(\$bunfs|root|B:\/~BUN)\/root\//, '').replace(/^\/+/, '');
  if (rel === name) {
    const p = name.split('/').slice(0, 4).join('/');
    stats.prefixes[p] = (stats.prefixes[p] || 0) + 1;
  }
  const ext = path.extname(rel) || '(none)';
  stats.exts[ext] = (stats.exts[ext] || 0) + 1;
  if (rel.includes('/')) stats.nested.push(rel);
  if (seen.has(rel)) stats.dup.push([rel, seen.get(rel), i]);
  else seen.set(rel, i);

  if (!INSPECT) {
    const dest = path.join(OUT, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, contents);
  }
}
stats.files = seen.size;
console.log(JSON.stringify({
  files: stats.files,
  records: cnt,
  dupCount: stats.dup.length,
  dup: stats.dup.slice(0, 20),
  exts: stats.exts,
  prefixes: stats.prefixes,
  nestedCount: stats.nested.length,
  nestedSample: stats.nested.slice(0, 30),
}, null, 1));
