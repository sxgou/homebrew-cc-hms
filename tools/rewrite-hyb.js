// Rewrite bunfs virtual paths in the extracted 2.1.337 bundle to the real
// install directory, so the bundle can be executed by a plain Bun runtime
// (the embedded graph refers to itself as /$bunfs/root/... and B:/~BUN/root/...).
//
//   node rewrite-hyb.js <install-dir>
//
// e.g. node rewrite-hyb.js ~/.local/share/claude-2.1.337-hyb
// Bundle files are expected under <install-dir>/bundle/. Also copies the
// entry module "cli" to "bundle/cli.js".

const fs = require('fs');
const path = require('path');

const DST = (process.argv[2] || process.env.CLAUDE_337_DIR || '').replace(/\/+$/, '');
if (!DST) {
  console.error('usage: node rewrite-hyb.js <install-dir>  (bundle/ inside it)');
  process.exit(1);
}
const root = path.join(DST, 'bundle');
const target = path.join(root, '') + '/'; // ends with /
const from = Buffer.from('/$bunfs/root/');
const to = Buffer.from(target);
const fromWin = Buffer.from('B:/~BUN/root/');

const walk = (d) =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    return e.isDirectory() ? [p, ...walk(p)] : [p];
  });

let changed = 0, hits = 0;
for (const p of walk(root)) {
  const st = fs.statSync(p);
  if (!st.isFile()) continue;
  const name = path.basename(p);
  const ext = path.extname(name);
  if (!['.js', '.mjs', '.cjs'].includes(ext) && name !== 'cli') continue;
  const buf = fs.readFileSync(p);
  let cnt = 0;
  const out = [];
  let i = 0;
  while (i < buf.length) {
    const j1 = buf.indexOf(from, i);
    const j2 = buf.indexOf(fromWin, i);
    let j = -1, len = 0;
    if (j1 !== -1 && (j2 === -1 || j1 <= j2)) { j = j1; len = from.length; }
    else if (j2 !== -1) { j = j2; len = fromWin.length; }
    if (j === -1) { out.push(buf.subarray(i)); break; }
    out.push(buf.subarray(i, j), to);
    i = j + len; cnt++;
  }
  if (cnt) {
    fs.writeFileSync(p, Buffer.concat(out));
    changed++; hits += cnt;
  }
}
console.log('files changed:', changed, 'refs rewritten:', hits);

// entry point
const cliSrc = path.join(root, 'cli');
const cliDst = path.join(root, 'cli.js');
fs.copyFileSync(cliSrc, cliDst);
console.log('entry:', cliDst, fs.statSync(cliDst).size, 'bytes');
