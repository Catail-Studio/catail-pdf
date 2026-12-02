// Writes the edited document as a new PDF with pdf-lib: pages copied from their sources (their
// text stays text), turned as shown, with the marks drawn on top as real PDF content. Where the
// page's own text was edited, its glyphs are taken out of the page first (see pageText.ts).
import fontkit from "@pdf-lib/fontkit";
import {
  BlendMode,
  LineCapStyle,
  LineJoinStyle,
  PDFDocument,
  StandardFonts,
  degrees,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setLineJoin,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";
import { TEXT_ASCENT, TEXT_LINE, inkPath } from "./geometry";
import { turn, type Doc, type FontKind, type Mark, type PageBox, type Source } from "./model";
import { removeTextIn, type UserRect } from "./pageText";
import { shapeOutline } from "./shapes";

export type ImageData = { bytes: Uint8Array; mime: "image/png" | "image/jpeg" };

export type ExportInput = {
  doc: Doc;
  sources: Record<string, Source>;
  /** The bytes of a PDF or picture source. */
  sourceBytes: (id: string) => Uint8Array;
  /** Pictures placed on pages (signatures, stamps), by id. */
  images: Record<string, ImageData>;
  /** A TrueType font for text (Windows' Segoe UI in the app); Helvetica without one. */
  font: Uint8Array | null;
  /** Serif and monospaced TrueType fonts for edited text set in those; Times and Courier
   * without them. */
  fonts?: Partial<Record<Exclude<FontKind, "sans">, Uint8Array | null>>;
  /** Only these pages, in document order ("save selected pages"). */
  only?: string[];
  /** Filled in while saving: how many places of edited text could only be covered, because
   * their glyphs could not be taken out of the page. */
  report?: { covered: number };
};

export class ExportError extends Error {
  constructor(public code: "ENCRYPTED" | "BROKEN" | "EMPTY") {
    super(code);
  }
}

export function hexColor(hex: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const n = m ? Number.parseInt(m[1], 16) : 0;
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

export async function exportPdf(input: ExportInput): Promise<Uint8Array> {
  const { doc, sources, sourceBytes, images, font: fontBytes, fonts: otherFonts, only, report } = input;
  const keep = only ? new Set(only) : null;
  const pages = doc.pages.filter((p) => !keep || keep.has(p.key));
  if (pages.length === 0) throw new ExportError("EMPTY");

  const out = await PDFDocument.create();
  out.setProducer("Catail PDF");
  out.setCreator("Catail PDF");

  const loaded = new Map<string, PDFDocument>();
  const loadSource = async (id: string) => {
    let pdf = loaded.get(id);
    if (!pdf) {
      try {
        pdf = await PDFDocument.load(sourceBytes(id), { updateMetadata: false });
      } catch (e) {
        throw new ExportError(String(e).includes("encrypted") ? "ENCRYPTED" : "BROKEN");
      }
      loaded.set(id, pdf);
    }
    return pdf;
  };

  const embedded = new Map<string, PDFImage>();
  const embed = async (key: string, data: ImageData) => {
    let image = embedded.get(key);
    if (!image) {
      image = data.mime === "image/png" ? await out.embedPng(data.bytes) : await out.embedJpg(data.bytes);
      embedded.set(key, image);
    }
    return image;
  };

  const fonts = new Map<FontKind, PDFFont>();
  const fallback: Record<FontKind, StandardFonts> = {
    sans: StandardFonts.Helvetica,
    serif: StandardFonts.TimesRoman,
    mono: StandardFonts.Courier,
  };
  const textFont = async (kind: FontKind = "sans") => {
    let font = fonts.get(kind);
    if (!font) {
      const bytes = kind === "sans" ? fontBytes : (otherFonts?.[kind] ?? null);
      if (bytes) {
        out.registerFontkit(fontkit);
        font = await out.embedFont(bytes, { subset: true });
      } else {
        font = await out.embedFont(fallback[kind]);
      }
      fonts.set(kind, font);
    }
    return font;
  };

  for (const page of pages) {
    const source = sources[page.source];
    if (!source) throw new ExportError("BROKEN");
    const box = source.boxes[page.index] ?? source.boxes[0];
    let target: PDFPage;
    if (source.kind === "pdf") {
      const pdf = await loadSource(source.id);
      [target] = await out.copyPages(pdf, [page.index]);
      out.addPage(target);
    } else {
      target = out.addPage([box.width, box.height]);
      if (source.kind === "image") {
        const picture = await embed(`source:${source.id}`, { bytes: sourceBytes(source.id), mime: source.mime });
        target.drawImage(picture, { x: 0, y: 0, width: box.width, height: box.height });
      }
    }
    target.setRotation(degrees(turn(box.rotate + page.rotation)));
    const marks = doc.marks[page.key] ?? [];
    const edits = marks.filter((m) => m.type === "textEdit");
    if (edits.length > 0) {
      let covered = 0;
      if (source.kind === "pdf") {
        // Before anything is drawn on the page, while its content is still its own.
        const rects: UserRect[] = edits.map((m) => ({
          x0: box.x0 + m.x,
          y0: box.y0 + box.height - (m.y + m.h),
          x1: box.x0 + m.x + m.w,
          y1: box.y0 + box.height - m.y,
        }));
        try {
          covered = removeTextIn(target, rects).left;
        } catch {
          covered = edits.length;
        }
      }
      if (report) report.covered += covered;
    }
    for (const mark of marks) await drawMark(target, box, mark, { images, embed, textFont });
  }

  return out.save();
}

/** The text with letters the font has no glyph for (only the standard fonts used when Windows'
 * fonts can't be read lack any) as "?", instead of failing the whole save. */
const charSets = new WeakMap<PDFFont, Set<number>>();
function writable(font: PDFFont, text: string): string {
  let set = charSets.get(font);
  if (!set) {
    set = new Set(font.getCharacterSet());
    charSets.set(font, set);
  }
  const known = set;
  return Array.from(text, (c) => (known.has(c.codePointAt(0) ?? 0) ? c : "?")).join("");
}

type Tools = {
  images: Record<string, ImageData>;
  embed: (key: string, data: ImageData) => Promise<PDFImage>;
  textFont: (kind?: FontKind) => Promise<PDFFont>;
};

async function drawMark(page: PDFPage, box: PageBox, mark: Mark, tools: Tools) {
  // Page space has its origin top-left of the crop box; PDF's is bottom-left of the media box.
  const X = (x: number) => box.x0 + x;
  const Y = (y: number) => box.y0 + box.height - y;

  switch (mark.type) {
    case "ink":
      if (mark.points.length === 0) return;
      page.drawSvgPath(inkPath(mark.points), {
        x: box.x0,
        y: box.y0 + box.height,
        borderColor: hexColor(mark.color),
        borderWidth: mark.width,
        borderLineCap: LineCapStyle.Round,
      });
      return;
    case "shape": {
      // Real vectors, from the same outline the screen draws. The path is in page space with y
      // down; drawSvgPath flips it from the top-left corner of the crop box.
      const o = shapeOutline(mark);
      if (!o.body) return;
      const at = { x: box.x0, y: box.y0 + box.height };
      // drawSvgPath has no line join of its own; it inherits this one.
      page.pushOperators(pushGraphicsState(), setLineJoin(o.join === "round" ? LineJoinStyle.Round : LineJoinStyle.Miter));
      page.drawSvgPath(o.body, {
        ...at,
        borderColor: hexColor(mark.color),
        borderWidth: mark.width,
        borderLineCap: o.cap === "round" ? LineCapStyle.Round : LineCapStyle.Butt,
        color: o.closed && mark.fill ? hexColor(mark.fill) : undefined,
      });
      if (o.head) page.drawSvgPath(o.head, { ...at, color: hexColor(mark.color) });
      page.pushOperators(popGraphicsState());
      return;
    }
    case "highlight":
      page.drawRectangle({
        x: X(mark.x),
        y: Y(mark.y + mark.h),
        width: mark.w,
        height: mark.h,
        color: hexColor(mark.color),
        opacity: 0.4,
        blendMode: BlendMode.Multiply,
      });
      return;
    case "whiteout":
      page.drawRectangle({ x: X(mark.x), y: Y(mark.y + mark.h), width: mark.w, height: mark.h, color: rgb(1, 1, 1) });
      return;
    case "text": {
      if (!mark.text.trim()) return;
      const font = await tools.textFont();
      const lines = mark.text.split(/\r?\n/);
      lines.forEach((line, i) => {
        if (!line) return;
        page.drawText(writable(font, line), {
          x: X(mark.x),
          y: Y(mark.y + mark.size * TEXT_ASCENT + i * mark.size * TEXT_LINE),
          size: mark.size,
          font,
          color: hexColor(mark.color),
        });
      });
      return;
    }
    case "textEdit": {
      // Always covered as well: the screen shows the cover, and what could not be taken out
      // (a scanned page, a form) stays hidden.
      page.drawRectangle({ x: X(mark.x), y: Y(mark.y + mark.h), width: mark.w, height: mark.h, color: hexColor(mark.background) });
      if (!mark.text.trim()) return;
      const font = await tools.textFont(mark.font);
      mark.text.split(/\r?\n/).forEach((line, i) => {
        if (!line) return;
        page.drawText(writable(font, line), {
          x: X(mark.textX),
          y: Y(mark.base + i * mark.size * TEXT_LINE),
          size: mark.size,
          font,
          color: hexColor(mark.color),
        });
      });
      return;
    }
    case "image": {
      const data = tools.images[mark.image];
      if (!data) return;
      const picture = await tools.embed(mark.image, data);
      page.drawImage(picture, { x: X(mark.x), y: Y(mark.y + mark.h), width: mark.w, height: mark.h });
      return;
    }
  }
}
