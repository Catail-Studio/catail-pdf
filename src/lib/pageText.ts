// Takes the glyphs of a page's own text out of the page where they lie inside given boxes, by
// rewriting the page's content stream: a text-showing operator that draws such glyphs is
// rewritten to draw only the others, with the room the removed ones took kept as spacing, so
// nothing else on the line moves. Everything else in the stream is kept byte for byte.
//
// This only works where the glyphs' widths are known: simple fonts with /Widths, the 14 standard
// fonts, and composite fonts in Identity-H. Text drawn through forms (XObjects), in Type 3 fonts,
// in other encodings, or as part of a clipping path is left alone; it is counted in `left` when
// it may lie in a box, so the caller can say that it was only covered.
import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFRawStream,
  StandardFontEmbedder,
  decodePDFRawStream,
  type PDFPage,
  type PDFObject,
} from "pdf-lib";

/** A box in PDF user space (y up). */
export type UserRect = { x0: number; y0: number; x1: number; y1: number };
export type RemoveResult = { removed: number; left: number };

type Mat = [number, number, number, number, number, number];
const ID: Mat = [1, 0, 0, 1, 0, 0];
/** m, then n. */
const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[1] * n[2],
  m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2],
  m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4],
  m[4] * n[1] + m[5] * n[3] + n[5],
];
const apply = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// --- Reading a content stream ---

export type Tok =
  | { k: "num"; v: number }
  | { k: "name"; v: string }
  | { k: "str"; v: Uint8Array }
  | { k: "arr"; v: Tok[] }
  | { k: "dict" }
  | { k: "other" };

export type Op = { op: string; args: Tok[]; start: number; end: number };

class ParseError extends Error {}

const isWhite = (c: number) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
const DELIMS = new Set([..."()<>[]{}/%"].map((c) => c.charCodeAt(0)));
const isDelim = (c: number) => DELIMS.has(c);
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;

/** Splits a content stream into operators with their operands and byte ranges. Throws on
 * anything it does not understand, so a stream is never rewritten from a wrong reading. */
