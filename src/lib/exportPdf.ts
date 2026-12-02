// Writes the edited document as a new PDF with pdf-lib: pages copied from their sources (their
// text stays text), turned as shown, with the marks drawn on top as real PDF content.
import fontkit from "@pdf-lib/fontkit";
import {
  BlendMode,
  LineCapStyle,
  PDFDocument,
  StandardFonts,
  degrees,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";
import { TEXT_ASCENT, TEXT_LINE, inkPath } from "./geometry";
import { turn, type Doc, type Mark, type PageBox, type Source } from "./model";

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
  /** Only these pages, in document order ("save selected pages"). */
  only?: string[];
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
  const { doc, sources, sourceBytes, images, font: fontBytes, only } = input;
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

  let font: PDFFont | null = null;
  const textFont = async () => {
    if (!font) {
      if (fontBytes) {
        out.registerFontkit(fontkit);
        font = await out.embedFont(fontBytes, { subset: true });
      } else {
        font = await out.embedFont(StandardFonts.Helvetica);
      }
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
    for (const mark of doc.marks[page.key] ?? []) await drawMark(target, box, mark, { images, embed, textFont });
  }

  return out.save();
}

type Tools = {
  images: Record<string, ImageData>;
  embed: (key: string, data: ImageData) => Promise<PDFImage>;
  textFont: () => Promise<PDFFont>;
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
    case "rect":
      page.drawRectangle({
        x: X(mark.x),
        y: Y(mark.y + mark.h),
        width: mark.w,
        height: mark.h,
        borderColor: hexColor(mark.color),
        borderWidth: mark.width,
      });
      return;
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
        page.drawText(line, {
          x: X(mark.x),
          y: Y(mark.y + mark.size * TEXT_ASCENT + i * mark.size * TEXT_LINE),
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
