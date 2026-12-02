// The marks of one page as SVG, in the page's own space. Used over the big pages (interactive)
// and over the thumbnails (just a picture).
import { TEXT_ASCENT, TEXT_LINE, inkPath } from "../lib/geometry";
import type { Mark } from "../lib/model";
import { picture } from "../lib/files";
import { isLine, shapeBounds, shapeOutline } from "../lib/shapes";
import { CSS_FAMILY } from "../lib/textRuns";

type Props = {
  marks: Mark[];
  selected?: string | null;
  /** A text being edited is hidden here; the editor shows it. */
  editing?: string | null;
};

export function markBounds(mark: Mark): { x: number; y: number; w: number; h: number } {
  switch (mark.type) {
    case "ink": {
      const xs = mark.points.map((p) => p[0]);
      const ys = mark.points.map((p) => p[1]);
      const pad = mark.width / 2;
      const x = Math.min(...xs) - pad;
      const y = Math.min(...ys) - pad;
      return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y };
    }
    case "text": {
      const lines = mark.text.split("\n");
      const longest = Math.max(1, ...lines.map((l) => l.length));
      // Rough, for the selection outline only.
      return { x: mark.x, y: mark.y, w: longest * mark.size * 0.55, h: lines.length * mark.size * TEXT_LINE };
    }
    case "textEdit": {
      // The cleared box, or the new text where it runs further.
      const lines = mark.text.split("\n");
      const longest = Math.max(0, ...lines.map((l) => l.length));
      const right = Math.max(mark.x + mark.w, mark.textX + longest * mark.size * 0.55);
      const bottom = Math.max(mark.y + mark.h, mark.base + (lines.length - 1) * mark.size * TEXT_LINE + mark.size * 0.25);
      return { x: mark.x, y: mark.y, w: right - mark.x, h: bottom - mark.y };
    }
    case "shape":
      return shapeBounds(mark);
    default:
      return { x: mark.x, y: mark.y, w: mark.w, h: mark.h };
  }
}

export function MarkShape({ mark }: { mark: Mark }) {
  switch (mark.type) {
    case "ink":
      return (
        <path
          d={inkPath(mark.points)}
          fill="none"
          stroke={mark.color}
          strokeWidth={mark.width}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    case "shape": {
      const o = shapeOutline(mark);
      return (
        <>
          <path
            d={o.body}
            fill={o.closed && mark.fill ? mark.fill : "none"}
            stroke={mark.color}
            strokeWidth={mark.width}
            strokeLinejoin={o.join}
            strokeLinecap={o.cap}
          />
          {o.head && <path d={o.head} fill={mark.color} stroke="none" />}
        </>
      );
    }
    case "highlight":
      return <rect x={mark.x} y={mark.y} width={mark.w} height={mark.h} fill={mark.color} opacity={0.4} style={{ mixBlendMode: "multiply" }} />;
    case "whiteout":
      return <rect x={mark.x} y={mark.y} width={mark.w} height={mark.h} fill="#ffffff" />;
    case "text":
      return (
        <text
          x={mark.x}
          y={mark.y + mark.size * TEXT_ASCENT}
          fill={mark.color}
          fontSize={mark.size}
          fontFamily='"Segoe UI", sans-serif'
          style={{ whiteSpace: "pre" }}
        >
          {mark.text.split("\n").map((line, i) => (
            <tspan key={i} x={mark.x} dy={i === 0 ? 0 : mark.size * TEXT_LINE}>
              {line || " "}
            </tspan>
          ))}
        </text>
      );
    case "textEdit":
      return (
        <>
          <rect x={mark.x} y={mark.y} width={mark.w} height={mark.h} fill={mark.background} />
          {mark.text && (
            <text x={mark.textX} y={mark.base} fill={mark.color} fontSize={mark.size} fontFamily={CSS_FAMILY[mark.font]} style={{ whiteSpace: "pre" }}>
              {mark.text.split("\n").map((line, i) => (
                <tspan key={i} x={mark.textX} dy={i === 0 ? 0 : mark.size * TEXT_LINE}>
                  {line || " "}
                </tspan>
              ))}
            </text>
          )}
        </>
      );
    case "image": {
      const p = picture(mark.image);
      return p ? <image href={p.url} x={mark.x} y={mark.y} width={mark.w} height={mark.h} preserveAspectRatio="none" /> : null;
    }
  }
}

export function MarkLayer({ marks, selected, editing }: Props) {
  return (
    <>
      {marks.map((mark) =>
        mark.id === editing ? null : (
          <g key={mark.id} data-mark={mark.id} className={`mark mark--${mark.type}${mark.id === selected ? " is-selected" : ""}`}>
            <MarkShape mark={mark} />
            {/* A wider invisible outline, so thin lines are easy to pick. */}
            {mark.type === "ink" && (
              <path d={inkPath(mark.points)} fill="none" stroke="transparent" strokeWidth={Math.max(10, mark.width + 8)} />
            )}
            {mark.type === "shape" && isLine(mark.shape) && (
              <path d={`M ${mark.x} ${mark.y} L ${mark.x + mark.w} ${mark.y + mark.h}`} fill="none" stroke="transparent" strokeWidth={Math.max(10, mark.width + 8)} />
            )}
            {((mark.type === "shape" && !isLine(mark.shape)) || mark.type === "highlight" || mark.type === "whiteout") && (
              <rect x={mark.x} y={mark.y} width={mark.w} height={mark.h} fill="transparent" />
            )}
            {(mark.type === "text" || mark.type === "textEdit") && (() => {
              const b = markBounds(mark);
              return <rect x={b.x} y={b.y} width={b.w} height={b.h} fill="transparent" />;
            })()}
          </g>
        ),
      )}
    </>
  );
}
