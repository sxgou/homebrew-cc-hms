// Derive the bunfs (Bun standalone module graph) offsets from a Bun-compiled
// binary, instead of hand-editing the constants in extract337.js.
//
//   node bunfs-offsets.js <binary>
//
// Prints the four numbers extract337.js needs plus a ready-to-run command.
// The derivation only relies on structures that are stable across Bun
// versions:
//
//   * ELF64 section table -> the ".bun" section (payload + metadata + trailer)
//   * the trailer "\n---- Bun! ----\n" at the end of that section
//   * the 56-byte Offsets block immediately before the trailer:
//       u32 @ +24 = payload byte count      (BC)
//       u32 @ +32 = module table offset     (MOFF, relative to payload)
//       u32 @ +36 = module table length     (MLEN)  [+40 is entry id, 8]
//   * 52-byte records; records actually start at MOFF + 8 (the 8 bytes at
//     MOFF are not a record). String data lives at pointer.offset + 8.
//
// Always validate: record 0 should decode to a "/$bunfs/root/..." name.

const fs = require('fs');

const TRAILER = Buffer.from('\n---- Bun! ----\n');
const REC_CANDIDATES = [52, 56, 48, 64];

function readAt(fd, len, pos) {
  const b = Buffer.alloc(len);
  let g = 0;
  while (g < len) {
    const n = fs.readSync(fd, b, g, len - g, pos + g);
    if (!n) break;
    g += n;
  }
  return b;
}

function deriveOffsets(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const eh = readAt(fd, 64, 0);
    if (eh.toString('latin1', 1, 4) !== 'ELF') throw new Error('not an ELF file');
    const is64 = eh[4] === 2;
    const le = eh[5] === 1;
    if (!is64) throw new Error('only ELF64 is supported (Bun ships 64-bit)');
    const rU16 = (b, o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
    const rU32 = (b, o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
    const rU64 = (b, o) => Number(le ? b.readBigUInt64LE(o) : b.readBigUInt64BE(o));

    const shoff = rU64(eh, 0x28);
    const shentsize = rU16(eh, 0x3a);
    const shnum = rU16(eh, 0x3c);
    const shstrndx = rU16(eh, 0x3e);
    const sh = readAt(fd, shentsize * shnum, shoff);
    const sec = (i) => {
      const b = sh.subarray(i * shentsize, (i + 1) * shentsize);
      return { nameOff: rU32(b, 0), offset: rU64(b, 24), size: rU64(b, 32) };
    };
    const strSec = sec(shstrndx);
    const names = readAt(fd, strSec.size, strSec.offset);
    const secName = (i) => {
      const s = sec(i);
      let e = names.indexOf(0, s.nameOff);
      if (e < 0) e = names.length;
      return names.toString('latin1', s.nameOff, e);
    };

    let bun = null;
    for (let i = 0; i < shnum; i++) {
      if (secName(i) === '.bun') {
        bun = sec(i);
        break;
      }
    }
    if (!bun) throw new Error('no .bun section found');

    const SEC = bun.offset;
    const PLEN = bun.size;
    const tail = readAt(fd, TRAILER.length, SEC + PLEN - TRAILER.length);
    if (!tail.equals(TRAILER)) throw new Error('bunfs trailer not found at end of .bun');
    if (PLEN < 56 + TRAILER.length) throw new Error('.bun section too small');

    const ob = readAt(fd, 56, SEC + PLEN - TRAILER.length - 56);
    const BC = rU32(ob, 24);
    const MOFF = rU32(ob, 32);
    const MLEN = rU32(ob, 36);
    if (!(BC > 0 && BC <= PLEN)) throw new Error('implausible payload length: ' + BC);
    if (!(MOFF > 0 && MOFF < BC)) throw new Error('implausible module table offset: ' + MOFF);

    // Validate candidate record size / base by decoding record 0's name.
    const pay = readAt(fd, BC, SEC);
    const u32 = (b, o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
    if (process.env.BUNFS_DEBUG) console.error({ SEC, PLEN, BC, MOFF, MLEN, pay: pay.length, le });
    let rec = 0;
    let name0 = '';
    for (const r of REC_CANDIDATES) {
      if (MLEN % r !== 0) continue;
      const o = MOFF + 8;
      const p = u32(pay, o);
      const l = u32(pay, o + 4);
      if (!l || p + 8 + l > BC) continue;
      const n = pay.toString('latin1', p + 8, p + 8 + l);
      if (/^\/(\$bunfs|root)\/root\//.test(n) || /^B:\/~BUN\/root\//.test(n)) {
        rec = r;
        name0 = n;
        break;
      }
    }
    if (!rec) throw new Error('could not identify the 52-byte record layout');

    return { SEC, BC, MOFF, MLEN, REC: rec, records: MLEN / rec, name0 };
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { deriveOffsets };

if (require.main === module) {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: node bunfs-offsets.js <binary>');
    process.exit(1);
  }
  const o = deriveOffsets(file);
  console.log(JSON.stringify(o, null, 1));
  console.log('\nnext:');
  console.log(
    `node tools/extract337.js ${file} <outdir> --sec=${o.SEC} --bc=${o.BC} --moff=${o.MOFF} --mlen=${o.MLEN} --rec=${o.REC}`
  );
}
