// Yardım menu's windows: the keyboard shortcuts, and about Catail PDF.
import { Globe } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { SHORTCUT_GROUPS } from "../lib/shortcuts";

type T = (key: string, vars?: Record<string, string | number>) => string;

function Dialog({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`dialog${wide ? " dialog--wide" : ""}`} role="dialog" aria-labelledby="info-title">
        <h3 id="info-title">{title}</h3>
        {children}
      </div>
    </div>
  );
}

export function ShortcutsDialog({ t, onClose }: { t: T; onClose: () => void }) {
  return (
    <Dialog title={t("help.shortcuts")} onClose={onClose} wide>
      <div className="shortcuts">
        {SHORTCUT_GROUPS.map((group) => (
          <section key={group.title}>
            <h4>{t(group.title)}</h4>
            <dl>
              {group.items.map(([label, keys]) => (
                <div key={label}>
                  <dt>{t(label)}</dt>
                  <dd>
                    {keys.split(" / ").map((k) => (
                      <kbd key={k}>{k}</kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <div className="dialog__actions">
        <button className="btn btn--accent" autoFocus onClick={onClose}>
          {t("action.close")}
        </button>
      </div>
    </Dialog>
  );
}

export function AboutDialog({ t, version, onClose, onWebsite }: { t: T; version: string; onClose: () => void; onWebsite: () => void }) {
  return (
    <Dialog title={t("help.about")} onClose={onClose}>
      <div className="about">
        <span className="brand__logo" role="img" aria-label="Catail Studio" />
        <strong>Catail PDF {version}</strong>
        <p>{t("help.aboutBody")}</p>
        <p className="muted">{t("empty.private")}</p>
      </div>
      <div className="dialog__actions">
        <button className="btn btn--ghost" onClick={onWebsite}>
          <Globe size={15} /> {t("help.website")}
        </button>
        <button className="btn btn--accent" autoFocus onClick={onClose}>
          {t("action.close")}
        </button>
      </div>
    </Dialog>
  );
}
