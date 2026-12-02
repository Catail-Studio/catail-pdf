// The classic menu bar: Dosya, Düzen, Görünüm, Araçlar, Yardım. A click opens a menu; while one is
// open, pointing at another opens that one instead. Arrow keys move around, Enter picks, Escape
// closes, and Alt on its own opens the first menu, as in other Windows programs.
import { Check, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

export type MenuItem =
  | { kind: "item"; label: string; shortcut?: string; disabled?: boolean; checked?: boolean; icon?: ReactNode; onSelect: () => void }
  | { kind: "sub"; label: string; items: MenuItem[]; disabled?: boolean }
  | { kind: "note"; label: string }
  | { kind: "sep" };

export type Menu = { id: string; label: string; items: MenuItem[] };

type Props = { menus: Menu[]; children?: ReactNode };

const usable = (item: MenuItem) => (item.kind === "item" || item.kind === "sub") && !item.disabled;

export function MenuBar({ menus, children }: Props) {
  const [open, setOpen] = useState<string | null>(null);
  /** The highlighted row of the open menu, and of its open submenu. */
  const [row, setRow] = useState(-1);
  const [subRow, setSubRow] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const live = useRef({ open, row, subRow, menus });
  live.current = { open, row, subRow, menus };

  const close = () => {
    setOpen(null);
    setRow(-1);
    setSubRow(null);
  };

  const show = (id: string | null, first = false) => {
    setOpen(id);
    setSubRow(null);
    // The latest menus: this also runs from the key handler, registered once.
    const menu = live.current.menus.find((m) => m.id === id);
    setRow(first && menu ? menu.items.findIndex(usable) : -1);
  };

  const pick = (item: MenuItem) => {
    if (item.kind !== "item" || item.disabled) return;
    close();
    // After the menu is gone, so a dialog the command opens gets the focus.
    requestAnimationFrame(() => item.onSelect());
  };

  // A press anywhere else closes the menu.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("blur", close);
    };
  }, [open]);

  // Keys: Alt alone opens the bar; arrows, Enter and Escape work in an open menu.
  useEffect(() => {
    let altAlone = false;
    const down = (e: KeyboardEvent) => {
      if (e.key === "Alt") {
        altAlone = !e.repeat;
        return;
      }
      altAlone = false;
      const { open: id, row: r, subRow: sr, menus: list } = live.current;
      if (!id) return;
      const at = list.findIndex((m) => m.id === id);
      const items = list[at].items;
      const sub = items[r]?.kind === "sub" ? (items[r] as Extract<MenuItem, { kind: "sub" }>) : null;
      const step = (from: number, by: number, within: MenuItem[]) => {
        for (let i = 1; i <= within.length; i++) {
          const n = (((from + by * i) % within.length) + within.length) % within.length;
          if (usable(within[n])) return n;
        }
        return from;
      };
      e.stopPropagation();
      switch (e.key) {
        case "Escape":
          if (sr !== null) setSubRow(null);
          else close();
          break;
        case "ArrowDown":
        case "ArrowUp": {
          const by = e.key === "ArrowDown" ? 1 : -1;
          if (sub && sr !== null) setSubRow(step(sr, by, sub.items));
          else setRow(step(r, by, items));
          break;
        }
        case "ArrowRight":
          if (sub && sr === null && !sub.disabled) setSubRow(sub.items.findIndex(usable));
          else show(list[(at + 1) % list.length].id, true);
          break;
        case "ArrowLeft":
          if (sr !== null) setSubRow(null);
          else show(list[(at - 1 + list.length) % list.length].id, true);
          break;
        case "Enter":
        case " ": {
          const item = sub && sr !== null ? sub.items[sr] : items[r];
          if (item?.kind === "sub") setSubRow(item.items.findIndex(usable));
          else if (item) pick(item);
          break;
        }
        default:
          return;
      }
      e.preventDefault();
    };
    const up = (e: KeyboardEvent) => {
      if (e.key !== "Alt" || !altAlone) return;
      altAlone = false;
      e.preventDefault();
      if (live.current.open) close();
      else if (live.current.menus[0]) show(live.current.menus[0].id, true);
    };
    const press = () => {
      altAlone = false;
    };
    // Capture: an open menu takes the keys before the editor's shortcuts.
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("pointerdown", press, true);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("pointerdown", press, true);
    };
  }, []);

  const rows = (items: MenuItem[], highlighted: number, onRow: (i: number) => void, nested: boolean) =>
    items.map((item, i) => {
      if (item.kind === "sep") return <div key={i} className="menu__sep" role="separator" />;
      if (item.kind === "note") return <div key={i} className="menu__note">{item.label}</div>;
      const isOn = i === highlighted;
      const opened = !nested && item.kind === "sub" && isOn && subRow !== null;
      return (
        <div key={i} className="menu__slot" onPointerEnter={() => onRow(i)}>
          <button
            role="menuitem"
            className={`menu__item${isOn ? " is-on" : ""}`}
            disabled={item.disabled}
            aria-haspopup={item.kind === "sub" ? "menu" : undefined}
            aria-expanded={item.kind === "sub" ? opened : undefined}
            onClick={() => (item.kind === "sub" ? setSubRow(item.items.findIndex(usable)) : pick(item))}
          >
            <span className="menu__check" aria-hidden="true">
              {item.kind === "item" && item.checked ? <Check size={14} /> : item.kind === "item" ? item.icon : null}
            </span>
            <span className="menu__label">{item.label}</span>
            {item.kind === "item" && item.shortcut && <span className="menu__keys">{item.shortcut}</span>}
            {item.kind === "sub" && <ChevronRight size={14} className="menu__more" />}
          </button>
          {opened && item.kind === "sub" && (
            <div className="menu__panel menu__panel--sub" role="menu">
              {rows(item.items, subRow ?? -1, (n) => setSubRow(n), true)}
            </div>
          )}
        </div>
      );
    });

  return (
    <div className="menubar" ref={ref} role="menubar">
      {children}
      {menus.map((menu) => (
        <div key={menu.id} className="menubar__slot">
          <button
            className={`menubar__button${open === menu.id ? " is-open" : ""}`}
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={open === menu.id}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              if (open === menu.id) close();
              else show(menu.id);
            }}
            onPointerEnter={() => open && open !== menu.id && show(menu.id)}
          >
            {menu.label}
          </button>
          {open === menu.id && (
            <div className="menu__panel" role="menu" aria-label={menu.label}>
              {rows(
                menu.items,
                row,
                (i) => {
                  setRow(i);
                  // Pointing at a submenu opens it; pointing elsewhere closes it.
                  setSubRow(menu.items[i]?.kind === "sub" && !(menu.items[i] as { disabled?: boolean }).disabled ? -1 : null);
                },
                false,
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
