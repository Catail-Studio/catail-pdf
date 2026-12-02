// One tab per open document, as in Acrobat. Drag a tab along the row to reorder it; drag it down,
// or out of the window, to give it a window of its own (or to drop it on another Catail PDF
// window). The middle button closes a tab.
import { Plus, X } from "lucide-react";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

export type TabInfo = { id: string; name: string; dirty: boolean };

type Props = {
  tabs: TabInfo[];
  active: string | null;
  t: (key: string) => string;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onMove: (id: string, to: number) => void;
  onTearOff: (id: string) => void;
  onNew: () => void;
};

/** How far a press must travel before it is a drag, and how far below or above the row a tab
 * must be let go to leave its window. */
const DRAG_START = 5;
const TEAR_DISTANCE = 56;

type Drag = { id: string; startX: number; startY: number; dx: number; moving: boolean; to: number; tearing: boolean };

export function TabBar({ tabs, active, t, onActivate, onClose, onMove, onTearOff, onNew }: Props) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);

  /** The place among the other tabs the pointer is over. */
  const slotAt = (clientX: number, id: string) => {
    const others = [...(rowRef.current?.querySelectorAll<HTMLElement>("[data-tab]") ?? [])].filter((el) => el.dataset.tab !== id);
    let at = 0;
    for (const el of others) {
      const r = el.getBoundingClientRect();
      if (clientX > r.left + r.width / 2) at++;
    }
    return at;
  };

  const outside = (e: { clientX: number; clientY: number }) => {
    const row = rowRef.current?.getBoundingClientRect();
    if (!row) return false;
    const offWindow = e.clientX < 0 || e.clientY < 0 || e.clientX > window.innerWidth || e.clientY > window.innerHeight;
    return offWindow || e.clientY > row.bottom + TEAR_DISTANCE || e.clientY < row.top - TEAR_DISTANCE;
  };

  const down = (e: ReactPointerEvent<HTMLDivElement>, id: string) => {
    if (e.button === 1) {
      e.preventDefault();
      onClose(id);
      return;
    }
    if (e.button !== 0 || (e.target as Element).closest(".tab__close")) return;
    onActivate(id);
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ id, startX: e.clientX, startY: e.clientY, dx: 0, moving: false, to: tabs.findIndex((x) => x.id === id), tearing: false });
  };

  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const moving = drag.moving || Math.hypot(dx, e.clientY - drag.startY) > DRAG_START;
    if (!moving) return;
    setDrag({ ...drag, dx, moving, to: slotAt(e.clientX, drag.id), tearing: outside(e) });
  };

  const up = () => {
    const d = drag;
    setDrag(null);
    if (!d?.moving) return;
    if (d.tearing) onTearOff(d.id);
    else if (d.to !== tabs.findIndex((x) => x.id === d.id)) onMove(d.id, d.to);
  };

  return (
    <div className={`tabbar${drag?.tearing ? " is-tearing" : ""}`} role="tablist" ref={rowRef}>
      {tabs.map((tab) => {
        const dragged = drag?.moving && drag.id === tab.id;
        return (
          <div
            key={tab.id}
            data-tab={tab.id}
            role="tab"
            aria-selected={tab.id === active}
            tabIndex={tab.id === active ? 0 : -1}
            className={`tab${tab.id === active ? " is-active" : ""}${dragged ? " is-dragged" : ""}${dragged && drag.tearing ? " is-tearing" : ""}`}
            style={dragged && !drag.tearing ? { transform: `translateX(${drag.dx}px)` } : undefined}
            title={tab.name}
            onPointerDown={(e) => down(e, tab.id)}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={() => setDrag(null)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") onActivate(tab.id);
            }}
          >
            {tab.dirty && <span className="tab__dot" aria-label={t("tabs.unsaved")} />}
            <span className="tab__name">{tab.name}</span>
            <button
              className="tab__close"
              aria-label={t("tabs.close")}
              data-label={t("tabs.close")}
              onClick={(e) => {
                e.stopPropagation();
                onClose(tab.id);
              }}
            >
              <X size={13} />
            </button>
          </div>
        );
      })}
      <button className="tabbar__new" onClick={onNew} aria-label={t("tabs.new")} data-label={t("tabs.new")}>
        <Plus size={15} />
      </button>
      {drag?.tearing && <span className="tabbar__tear muted">{t("tabs.tearHint")}</span>}
    </div>
  );
}