export function parseContent(b: Uint8Array): Op[] {
  let pos = 0;
  const len = b.length;

  const skip = () => {
    while (pos < len) {
      const c = b[pos];
      if (isWhite(c)) pos++;
      else if (c === 0x25) {
        while (pos < len && b[pos] !== 10 && b[pos] !== 13) pos++;
      } else break;
    }
  };

  const regular = () => {
    const s = pos;
    while (pos < len && !isWhite(b[pos]) && !isDelim(b[pos])) pos++;
    return String.fromCharCode(...b.subarray(s, pos));
  };

  const literal = (): Uint8Array => {
    pos++;
    const out: number[] = [];
    let depth = 1;
    while (pos < len) {
      const c = b[pos++];
      if (c === 0x5c) {
        if (pos >= len) break;
        const e = b[pos++];
        if (e === 0x6e) out.push(10);
        else if (e === 0x72) out.push(13);
        else if (e === 0x74) out.push(9);
        else if (e === 0x62) out.push(8);
        else if (e === 0x66) out.push(12);
        else if (e === 13) {
          if (b[pos] === 10) pos++;
        } else if (e === 10) {
          // A line continued.
        } else if (e >= 0x30 && e <= 0x37) {
          let v = e - 0x30;
          for (let i = 0; i < 2 && pos < len && b[pos] >= 0x30 && b[pos] <= 0x37; i++) v = v * 8 + (b[pos++] - 0x30);
          out.push(v & 255);
        } else out.push(e);
      } else if (c === 0x28) {
        depth++;
        out.push(c);
      } else if (c === 0x29) {
        if (--depth === 0) return Uint8Array.from(out);
        out.push(c);
      } else out.push(c);
    }
    throw new ParseError("string");
  };

  const hex = (): Uint8Array => {
    pos++;
    const digits: number[] = [];
    while (pos < len && b[pos] !== 0x3e) {
      const c = b[pos++];
      if (isWhite(c)) continue;
      const v = c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x41 && c <= 0x46 ? c - 55 : c >= 0x61 && c <= 0x66 ? c - 87 : -1;
      if (v < 0) throw new ParseError("hex");
      digits.push(v);
    }
    if (pos >= len) throw new ParseError("hex");
    pos++;
    if (digits.length % 2) digits.push(0);
    const out = new Uint8Array(digits.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = digits[2 * i] * 16 + digits[2 * i + 1];
    return out;
  };

  const name = (): string => {
    pos++;
    return regular().replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)));
  };

  // An object, or a keyword as a string.
  const next = (): Tok | string => {
    skip();
    if (pos >= len) throw new ParseError("end");
    const c = b[pos];
    if (c === 0x28) return { k: "str", v: literal() };
    if (c === 0x3c) {
      if (b[pos + 1] === 0x3c) {
        pos += 2;
        for (;;) {
          skip();
          if (b[pos] === 0x3e && b[pos + 1] === 0x3e) {
            pos += 2;
            return { k: "dict" };
          }
          const t = next();
          if (typeof t === "string" && !/^(true|false|null)$/.test(t)) throw new ParseError("dict");
        }
      }
      return { k: "str", v: hex() };
    }
    if (c === 0x5b) {
      pos++;
      const items: Tok[] = [];
      for (;;) {
        skip();
        if (b[pos] === 0x5d) {
          pos++;
          return { k: "arr", v: items };
        }
        const t = next();
        if (typeof t === "string") {
          if (/^(true|false|null)$/.test(t)) items.push({ k: "other" });
          else throw new ParseError("array");
        } else items.push(t);
      }
    }
    if (c === 0x2f) return { k: "name", v: name() };
    if (isDelim(c)) throw new ParseError("delimiter");
    const word = regular();
    if (NUMBER.test(word)) return { k: "num", v: Number(word) };
    if (/^(true|false|null)$/.test(word)) return { k: "other" };
    return word;
  };

  const ops: Op[] = [];
  let args: Tok[] = [];
  let start = -1;
  for (;;) {
    skip();
    if (pos >= len) break;
    const at = pos;
    const t = next();
    if (typeof t !== "string") {
      if (start < 0) start = at;
      args.push(t);
      continue;
    }
    if (t === "BI") {
      // An inline image: its dictionary, then raw bytes up to a lone EI.
      for (;;) {
        const k = next();
        if (k === "ID") break;
        if (typeof k === "string") throw new ParseError("inline image");
      }
      pos++;
      let end = -1;
      for (let i = pos; i + 1 < len; i++) {
        if (b[i] === 0x45 && b[i + 1] === 0x49 && isWhite(b[i - 1]) && (i + 2 >= len || isWhite(b[i + 2]) || isDelim(b[i + 2]))) {
          end = i + 2;
          break;
        }
      }
      if (end < 0) throw new ParseError("inline image");
      pos = end;
    }
    ops.push({ op: t, args, start: start < 0 ? at : start, end: pos });
    args = [];
    start = -1;
  }
  if (args.length) throw new ParseError("trailing operands");
  return ops;
}

// --- Fonts ---

type FontInfo = {
  /** Bytes per character code. */
  bytes: 1 | 2;
  /** Width of a code in thousandths of the font size, or null when unknown. */
  width: (code: number) => number | null;
};

const STANDARD: Record<string, string> = {
  Helvetica: "Helvetica",
  "Helvetica-Bold": "Helvetica-Bold",
  "Helvetica-Oblique": "Helvetica-Oblique",
  "Helvetica-BoldOblique": "Helvetica-BoldOblique",
  Arial: "Helvetica",
  ArialMT: "Helvetica",
  "Arial,Bold": "Helvetica-Bold",
  "Arial-BoldMT": "Helvetica-Bold",
  "Arial,Italic": "Helvetica-Oblique",
  "Arial-ItalicMT": "Helvetica-Oblique",
  "Arial,BoldItalic": "Helvetica-BoldOblique",
  "Arial-BoldItalicMT": "Helvetica-BoldOblique",
  "Times-Roman": "Times-Roman",
  "Times-Bold": "Times-Bold",
  "Times-Italic": "Times-Italic",
  "Times-BoldItalic": "Times-BoldItalic",
  TimesNewRoman: "Times-Roman",
  TimesNewRomanPSMT: "Times-Roman",
  "TimesNewRoman,Bold": "Times-Bold",
  "TimesNewRomanPS-BoldMT": "Times-Bold",
  "TimesNewRoman,Italic": "Times-Italic",
  "TimesNewRomanPS-ItalicMT": "Times-Italic",
  "TimesNewRoman,BoldItalic": "Times-BoldItalic",
  "TimesNewRomanPS-BoldItalicMT": "Times-BoldItalic",
  Courier: "Courier",
  "Courier-Bold": "Courier-Bold",
  "Courier-Oblique": "Courier-Oblique",
  "Courier-BoldOblique": "Courier-BoldOblique",
  CourierNew: "Courier",
  CourierNewPSMT: "Courier",
  "CourierNew,Bold": "Courier-Bold",
  "CourierNewPS-BoldMT": "Courier-Bold",
  Symbol: "Symbol",
  ZapfDingbats: "ZapfDingbats",
};

