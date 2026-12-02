import { PDFArray, PDFDocument, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream, degrees, type PDFPage } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { ExportError, exportPdf, hexColor } from "./exportPdf";
import { A4, type Doc, type Source, type TextEditMark } from "./model";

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

/** One page with "Hello world" in Helvetica 20, baseline 100 below the top. */
async function lettered() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([400, 400]).drawText("Hello world", { x: 50, y: 300, size: 20, font });
  const bytes = await pdf.save();
  const sources: Record<string, Source> = { s: { id: "s", kind: "pdf", name: "a.pdf", path: null, boxes: [box(400, 400)] } };
  return { sources, sourceBytes: () => bytes };
}

const edit = (patch: Partial<TextEditMark>): TextEditMark => ({
  id: "e",
  type: "textEdit",
  x: 99,
  y: 82,
  w: 50,
  h: 26,
  textX: 101.12,
  base: 100,
  text: "",
  original: "world",
  size: 20,
  color: "#336699",
  background: "#f0f0d0",
  font: "sans",
  ...patch,
});

/** A page's content streams, decoded and joined. */
function pageContent(page: PDFPage): string {
  const contents = page.node.Contents();
  const streams = contents instanceof PDFArray ? Array.from({ length: contents.size() }, (_, i) => contents.lookup(i)) : [contents];
  return streams
    .map((s) => (s instanceof PDFRawStream ? new TextDecoder("latin1").decode(decodePDFRawStream(s).decode()) : ""))
    .join("\n");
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
          { id: "2", type: "shape", shape: "rect", x: 5, y: 5, w: 40, h: 20, width: 2, color: "#0000ff", fill: null },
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

  it("replaces the page's own text: takes it out, covers its place and writes the new text", async () => {
    const { sources, sourceBytes } = await lettered();
    const doc: Doc = {
      pages: [{ key: "a", source: "s", index: 0, rotation: 0 }],
      // "world" of "Hello world" (Helvetica 20 at x 50, baseline 100 from the top), now "there".
      marks: { a: [edit({ text: "there" })] },
    };
    const report = { covered: 0 };
    const out = await exportPdf({ doc, sources, sourceBytes, images: {}, font: null, report });
    expect(report.covered).toBe(0);
    const page = (await PDFDocument.load(out)).getPage(0);
    const content = pageContent(page);
    // The original word is gone; the rest of its line stays where it was.
    expect(content.toLowerCase()).not.toContain("776f726c64");
    expect(content).toMatch(/\[<48656c6c6f20> -2389\] TJ/i);
    // The cover, in the page's colour, over the word's box (PDF space: y from the bottom)...
    const cover = content.search(/0\.94\d* 0\.94\d* 0\.81\d* rg\s[^]*?1 0 0 1 99 292 cm\s[^]*?50 26 l\s[^]*?\nf\n/);
    expect(cover).toBeGreaterThan(content.indexOf("TJ"));
    // ...then the new word in the run's colour, on the run's baseline.
    const word = content.search(/0\.2 0\.4 0\.6 rg\s[^]*?1 0 0 1 101\.12 300 Tm\s+<7468657265> Tj/);
    expect(word).toBeGreaterThan(cover);
  });

  it("only covers when the page's text can't be taken out, and says so", async () => {
    // Text in a font the page doesn't describe: its glyphs can't be placed.
    const pdf = await PDFDocument.create();
    const blank = pdf.addPage([400, 400]);
    blank.node.set(PDFName.of("Contents"), pdf.context.register(pdf.context.flateStream("BT /Fx 20 Tf 50 300 Td (Hello world) Tj ET")));
    const bytes = await pdf.save();
    const sources: Record<string, Source> = { s: { id: "s", kind: "pdf", name: "a.pdf", path: null, boxes: [box(400, 400)] } };
    const doc: Doc = { pages: [{ key: "a", source: "s", index: 0, rotation: 0 }], marks: { a: [edit({})] } };
    const report = { covered: 0 };
    const out = await exportPdf({ doc, sources, sourceBytes: () => bytes, images: {}, font: null, report });
    expect(report.covered).toBe(1);
    const content = pageContent((await PDFDocument.load(out)).getPage(0));
    expect(content).toContain("(Hello world) Tj");
    expect(content).toMatch(/1 0 0 1 99 292 cm\s[^]*?50 26 l\s[^]*?\nf\n/);
  });

  it("draws shapes as real vectors: stroked, filled when asked, arrows with a filled head", async () => {
    const { sources, sourceBytes } = await lettered();
    const doc: Doc = {
      pages: [{ key: "a", source: "s", index: 0, rotation: 0 }],
      marks: {
        a: [
          { id: "1", type: "shape", shape: "ellipse", x: 10, y: 20, w: 100, h: 50, width: 2, color: "#ff0000", fill: "#00ff00" },
          { id: "2", type: "shape", shape: "rect", x: 200, y: 20, w: 40, h: 40, width: 4, color: "#0000ff", fill: null },
          { id: "3", type: "shape", shape: "arrow", x: 50, y: 300, w: 100, h: 0, width: 2, color: "#000000", fill: null },
        ],
      },
    };
    const out = await exportPdf({ doc, sources, sourceBytes, images: {}, font: null });
    const content = pageContent((await PDFDocument.load(out)).getPage(0));
    // Drawn from the crop box's top-left corner with y flipped, so the path keeps page space.
    expect(content).toContain("1 0 0 -1 0 0 cm");
    expect(content).toContain("0 400 cm");
    // The ellipse: four curves, filled green and stroked red.
    const ellipse = content.slice(content.indexOf("60 21 m"));
    expect(ellipse.match(/ c\s/g)?.length).toBeGreaterThanOrEqual(4);
    expect(content).toMatch(/0 1 0 rg[\s\S]*1 0 0 RG[\s\S]*\sB\s/);
    // The box: inside its edge by half its width, only stroked, mitred.
    expect(content).toContain("202 22 m");
    expect(content).toContain("0 j");
    // The arrow: a round line and a filled head ending at the tip.
    expect(content).toContain("1 j");
    expect(content).toContain("150 300 m");
    expect(content).toMatch(/\sf\s/);
  });

  it("reads colors", () => {
    expect(hexColor("#ff8000")).toMatchObject({ red: 1, green: 128 / 255, blue: 0 });
    expect(hexColor("nonsense")).toMatchObject({ red: 0, green: 0, blue: 0 });
  });
});
