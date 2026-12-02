// One page in the editor: the page itself (drawn while near the view), its own text (invisible,
// for selecting, copying and editing) and, over it, its marks, where the tools draw, write,
// place and move things.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { clampPoint, rectFrom, shownRect, svgTransform, thin, toPage, toShown, TEXT_LINE } from "../lib/geometry";
import { drawPage, picture, textRuns } from "../lib/files";
import { newId, shownSize, turn, type Action, type Mark, type Page, type Rotation, type Source, type TextEditMark } from "../lib/model";
import { bigEnough, resizedShape, shapeFrom, shapeHandle, type ShapeKind } from "../lib/shapes";
import { CSS_ASCENT, CSS_FAMILY, editable, pickColors, runPart, type Rect, type Run } from "../lib/textRuns";
import { MarkLayer, MarkShape, markBounds } from "./MarkLayer";
import { TextLayer, measureText, selectedParts } from "./TextLayer";

export type Tool = "select" | "text" | "editText" | "pen" | "highlight" | "shape" | "whiteout" | "picture";
export type ToolOptions = {
  color: string;
  highlight: string;
  width: number;
  textSize: number;
  picture: string | null;
  shape: ShapeKind;
  /** The inside of closed shapes; null leaves them open. */
  fill: string | null;
};
type TextMark = Extract<Mark, { type: "text" }>;
export type Editing = { page: string; mark: TextMark | TextEditMark; isNew: boolean };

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
  /** Places found by Ctrl+F on this page, in page space; `current` is the one shown. */
  hits?: { rect: Rect; current: boolean }[];
  dispatch: (action: Action) => void;
  onSelect: (id: string | null) => void;
  onEdit: (editing: Editing | null) => void;
  onPicturePlaced: (id: string) => void;
};

type Draft =
  | { kind: "ink"; points: [number, number][] }
  | { kind: "box"; a: [number, number]; b: [number, number]; even: boolean }
  | { kind: "move"; start: [number, number]; original: Mark; current: Mark }
  | { kind: "resize"; start: [number, number]; original: Mark; current: Mark };

const DRAW_MARGIN = "900px";

function moved(mark: Mark, dx: number, dy: number): Mark {
  if (mark.type === "ink") return { ...mark, points: mark.points.map(([x, y]) => [x + dx, y + dy]) };
  // Edited text stays where the page's own text was.
  if (mark.type === "textEdit") return mark;
  return { ...mark, x: mark.x + dx, y: mark.y + dy };
}

function resized(mark: Mark, dx: number, dy: number, even: boolean): Mark {
  if (mark.type === "ink" || mark.type === "text" || mark.type === "textEdit") return mark;
  if (mark.type === "shape") return resizedShape(mark, dx, dy, even);
  if (mark.type === "image") {
    // Pictures keep their shape.
    const ratio = mark.h / Math.max(1, mark.w);
    const w = Math.max(8, mark.w + dx);
    return { ...mark, w, h: w * ratio };
  }
  return { ...mark, w: Math.max(4, mark.w + dx), h: Math.max(4, mark.h + dy) };
}

