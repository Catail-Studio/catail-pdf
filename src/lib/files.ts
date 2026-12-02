// Opening files: PDFs through pdf.js (to draw them), pictures as pages of their own. The bytes,
// pdf.js documents and picture URLs live here, outside React, and are given back on close.
import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { ImageData } from "./exportPdf";
import { A4, imagePageBox, newId, turn, type Page, type PageBox, type Source } from "./model";
import { runFromItem, type ItemLike, type Run } from "./textRuns";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

type Loaded = {
  bytes: Uint8Array;
  pdf?: PDFDocumentProxy;
  /** An object URL for picture sources. */
  url?: string;
  bitmap?: ImageBitmap;
  /** The text runs of each page, read once. */
  runs?: Map<number, Promise<Run[]>>;
};

const loaded = new Map<string, Loaded>();
/** Pictures placed on pages (signatures, stamps). */
const pictures = new Map<string, ImageData & { url: string; width: number; height: number }>();

export class OpenError extends Error {
  constructor(public code: "PASSWORD" | "BROKEN" | "UNSUPPORTED") {
    super(code);
  }
}

const mimeOf = (name: string): "image/png" | "image/jpeg" | null => {
  const ext = name.toLowerCase().split(".").pop();
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  return null;
};

/** Reads one file into a source and its pages. */
export async function openBytes(name: string, path: string | null, bytes: Uint8Array): Promise<{ source: Source; pages: Page[] }> {
  const id = newId("s");
  const mime = mimeOf(name);
  if (mime) {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
    } catch {
      URL.revokeObjectURL(url);
      throw new OpenError("BROKEN");
    }
    loaded.set(id, { bytes, url, bitmap });
    const source: Source = { id, kind: "image", name, path, mime, boxes: [imagePageBox(bitmap.width, bitmap.height)] };
    return { source, pages: [{ key: newId("p"), source: id, index: 0, rotation: 0 }] };
  }
  if (!name.toLowerCase().endsWith(".pdf")) throw new OpenError("UNSUPPORTED");

  let pdf: PDFDocumentProxy;
  try {
    // pdf.js takes the buffer over; keep our own copy for saving.
    pdf = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  } catch (e) {
    const passwordAsked = (e as { name?: string })?.name === "PasswordException";
    throw new OpenError(passwordAsked ? "PASSWORD" : "BROKEN");
  }
  const boxes: PageBox[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const [x0, y0, x1, y1] = page.view;
    boxes.push({ x0, y0, width: x1 - x0, height: y1 - y0, rotate: turn(page.rotate) });
  }
  loaded.set(id, { bytes, pdf });
  const source: Source = { id, kind: "pdf", name, path, boxes };
  return { source, pages: boxes.map((_, index) => ({ key: newId("p"), source: id, index, rotation: 0 })) };
}

/** Takes over a source that came from another window, with its id and boxes as they were. */
export async function adoptSource(source: Source, bytes: Uint8Array): Promise<void> {
  if (loaded.has(source.id)) return;
  if (source.kind === "blank") {
    loaded.set(source.id, { bytes: new Uint8Array() });
  } else if (source.kind === "image") {
    const blob = new Blob([bytes as BlobPart], { type: source.mime });
    loaded.set(source.id, { bytes, url: URL.createObjectURL(blob), bitmap: await createImageBitmap(blob) });
  } else {
    loaded.set(source.id, { bytes, pdf: await pdfjs.getDocument({ data: bytes.slice() }).promise });
  }
}

export function blankSource(name: string): { source: Source; page: Page } {
  const id = newId("s");
  loaded.set(id, { bytes: new Uint8Array() });
  return { source: { id, kind: "blank", name, path: null, boxes: [A4] }, page: { key: newId("p"), source: id, index: 0, rotation: 0 } };
}

export const sourceBytes = (id: string): Uint8Array => loaded.get(id)?.bytes ?? new Uint8Array();

export function forget(ids: Iterable<string>) {
  for (const id of ids) {
    const l = loaded.get(id);
    if (!l) continue;
    void l.pdf?.loadingTask.destroy();
    if (l.url) URL.revokeObjectURL(l.url);
    l.bitmap?.close();
    loaded.delete(id);
  }
}

/** Draws a page (turned by `rotation`, the total) into a canvas at `scale` points→pixels.
 * Returns a cancel function. */
export function drawPage(
  canvas: HTMLCanvasElement,
  source: Source,
  index: number,
  rotation: number,
  scale: number,
): () => void {
  const l = loaded.get(source.id);
  const box = source.boxes[index];
  if (!l || !box) return () => undefined;
  const shownW = rotation % 180 === 0 ? box.width : box.height;
  const shownH = rotation % 180 === 0 ? box.height : box.width;

  if (source.kind === "pdf" && l.pdf) {
    let task: ReturnType<PDFPageProxy["render"]> | null = null;
    let stopped = false;
    void l.pdf.getPage(index + 1).then((page) => {
      if (stopped) return;
      const viewport = page.getViewport({ scale, rotation });
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      task = page.render({ canvas, viewport });
      task.promise.catch(() => undefined);
    });
    return () => {
      stopped = true;
      task?.cancel();
    };
  }

  canvas.width = Math.max(1, Math.floor(shownW * scale));
  canvas.height = Math.max(1, Math.floor(shownH * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => undefined;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (source.kind === "image" && l.bitmap) {
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    const w = box.width * scale;
    const h = box.height * scale;
    ctx.drawImage(l.bitmap, -w / 2, -h / 2, w, h);
    ctx.restore();
  }
  return () => undefined;
}

/** The page's own text as runs in page space; none for pictures and blank pages. */
export function textRuns(source: Source, index: number): Promise<Run[]> {
  const l = loaded.get(source.id);
  const box = source.boxes[index];
  if (source.kind !== "pdf" || !l?.pdf || !box) return Promise.resolve([]);
  l.runs ??= new Map();
  let runs = l.runs.get(index);
  if (!runs) {
    const pdf = l.pdf;
    runs = pdf
      .getPage(index + 1)
      .then((page) => page.getTextContent())
      .then((content) => {
        const out: Run[] = [];
        content.items.forEach((item, i) => {
          if (!("str" in item)) return;
          const run = runFromItem(i, item as ItemLike, content.styles[item.fontName], box);
          if (run && (run.str || !run.eol)) out.push(run);
          // pdf.js ends a line with an empty item of its own; the run before it ends the line.
          else if (item.hasEOL && out.length > 0) out[out.length - 1] = { ...out[out.length - 1], eol: true };
        });
        return out;
      })
      .catch(() => []);
    l.runs.set(index, runs);
  }
  return runs;
}

/** Keeps a picture for placing on pages; returns its id. A picture from another window keeps
 * the id it had there. */
export async function addPicture(bytes: Uint8Array, mime: "image/png" | "image/jpeg", id = newId("i")) {
  if (pictures.has(id)) return id;
  const blob = new Blob([bytes as BlobPart], { type: mime });
  const bitmap = await createImageBitmap(blob);
  pictures.set(id, { bytes, mime, url: URL.createObjectURL(blob), width: bitmap.width, height: bitmap.height });
  bitmap.close();
  return id;
}

export const picture = (id: string) => pictures.get(id);

/** Every placed picture, for saving. */
export function picturesForExport(): Record<string, ImageData> {
  const out: Record<string, ImageData> = {};
  for (const [id, p] of pictures) out[id] = { bytes: p.bytes, mime: p.mime };
  return out;
}

export { mimeOf };
