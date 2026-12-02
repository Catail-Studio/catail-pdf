// The page list: small pictures of every page, to pick, reorder (drag), turn, copy and delete.
import { Copy, FilePlus2, RotateCcw, RotateCw, Scissors, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { drawPage } from "../lib/files";
import { svgTransform } from "../lib/geometry";
import { shownSize, turn, type Mark, type Page, type Source } from "../lib/model";
import { MarkLayer } from "./MarkLayer";

const THUMB = 128;

type Props = {
  pages: Page[];
  sources: Record<string, Source>;
  marks: Record<string, Mark[]>;
  selection: string[];
  current: string | null;
  t: (key: string, vars?: Record<string, string | number>) => string;
  onSelection: (keys: string[]) => void;
  onShow: (key: string) => void;
  onMove: (keys: string[], to: number) => void;
  onRotate: (by: 90 | -90) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onBlank: () => void;
  onExtract: () => void;
};

function Thumb({ page, source, marks }: { page: Page; source: Source; marks: Mark[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const box = source.boxes[page.index] ?? source.boxes[0];
  const total = turn(box.rotate + page.rotation);
  const shown = shownSize(box, page.rotation);
  const scale = THUMB / Math.max(shown.width, shown.height);

  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    const watcher = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root: el.closest(".sidebar__list"),
      rootMargin: "400px",
    });
    watcher.observe(el);
    return () => watcher.disconnect();
  }, []);

  useEffect(() => {
    const canvas = ref.current;
    if (!near || !canvas) return;
    return drawPage(canvas, source, page.index, total, scale * (window.devicePixelRatio || 1));
  }, [near, source, page.index, total, scale]);

  return (
    <div ref={holder} className="thumb__paper" style={{ width: shown.width * scale, height: shown.height * scale }}>
      <canvas ref={ref} />
      <svg width={shown.width * scale} height={shown.height * scale}>
        <g transform={`scale(${scale}) ${svgTransform({ width: box.width, height: box.height }, total)}`}>
          <MarkLayer marks={marks} />
        </g>
      </svg>
    </div>
  );
}

type Drag = { keys: string[]; startY: number; started: boolean; to: number | null };

export function Sidebar(props: Props) {
  const { pages, sources, marks, selection, current, t, onSelection, onShow, onMove } = props;
  const listRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const anchor = useRef<string | null>(null);

  const pick = (e: React.MouseEvent | ReactPointerEvent, key: string) => {
    if (e.shiftKey && anchor.current) {
      const a = pages.findIndex((p) => p.key === anchor.current);
      const b = pages.findIndex((p) => p.key === key);
      const [from, to] = a < b ? [a, b] : [b, a];
      onSelection(pages.slice(from, to + 1).map((p) => p.key));
      return;
    }
    if (e.ctrlKey) {
      onSelection(selection.includes(key) ? selection.filter((k) => k !== key) : [...selection, key]);
    } else {
      onSelection([key]);
    }
    anchor.current = key;
  };

  /** Where the dragged pages would go: how many of the others sit above the pointer. */
  const dropIndex = (y: number, keys: string[]) => {
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-thumb]") ?? [])];
    let count = 0;
    for (const item of items) {
      if (keys.includes(item.dataset.thumb!)) continue;
      const r = item.getBoundingClientRect();
      if (r.top + r.height / 2 < y) count++;
    }
    return count;
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>, key: string) => {
    if (e.button !== 0) return;
    const keys = selection.includes(key) && !e.ctrlKey && !e.shiftKey ? selection : [key];
    setDrag({ keys, startY: e.clientY, started: false, to: null });
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    if (!drag) return;
    if (!drag.started && Math.abs(e.clientY - drag.startY) < 6) return;
    setDrag({ ...drag, started: true, to: dropIndex(e.clientY, drag.keys) });
    // Near the edges, the list scrolls by itself.
    const list = listRef.current;
    if (list) {
      const r = list.getBoundingClientRect();
      if (e.clientY < r.top + 40) list.scrollTop -= 12;
      else if (e.clientY > r.bottom - 40) list.scrollTop += 12;
    }
  };

  const onPointerUp = (e: ReactPointerEvent, key: string) => {
    const d = drag;
    setDrag(null);
    if (!d) return;
    if (d.started && d.to !== null) {
      onMove(d.keys, d.to);
      return;
    }
    pick(e, key);
    onShow(key);
  };

  // The line showing where a drop would land: before the n-th page that isn't being dragged.
  const lineBefore = (() => {
    if (!drag?.started || drag.to === null) return null;
    const rest = pages.filter((p) => !drag.keys.includes(p.key));
    return rest[drag.to]?.key ?? "end";
  })();

  const count = selection.length;
  return (
    <aside className="sidebar">
      <div className="sidebar__head">
        <span>{t("pages.count", { count: pages.length })}</span>
        <button className="btn btn--ghost btn--icon" onClick={props.onBlank} data-label={t("pages.blank")} aria-label={t("pages.blank")}>
          <FilePlus2 size={16} />
        </button>
      </div>
      <div className="sidebar__list" ref={listRef}>
        {pages.map((page, i) => {
          const source = sources[page.source];
          if (!source) return null;
          const chosen = selection.includes(page.key);
          return (
            <div key={page.key}>
              {lineBefore === page.key && <div className="drop-line" />}
              <button
                data-thumb={page.key}
                className={`thumb${chosen ? " is-chosen" : ""}${current === page.key ? " is-current" : ""}${
                  drag?.started && drag.keys.includes(page.key) ? " is-dragged" : ""
                }`}
                onPointerDown={(e) => onPointerDown(e, page.key)}
                onPointerMove={onPointerMove}
                onPointerUp={(e) => onPointerUp(e, page.key)}
                onPointerCancel={() => setDrag(null)}
                aria-pressed={chosen}
                aria-label={t("pages.page", { n: i + 1 })}
              >
                <Thumb page={page} source={source} marks={marks[page.key] ?? []} />
                <span className="thumb__number">{i + 1}</span>
              </button>
            </div>
          );
        })}
        {lineBefore === "end" && <div className="drop-line" />}
      </div>
      <div className={`sidebar__actions${count > 0 ? " is-on" : ""}`}>
        <span className="muted">{t("pages.selected", { count })}</span>
        <div>
          <button className="btn btn--ghost btn--icon" disabled={!count} onClick={() => props.onRotate(-90)} data-label={t("pages.rotateLeft")} aria-label={t("pages.rotateLeft")}>
            <RotateCcw size={16} />
          </button>
          <button className="btn btn--ghost btn--icon" disabled={!count} onClick={() => props.onRotate(90)} data-label={t("pages.rotateRight")} aria-label={t("pages.rotateRight")}>
            <RotateCw size={16} />
          </button>
          <button className="btn btn--ghost btn--icon" disabled={!count} onClick={props.onDuplicate} data-label={t("pages.duplicate")} aria-label={t("pages.duplicate")}>
            <Copy size={16} />
          </button>
          <button className="btn btn--ghost btn--icon" disabled={!count} onClick={props.onExtract} data-label={t("pages.extract")} aria-label={t("pages.extract")}>
            <Scissors size={16} />
          </button>
          <button
            className="btn btn--ghost btn--icon btn--danger-ghost"
            disabled={!count || count >= pages.length}
            onClick={props.onDelete}
            data-label={t("pages.delete")}
            aria-label={t("pages.delete")}
          >
            <Trash2 size={16} />
          </button>
        </div>
      </div>
    </aside>
  );
}
