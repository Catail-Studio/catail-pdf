// Shapes drawn with the shapes tool: their outline as SVG paths in page space, shared by the
// screen (an SVG <path>) and the saved PDF (pdf-lib's drawSvgPath), so both draw the same thing.
import type { Mark } from "./model";

export type ShapeKind = "rect" | "square" | "roundRect" | "ellipse" | "circle" | "triangle" | "star" | "line" | "arrow";

/** In the order the picker shows them. */
export const SHAPE_KINDS: ShapeKind[] = ["rect", "square", "roundRect", "ellipse", "circle", "triangle", "star", "line", "arrow"];

export type ShapeMark = Extract<Mark, { type: "shape" }>;

/** Lines and arrows run from (x, y) to (x + w, y + h), so their w and h may be negative. */
export const isLine = (kind: ShapeKind) => kind === "line" || kind === "arrow";

/** Square and circle always keep equal sides; the others only while Shift is held. */
export const keepsRatio = (kind: ShapeKind) => kind === "square" || kind === "circle";

/** Bezier handle length for a quarter ellipse. */
const KAPPA = 0.5522847498;

const f = (n: number) => String(Math.round(n * 100) / 100);
const pt = (x: number, y: number) => `${f(x)} ${f(y)}`;

/** Where a drag from `a` to `b` puts the shape: a box (any corner first) for closed shapes, the
 * two ends for lines. With `even` (Shift, or a square or circle) boxes get equal sides and lines
 * snap to the nearest 45°. */
export function shapeFrom(kind: ShapeKind, a: [number, number], b: [number, number], even: boolean) {
  let dx = b[0] - a[0];
  let dy = b[1] - a[1];
  if (isLine(kind)) {
    if (even) {
      const length = Math.hypot(dx, dy);
      const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      dx = Math.cos(angle) * length;
      dy = Math.sin(angle) * length;
      // cos(90°) is not quite 0.
      if (Math.abs(dx) < 1e-9) dx = 0;
      if (Math.abs(dy) < 1e-9) dy = 0;
    }
    return { x: a[0], y: a[1], w: dx, h: dy };
  }
  if (even || keepsRatio(kind)) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx || 1) * side;
    dy = Math.sign(dy || 1) * side;
  }
  return { x: Math.min(a[0], a[0] + dx), y: Math.min(a[1], a[1] + dy), w: Math.abs(dx), h: Math.abs(dy) };
}

/** Big enough to keep: a stray click makes nothing. */
export const bigEnough = (s: { kind: ShapeKind; w: number; h: number }) =>
  isLine(s.kind) ? Math.hypot(s.w, s.h) >= 3 : s.w >= 3 && s.h >= 3;

/** The arrow's head: as long as it is wide, growing with the line's width, never more than half
 * the arrow. */
export function arrowHead(width: number, length: number) {
  return Math.min(Math.max(8, width * 3.5 + 6), length / 2);
}

export type ShapeOutline = {
  /** The outline, stroked; filled too when `closed` and the mark has a fill. */
  body: string;
  closed: boolean;
  /** An arrow's head, filled in the stroke colour. */
  head?: string;
  join: "miter" | "round";
  cap: "butt" | "round";
};

/** The shape's outline in page space. Closed shapes are drawn inside their box: the stroke's
 * outer edge is the box's edge, like the old boxes. */
