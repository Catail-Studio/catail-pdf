// The page's own text as runs (what pdf.js reads from the page), in page space, and the plain
// sums behind editing it: where a run sits, what part of it a selection covers, and which
// colours the page and the letters have under it. No DOM and no pdf.js here, so it is easy to test.
import type { FontKind, PageBox, TextEditMark } from "./model";

export type Rect = { x: number; y: number; w: number; h: number };

/** One run of the page's text, in page space (points, top-left origin, not turned). */
export type Run = {
  index: number;
  str: string;
  /** Left end of the baseline. */
  x: number;
  base: number;
  /** Advance along the baseline. */
  w: number;
  /** Font size. */
  size: number;
  /** Top of the letters (base − ascent) and their full height, for a level run. */
  y: number;
  h: number;
  /** Turn of the baseline in degrees, clockwise on screen; 0 for ordinary text. */
  angle: number;
  /** Share of `size` above the baseline. */
  ascent: number;
  font: FontKind;
  /** The CSS family pdf.js suggests, for laying the run out on screen. */
  family: string;
  /** The run ends its line. */
  eol: boolean;
};

/** The parts of a pdf.js text item and style that are used here. */
export type ItemLike = { str: string; transform: number[]; width: number; fontName: string; hasEOL?: boolean };
export type StyleLike = { ascent?: number; descent?: number; vertical?: boolean; fontFamily?: string };

export function fontKind(family: string | undefined): FontKind {
  const f = (family ?? "").toLowerCase();
  if (/mono|courier|consol/.test(f)) return "mono";
  if (/(^|[^-])serif|times|georgia|roman/.test(f) && !/sans/.test(f)) return "serif";
  return "sans";
}

/** A pdf.js text item as a run, or null for vertical writing. */
export function runFromItem(index: number, item: ItemLike, style: StyleLike | undefined, box: PageBox): Run | null {
  if (style?.vertical) return null;
  const [a, b, c, d, e, f] = item.transform;
  const size = Math.hypot(c, d);
  if (!(size > 0)) return null;
  // pdf.js gives 0 when a font says nothing; these are its own defaults then.
  const ascent = style?.ascent ? Math.min(1.2, Math.max(0.5, style.ascent)) : 0.8;
  const descent = style?.descent ? Math.min(0.5, Math.max(0.05, -style.descent)) : 0.2;
  const x = e - box.x0;
  const base = box.y0 + box.height - f;
  // PDF turns counter-clockwise with y up; on screen y runs down.
  const angle = Math.round((-Math.atan2(b, a) * 180) / Math.PI * 100) / 100;
  return {
    index,
    str: item.str,
    x,
    base,
    w: item.width,
    size,
    y: base - ascent * size,
    h: (ascent + descent) * size,
    angle: Math.abs(angle) < 0.5 ? 0 : angle,
    ascent,
    font: fontKind(style?.fontFamily),
    family: style?.fontFamily || "sans-serif",
    eol: Boolean(item.hasEOL),
  };
}

/** A run that can be edited in place: level text that says something. */
export const editable = (run: Run) => run.angle === 0 && run.str.trim().length > 0 && run.w > 0;

/** The box an edit of characters `start`–`end` of the run clears. `measure` gives the width of a
 * piece of the run's text in any unit; the run's own width is shared out in that proportion. */
export function runPart(run: Run, start: number, end: number, measure: (s: string) => number): Rect & { textX: number } {
  const all = measure(run.str);
  const whole = start <= 0 && end >= run.str.length;
  const from = whole || all <= 0 ? 0 : (run.w * measure(run.str.slice(0, start))) / all;
  const to = whole || all <= 0 ? run.w : (run.w * measure(run.str.slice(0, end))) / all;
  // A little room around the letters, so no edge of a glyph peeks out of the cover.
  const padX = whole ? Math.max(0.6, run.size * 0.06) : Math.max(0.3, run.size * 0.02);
  const padY = Math.max(0.5, run.size * 0.04);
  return { x: run.x + from - padX, y: run.y - padY, w: to - from + 2 * padX, h: run.h + 2 * padY, textX: run.x + from };
}

/** Whether most of the run lies under one of the edits (so its text no longer belongs there). */
export function hiddenBy(run: Run, edits: TextEditMark[]): boolean {
  if (run.angle !== 0) return false;
  const cx = run.x + run.w / 2;
  const cy = run.y + run.h / 2;
  return edits.some((m) => cx >= m.x && cx <= m.x + m.w && cy >= m.y && cy <= m.y + m.h && run.w <= m.w + 1);
}

export const toHex = (r: number, g: number, b: number) =>
  "#" + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");

/** The page's colour around a box and the letters' colour inside it, from RGBA pixels of a
 * region of the drawn page. `inner` is the box within that region, in its pixels. The page's
 * colour is the most common one in the ring outside the box; the letters' is the one inside that
 * stands furthest from it. */
export function pickColors(
  data: Uint8ClampedArray | number[],
  width: number,
  height: number,
  inner: Rect,
): { background: string; ink: string } {
  const inside = (x: number, y: number) => x >= inner.x && x < inner.x + inner.w && y >= inner.y && y < inner.y + inner.h;
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (inside(x, y)) continue;
      const i = (y * width + x) * 4;
      if (data[i + 3] === 0) continue;
      const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
      const bucket = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
      bucket.n++;
      bucket.r += data[i];
      bucket.g += data[i + 1];
      bucket.b += data[i + 2];
      buckets.set(key, bucket);
    }
  }
  let best: { n: number; r: number; g: number; b: number } | null = null;
  for (const bucket of buckets.values()) if (!best || bucket.n > best.n) best = bucket;
  const bg: [number, number, number] = best ? [best.r / best.n, best.g / best.n, best.b / best.n] : [255, 255, 255];

  const far: { d: number; r: number; g: number; b: number }[] = [];
  for (let y = Math.max(0, Math.floor(inner.y)); y < Math.min(height, inner.y + inner.h); y++) {
    for (let x = Math.max(0, Math.floor(inner.x)); x < Math.min(width, inner.x + inner.w); x++) {
      const i = (y * width + x) * 4;
      if (data[i + 3] === 0) continue;
      const d = Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]);
      far.push({ d, r: data[i], g: data[i + 1], b: data[i + 2] });
    }
  }
  far.sort((p, q) => q.d - p.d);
  let ink = "#000000";
  if (far.length > 0 && far[0].d >= 60) {
    // The darkest few pixels, past the soft edges of the letters.
    const top = far.slice(0, Math.max(1, Math.ceil(far.length * 0.08))).filter((p) => p.d >= far[0].d * 0.75);
    const sum = top.reduce((s, p) => [s[0] + p.r, s[1] + p.g, s[2] + p.b], [0, 0, 0]);
    ink = toHex(sum[0] / top.length, sum[1] / top.length, sum[2] / top.length);
  } else if (bg[0] + bg[1] + bg[2] < 255) {
    // Nothing stands out on a dark page: light letters are the better guess.
    ink = "#ffffff";
  }
  return { background: toHex(bg[0], bg[1], bg[2]), ink };
}

/** CSS families matching the fonts the saved file uses for each kind. */
export const CSS_FAMILY: Record<FontKind, string> = {
  sans: '"Segoe UI", sans-serif',
  serif: '"Times New Roman", serif',
  mono: '"Courier New", monospace',
};

/** How far above the baseline those fonts' CSS line box starts, as a share of the size (their
 * ascent), so an editor can put its text on the run's baseline. */
export const CSS_ASCENT: Record<FontKind, number> = { sans: 1.08, serif: 0.89, mono: 0.83 };
