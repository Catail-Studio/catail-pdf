import { describe, expect, it } from "vitest";
import { cssTransform, inkPath, shownRect, svgTransform, thin, toPage, toShown } from "./geometry";
import {
  editedName,
  imagePageBox,
  movePages,
  reduce,
  shownSize,
  startHistory,
  type Doc,
  type Mark,
  type Page,
  type Rotation,
  type TextEditMark,
} from "./model";

const page = (key: string): Page => ({ key, source: "s", index: 0, rotation: 0 });
const keys = (pages: Page[]) => pages.map((p) => p.key);
const doc = (...k: string[]): Doc => ({ pages: k.map(page), marks: {} });
const ink: Mark = { id: "m1", type: "ink", points: [[1, 2]], width: 2, color: "#000000" };
const edit = (id: string, text: string): TextEditMark => ({
  id,
  type: "textEdit",
  x: 10,
  y: 20,
  w: 80,
  h: 14,
  textX: 11,
  base: 31,
  text,
  original: "Hello",
  size: 12,
  color: "#111111",
  background: "#fafafa",
  font: "serif",
});

describe("pages", () => {
  it("moves a selection to a new place, keeping its order", () => {
    const pages = ["a", "b", "c", "d", "e"].map(page);
    expect(keys(movePages(pages, ["d", "b"], 0))).toEqual(["b", "d", "a", "c", "e"]);
    expect(keys(movePages(pages, ["a"], 4))).toEqual(["b", "c", "d", "e", "a"]);
    expect(keys(movePages(pages, ["a"], 99))).toEqual(["b", "c", "d", "e", "a"]);
    expect(keys(movePages(pages, ["x"], 1))).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("turns pages both ways and wraps around", () => {
    let h = startHistory(doc("a", "b"));
    h = reduce(h, { type: "rotate", keys: ["a"], by: -90 });
    expect(h.present.pages[0].rotation).toBe(270);
    h = reduce(h, { type: "rotate", keys: ["a", "b"], by: 90 });
    expect(h.present.pages.map((p) => p.rotation)).toEqual([0, 90]);
  });

  it("duplicates pages with their marks, and deletes marks with pages", () => {
    let h = startHistory({ pages: [page("a"), page("b")], marks: { a: [ink] } });
    h = reduce(h, { type: "duplicate", keys: ["a"] });
    const [first, copy] = h.present.pages;
    expect(h.present.pages).toHaveLength(3);
    expect(copy.key).not.toBe(first.key);
    expect(h.present.marks[copy.key]).toHaveLength(1);
    expect(h.present.marks[copy.key][0].id).not.toBe("m1");
    h = reduce(h, { type: "delete", keys: ["a"] });
    expect(h.present.marks.a).toBeUndefined();
    expect(h.present.pages).toHaveLength(2);
  });
});

describe("history", () => {
  it("undoes and redoes, and a new change drops the redo trail", () => {
    let h = startHistory(doc("a"));
    h = reduce(h, { type: "addMark", page: "a", mark: ink });
    h = reduce(h, { type: "removeMark", page: "a", id: "m1" });
    expect(h.present.marks.a).toEqual([]);
    h = reduce(h, { type: "undo" });
    expect(h.present.marks.a).toEqual([ink]);
    h = reduce(h, { type: "undo" });
    expect(h.present.marks.a).toBeUndefined();
    expect(reduce(h, { type: "undo" })).toBe(h);
    h = reduce(h, { type: "redo" });
    expect(h.present.marks.a).toEqual([ink]);
    h = reduce(h, { type: "rotate", keys: ["a"], by: 90 });
    expect(h.future).toEqual([]);
  });

  it("adds several marks in one step, taken back by one undo", () => {
    let h = startHistory(doc("a"));
    h = reduce(h, { type: "addMark", page: "a", mark: ink });
    h = reduce(h, { type: "addMarks", page: "a", marks: [edit("e1", ""), edit("e2", "")] });
    expect(h.present.marks.a.map((m) => m.id)).toEqual(["m1", "e1", "e2"]);
    expect(h.past).toHaveLength(2);
    h = reduce(h, { type: "undo" });
    expect(h.present.marks.a).toEqual([ink]);
    h = reduce(h, { type: "redo" });
    expect(h.present.marks.a).toHaveLength(3);
    // Nothing to add is no step at all.
    expect(reduce(h, { type: "addMarks", page: "a", marks: [] })).toBe(h);
  });

  it("edits the page's own text like any other mark", () => {
    let h = startHistory(doc("a"));
    h = reduce(h, { type: "addMark", page: "a", mark: edit("e1", "Hi") });
    h = reduce(h, { type: "updateMark", page: "a", mark: edit("e1", "Hey") });
    expect((h.present.marks.a[0] as TextEditMark).text).toBe("Hey");
    h = reduce(h, { type: "undo" });
    expect((h.present.marks.a[0] as TextEditMark).text).toBe("Hi");
    // Duplicated pages carry their edits along, with ids of their own.
    h = reduce(h, { type: "duplicate", keys: ["a"] });
    const copy = h.present.pages[1].key;
    expect(h.present.marks[copy][0]).toMatchObject({ type: "textEdit", text: "Hi" });
    expect(h.present.marks[copy][0].id).not.toBe("e1");
  });

  it("keeps at most 100 steps", () => {
    let h = startHistory(doc("a"));
    for (let i = 0; i < 130; i++) h = reduce(h, { type: "rotate", keys: ["a"], by: 90 });
    expect(h.past).toHaveLength(100);
  });
});

describe("geometry", () => {
  const size = { width: 200, height: 100 };
  it("turns points there and back for every rotation", () => {
    for (const r of [0, 90, 180, 270] as Rotation[]) {
      const [sx, sy] = toShown(30, 10, size, r);
      expect(toPage(sx, sy, size, r)).toEqual([30, 10]);
    }
    // Turned a quarter clockwise, the page's top-left corner is the shown top-right.
    expect(toShown(0, 0, size, 90)).toEqual([100, 0]);
    expect(toShown(0, 0, size, 270)).toEqual([0, 200]);
  });

  it("gives SVG the same turn", () => {
    expect(svgTransform(size, 0)).toBe("");
    expect(svgTransform(size, 90)).toBe("matrix(0 1 -1 0 100 0)");
  });

  it("gives CSS the same turn, in screen pixels", () => {
    expect(cssTransform(size, 0, 2)).toBe("none");
    expect(cssTransform(size, 90, 2)).toBe("matrix(0, 1, -1, 0, 200, 0)");
    expect(cssTransform(size, 180, 2)).toBe("matrix(-1, 0, 0, -1, 400, 200)");
    expect(cssTransform(size, 270, 2)).toBe("matrix(0, -1, 1, 0, 0, 400)");
  });

  it("turns rectangles into rectangles", () => {
    const r = { x: 10, y: 20, w: 30, h: 5 };
    expect(shownRect(r, size, 0)).toEqual(r);
    // A quarter turn clockwise: page x runs down, page y runs right to left.
    expect(shownRect(r, size, 90)).toEqual({ x: 75, y: 10, w: 5, h: 30 });
    expect(shownRect(r, size, 180)).toEqual({ x: 160, y: 75, w: 30, h: 5 });
    expect(shownRect(r, size, 270)).toEqual({ x: 20, y: 160, w: 5, h: 30 });
  });

  it("swaps width and height on the side", () => {
    const box = { x0: 0, y0: 0, width: 200, height: 100, rotate: 90 as Rotation };
    expect(shownSize(box, 0)).toEqual({ width: 100, height: 200 });
    expect(shownSize(box, 90)).toEqual({ width: 200, height: 100 });
  });

  it("thins hand-drawn lines but keeps both ends", () => {
    const line: [number, number][] = [
      [0, 0],
      [0.2, 0],
      [0.4, 0],
      [5, 0],
      [5.1, 0],
    ];
    expect(thin(line, 1)).toEqual([
      [0, 0],
      [5, 0],
      [5.1, 0],
    ]);
    expect(inkPath([[1, 2]])).toMatch(/^M 1 2 L/);
  });
});

describe("names and sizes", () => {
  it("names the edited copy", () => {
    expect(editedName("rapor.pdf", "düzenlendi")).toBe("rapor (düzenlendi).pdf");
    expect(editedName("scan.final.PDF", "edited")).toBe("scan.final (edited).pdf");
  });
  it("sizes picture pages", () => {
    expect(imagePageBox(800, 600)).toMatchObject({ width: 600, height: 450 });
    const big = imagePageBox(4000, 2000);
    expect(Math.round(big.width)).toBe(1191);
    expect(Math.round(big.height)).toBe(595);
  });
});
