import { PDFArray, PDFDocument, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { parseContent, removeGlyphs, removeTextIn, type UserRect } from "./pageText";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array | null) => (b ? new TextDecoder("latin1").decode(b) : "");

/** Every glyph half the font size wide. */
const half = () => ({ bytes: 1 as const, width: () => 500 });
const noForms = () => null;

describe("reading content streams", () => {
  it("splits operators and operands, with their byte ranges", () => {
    const src = "q 1 0 0 1 5 6 cm % a comment\nBT /F1 12 Tf (a\\(b\\) \\101\\\nc) Tj [(x) -250 <4142>] TJ ET Q";
    const ops = parseContent(enc(src));
    expect(ops.map((o) => o.op)).toEqual(["q", "cm", "BT", "Tf", "Tj", "TJ", "ET", "Q"]);
    const tj = ops[4];
    expect(tj.args[0]).toEqual({ k: "str", v: enc("a(b) Ac") });
    expect(src.slice(tj.start, tj.end)).toBe("(a\\(b\\) \\101\\\nc) Tj");
    const arr = ops[5].args[0];
    expect(arr).toEqual({ k: "arr", v: [{ k: "str", v: enc("x") }, { k: "num", v: -250 }, { k: "str", v: enc("AB") }] });
  });

  it("reads names, dictionaries and inline images", () => {
    const src = "/Span <</ActualText (x) /MCID 3>> BDC EMC /F#231 Do BI /W 2 /H 1 /BPC 8 /CS /G ID \u0001EIx\u0002 EI Q";
    const ops = parseContent(enc(src));
    expect(ops.map((o) => o.op)).toEqual(["BDC", "EMC", "Do", "BI", "Q"]);
    expect(ops[2].args[0]).toEqual({ k: "name", v: "F#1" });
  });

  it("refuses what it can't read", () => {
    expect(() => parseContent(enc("BT (open Tj ET"))).toThrow();
    expect(() => parseContent(enc("BT <4G> Tj ET"))).toThrow();
    expect(() => parseContent(enc("1 2"))).toThrow();
  });
});

// 10 pt glyphs 5 pt wide from x 100 on the baseline y 700: "Hello world" puts "world" at 130–155.
const LINE = "BT /F1 10 Tf 1 0 0 1 100 700 Tm (Hello world) Tj ET";
const around = (x0: number, x1: number, y0 = 695, y1 = 712): UserRect => ({ x0, y0, x1, y1 });