/** Code → glyph name in an encoding the standard-font metrics know. */
function codeNames(embedder: StandardFontEmbedder): Map<number, string> {
  const out = new Map<number, string>();
  const mappings = (embedder.encoding as unknown as { unicodeMappings: Record<number, [number, string]> }).unicodeMappings;
  for (const [code, glyph] of Object.values(mappings)) if (!out.has(code)) out.set(code, glyph);
  return out;
}

const num = (o: PDFObject | undefined): number | null => (o instanceof PDFNumber ? o.asNumber() : null);

function standardFont(dict: PDFDict, baseFont: string): FontInfo | null {
  const std = STANDARD[baseFont.replace(/^[A-Z]{6}\+/, "")];
  if (!std) return null;
  const embedder = StandardFontEmbedder.for(std as Parameters<typeof StandardFontEmbedder.for>[0]);
  const names = codeNames(embedder);
  const symbolic = std === "Symbol" || std === "ZapfDingbats";
  const encoding = dict.lookup(PDFName.of("Encoding"));
  let base = symbolic ? "builtin" : "StandardEncoding";
  let differences: PDFArray | undefined;
  if (encoding instanceof PDFName) base = encoding.decodeText();
  else if (encoding instanceof PDFDict) {
    const b = encoding.lookup(PDFName.of("BaseEncoding"));
    if (b instanceof PDFName) base = b.decodeText();
    const d = encoding.lookup(PDFName.of("Differences"));
    if (d instanceof PDFArray) differences = d;
  }
  const table = new Map<number, string>();
  if (symbolic || base === "WinAnsiEncoding") for (const [c, n] of names) table.set(c, n);
  else {
    // Standard and Mac Roman agree with WinAnsi on plain ASCII, quotes aside.
    for (const [c, n] of names) if (c >= 32 && c < 127) table.set(c, n);
    if (base === "StandardEncoding") {
      table.set(39, "quoteright");
      table.set(96, "quoteleft");
    }
  }
  if (differences) {
    let code = 0;
    for (let i = 0; i < differences.size(); i++) {
      const o = differences.lookup(i);
      if (o instanceof PDFNumber) code = o.asNumber();
      else if (o instanceof PDFName) table.set(code++, o.decodeText());
    }
  }
  return {
    bytes: 1,
    width: (code) => {
      const n = table.get(code);
      if (!n) return null;
      const w = embedder.font.getWidthOfGlyph(n);
      return typeof w === "number" ? w : null;
    },
  };
}

