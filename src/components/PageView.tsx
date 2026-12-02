// One page in the editor: the page itself (drawn while near the view) and, over it, its marks,
// where the tools draw, write, place and move things.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { clampPoint, rectFrom, svgTransform, thin, toPage, toShown } from "../lib/geometry";
import { drawPage, picture } from "../lib/files";
import { newId, shownSize, turn, type Action, type Mark, type Page, type Source } from "../lib/model";
import { MarkLayer, MarkShape, markBounds } from "./MarkLayer";

export type Tool = "select" | "text" | "pen" | "highlight" | "rect" | "whiteout" | "picture";
export type ToolOptions = { color: string; highlight: string; width: number; textSize: number; picture: string | null };
export type Editing = { page: string; mark: Extract<Mark, { type: "text" }>; isNew: boolean };

type Props = {
  page: Page;
  source: Source;
  number: number;
  marks: Mark[];
  scale: number;
  tool: Tool;
  options: ToolOptions;
  selected: string | null;
  editing: Editing | null;
  dispatch: (action: Action) => void;
  onSelect: (id: string | null) => void;
  onEdit: (editing: Editing | null) => void;
  onPicturePlaced: (id: string) => void;
};

type Draft =
  | { kind: "ink"; points: [number, number][] }
  | { kind: "box"; a: [number, number]; b: [number, number] }
  | { kind: "move"; start: [number, number]; original: Mark; current: Mark }
  | { kind: "resize"; start: [number, number]; original: Mark; current: Mark };

const DRAW_MARGIN = "900px";

function moved(mark: Mark, dx: number, dy: number): Mark {
  if (mark.type === "ink") return { ...mark, points: mark.points.map(([x, y]) => [x + dx, y + dy]) };
  return { ...mark, x: mark.x + dx, y: mark.y + dy };
}

function resized(mark: Mark, dx: number, dy: number): Mark {
  if (mark.type === "ink" || mark.type === "text") return mark;
  if (mark.type === "image") {
    // Pictures keep their shape.
    const ratio = mark.h / Math.max(1, mark.w);
    const w = Math.max(8, mark.w + dx);
    return { ...mark, w, h: w * ratio };
  }
  return { ...mark, w: Math.max(4, mark.w + dx), h: Math.max(4, mark.h + dy) };
}

const resizable = (mark: Mark) => mark.type !== "ink" && mark.type !== "text";