export function shapeOutline(mark: ShapeMark): ShapeOutline {
  const { shape: kind, width } = mark;
  if (isLine(kind)) {
    const x1 = mark.x;
    const y1 = mark.y;
    let x2 = mark.x + mark.w;
    let y2 = mark.y + mark.h;
    const length = Math.hypot(mark.w, mark.h);
    if (kind === "line" || length === 0) return { body: `M ${pt(x1, y1)} L ${pt(x2, y2)}`, closed: false, join: "round", cap: "round" };
    const ux = mark.w / length;
    const uy = mark.h / length;
    const head = arrowHead(width, length);
    const half = head * 0.55;
    const tipX = x2;
    const tipY = y2;
    const baseX = tipX - ux * head;
    const baseY = tipY - uy * head;
    // The line stops inside the head, so its round end never shows past the tip.
    x2 = tipX - ux * head * 0.6;
    y2 = tipY - uy * head * 0.6;
    return {
      body: `M ${pt(x1, y1)} L ${pt(x2, y2)}`,
      closed: false,
      head: `M ${pt(tipX, tipY)} L ${pt(baseX - uy * half, baseY + ux * half)} L ${pt(baseX + uy * half, baseY - ux * half)} Z`,
      join: "round",
      cap: "round",
    };
  }

  const inset = Math.min(width / 2, mark.w / 2, mark.h / 2);
  const x = mark.x + inset;
  const y = mark.y + inset;
  const w = Math.max(0, mark.w - 2 * inset);
  const h = Math.max(0, mark.h - 2 * inset);
  switch (kind) {
    case "rect":
    case "square":
      return { body: `M ${pt(x, y)} L ${pt(x + w, y)} L ${pt(x + w, y + h)} L ${pt(x, y + h)} Z`, closed: true, join: "miter", cap: "butt" };
    case "roundRect": {
      const r = Math.min(w, h) * 0.18;
      const k = r * (1 - KAPPA);
      return {
        body:
          `M ${pt(x + r, y)} L ${pt(x + w - r, y)} C ${pt(x + w - k, y)} ${pt(x + w, y + k)} ${pt(x + w, y + r)} ` +
          `L ${pt(x + w, y + h - r)} C ${pt(x + w, y + h - k)} ${pt(x + w - k, y + h)} ${pt(x + w - r, y + h)} ` +
          `L ${pt(x + r, y + h)} C ${pt(x + k, y + h)} ${pt(x, y + h - k)} ${pt(x, y + h - r)} ` +
          `L ${pt(x, y + r)} C ${pt(x, y + k)} ${pt(x + k, y)} ${pt(x + r, y)} Z`,
        closed: true,
        join: "round",
        cap: "butt",
      };
    }
    case "ellipse":
    case "circle": {
      const rx = w / 2;
      const ry = h / 2;
      const cx = x + rx;
      const cy = y + ry;
      const ox = rx * KAPPA;
      const oy = ry * KAPPA;
      return {
        body:
          `M ${pt(cx, y)} C ${pt(cx + ox, y)} ${pt(x + w, cy - oy)} ${pt(x + w, cy)} ` +
          `C ${pt(x + w, cy + oy)} ${pt(cx + ox, y + h)} ${pt(cx, y + h)} ` +
          `C ${pt(cx - ox, y + h)} ${pt(x, cy + oy)} ${pt(x, cy)} ` +
          `C ${pt(x, cy - oy)} ${pt(cx - ox, y)} ${pt(cx, y)} Z`,
        closed: true,
        join: "round",
        cap: "butt",
      };
    }
    case "triangle":
      return { body: `M ${pt(x + w / 2, y)} L ${pt(x + w, y + h)} L ${pt(x, y + h)} Z`, closed: true, join: "round", cap: "butt" };
    case "star": {
      // Five points, the first straight up, scaled into the box.
      const cx = x + w / 2;
      const cy = y + h / 2;
      const inner = 0.382;
      const corners: string[] = [];
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? 1 : inner;
        const angle = -Math.PI / 2 + (i * Math.PI) / 5;
        corners.push(pt(cx + (Math.cos(angle) * r * w) / 2, cy + (Math.sin(angle) * r * h) / 2 + h * 0.05));
      }
      return { body: `M ${corners.join(" L ")} Z`, closed: true, join: "round", cap: "butt" };
    }
    default:
      return { body: "", closed: false, join: "round", cap: "round" };
  }
}

/** The box a shape takes, for selecting it: lines get their width around them. */
export function shapeBounds(mark: ShapeMark) {
  if (!isLine(mark.shape)) return { x: mark.x, y: mark.y, w: mark.w, h: mark.h };
  const pad = Math.max(mark.width, mark.shape === "arrow" ? arrowHead(mark.width, Math.hypot(mark.w, mark.h)) * 0.55 : 0) / 2 + 1;
  const x = Math.min(mark.x, mark.x + mark.w) - pad;
  const y = Math.min(mark.y, mark.y + mark.h) - pad;
  return { x, y, w: Math.abs(mark.w) + 2 * pad, h: Math.abs(mark.h) + 2 * pad };
}

/** The shape after its resize handle moved by (dx, dy): a line's end moves, a box's lower right
 * corner does. `even` keeps the shape's proportions (a line's angle snaps, as when drawing). */
export function resizedShape(mark: ShapeMark, dx: number, dy: number, even: boolean): ShapeMark {
  if (isLine(mark.shape)) {
    const end = shapeFrom(mark.shape, [mark.x, mark.y], [mark.x + mark.w + dx, mark.y + mark.h + dy], even);
    return { ...mark, w: end.w, h: end.h };
  }
  let w = Math.max(4, mark.w + dx);
  let h = Math.max(4, mark.h + dy);
  if (even || keepsRatio(mark.shape)) {
    const ratio = mark.h / Math.max(1e-6, mark.w);
    // The side that moved more leads.
    if (Math.abs(dx) >= Math.abs(dy)) h = Math.max(4, w * ratio);
    else w = Math.max(4, h / Math.max(1e-6, ratio));
  }
  return { ...mark, w, h };
}

/** Where a shape's resize handle sits: a line's end, a box's lower right corner. */
export function shapeHandle(mark: ShapeMark): [number, number] {
  return [mark.x + mark.w, mark.y + mark.h];
}