function readFont(dict: PDFDict): FontInfo | null {
  const subtype = dict.lookup(PDFName.of("Subtype"));
  const kind = subtype instanceof PDFName ? subtype.decodeText() : "";
  if (kind === "Type0") {
    const encoding = dict.lookup(PDFName.of("Encoding"));
    if (!(encoding instanceof PDFName) || encoding.decodeText() !== "Identity-H") return null;
    const descendants = dict.lookup(PDFName.of("DescendantFonts"));
    const cid = descendants instanceof PDFArray ? descendants.lookup(0) : undefined;
    if (!(cid instanceof PDFDict)) return null;
    const dw = num(cid.lookup(PDFName.of("DW"))) ?? 1000;
    const widths = new Map<number, number>();
    const w = cid.lookup(PDFName.of("W"));
    if (w instanceof PDFArray) {
      let i = 0;
      while (i < w.size()) {
        const first = num(w.lookup(i));
        const second = w.lookup(i + 1);
        if (first === null) return null;
        if (second instanceof PDFArray) {
          for (let j = 0; j < second.size(); j++) widths.set(first + j, num(second.lookup(j)) ?? dw);
          i += 2;
        } else {
          const last = num(second);
          const value = num(w.lookup(i + 2));
          if (last === null || value === null) return null;
          for (let c = first; c <= last && c - first < 65536; c++) widths.set(c, value);
          i += 3;
        }
      }
    }
    return { bytes: 2, width: (code) => widths.get(code) ?? dw };
  }
  if (kind !== "Type1" && kind !== "TrueType" && kind !== "MMType1") return null;
  const widths = dict.lookup(PDFName.of("Widths"));
  if (widths instanceof PDFArray) {
    const first = num(dict.lookup(PDFName.of("FirstChar"))) ?? 0;
    const descriptor = dict.lookup(PDFName.of("FontDescriptor"));
    const missing = descriptor instanceof PDFDict ? (num(descriptor.lookup(PDFName.of("MissingWidth"))) ?? 0) : 0;
    const list: number[] = [];
    for (let i = 0; i < widths.size(); i++) list.push(num(widths.lookup(i)) ?? missing);
    return { bytes: 1, width: (code) => (code >= first && code - first < list.length ? list[code - first] : missing) };
  }
  const base = dict.lookup(PDFName.of("BaseFont"));
  return base instanceof PDFName ? standardFont(dict, base.decodeText()) : null;
}

// --- Rewriting ---

const fmt = (n: number) => {
  const r = Math.round(n * 10000) / 10000;
  return Object.is(r, -0) ? "0" : String(r);
};
const hexOf = (codes: number[]) => "<" + codes.map((c) => c.toString(16).padStart(2, "0")).join("") + ">";

type State = { ctm: Mat; font: FontInfo | null; size: number; tc: number; tw: number; th: number; tl: number; rise: number; mode: number };

const inRect = (r: UserRect, x: number, y: number) =>
  x >= Math.min(r.x0, r.x1) && x <= Math.max(r.x0, r.x1) && y >= Math.min(r.y0, r.y1) && y <= Math.max(r.y0, r.y1);

/** Rewrites `content` so the glyphs whose middle lies in one of `rects` are gone. `fonts` gives
 * the font for a resource name, `form` the box (in its own space, with its matrix) a form
 * XObject draws in, or null for other XObjects. Returns null when nothing changed. */
