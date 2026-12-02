// The document being edited, as plain data: which page comes from where, how it is turned, and
// what was drawn or written on it. Pages and marks only change through `reduce`, which also keeps
// the undo history. Nothing here touches pdf.js or pdf-lib, so it is easy to test.

import type { ShapeKind } from "./shapes";

export type Rotation = 0 | 90 | 180 | 270;

/** One page as it is in its source, before any turning: its crop box in PDF points. */
export type PageBox = { x0: number; y0: number; width: number; height: number; rotate: Rotation };

export type Source =
  | { id: string; kind: "pdf"; name: string; path: string | null; boxes: PageBox[] }
  | { id: string; kind: "image"; name: string; path: string | null; boxes: PageBox[]; mime: "image/png" | "image/jpeg" }
  | { id: string; kind: "blank"; name: string; path: null; boxes: PageBox[] };

export type Page = {
  /** Unique for this page in this document, also across duplicates. */
  key: string;
  source: string;
  index: number;
  /** Turning added here, on top of the page's own. */
  rotation: Rotation;
};

export type Color = string;

/** The family an edited run of the page's own text is written back in. */
export type FontKind = "sans" | "serif" | "mono";

/** Marks live in the page's own space: points, origin top-left of the crop box, not turned. */
export type Mark =
  | { id: string; type: "ink"; points: [number, number][]; width: number; color: Color }
  /** A shape: a box `x y w h` for closed ones; for lines and arrows the ends (x, y) and
   * (x + w, y + h). `fill` null leaves it open. */
  | { id: string; type: "shape"; shape: ShapeKind; x: number; y: number; w: number; h: number; width: number; color: Color; fill: Color | null }
  | { id: string; type: "highlight"; x: number; y: number; w: number; h: number; color: Color }
  | { id: string; type: "whiteout"; x: number; y: number; w: number; h: number }
  | { id: string; type: "text"; x: number; y: number; text: string; size: number; color: Color }
  | { id: string; type: "image"; x: number; y: number; w: number; h: number; image: string }
  /** The page's own text replaced: the box `x y w h` is cleared (in the saved file the glyphs
   * inside are taken out where possible, and always covered in `background`), then `text` is
   * written from `textX` on the baseline `base`. Empty `text` just deletes. `original` is what
   * was there. */
  | {
      id: string;
      type: "textEdit";
      x: number;
      y: number;
      w: number;
      h: number;
      textX: number;
      base: number;
      text: string;
      original: string;
      size: number;
      color: Color;
      background: Color;
      font: FontKind;
    };

export type TextEditMark = Extract<Mark, { type: "textEdit" }>;

export type Doc = {
  pages: Page[];
  marks: Record<string, Mark[]>;
};

export type History = { past: Doc[]; present: Doc; future: Doc[] };

export const emptyDoc = (): Doc => ({ pages: [], marks: {} });
export const startHistory = (doc: Doc = emptyDoc()): History => ({ past: [], present: doc, future: [] });

const LIMIT = 100;