export function PageView(props: Props) {
  const { page, source, number, marks, scale, tool, options, selected, editing, dispatch, onSelect, onEdit, onPicturePlaced } = props;
  const box = source.boxes[page.index] ?? source.boxes[0];
  const total = turn(box.rotate + page.rotation);
  const size = { width: box.width, height: box.height };
  const shown = shownSize(box, page.rotation);
  const holderRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [near, setNear] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);

  useEffect(() => {
    const holder = holderRef.current;
    if (!holder) return;
    const watcher = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root: holder.closest(".pages"),
      rootMargin: DRAW_MARGIN,
    });
    watcher.observe(holder);
    return () => watcher.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!near || !canvas) return;
    const ratio = window.devicePixelRatio || 1;
    const cancel = drawPage(canvas, source, page.index, total, scale * ratio);
    return () => {
      cancel();
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [near, source, page.index, total, scale]);

  const point = (e: { clientX: number; clientY: number }): [number, number] => {
    const rect = svgRef.current!.getBoundingClientRect();
    const [x, y] = toPage((e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale, size, total);
    return clampPoint(x, y, size);
  };

  const markAt = (target: EventTarget | null) => {
    const id = (target as Element | null)?.closest?.("[data-mark]")?.getAttribute("data-mark");
    return id ? (marks.find((m) => m.id === id) ?? null) : null;
  };

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const p = point(e);
    const hit = markAt(e.target);

    if (tool === "select") {
      if ((e.target as Element).closest("[data-handle]") && selected) {
        const mark = marks.find((m) => m.id === selected);
        if (mark) {
          e.currentTarget.setPointerCapture(e.pointerId);
          setDraft({ kind: "resize", start: p, original: mark, current: mark });
        }
        return;
      }
      onSelect(hit?.id ?? null);
      if (hit) {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDraft({ kind: "move", start: p, original: hit, current: hit });
      }
      return;
    }

    if (tool === "text") {
      // Keep the click from taking focus back from the editor that is about to open.
      e.preventDefault();
      if (hit?.type === "text") {
        onEdit({ page: page.key, mark: hit, isNew: false });
        return;
      }
      const size = options.textSize;
      onEdit({
        page: page.key,
        mark: { id: newId("m"), type: "text", x: p[0], y: Math.max(0, p[1] - size * 0.6), text: "", size, color: options.color },
        isNew: true,
      });
      return;
    }

    if (tool === "picture" && options.picture) {
      const pic = picture(options.picture);
      if (!pic) return;
      const w = Math.min(180, box.width * 0.45);
      const h = (w * pic.height) / Math.max(1, pic.width);
      const mark: Mark = { id: newId("m"), type: "image", x: p[0] - w / 2, y: p[1] - h / 2, w, h, image: options.picture };
      dispatch({ type: "addMark", page: page.key, mark });
      onPicturePlaced(mark.id);
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    if (tool === "pen") setDraft({ kind: "ink", points: [p] });
    else setDraft({ kind: "box", a: p, b: p });
  };

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!draft) return;
    const p = point(e);
    if (draft.kind === "ink") setDraft({ kind: "ink", points: [...draft.points, p] });
    else if (draft.kind === "box") setDraft({ ...draft, b: p });
    else if (draft.kind === "move")
      setDraft({ ...draft, current: moved(draft.original, p[0] - draft.start[0], p[1] - draft.start[1]) });
    else setDraft({ ...draft, current: resized(draft.original, p[0] - draft.start[0], p[1] - draft.start[1]) });
  };

  const onPointerUp = () => {
    const d = draft;
    setDraft(null);
    if (!d) return;
    if (d.kind === "ink") {
      const points = thin(d.points, 0.6 / scale);
      dispatch({ type: "addMark", page: page.key, mark: { id: newId("m"), type: "ink", points, width: options.width, color: options.color } });
      return;
    }
    if (d.kind === "box") {
      const r = rectFrom(d.a, d.b);
      if (r.w < 3 || r.h < 3) return;
      const id = newId("m");
      const mark: Mark =
        tool === "highlight"
          ? { id, type: "highlight", ...r, color: options.highlight }
          : tool === "whiteout"
            ? { id, type: "whiteout", ...r }
            : { id, type: "rect", ...r, width: options.width, color: options.color };
      dispatch({ type: "addMark", page: page.key, mark });
      return;
    }
    if (d.current !== d.original) dispatch({ type: "updateMark", page: page.key, mark: d.current });
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const hit = markAt(e.target);
    if (hit?.type === "text") onEdit({ page: page.key, mark: hit, isNew: false });
  };

  // What to draw: the stored marks, with the one being moved shown where it is now.
  const live = draft && (draft.kind === "move" || draft.kind === "resize") ? draft.current : null;
  const shownMarks = live ? marks.map((m) => (m.id === live.id ? live : m)) : marks;
  const selectedMark = shownMarks.find((m) => m.id === selected) ?? null;
  const bounds = selectedMark ? markBounds(selectedMark) : null;
  const myEdit = editing?.page === page.key ? editing : null;

  return (
    <div
      ref={holderRef}
      className="page"
      data-page={page.key}
      data-number={number}
      style={{ width: shown.width * scale, height: shown.height * scale }}
    >
      <canvas ref={canvasRef} className="page__canvas" />
      <svg
        ref={svgRef}
        className={`page__marks tool--${tool}`}
        width={shown.width * scale}
        height={shown.height * scale}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => setDraft(null)}
        onDoubleClick={onDoubleClick}
      >
        <g transform={`scale(${scale}) ${svgTransform(size, total)}`}>
          <MarkLayer marks={shownMarks} selected={selected} editing={myEdit?.mark.id ?? null} />
          {draft?.kind === "ink" && (
            <MarkShape mark={{ id: "draft", type: "ink", points: draft.points, width: options.width, color: options.color }} />
          )}
          {draft?.kind === "box" &&
            (() => {
              const r = rectFrom(draft.a, draft.b);
              const mark: Mark =
                tool === "highlight"
                  ? { id: "draft", type: "highlight", ...r, color: options.highlight }
                  : tool === "whiteout"
                    ? { id: "draft", type: "whiteout", ...r }
                    : { id: "draft", type: "rect", ...r, width: options.width, color: options.color };
              return (
                <g className={tool === "whiteout" ? "draft draft--whiteout" : "draft"}>
                  <MarkShape mark={mark} />
                </g>
              );
            })()}
          {bounds && tool === "select" && (
            <g className="selection">
              <rect
                x={bounds.x - 3 / scale}
                y={bounds.y - 3 / scale}
                width={bounds.w + 6 / scale}
                height={bounds.h + 6 / scale}
                strokeWidth={1.5 / scale}
                strokeDasharray={`${5 / scale} ${4 / scale}`}
              />
              {selectedMark && resizable(selectedMark) && (
                <circle data-handle cx={bounds.x + bounds.w} cy={bounds.y + bounds.h} r={6 / scale} strokeWidth={2 / scale} />
              )}
            </g>
          )}
        </g>
      </svg>
      {myEdit && <TextEditor editing={myEdit} scale={scale} size={size} total={total} dispatch={dispatch} onDone={() => onEdit(null)} />}
    </div>
  );
}

function TextEditor(props: {
  editing: Editing;
  scale: number;
  size: { width: number; height: number };
  total: number;
  dispatch: (action: Action) => void;
  onDone: () => void;
}) {
  const { editing, scale, size, total, dispatch, onDone } = props;
  const [text, setText] = useState(editing.mark.text);
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  const [left, top] = toShown(editing.mark.x, editing.mark.y, size, turn(total));

  useEffect(() => {
    ref.current?.focus();
  }, []);

  const commit = () => {
    if (done.current) return;
    done.current = true;
    const value = text.replace(/\s+$/, "");
    const mark = { ...editing.mark, text: value };
    if (editing.isNew) {
      if (value) dispatch({ type: "addMark", page: editing.page, mark });
    } else if (!value) {
      dispatch({ type: "removeMark", page: editing.page, id: mark.id });
    } else if (value !== editing.mark.text) {
      dispatch({ type: "updateMark", page: editing.page, mark });
    }
    onDone();
  };

  const lines = Math.max(1, text.split("\n").length);
  const longest = Math.max(4, ...text.split("\n").map((l) => l.length));
  return (
    <textarea
      ref={ref}
      className="text-editor"
      value={text}
      spellCheck={false}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Escape" || (e.key === "Enter" && e.ctrlKey)) {
          e.preventDefault();
          commit();
        }
        e.stopPropagation();
      }}
      style={{
        left: left * scale,
        top: top * scale,
        fontSize: editing.mark.size * scale,
        color: editing.mark.color,
        width: `${longest * 0.62 + 1}em`,
        height: `${lines * 1.25 + 0.3}em`,
      }}
    />
  );
}