export function removeGlyphs(
  content: Uint8Array,
  rects: UserRect[],
  fonts: (name: string) => FontInfo | null,
  form: (name: string) => { bbox: [number, number, number, number]; matrix: Mat } | null,
): { content: Uint8Array | null } & RemoveResult {
  const ops = parseContent(content);
  const result: RemoveResult = { removed: 0, left: 0 };
  const edits: { start: number; end: number; text: string }[] = [];
  let gs: State = { ctm: ID, font: null, size: 0, tc: 0, tw: 0, th: 1, tl: 0, rise: 0, mode: 0 };
  const stack: State[] = [];
  let tm: Mat = ID;
  let tlm: Mat = ID;
  // The position after a show we could not measure is unknown until the next line.
  let lost = false;
  const anyIn = (x: number, y: number) => rects.some((r) => inRect(r, x, y));
  const touches = (x0: number, y0: number, x1: number, y1: number) =>
    rects.some((r) => Math.max(x0, x1) >= Math.min(r.x0, r.x1) && Math.min(x0, x1) <= Math.max(r.x0, r.x1) && Math.max(y0, y1) >= Math.min(r.y0, r.y1) && Math.min(y0, y1) <= Math.max(r.y0, r.y1));

  const newLine = (tx: number, ty: number) => {
    tlm = mul([1, 0, 0, 1, tx, ty], tlm);
    tm = tlm;
    lost = false;
  };

  const show = (op: Op, items: Tok[], prefix: string) => {
    const font = gs.font;
    const scaleX = gs.size * gs.th;
    const m = mul(tm, gs.ctm);
    if (!font || lost || scaleX === 0) {
      // Can't place the glyphs; say so if this line may run through a box.
      const [, y] = apply(mul(tlm, gs.ctm), 0, gs.rise + gs.size * 0.35);
      if (rects.some((r) => y >= Math.min(r.y0, r.y1) && y <= Math.max(r.y0, r.y1))) result.left++;
      lost = true;
      return;
    }
    let acc = 0;
    let changed = false;
    let removedHere = 0;
    let unknown = false;
    // The rewritten TJ array: kept codes as strings, room as numbers.
    const out: (number[] | number)[] = [];
    const room = (n: number) => {
      const last = out[out.length - 1];
      if (typeof last === "number") out[out.length - 1] = last + n;
      else out.push(n);
    };
    const keep = (codes: number[]) => {
      const last = out[out.length - 1];
      if (Array.isArray(last)) last.push(...codes);
      else out.push([...codes]);
    };
    for (const item of items) {
      if (item.k === "num") {
        acc -= (item.v / 1000) * scaleX;
        room(item.v);
        continue;
      }
      if (item.k !== "str") continue;
      const bytes = item.v;
      for (let i = 0; i + font.bytes <= bytes.length; i += font.bytes) {
        const code = font.bytes === 2 ? bytes[i] * 256 + bytes[i + 1] : bytes[i];
        const w0 = font.width(code);
        if (w0 === null) unknown = true;
        const w = w0 ?? 0;
        const space = font.bytes === 1 && code === 32 ? gs.tw : 0;
        const tx = ((w / 1000) * gs.size + gs.tc + space) * gs.th;
        const [cx, cy] = apply(m, acc + ((w / 1000) * scaleX) / 2, gs.rise + gs.size * 0.35);
        if (anyIn(cx, cy)) {
          if (w0 === null || gs.mode >= 4) {
            result.left++;
            keep(font.bytes === 2 ? [bytes[i], bytes[i + 1]] : [code]);
          } else {
            changed = true;
            removedHere++;
            room((-tx * 1000) / scaleX);
          }
        } else keep(font.bytes === 2 ? [bytes[i], bytes[i + 1]] : [code]);
        acc += tx;
      }
    }
    if (unknown && changed) {
      // A glyph of unknown width moves everything after it by an unknown amount: keep the op.
      result.left++;
      changed = false;
    }
    if (changed) result.removed += removedHere;
    if (changed) {
      const array = out.map((p) => (typeof p === "number" ? fmt(p) : hexOf(p))).join(" ");
      edits.push({ start: op.start, end: op.end, text: `${prefix}[${array}] TJ` });
    }
    tm = mul([1, 0, 0, 1, acc, 0], tm);
    if (unknown) lost = true;
  };

  for (const op of ops) {
    const a = op.args;
    const n = (i: number) => (a[i]?.k === "num" ? (a[i] as { v: number }).v : 0);
    switch (op.op) {
      case "q":
        stack.push(gs);
        break;
      case "Q":
        gs = stack.pop() ?? gs;
        break;
      case "cm":
        gs = { ...gs, ctm: mul([n(0), n(1), n(2), n(3), n(4), n(5)], gs.ctm) };
        break;
      case "BT":
        tm = ID;
        tlm = ID;
        lost = false;
        break;
      case "Tc":
        gs = { ...gs, tc: n(0) };
        break;
      case "Tw":
        gs = { ...gs, tw: n(0) };
        break;
      case "Tz":
        gs = { ...gs, th: n(0) / 100 };
        break;
      case "TL":
        gs = { ...gs, tl: n(0) };
        break;
      case "Ts":
        gs = { ...gs, rise: n(0) };
        break;
      case "Tr":
        gs = { ...gs, mode: n(0) };
        break;
      case "Tf": {
        const fontName = a[0]?.k === "name" ? a[0].v : "";
        gs = { ...gs, font: fonts(fontName), size: n(1) };
        break;
      }
      case "Td":
        newLine(n(0), n(1));
        break;
      case "TD":
        gs = { ...gs, tl: -n(1) };
        newLine(n(0), n(1));
        break;
      case "Tm":
        tlm = [n(0), n(1), n(2), n(3), n(4), n(5)];
        tm = tlm;
        lost = false;
        break;
      case "T*":
        newLine(0, -gs.tl);
        break;
      case "Tj":
        show(op, a.slice(0, 1), "");
        break;
      case "TJ":
        show(op, a[0]?.k === "arr" ? a[0].v : [], "");
        break;
      case "'":
        newLine(0, -gs.tl);
        show(op, a.slice(0, 1), "T* ");
        break;
      case '"':
        gs = { ...gs, tw: n(0), tc: n(1) };
        newLine(0, -gs.tl);
        show(op, a.slice(2, 3), `${fmt(n(0))} Tw ${fmt(n(1))} Tc T* `);
        break;
      case "Do": {
        const f = a[0]?.k === "name" ? form(a[0].v) : null;
        if (!f) break;
        const m = mul(f.matrix, gs.ctm);
        const [x0, y0, x1, y1] = f.bbox;
        const corners = [apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)];
        const xs = corners.map((c) => c[0]);
        const ys = corners.map((c) => c[1]);
        if (touches(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys))) result.left++;
        break;
      }
    }
  }

  if (edits.length === 0) return { content: null, ...result };
  const parts: Uint8Array[] = [];
  let at = 0;
  const enc = new TextEncoder();
  for (const e of edits) {
    parts.push(content.subarray(at, e.start), enc.encode(e.text));
    at = e.end;
  }
  parts.push(content.subarray(at));
  const size = parts.reduce((s, p) => s + p.length, 0);
  const joined = new Uint8Array(size);
  let o = 0;
  for (const p of parts) {
    joined.set(p, o);
    o += p.length;
  }
  return { content: joined, ...result };
}

