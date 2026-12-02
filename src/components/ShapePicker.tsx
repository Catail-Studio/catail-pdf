// The shapes tool's button in the toolbar and the picker it opens: rectangle, square, rounded
// rectangle, ellipse, circle, triangle, star, line and arrow. Each icon is drawn from the same
// outline the page uses.
import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { SHAPE_KINDS, isLine, shapeOutline, type ShapeKind } from "../lib/shapes";

/** A shape as a small icon. */
export function ShapeIcon({ kind, size = 18 }: { kind: ShapeKind; size?: number }) {
  const even = kind === "square" || kind === "circle" || kind === "star";
  const box = isLine(kind) ? { x: 3.5, y: 16.5, w: 13, h: -13 } : even ? { x: 3, y: 3, w: 14, h: 14 } : { x: 2, y: 5, w: 16, h: 10 };
  const o = shapeOutline({ id: "", type: "shape", shape: kind, ...box, width: 1.7, color: "currentColor", fill: null });
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" className="shape-icon">
      <path d={o.body} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinejoin={o.join} strokeLinecap="round" />
      {o.head && <path d={o.head} fill="currentColor" />}
    </svg>
  );
}

type Props = {
  kind: ShapeKind;
  on: boolean;
  disabled: boolean;
  t: (key: string) => string;
  onPick: (kind: ShapeKind) => void;
};

export function ShapePicker({ kind, on, disabled, t, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc, true);
    };
  }, [open]);

  const label = t("tools.shapes");
  return (
    <div className="shape-picker" ref={ref}>
      <button
        className={`btn btn--ghost tool shape-picker__button${on ? " is-on" : ""}`}
        aria-pressed={on}
        aria-haspopup="menu"
        aria-expanded={open}
        data-label={open ? undefined : label}
        aria-label={label}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        <ShapeIcon kind={kind} />
        <ChevronDown size={12} />
      </button>
      {open && (
        <div className="shape-picker__panel" role="menu" aria-label={label}>
          {SHAPE_KINDS.map((k) => (
            <button
              key={k}
              role="menuitemradio"
              aria-checked={on && k === kind}
              className={`shape-picker__item${on && k === kind ? " is-on" : ""}`}
              onClick={() => {
                setOpen(false);
                onPick(k);
              }}
            >
              <ShapeIcon kind={k} size={20} />
              <span>{t(`shapes.${k}`)}</span>
            </button>
          ))}
          <p className="shape-picker__hint muted">{t("shapes.hint")}</p>
        </div>
      )}
    </div>
  );
}
