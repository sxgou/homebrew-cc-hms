// Bun.ant compatibility layer for Claude Code 2.1.337 on HarmonyBrew's Bun.
//
// 2.1.337's terminal renderer requires Bun.ant.CellSegmenter, which only exists in
// the private @anthropic-ai/bun-internal runtime shipped with the official build.
// HarmonyBrew's Bun 1.4.x exposes a partial Bun.ant but not the grapheme/cell
// segmenter. This file implements the native contract the bundled JS relies on:
//
//   native.segment(text, cells, runs, reordered) -> count (or -needed)
//       cells[2i]   grapheme id into native.graphemes
//       cells[2i+1] width | tab<<8 | runIndex<<10
//       runs[2k]    sgr style-key id into native.sgrKeys
//       runs[2k+1]  uri id into native.uris
//       sgrKeys[id] = "\0"-joined complete SGR codes (open), sgrCloseKeys the
//       parallel close codes; index 0 means "no style"; uris[0] = no link.
//
//   native.paint(screenCells, screenWidth, startCol, row, lineCells, count,
//                _, charIndices, words) -> endCol | x1<<20 | x2<<36
//       charIndices maps grapheme id -> char-pool id; words[i] = uSe(style, link, 0)
//       Screen cells are [charPoolId, styleId<<17 | linkId<<2 | widthCat], where
//       widthCat 0 narrow, 1 wide(lead), 2 wide tail (char 1), 3 wide head.
//       row < 0 means "measure only, do not touch the screen".
//
//   native.setCell(screenCells, screenWidth, x, y, charId, packed) -> x1<<20 | x2<<36
//
// All four arrays on the instance are read once by the Em wrapper and are expected
// to be mutated in place (append), never replaced.
//
// Optional Bun.ant members that 2.1.337 probes get harmless fallbacks so features
// degrade instead of logging runtime errors.

if (process.env.CLAUDE_ANT_POLY_LOG) globalThis.__antLog = process.env.CLAUDE_ANT_POLY_LOG;

function __antlog(o) {
  const p = globalThis.__antLog;
  if (!p) return;
  try {
    require("fs").appendFileSync(p, JSON.stringify(o) + "\n");
  } catch {}
}