/** Takes the glyphs inside `rects` (user space) out of a page of a pdf-lib document, before
 * anything else is drawn on it. Throws when the page's content can't be read; the caller then
 * only covers. */
export function removeTextIn(page: PDFPage, rects: UserRect[]): RemoveResult {
  if (rects.length === 0) return { removed: 0, left: 0 };
  const context = page.doc.context;
  const contents = page.node.Contents();
  const streams: PDFObject[] = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const s = contents.lookup(i);
      if (s) streams.push(s);
    }
  }
  else if (contents) streams.push(contents);
  if (streams.length === 0) return { removed: 0, left: 0 };
  const decoded = streams.map((s) => {
    if (!(s instanceof PDFRawStream)) throw new Error("content stream");
    return decodePDFRawStream(s).decode();
  });
  // Streams of one page may be split anywhere between tokens; join them with a line break.
  const total = decoded.reduce((n, d) => n + d.length + 1, 0);
  const content = new Uint8Array(total);
  let o = 0;
  for (const d of decoded) {
    content.set(d, o);
    content[o + d.length] = 10;
    o += d.length + 1;
  }

  const resources = page.node.Resources();
  const fontDict = resources?.lookup(PDFName.of("Font"));
  const xobjects = resources?.lookup(PDFName.of("XObject"));
  const fontCache = new Map<string, FontInfo | null>();
  const fonts = (name: string) => {
    if (!fontCache.has(name)) {
      const f = fontDict instanceof PDFDict ? fontDict.lookup(PDFName.of(name)) : undefined;
      let info: FontInfo | null = null;
      try {
        info = f instanceof PDFDict ? readFont(f) : null;
      } catch {
        info = null;
      }
      fontCache.set(name, info);
    }
    return fontCache.get(name) ?? null;
  };
  const form = (name: string) => {
    const x = xobjects instanceof PDFDict ? xobjects.lookup(PDFName.of(name)) : undefined;
    const dict = x instanceof PDFRawStream ? x.dict : null;
    const subtype = dict?.lookup(PDFName.of("Subtype"));
    if (!dict || !(subtype instanceof PDFName) || subtype.decodeText() !== "Form") return null;
    const nums = (key: string, fallback: number[]) => {
      const arr = dict.lookup(PDFName.of(key));
      if (!(arr instanceof PDFArray)) return fallback;
      const out: number[] = [];
      for (let i = 0; i < arr.size(); i++) out.push(num(arr.lookup(i)) ?? 0);
      return out;
    };
    const bbox = nums("BBox", [0, 0, 0, 0]) as [number, number, number, number];
    const matrix = nums("Matrix", [...ID]) as Mat;
    return { bbox, matrix };
  };

  const { content: rewritten, ...result } = removeGlyphs(content, rects, fonts, form);
  if (rewritten) page.node.set(PDFName.of("Contents"), context.register(context.flateStream(rewritten)));
  return result;
}
