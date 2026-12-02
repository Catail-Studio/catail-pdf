import { PDFDocument, degrees } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { ExportError, exportPdf, hexColor } from "./exportPdf";
import { A4, type Doc, type Source } from "./model";

// A 1x1 red PNG.
const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

async function threePages(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.addPage([300, 400]);
  pdf.addPage([500, 200]);
  pdf.addPage([100, 100]).setRotation(degrees(90));
  return pdf.save();
}

const box = (width: number, height: number, rotate: 0 | 90 = 0) => ({ x0: 0, y0: 0, width, height, rotate });

async function setup() {
  const bytes = await threePages();
  const sources: Record<string, Source> = {
    s: { id: "s", kind: "pdf", name: "a.pdf", path: null, boxes: [box(300, 400), box(500, 200), box(100, 100, 90)] },
    blank: { id: "blank", kind: "blank", name: "", path: null, boxes: [A4] },
    pic: { id: "pic", kind: "image", name: "p.png", path: null, mime: "image/png", boxes: [box(10, 10)] },
  };
  const sourceBytes = (id: string) => (id === "s" ? bytes : PNG);
  return { sources, sourceBytes };
}

describe("exportPdf", () => {
  it("writes pages in the new order, turned, with blank and picture pages", async () => {
    const { sources, sourceBytes } = await setup();
    const doc: Doc = {
      pages: [
        { key: "b", source: "s", index: 1, rotation: 90 },
        { key: "a", source: "s", index: 0, rotation: 0 },
        { key: "a2", source: "s", index: 0, rotation: 180 },
        { key: "c", source: "s", index: 2, rotation: 90 },
        { key: "n", source: "blank", index: 0, rotation: 0 },
        { key: "i", source: "pic", index: 0, rotation: 0 },
      ],
      marks: {
        a: [
          { id: "1", type: "ink", points: [[10, 10], [50, 60]], width: 3, color: "#ff0000" },
          { id: "2", type: "rect", x: 5, y: 5, w: 40, h: 20, width: 2, color: "#0000ff" },
          { id: "3", type: "highlight", x: 5, y: 50, w: 80, h: 12, color: "#ffe14d" },
          { id: "4", type: "whiteout", x: 100, y: 100, w: 50, h: 20 },
          { id: "5", type: "text", x: 20, y: 200, text: "Hello\nworld", size: 14, color: "#222222" },
          { id: "6", type: "image", x: 10, y: 300, w: 40, h: 20, image: "sig" },
        ],
      },
    };
    const out = await exportPdf({
      doc,
      sources,
      sourceBytes,
      images: { sig: { bytes: PNG, mime: "image/png" } },
      font: null,
    });
    const back = await PDFDocument.load(out, { updateMetadata: false });
    const pages = back.getPages();
    expect(pages).toHaveLength(6);
    expect(pages.map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())])).toEqual([
      [500, 200],
      [300, 400],
      [300, 400],
      [100, 100],
      [595, 842],
      [10, 10],
    ]);
    // Own turn + added turn: the third source page was already on its side.
    expect(pages.map((p) => p.getRotation().angle)).toEqual([90, 0, 180, 180, 0, 0]);
    expect(back.getProducer()).toBe("Catail PDF");
  });

  it("saves only the chosen pages", async () => {
    const { sources, sourceBytes } = await setup();
    const doc: Doc = {
      pages: [
        { key: "a", source: "s", index: 0, rotation: 0 },
        { key: "b", source: "s", index: 1, rotation: 0 },
      ],
      marks: {},
    };
    const out = await exportPdf({ doc, sources, sourceBytes, images: {}, font: null, only: ["b"] });
    const back = await PDFDocument.load(out);
    expect(back.getPageCount()).toBe(1);
    expect(Math.round(back.getPage(0).getWidth())).toBe(500);
  });

  it("refuses an empty document and a broken source", async () => {
    const { sources } = await setup();
    await expect(exportPdf({ doc: { pages: [], marks: {} }, sources, sourceBytes: () => PNG, images: {}, font: null })).rejects.toBeInstanceOf(
      ExportError,
    );
    const doc: Doc = { pages: [{ key: "a", source: "s", index: 0, rotation: 0 }], marks: {} };
    await expect(
      exportPdf({ doc, sources, sourceBytes: () => new TextEncoder().encode("not a pdf"), images: {}, font: null }),
    ).rejects.toMatchObject({ code: "BROKEN" });
  });

  it("reads colors", () => {
    expect(hexColor("#ff8000")).toMatchObject({ red: 1, green: 128 / 255, blue: 0 });
    expect(hexColor("nonsense")).toMatchObject({ red: 0, green: 0, blue: 0 });
  });
});