const resizable = (mark: Mark) => mark.type !== "ink" && mark.type !== "text" && mark.type !== "textEdit";
const typing = (target: EventTarget | null) => Boolean((target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable]"));

export function PageView(props: Props) {
  const { page, source, number, marks, scale, tool, options, selected, editing, hits, dispatch, onSelect, onEdit, onPicturePlaced } = props;
  const box = source.boxes[page.index] ?? source.boxes[0];
  const total = turn(box.rotate + page.rotation);
  const size = { width: box.width, height: box.height };
  const shown = shownSize(box, page.rotation);
  const holderRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);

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

  // The page's own text, while it is near the view.
  useEffect(() => {
    if (!near || source.kind !== "pdf") return;
    let live = true;
    void textRuns(source, page.index).then((r) => live && setRuns(r));
    return () => {
      live = false;
      setRuns([]);
    };
  }, [near, source, page.index]);

  const edits = marks.filter((m): m is TextEditMark => m.type === "textEdit");

  /** The page's colour around a box and the letters' colour in it, read from the drawn page. */
  const sampleColors = (r: Rect) => {
    const fallback = { background: "#ffffff", ink: "#000000" };
    const canvas = canvasRef.current;
    if (!canvas || canvas.width === 0) return fallback;
    const k = canvas.width / shown.width;
    const s = shownRect(r, size, total);
    const ring = Math.max(3, Math.round(Math.min(s.w, s.h) * k * 0.3));
    const x0 = Math.max(0, Math.floor(s.x * k) - ring);
    const y0 = Math.max(0, Math.floor(s.y * k) - ring);
    const x1 = Math.min(canvas.width, Math.ceil((s.x + s.w) * k) + ring);
    const y1 = Math.min(canvas.height, Math.ceil((s.y + s.h) * k) + ring);
    if (x1 <= x0 || y1 <= y0) return fallback;
    try {
      const pixels = canvas.getContext("2d")!.getImageData(x0, y0, x1 - x0, y1 - y0);
      return pickColors(pixels.data, pixels.width, pixels.height, { x: s.x * k - x0, y: s.y * k - y0, w: s.w * k, h: s.h * k });
    } catch {
      return fallback;
    }
  };

  const measureFor = (run: Run) => (text: string) => measureText(text, run.family, 100);

  /** An edit of characters `start`–`end` of a run: the box they take, cleared, with `text`. */
  const editOf = (run: Run, start: number, end: number, text: string): TextEditMark => {
    const { textX, ...rect } = runPart(run, start, end, measureFor(run));
    const colors = sampleColors(rect);
    return {
      id: newId("m"),
      type: "textEdit",
      ...rect,
      textX,
      base: run.base,
      text,
      original: run.str.slice(start, end),
      size: Math.round(run.size * 100) / 100,
      color: colors.ink,
      background: colors.background,
      font: run.font,
    };
  };

  const pickRun = (run: Run) => {
    if (!editable(run)) return;
    onSelect(null);
    onEdit({ page: page.key, mark: editOf(run, 0, run.str.length, run.str), isNew: true });
  };

  // Delete (or Backspace) with the page's text selected under the edit tool deletes that text.
  const live = useRef({ runs, editOf });
  live.current = { runs, editOf };
  useEffect(() => {
    if (tool !== "editText" || !near) return;
    const keys = (e: KeyboardEvent) => {
      if ((e.key !== "Delete" && e.key !== "Backspace") || typing(e.target) || document.querySelector(".scrim")) return;
      const selection = window.getSelection();
      const layer = layerRef.current;
      if (!selection || selection.isCollapsed || !layer) return;
      const parts = selectedParts(selection, layer, live.current.runs);
      if (parts.length === 0) return;
      e.preventDefault();
      dispatch({ type: "addMarks", page: page.key, marks: parts.map((p) => live.current.editOf(p.run, p.start, p.end, "")) });
      selection.removeAllRanges();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [tool, near, dispatch, page.key]);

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
      if (hit && hit.type !== "textEdit") {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDraft({ kind: "move", start: p, original: hit, current: hit });
      }
      return;
    }

    if (tool === "editText") {
      // Only edits already made take the pointer here; the page's text is under them.
      if (hit?.type === "textEdit") {
        e.preventDefault();
        onEdit({ page: page.key, mark: hit, isNew: false });
      }
      return;
    }

    if (tool === "text") {
      // Keep the click from taking focus back from the editor that is about to open.
      e.preventDefault();
      if (hit?.type === "text" || hit?.type === "textEdit") {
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
    else setDraft({ kind: "box", a: p, b: p, even: e.shiftKey });
  };

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!draft) return;
    const p = point(e);
    if (draft.kind === "ink") setDraft({ kind: "ink", points: [...draft.points, p] });
    else if (draft.kind === "box") setDraft({ ...draft, b: p, even: e.shiftKey });
    else if (draft.kind === "move")
      setDraft({ ...draft, current: moved(draft.original, p[0] - draft.start[0], p[1] - draft.start[1]) });
    else setDraft({ ...draft, current: resized(draft.original, p[0] - draft.start[0], p[1] - draft.start[1], e.shiftKey) });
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
      const mark = boxMark(newId("m"), d);
      if (mark.type === "shape" ? !bigEnough({ kind: mark.shape, w: mark.w, h: mark.h }) : mark.w < 3 || mark.h < 3) return;
      dispatch({ type: "addMark", page: page.key, mark });
      return;
    }
    if (d.current !== d.original) dispatch({ type: "updateMark", page: page.key, mark: d.current });
  };

  /** What a drag with a box tool makes. */
  const boxMark = (id: string, d: Extract<Draft, { kind: "box" }>): Extract<Mark, { type: "shape" | "highlight" | "whiteout" }> => {
    if (tool === "shape") return { id, type: "shape", shape: options.shape, ...shapeFrom(options.shape, d.a, d.b, d.even), width: options.width, color: options.color, fill: options.fill };
    const r = rectFrom(d.a, d.b);
    return tool === "highlight" ? { id, type: "highlight", ...r, color: options.highlight } : { id, type: "whiteout", ...r };
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const hit = markAt(e.target);
    if (hit?.type === "text" || hit?.type === "textEdit") onEdit({ page: page.key, mark: hit, isNew: false });
  };

  // What to draw: the stored marks, with the one being moved shown where it is now.
  const moving = draft && (draft.kind === "move" || draft.kind === "resize") ? draft.current : null;
  const shownMarks = moving ? marks.map((m) => (m.id === moving.id ? moving : m)) : marks;
  const selectedMark = shownMarks.find((m) => m.id === selected) ?? null;
  const bounds = selectedMark ? markBounds(selectedMark) : null;
  const myEdit = editing?.page === page.key ? editing : null;
  const textActive = tool === "select" || tool === "editText";

  return (
    <div
      ref={holderRef}
      className="page"
      data-page={page.key}
      data-number={number}
      style={{ width: shown.width * scale, height: shown.height * scale }}
      onPointerDown={(e) => {
        // A press on the page's text (not on a mark) lets go of the chosen mark.
        if (tool === "select" && e.button === 0 && !markAt(e.target) && !(e.target as Element).closest?.("[data-handle]")) onSelect(null);
      }}
    >
      <canvas ref={canvasRef} className="page__canvas" />
      {near && runs.length > 0 && (
        <TextLayer
          runs={runs}
          size={size}
          rotation={total as Rotation}
          scale={scale}
          edits={edits}
          active={textActive}
          picking={tool === "editText"}
          layerRef={layerRef}
          onPick={pickRun}
        />
      )}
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
          {hits?.map((hit, i) => (
            <rect key={i} className={`search-hit${hit.current ? " is-current" : ""}`} x={hit.rect.x} y={hit.rect.y} width={hit.rect.w} height={hit.rect.h} />
          ))}
          <MarkLayer marks={shownMarks} selected={selected} editing={myEdit?.mark.id ?? null} />
          {myEdit?.mark.type === "textEdit" && (
            <rect
              x={myEdit.mark.x}
              y={myEdit.mark.y}
              width={myEdit.mark.w}
              height={myEdit.mark.h}
              fill={myEdit.mark.background}
              pointerEvents="none"
            />
          )}
          {draft?.kind === "ink" && (
            <MarkShape mark={{ id: "draft", type: "ink", points: draft.points, width: options.width, color: options.color }} />
          )}
          {draft?.kind === "box" && (
            <g className={tool === "whiteout" ? "draft draft--whiteout" : "draft"}>
              <MarkShape mark={boxMark("draft", draft)} />
            </g>
          )}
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
              {selectedMark && resizable(selectedMark) && (() => {
                const [hx, hy] = selectedMark.type === "shape" ? shapeHandle(selectedMark) : [bounds.x + bounds.w, bounds.y + bounds.h];
                return <circle data-handle cx={hx} cy={hy} r={6 / scale} strokeWidth={2 / scale} />;
              })()}
            </g>
          )}
        </g>
      </svg>
      {myEdit?.mark.type === "textEdit" ? (
        <ReplaceEditor
          editing={{ ...myEdit, mark: myEdit.mark }}
          scale={scale}
          size={size}
          total={total}
          dispatch={dispatch}
          onDone={() => onEdit(null)}
        />
      ) : myEdit?.mark.type === "text" ? (
        <TextEditor editing={{ ...myEdit, mark: myEdit.mark }} scale={scale} size={size} total={total} dispatch={dispatch} onDone={() => onEdit(null)} />
      ) : null}
    </div>
  );
}