describe("taking glyphs out", () => {
  it("keeps the rest of the line in place, with the room the glyphs took", () => {
    const out = removeGlyphs(enc(LINE), [around(129, 156)], half, noForms);
    expect(out).toMatchObject({ removed: 5, left: 0 });
    expect(dec(out.content)).toBe("BT /F1 10 Tf 1 0 0 1 100 700 Tm [<48656c6c6f20> -2500] TJ ET");
  });

  it("takes glyphs out of the middle of a TJ and keeps its spacing", () => {
    const src = "BT /F1 10 Tf 100 700 Td [(ab) -100 (cd)] TJ ET";
    // a 100–105, b 105–110, then 1 pt of room, c 111–116, d 116–121. The room of b and c and
    // the spacing between them become one number.
    const out = removeGlyphs(enc(src), [around(106, 115)], half, noForms);
    expect(out.removed).toBe(2);
    expect(dec(out.content)).toBe("BT /F1 10 Tf 100 700 Td [<61> -1100 <64>] TJ ET");
  });

  it("counts character and word spacing and horizontal scaling", () => {
    const src = "BT /F1 10 Tf 2 Tc 3 Tw 50 Tz 100 700 Td (a b) Tj ET";
    // Advances: (5 + 2) × 0.5 = 3.5 per glyph, the space (5 + 2 + 3) × 0.5 = 5. "b" sits at 108.5.
    const out = removeGlyphs(enc(src), [around(108, 112)], half, noForms);
    expect(out.removed).toBe(1);
    // 3.5 of room is 700 thousandths of 10 pt × 50 %.
    expect(dec(out.content)).toContain("[<6120> -700] TJ");
  });

  it("follows the graphics state and the line operators", () => {
    const src = "q 2 0 0 2 0 0 cm BT /F1 10 Tf 14 TL 50 360 Td (aa) Tj (bb) ' 1 2 (cc) \" ET Q (zz) Tj";
    // In user space everything is doubled: lines at y 720, 692, 664; glyphs 10 wide from x 100.
    const out = removeGlyphs(enc(src), [around(95, 125, 685, 705), around(95, 125, 655, 680)], half, noForms);
    expect(out.removed).toBe(4);
    const text = dec(out.content);
    expect(text).toContain("(aa) Tj");
    expect(text).toContain("T* [-1000] TJ");
    expect(text).toContain("1 Tw 2 Tc T* [-1400] TJ");
  });

  it("leaves glyphs it cannot measure or that clip, and says so", () => {
    const unknown = removeGlyphs(enc(LINE), [around(129, 156)], () => null, noForms);
    expect(unknown).toMatchObject({ content: null, removed: 0, left: 1 });
    const clipping = removeGlyphs(enc(LINE.replace("Tm", "Tm 7 Tr")), [around(129, 156)], half, noForms);
    expect(clipping).toMatchObject({ content: null, removed: 0, left: 5 });
    const holes = removeGlyphs(enc(LINE), [around(129, 156)], () => ({ bytes: 1, width: (c) => (c === 0x6f ? null : 500) }), noForms);
    expect(holes.content).toBeNull();
    expect(holes.left).toBeGreaterThan(0);
  });

  it("says when a form may draw text in a box", () => {
    const form = (name: string) => (name === "X1" ? { bbox: [0, 0, 100, 20] as [number, number, number, number], matrix: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number] } : null);
    const src = "q 1 0 0 1 120 690 cm /X1 Do Q /Im0 Do";
    expect(removeGlyphs(enc(src), [around(129, 156)], half, form)).toMatchObject({ content: null, left: 1 });
    expect(removeGlyphs(enc(src), [around(400, 450)], half, form)).toMatchObject({ content: null, left: 0 });
  });

  it("reads two-byte codes of composite fonts", () => {
    const src = "BT /F2 10 Tf 100 700 Td <00410042> Tj ET";
    const cid = () => ({ bytes: 2 as const, width: () => 1000 });
    const out = removeGlyphs(enc(src), [around(111, 119)], cid, noForms);
    expect(dec(out.content)).toBe("BT /F2 10 Tf 100 700 Td [<0041> -1000] TJ ET");
  });
});

describe("pages from pdf-lib", () => {
  it("takes a word out of a page drawn in a standard font", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage([400, 800]).drawText("Hello world", { x: 50, y: 700, size: 20, font });
    // Saved and read back, the content is a compressed stream like any file's.
    const back = await PDFDocument.load(await pdf.save());
    const page = back.getPage(0);
    // Helvetica: "Hello " is 2.556 em, so "world" runs from 101.1 to 148.9.
    const result = removeTextIn(page, [{ x0: 100, y0: 695, x1: 150, y1: 720 }]);
    expect(result).toEqual({ removed: 5, left: 0 });

    const contents = page.node.Contents();
    const stream = contents instanceof PDFArray ? contents.lookup(0) : contents;
    expect(stream).toBeInstanceOf(PDFRawStream);
    const text = dec(decodePDFRawStream(stream as PDFRawStream).decode());
    expect(text).toMatch(/\[<48656c6c6f20> -2389\] TJ/i);
    expect(text.toLowerCase()).not.toContain("776f726c64");
    expect(page.node.get(PDFName.of("Contents"))).toBeDefined();
  });

  it("changes nothing when no glyph lies in a box", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage([400, 800]).drawText("Hello", { x: 50, y: 700, size: 20, font });
    const back = await PDFDocument.load(await pdf.save());
    const page = back.getPage(0);
    const before = page.node.get(PDFName.of("Contents"));
    expect(removeTextIn(page, [{ x0: 0, y0: 0, x1: 40, y1: 40 }])).toEqual({ removed: 0, left: 0 });
    expect(page.node.get(PDFName.of("Contents"))).toBe(before);
  });
});