let counter = 0;
/** Short ids that never repeat within a run. */
export const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}`;

export type Action =
  | { type: "addPages"; pages: Page[]; at?: number }
  | { type: "move"; keys: string[]; to: number }
  | { type: "rotate"; keys: string[]; by: 90 | -90 }
  | { type: "delete"; keys: string[] }
  | { type: "duplicate"; keys: string[] }
  | { type: "addMark"; page: string; mark: Mark }
  /** Several marks in one step, so one undo takes them all back. */
  | { type: "addMarks"; page: string; marks: Mark[] }
  | { type: "updateMark"; page: string; mark: Mark }
  | { type: "removeMark"; page: string; id: string }
  | { type: "replace"; doc: Doc };

export const turn = (r: number): Rotation => ((((r % 360) + 360) % 360) as Rotation);

/** Moves the given pages, in their current order, so they start at position `to` of the list
 * the other pages make. */
export function movePages(pages: Page[], keys: string[], to: number): Page[] {
  const set = new Set(keys);
  const moving = pages.filter((p) => set.has(p.key));
  if (moving.length === 0) return pages;
  const rest = pages.filter((p) => !set.has(p.key));
  const at = Math.max(0, Math.min(to, rest.length));
  return [...rest.slice(0, at), ...moving, ...rest.slice(at)];
}

function apply(doc: Doc, action: Action): Doc {
  switch (action.type) {
    case "addPages": {
      const at = action.at ?? doc.pages.length;
      return { ...doc, pages: [...doc.pages.slice(0, at), ...action.pages, ...doc.pages.slice(at)] };
    }
    case "move":
      return { ...doc, pages: movePages(doc.pages, action.keys, action.to) };
    case "rotate": {
      const set = new Set(action.keys);
      return {
        ...doc,
        pages: doc.pages.map((p) => (set.has(p.key) ? { ...p, rotation: turn(p.rotation + action.by) } : p)),
      };
    }
    case "delete": {
      const set = new Set(action.keys);
      const marks = { ...doc.marks };
      for (const key of set) delete marks[key];
      return { pages: doc.pages.filter((p) => !set.has(p.key)), marks };
    }
    case "duplicate": {
      const set = new Set(action.keys);
      const pages: Page[] = [];
      const marks = { ...doc.marks };
      for (const p of doc.pages) {
        pages.push(p);
        if (!set.has(p.key)) continue;
        const copy = { ...p, key: newId("p") };
        pages.push(copy);
        const own = doc.marks[p.key];
        if (own) marks[copy.key] = own.map((m) => ({ ...m, id: newId("m") }));
      }
      return { pages, marks };
    }
    case "addMark":
      return { ...doc, marks: { ...doc.marks, [action.page]: [...(doc.marks[action.page] ?? []), action.mark] } };
    case "addMarks":
      if (action.marks.length === 0) return doc;
      return { ...doc, marks: { ...doc.marks, [action.page]: [...(doc.marks[action.page] ?? []), ...action.marks] } };
    case "updateMark":
      return {
        ...doc,
        marks: {
          ...doc.marks,
          [action.page]: (doc.marks[action.page] ?? []).map((m) => (m.id === action.mark.id ? action.mark : m)),
        },
      };
    case "removeMark":
      return {
        ...doc,
        marks: { ...doc.marks, [action.page]: (doc.marks[action.page] ?? []).filter((m) => m.id !== action.id) },
      };
    case "replace":
      return action.doc;
  }
}

export type HistoryAction = Action | { type: "undo" } | { type: "redo" } | { type: "reset"; doc?: Doc };

export function reduce(h: History, action: HistoryAction): History {
  switch (action.type) {
    case "undo":
      if (h.past.length === 0) return h;
      return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] };
    case "redo":
      if (h.future.length === 0) return h;
      return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) };
    case "reset":
      return startHistory(action.doc);
    default: {
      const next = apply(h.present, action);
      if (next === h.present) return h;
      return { past: [...h.past, h.present].slice(-LIMIT), present: next, future: [] };
    }
  }
}

/** The page's size as shown: width and height swap when it lies on its side. */
export function shownSize(box: PageBox, rotation: Rotation): { width: number; height: number } {
  const total = turn(box.rotate + rotation);
  return total % 180 === 0 ? { width: box.width, height: box.height } : { width: box.height, height: box.width };
}

/** A4 portrait, for blank pages. */
export const A4: PageBox = { x0: 0, y0: 0, width: 595.28, height: 841.89, rotate: 0 };

/** A picture becomes a page its own size (96 dpi pixels to points), but never larger than A3. */
export function imagePageBox(pixelWidth: number, pixelHeight: number): PageBox {
  const toPt = 0.75;
  let width = pixelWidth * toPt;
  let height = pixelHeight * toPt;
  const longest = Math.max(width, height);
  const limit = 1190.55;
  if (longest > limit) {
    width = (width * limit) / longest;
    height = (height * limit) / longest;
  }
  return { x0: 0, y0: 0, width, height, rotate: 0 };
}

/** "rapor.pdf" → "rapor (düzenlendi).pdf" */
export function editedName(name: string, suffix: string): string {
  const base = name.replace(/\.[^.\\/]+$/, "");
  return `${base} (${suffix}).pdf`;
}
