import { describe, expect, it } from "vitest";
import { reduce, startHistory, type Doc } from "./model";
import { SHAPE_KINDS, arrowHead, bigEnough, resizedShape, shapeBounds, shapeFrom, shapeHandle, shapeOutline, type ShapeKind, type ShapeMark } from "./shapes";

const shape = (kind: ShapeKind, patch: Partial<ShapeMark> = {}): ShapeMark => ({
  id: "s",
  type: "shape",
  shape: kind,
  x: 10,
  y: 20,
  w: 100,
  h: 50,
  width: 4,
  color: "#000000",
  fill: null,
  ...patch,
});

/** The numbers of a path, as [x, y] pairs. */
const points = (d: string) => {
  const n = (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
  return Array.from({ length: n.length / 2 }, (_, i) => [n[2 * i], n[2 * i + 1]]);
};

describe("shapeFrom", () => {
  it("makes a box from a drag in any direction", () => {
    expect(shapeFrom("rect", [50, 60], [10, 20], false)).toEqual({ x: 10, y: 20, w: 40, h: 40 });
    expect(shapeFrom("ellipse", [10, 20], [70, 30], false)).toEqual({ x: 10, y: 20, w: 60, h: 10 });
  });

  it("keeps equal sides for squares and circles, and for anything with Shift", () => {
    expect(shapeFrom("square", [10, 20], [70, 30], false)).toEqual({ x: 10, y: 20, w: 60, h: 60 });
    expect(shapeFrom("circle", [100, 100], [80, 50], false)).toEqual({ x: 50, y: 50, w: 50, h: 50 });
    expect(shapeFrom("star", [0, 0], [30, -10], true)).toEqual({ x: 0, y: -30, w: 30, h: 30 });
  });

  it("keeps a line's direction, and snaps it to 45° with Shift", () => {
    expect(shapeFrom("line", [50, 50], [10, 80], false)).toEqual({ x: 50, y: 50, w: -40, h: 30 });
    const flat = shapeFrom("arrow", [0, 0], [100, 8], true);
    expect(flat.h).toBe(0);
    expect(flat.w).toBeCloseTo(Math.hypot(100, 8));
    const diagonal = shapeFrom("line", [0, 0], [-50, 45], true);
    expect(diagonal.w).toBeCloseTo(-diagonal.h);
    const down = shapeFrom("line", [0, 0], [3, 90], true);
    expect(down.w).toBe(0);
  });

  it("drops stray clicks", () => {
    expect(bigEnough({ kind: "rect", w: 2, h: 40 })).toBe(false);
    expect(bigEnough({ kind: "line", w: 0, h: 40 })).toBe(true);
    expect(bigEnough({ kind: "arrow", w: 1, h: 1 })).toBe(false);
  });
});

describe("shapeOutline", () => {
  it("draws every kind", () => {
    for (const kind of SHAPE_KINDS) expect(shapeOutline(shape(kind)).body).toMatch(/^M /);
  });

  it("keeps closed shapes inside their box, stroke included", () => {
    for (const kind of SHAPE_KINDS.filter((k) => k !== "line" && k !== "arrow")) {
      const o = shapeOutline(shape(kind));
      expect(o.closed).toBe(true);
      for (const [x, y] of points(o.body)) {
        expect(x).toBeGreaterThanOrEqual(12 - 0.01);
        expect(x).toBeLessThanOrEqual(108 + 0.01);
        expect(y).toBeGreaterThanOrEqual(22 - 0.01);
        expect(y).toBeLessThanOrEqual(68 + 0.01);
      }
    }
  });

  it("draws a rectangle on its inset corners and an ellipse with four curves", () => {
    expect(shapeOutline(shape("rect")).body).toBe("M 12 22 L 108 22 L 108 68 L 12 68 Z");
    const ellipse = shapeOutline(shape("ellipse")).body;
    expect(ellipse.match(/C/g)).toHaveLength(4);
    expect(ellipse.startsWith("M 60 22 ")).toBe(true);
  });

  it("puts a triangle's top in the middle and a star's first point straight up", () => {
    expect(points(shapeOutline(shape("triangle")).body)[0]).toEqual([60, 22]);
    const star = points(shapeOutline(shape("star")).body);
    expect(star).toHaveLength(10);
    expect(star[0][0]).toBe(60);
  });

  it("ends an arrow's head at the tip, with the line stopping inside it", () => {
    const o = shapeOutline(shape("arrow", { x: 0, y: 0, w: 100, h: 0, width: 2 }));
    expect(o.closed).toBe(false);
    expect(points(o.head!)[0]).toEqual([100, 0]);
    const lineEnd = points(o.body)[1][0];
    const head = arrowHead(2, 100);
    expect(lineEnd).toBeGreaterThan(100 - head);
    expect(lineEnd).toBeLessThan(100);
  });

  it("gives a plain line no head", () => {
    const o = shapeOutline(shape("line", { w: -30, h: 40 }));
    expect(o.head).toBeUndefined();
    expect(o.body).toBe("M 10 20 L -20 60");
  });
});

describe("resizing and bounds", () => {
  it("moves a line's end and grows a box from its lower right corner", () => {
    expect(resizedShape(shape("line", { w: 10, h: 0 }), 5, 5, false)).toMatchObject({ x: 10, y: 20, w: 15, h: 5 });
    expect(resizedShape(shape("rect"), 20, -10, false)).toMatchObject({ w: 120, h: 40 });
    expect(shapeHandle(shape("line", { w: -5, h: 7 }))).toEqual([5, 27]);
  });

  it("keeps the proportions of squares and circles, and of any box with Shift", () => {
    expect(resizedShape(shape("square", { w: 40, h: 40 }), 20, 0, false)).toMatchObject({ w: 60, h: 60 });
    expect(resizedShape(shape("ellipse"), 0, 25, true)).toMatchObject({ w: 150, h: 75 });
  });

  it("never shrinks a box to nothing", () => {
    expect(resizedShape(shape("rect"), -500, -500, false)).toMatchObject({ w: 4, h: 4 });
  });

  it("selects a line by the box around its ends", () => {
    const b = shapeBounds(shape("line", { x: 50, y: 50, w: -40, h: 0, width: 2 }));
    expect(b.x).toBeLessThan(10);
    expect(b.x + b.w).toBeGreaterThan(50);
    expect(b.h).toBeGreaterThan(0);
  });
});

describe("shapes in the document", () => {
  it("are added, changed and undone like any mark", () => {
    const doc: Doc = { pages: [{ key: "p", source: "s", index: 0, rotation: 0 }], marks: {} };
    let h = reduce(startHistory(doc), { type: "addMark", page: "p", mark: shape("star") });
    h = reduce(h, { type: "updateMark", page: "p", mark: shape("star", { fill: "#ffe14d" }) });
    expect(h.present.marks.p[0]).toMatchObject({ shape: "star", fill: "#ffe14d" });
    h = reduce(h, { type: "undo" });
    expect(h.present.marks.p[0]).toMatchObject({ fill: null });
  });
});