type EditorProps<M> = {
  editing: { page: string; mark: M; isNew: boolean };
  scale: number;
  size: { width: number; height: number };
  total: number;
  dispatch: (action: Action) => void;
  onDone: () => void;
};

function TextEditor(props: EditorProps<TextMark>) {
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

/** Edits a run of the page's own text in place: on the page's colour, in the run's size and
 * colour, with its text on the run's baseline. Leaving it as it was undoes the edit. */
function ReplaceEditor(props: EditorProps<TextEditMark>) {
  const { editing, scale, size, total, dispatch, onDone } = props;
  const { mark } = editing;
  const [text, setText] = useState(mark.text);
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  const commit = () => {
    if (done.current) return;
    done.current = true;
    const value = text.replace(/\s+$/, "");
    const unchanged = value === mark.original.replace(/\s+$/, "");
    if (editing.isNew) {
      if (!unchanged) dispatch({ type: "addMark", page: editing.page, mark: { ...mark, text: value } });
    } else if (unchanged) {
      dispatch({ type: "removeMark", page: editing.page, id: mark.id });
    } else if (value !== mark.text) {
      dispatch({ type: "updateMark", page: editing.page, mark: { ...mark, text: value } });
    }
    onDone();
  };

  // Upright on a level page the text sits on the run's own baseline; on a turned page the
  // editor stands upright at the box's corner.
  const box = shownRect(mark, size, turn(total));
  const level = turn(total) === 0;
  const lead = (TEXT_LINE - 1) / 2 + CSS_ASCENT[mark.font];
  const left = level ? mark.textX : box.x;
  const top = level ? mark.base - lead * mark.size : box.y;
  const room = level ? mark.x + mark.w - left : box.w;
  const lines = Math.max(1, text.split("\n").length);
  const longest = Math.max(1, ...text.split("\n").map((l) => l.length));
  return (
    <textarea
      ref={ref}
      className="text-editor text-editor--replace"
      value={text}
      spellCheck={false}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) {
          e.preventDefault();
          commit();
        }
        e.stopPropagation();
      }}
      style={{
        left: left * scale,
        top: top * scale,
        fontSize: mark.size * scale,
        fontFamily: CSS_FAMILY[mark.font],
        color: mark.color,
        background: mark.background,
        width: `max(${room * scale}px, ${longest * 0.62 + 0.5}em)`,
        height: `${lines * TEXT_LINE}em`,
      }}
    />
  );
}
