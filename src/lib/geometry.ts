// Between the page's own space (points, top-left origin, not turned) and the page as shown
// (turned by its total rotation, scaled to the screen).
import type { Rotation } from "./model";

export type Size = { width: number; height: number };

/** Page space → shown space (before scaling), for a page of the given unturned size. */
export function toShown(x: number, y: number, size: Size, rotation: Rotation): [number, number] {
  const { width: w, height: h } = size;
  switch (rotation) {
    case 90:
      return [h - y, x];
    case 180:
      return [w - x, h - y];
    case 270:
      return [y, w - x];
    default:
      return [x, y];
  }
}

/** Shown space (before scaling) → page space. */
export function toPage(x: number, y: number, size: Size, rotation: Rotation): [number, number] {
  const { width: w, height: h } = size;
  switch (rotation) {
    case 90:
      return [y, h - x];
    case 180:
      return [w - x, h - y];
    case 270:
      return [w - y, x];
    default:
      return [x, y];
  }
}

/** The SVG transform that draws page space into shown space. */
export function svgTransform(size: Size, rotation: Rotation): string {
  const { width: w, height: h } = size;
  switch (rotation) {
    case 90:
      return `matrix(0 1 -1 0 ${h} 0)`;
    case 180:
      return `matrix(-1 0 0 -1 ${w} ${h})`;
    case 270:
      return `matrix(0 -1 1 0 0 ${w})`;
    default:
      return "";
  }
}

/** The CSS transform (origin top-left) that turns a layer laid out in page space at `scale`
 * CSS pixels per point into shown space, like `svgTransform` does for the marks. */
export function cssTransform(size: Size, rotation: Rotation, scale: number): string {
  const { width: w, height: h } = size;
  switch (rotation) {
    case 90:
      return `matrix(0, 1, -1, 0, ${h * scale}, 0)`;
    case 180:
      return `matrix(-1, 0, 0, -1, ${w * scale}, ${h * scale})`;
    case 270:
      return `matrix(0, -1, 1, 0, 0, ${w * scale})`;
    default:
      return "none";
  }
}

/** A page-space rectangle as shown (before scaling): still a rectangle, since pages only turn by
 * quarter turns. */
export function shownRect(r: { x: number; y: number; w: number; h: number }, size: Size, rotation: Rotation) {
  const [ax, ay] = toShown(r.x, r.y, size, rotation);
  const [bx, by] = toShown(r.x + r.w, r.y + r.h, size, rotation);
  return rectFrom([ax, ay], [bx, by]);
}

/** A rectangle from two corners, in any order. */
export function rectFrom(a: [number, number], b: [number, number]) {
  return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
}

/** Keeps a point on the page. */
export const clampPoint = (x: number, y: number, size: Size): [number, number] => [
  Math.max(0, Math.min(size.width, x)),
  Math.max(0, Math.min(size.height, y)),
];

/** Text metrics shared by the screen and the saved PDF, so text lands in the same place. */
export const TEXT_ASCENT = 0.93;
export const TEXT_LINE = 1.25;

/** Fewer points for a hand-drawn line: drops points closer than `min` to the last kept one. */
export function thin(points: [number, number][], min: number): [number, number][] {
  if (points.length <= 2) return points;
  const out: [number, number][] = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const [lx, ly] = out[out.length - 1];
    if (Math.hypot(x - lx, y - ly) >= min) out.push(points[i]);
  }
  out.push(points[points.length - 1]);
  return out;
}

/** An SVG path through the points, in page space. */
export function inkPath(points: [number, number][]): string {
  if (points.length === 0) return "";
  const [first, ...rest] = points;
  const f = (n: number) => Math.round(n * 100) / 100;
  if (rest.length === 0) return `M ${f(first[0])} ${f(first[1])} L ${f(first[0] + 0.01)} ${f(first[1])}`;
  return `M ${f(first[0])} ${f(first[1])} ` + rest.map(([x, y]) => `L ${f(x)} ${f(y)}`).join(" ");
}