// HarmonyBrew's Bun (1.4.5) has no Bun.ant at all; official builds ship a
// partial native one. Create the namespace when missing, keep it otherwise.
if (typeof Bun !== "undefined") {
  Bun.ant ||= {};

  const ESC = "\x1b";
  const TAB = 8;
  const SPACER_CHAR = 1; // char-pool id of the wide-char tail spacer
  const SEG = new Intl.Segmenter(undefined, { granularity: "grapheme" });

  // width of one grapheme, matching the segmenter's ambiguous-is-narrow default
  function gWidth(g) {
    let w;
    try {
      w = Bun.stringWidth(g, { ambiguousIsNarrow: true });
    } catch {
      try {
        w = Bun.stringWidth(g);
      } catch {
        w = g.length;
      }
    }
    if (!Number.isFinite(w) || w < 0) w = 0;
    if (w > 2) w = 2;
    return w;
  }

  // style slot that a set-code occupies (one entry per slot, later wins)
  const SLOT = new Map([
    [1, 1], [2, 1], // intensity (1 bold, 2 faint share a slot)
    [3, 2], // italic
    [4, 3], [21, 3], // underline / double underline
    [5, 4], [6, 4], // blink / rapid blink
    [7, 5], // inverse
    [8, 6], // conceal
    [9, 7], // strike
    [51, 9], [52, 9], // framed / encircled
    [53, 10], // overline
  ]);
  const SLOT_CLOSE = new Map([
    [1, "\x1b[22m"], [2, "\x1b[22m"],
    [3, "\x1b[23m"],
    [4, "\x1b[24m"], [21, "\x1b[24m"],
    [5, "\x1b[25m"], [6, "\x1b[25m"],
    [7, "\x1b[27m"],
    [8, "\x1b[28m"],
    [9, "\x1b[29m"],
    [51, "\x1b[54m"], [52, "\x1b[54m"],
    [53, "\x1b[55m"],
  ]);
  // reset codes -> slots
  const RESET_SLOT = new Map([
    [22, 1], [23, 2], [24, 3], [25, 4], [27, 5], [28, 6], [29, 7],
    [10, 8], [54, 9], [55, 10], [39, 11], [49, 12], [59, 13],
  ]);

  // pack a screen cell style word the same way the native segmenter does
  function pack(styleId, linkId, cat) {
    return ((styleId << 17) | (linkId << 2) | cat) | 0;
  }
  function packResult(x1, x2, end) {
    return x1 * 1048576 + x2 * 68719476736 + end;
  }

  class CellSegmenter {
    constructor(opts) {
      opts = opts || {};
      this.ambiguousIsNarrow = opts.ambiguousIsNarrow !== false;
      this.substitute = opts.substitute || [];
      this.screen = opts.screen;
      this.graphemes = [];
      this.sgrKeys = [""];
      this.sgrCloseKeys = [""];
      this.uris = [""];
      this._g = new Map();
      this._style = new Map();
      this._uri = new Map();
      this.count = 0;
      this.reordered = false;
    }

    _gid(s) {
      let id = this._g.get(s);
      if (id === undefined) {
        id = this.graphemes.length;
        this.graphemes.push(s);
        this._g.set(s, id);
      }
      return id;
    }

    _key(entries) {
      if (entries.length === 0) return 0;
      let open = "", close = "";
      for (let i = 0; i < entries.length; i++) {
        if (i > 0) {
          open += "\x00";
          close += "\x00";
        }
        open += entries[i].code;
        close += entries[i].close;
      }
      let id = this._style.get(open);
      if (id === undefined) {
        id = this.sgrKeys.length;
        this.sgrKeys.push(open);
        this.sgrCloseKeys.push(close);
        this._style.set(open, id);
      }
      return id;
    }

    _setUri(st, uri) {
      if (uri === undefined || uri === "") {
        st.uri = 0;
        return;
      }
      let id = this._uri.get(uri);
      if (id === undefined) {
        id = this.uris.length;
        this.uris.push(uri);
        this._uri.set(uri, id);
      }
      st.uri = id;
    }

    _sgr(params, st) {
      const list = st.entries;
      const set = (slot, code, close) => {
        const i = list.findIndex((e) => e.slot === slot);
        if (i >= 0) list[i] = { slot, code, close };
        else list.push({ slot, code, close });
      };
      const del = (slot) => {
        const i = list.findIndex((e) => e.slot === slot);
        if (i >= 0) list.splice(i, 1);
      };
      const parts = params === "" ? ["0"] : params.split(";");
      for (let i = 0; i < parts.length; i++) {
        const n = parts[i] === "" ? 0 : parseInt(parts[i], 10);
        if (!Number.isFinite(n)) continue;
        if (n === 38 || n === 48 || n === 58) {
          const slot = n === 38 ? 11 : n === 48 ? 12 : 13;
          const close = n === 38 ? "\x1b[39m" : n === 48 ? "\x1b[49m" : "\x1b[59m";
          if (parts[i + 1] === "5") {
            const m = parseInt(parts[i + 2], 10);
            if (Number.isFinite(m)) set(slot, `\x1b[${n};5;${m & 255}m`, close);
            i += 2;
            continue;
          }
          if (parts[i + 1] === "2") {
            const r = parseInt(parts[i + 2], 10);
            const g = parseInt(parts[i + 3], 10);
            const b = parseInt(parts[i + 4], 10);
            if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b))
              set(slot, `\x1b[${n};2;${r & 255};${g & 255};${b & 255}m`, close);
            i += 4;
            continue;
          }
          // colon form, e.g. 38:5:196
          const m = /^(?:38|48|58)[:;](\d+)[:;](\d+)$/.exec(parts[i]);
          if (m) {
            const mode = parseInt(m[1], 10), val = parseInt(m[2], 10);
            if (mode === 5 && Number.isFinite(val)) set(slot, `\x1b[${n};5;${val & 255}m`, close);
          }
          continue;
        }
        if (n === 0) {
          list.length = 0;
          continue;
        }
        if (RESET_SLOT.has(n)) {
          del(RESET_SLOT.get(n));
          if (n === 55) del(13); // 55 is used as "default underline color" too
          continue;
        }
        if (n >= 30 && n <= 37) { set(11, `\x1b[${n}m`, "\x1b[39m"); continue; }
        if (n >= 90 && n <= 97) { set(11, `\x1b[${n}m`, "\x1b[39m"); continue; }
        if (n >= 40 && n <= 47) { set(12, `\x1b[${n}m`, "\x1b[49m"); continue; }
        if (n >= 100 && n <= 107) { set(12, `\x1b[${n}m`, "\x1b[49m"); continue; }
        if (n >= 10 && n <= 19) { set(8, `\x1b[${n}m`, "\x1b[10m"); continue; }
        const slot = SLOT.get(n);
        if (slot !== undefined) {
          set(slot, `\x1b[${n}m`, SLOT_CLOSE.get(n));
          continue;
        }
        // unknown SGR: ignored
      }
      st.cur = this._key(list);
    }

    segment(text, cells, runs, reordered) {
      text = text == null ? "" : String(text);
      const st = { entries: [], cur: 0, uri: 0 };
      const gids = [];
      const widths = [];
      const sids = [];
      const uids = [];
      let col = 0;
      const self = this;

      const emit = (chunk) => {
        if (!chunk) return;
        for (const part of SEG.segment(chunk)) {
          const g = part.segment;
          if (g === "\t") {
            const n = TAB - (col % TAB);
            const sid = self._gid(" ");
            for (let k = 0; k < n; k++) {
              gids.push(sid);
              widths.push(1);
              sids.push(st.cur);
              uids.push(st.uri);
              col++;
            }
            continue;
          }
          const cp = g.codePointAt(0);
          if (cp < 0x20 || cp === 0x7f) continue;
          const w = gWidth(g);
          if (w === 0) continue;
          gids.push(self._gid(g));
          widths.push(w);
          sids.push(st.cur);
          uids.push(st.uri);
          col += w;
        }
      };

      let pos = 0;
      while (pos < text.length) {
        const e = text.indexOf(ESC, pos);
        if (e < 0) {
          emit(text.slice(pos));
          break;
        }
        emit(text.slice(pos, e));
        const nx = text[e + 1];
        if (nx === "[") {
          let i = e + 2;
          while (i < text.length) {
            const c = text.charCodeAt(i);
            if (c >= 0x40 && c <= 0x7e) break;
            i++;
          }
          const fin = text[i];
          if (fin === "m") this._sgr(text.slice(e + 2, i), st);
          pos = i + 1;
        } else if (nx === "]") {
          let i = e + 2, end = -1, term = 0;
          while (i < text.length) {
            const c = text.charCodeAt(i);
            if (c === 7) { end = i; term = 1; break; }
            if (c === 0x1b && text[i + 1] === "\\") { end = i; term = 2; break; }
            i++;
          }
          if (end < 0) break;
          const body = text.slice(e + 2, end);
          if (body.startsWith("8;")) {
            const rest = body.slice(2);
            const sc = rest.indexOf(";");
            this._setUri(st, sc < 0 ? rest : rest.slice(sc + 1));
          }
          pos = end + term;
        } else if (nx === undefined) {
          break;
        } else {
          pos = e + 2;
        }
      }

      const n = gids.length;
      const runList = [];
      const runOf = new Int32Array(n);
      for (let i = 0; i < n; i++) {
        const s = sids[i], u = uids[i];
        const last = runList.length - 1;
        if (last < 0 || runList[last][0] !== s || runList[last][1] !== u) runList.push([s, u]);
        runOf[i] = runList.length - 1;
      }

      const need = Math.max(n, runList.length);
      if (cells && 2 * n > cells.length) return -need;
      if (runs && 2 * runList.length > runs.length) return -need;

      if (cells) {
        for (let i = 0; i < n; i++) {
          cells[2 * i] = gids[i];
          cells[2 * i + 1] = widths[i] | (runOf[i] << 10);
        }
      }
      if (runs) {
        for (let k = 0; k < runList.length; k++) {
          runs[2 * k] = runList[k][0];
          runs[2 * k + 1] = runList[k][1];
        }
      }
      this.count = n;
      this.reordered = !!reordered;
      return n;
    }

    paint(cells, width, startCol, row, lineCells, count, _unused, charIds, words) {
      try {
        const measure = row < 0;
        const h = measure ? -1 : row;
        const resW = width;
        let col = startCol;
        let x1 = startCol, x2 = startCol;

        for (let i = 0; i < count; i++) {
          const packedCell = lineCells[2 * i + 1];
          const gid = lineCells[2 * i];
          const cid = charIds && charIds[gid] !== undefined ? charIds[gid] : 0;
          const word = (words && words[packedCell >>> 10]) | 0;
          const styleId = (word >>> 17) & 32767;
          const linkId = (word >>> 2) & 32767;
          let w = packedCell & 255;
          if ((packedCell & 256) !== 0) w = TAB - (col % TAB);
          if (w <= 0) continue;
          if (col >= resW) { col = resW; break; }

          if (!measure) {
            if (w === 1) {
              const b = (h * resW + col) << 1;
              cells[b] = cid;
              cells[b + 1] = pack(styleId, linkId, 0);
              x2 = col + 1;
            } else {
              const b = (h * resW + col) << 1;
              cells[b] = cid;
              cells[b + 1] = pack(styleId, linkId, 1);
              x2 = col + 1;
              if (col + 1 < resW) {
                cells[b + 2] = SPACER_CHAR;
                cells[b + 3] = pack(styleId, linkId, 2);
                x2 = col + 2;
              }
            }
          }
          col += w;
          if (col > resW) col = resW;
        }

        return packResult(x1, measure ? x1 : x2, col);
      } catch (err) {
        __antlog({ t: "paint-error", err: String(err && err.stack || err) });
        throw err;
      }
    }

    setCell(cells, width, x, y, charId, packed) {
      if (x < 0 || y < 0 || x >= width) return packResult(x, x, x);
      const b = (y * width + x) << 1;
      cells[b] = charId;
      cells[b + 1] = packed;
      let adv = 1;
      if ((packed & 3) === 1 && x + 1 < width) {
        cells[b + 2] = SPACER_CHAR;
        cells[b + 3] = (packed & ~3) | 2;
        adv = 2;
      }
      return packResult(x, x + adv, x + adv);
    }
  }

  Bun.ant.CellSegmenter = CellSegmenter;

  // Fallbacks for members this Bun build does not ship. All call sites guard these
  // with typeof checks or try/catch; returning neutral values keeps behavior stable.

  if (typeof Bun.ant.getPeerPid !== "function") {
    Bun.ant.getPeerPid = () => null;
  }

  if (typeof Bun.ant.ttyName !== "function") {
    Bun.ant.ttyName = (fd) => {
      try {
        const fs = require("fs");
        return fs.readlinkSync("/proc/self/fd/" + (fd == null ? 0 : fd));
      } catch {
        return undefined;
      }
    };
  }

  if (typeof Bun.ant.memoryPressureLevel !== "function") {
    Bun.ant.memoryPressureLevel = () => null;
  }

  if (typeof Bun.ant.loginTty !== "function") {
    Bun.ant.loginTty = () => false;
  }
}
