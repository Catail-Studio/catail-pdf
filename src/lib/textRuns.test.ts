import { describe, expect, it } from "vitest";
import type { PageBox, TextEditMark } from "./model";
import { editable, fontKind, hiddenBy, pickColors, runFromItem, runPart, toHex, type Run } from "./textRuns";

const box: PageBox = { x0: 10, y0: 20, width: 600, height: 800, rotate: 0 };

describe("text runs", () => {
  it("places a pdf.js item in page space", () => {
    // 12 pt text with its baseline at x 60, y 700 of the media box.
    const run = runFromItem(
      3,
      { str: "Merhaba", transform: [12, 0, 0, 12, 60, 700], width: 48, fontName: "f1", hasEOL: true },
      { ascent: 0.75, descent: -0.25, fontFamily: "serif" },
      box,
    )!;
    expect(run).toMatchObject({ index: 3, str: "Merhaba", x: 50, base: 120, w: 48, size: 12, angle: 0, font: "serif", eol: true });
    expect(run.y).toBeCloseTo(111);
    expect(run.h).toBeCloseTo(12);
  });

  it("uses pdf.js's defaults when a font says nothing, and skips vertical writing", () => {
    const run = runFromItem(0, { str: "a", transform: [10, 0, 0, 10, 10, 20], width: 5, fontName: "f" }, { ascent: 0, descent: 0 }, box)!;
    expect(run.ascent).toBe(0.8);
    expect(run.h).toBeCloseTo(10);
    expect(runFromItem(0, { str: "a", transform: [10, 0, 0, 10, 0, 0], width: 5, fontName: "f" }, { vertical: true }, box)).toBeNull();
  });

  it("knows turned text, and only edits level text", () => {
    // Running up the page: counter-clockwise in PDF, so -90° on screen.
    const up = runFromItem(0, { str: "up", transform: [0, 10, -10, 0, 100, 100], width: 10, fontName: "f" }, {}, box)!;
    expect(up.angle).toBe(-90);
    expect(editable(up)).toBe(false);
    const level = { ...up, angle: 0 };
    expect(editable(level)).toBe(true);
    expect(editable({ ...level, str: "   " })).toBe(false);
  });

  it("tells font kinds apart", () => {
    expect(fontKind("serif")).toBe("serif");
    expect(fontKind("Times New Roman")).toBe("serif");
    expect(fontKind("sans-serif")).toBe("sans");
    expect(fontKind("monospace")).toBe("mono");
    expect(fontKind(undefined)).toBe("sans");
  });
});

const run: Run = {
  index: 0,
  str: "abcdef",
  x: 100,
  base: 50,
  w: 60,
  size: 10,
  y: 42,
  h: 10,
  angle: 0,
  ascent: 0.8,
  font: "sans",
  family: "sans-serif",
  eol: false,
};
// Every letter 10 units wide.
const measure = (s: string) => s.length * 10;

describe("editing runs", () => {
  it("clears the whole run with a little room around it", () => {
    const r = runPart(run, 0, 6, measure);
    expect(r.textX).toBe(100);
    expect(r.x).toBeLessThan(100);
    expect(r.x + r.w).toBeGreaterThan(160);
    expect(r.y).toBeLessThan(42);
    expect(r.y + r.h).toBeGreaterThan(52);
  });

  it("clears only the chosen letters of a run", () => {
    const r = runPart(run, 2, 4, measure);
    expect(r.textX).toBe(120);
    expect(r.x).toBeCloseTo(119.7);
    expect(r.w).toBeCloseTo(20.6);
  });

  it("hides runs an edit replaced, not ones it only touches", () => {
    const whole: TextEditMark = {
      id: "e",
      type: "textEdit",
      x: 99,
      y: 41,
      w: 62,
      h: 12,
      textX: 100,
      base: 50,
      text: "",
      original: "abcdef",
      size: 10,
      color: "#000000",
      background: "#ffffff",
      font: "sans",
    };
    expect(hiddenBy(run, [whole])).toBe(true);
    expect(hiddenBy(run, [{ ...whole, x: 119, w: 20 }])).toBe(false);
    expect(hiddenBy(run, [])).toBe(false);
  });
});

/** A w×h picture of one colour with a box of another inside. */
function picture(w: number, h: number, bg: number[], ink: number[], inner: { x: number; y: number; w: number; h: number }) {
  const data: number[] = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const inside = x >= inner.x && x < inner.x + inner.w && y >= inner.y && y < inner.y + inner.h;
      // Letters cover only part of their box.
      data.push(...(inside && (x + y) % 3 === 0 ? ink : bg), 255);
    }
  return data;
}

describe("colours", () => {
  it("reads the page's colour around a run and the letters' colour in it", () => {
    const inner = { x: 4, y: 4, w: 12, h: 6 };
    const data = picture(20, 14, [250, 240, 200], [30, 60, 120], inner);
    expect(pickColors(data, 20, 14, inner)).toEqual({ background: toHex(250, 240, 200), ink: toHex(30, 60, 120) });
  });

  it("falls back to black letters on a plain light page", () => {
    const inner = { x: 2, y: 2, w: 4, h: 4 };
    const data = picture(8, 8, [255, 255, 255], [255, 255, 255], inner);
    expect(pickColors(data, 8, 8, inner)).toEqual({ background: "#ffffff", ink: "#000000" });
  });

  it("writes hex colours", () => {
    expect(toHex(255, 128.4, 0)).toBe("#ff8000");
    expect(toHex(-3, 300, 15)).toBe("#00ff0f");
  });
});
