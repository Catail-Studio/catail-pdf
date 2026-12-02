// Ctrl+F: finds words in the pages' own text. Enter goes to the next place, Shift+Enter to the
// one before, Escape closes.
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useEffect, useRef } from "react";

type Props = {
  query: string;
  index: number;
  count: number;
  /** Still reading the pages. */
  looking: boolean;
  /** Bumped by Ctrl+F while open, to take the focus again. */
  focusKey: number;
  t: (key: string, vars?: Record<string, string | number>) => string;
  onQuery: (q: string) => void;
  onStep: (by: 1 | -1) => void;
  onClose: () => void;
};

export function SearchBar({ query, index, count, looking, focusKey, t, onQuery, onStep, onClose }: Props) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, [focusKey]);

  const status = !query.trim() ? "" : looking ? t("search.looking") : count === 0 ? t("search.none") : t("search.of", { n: index + 1, count });
  return (
    <div className="search" role="search">
      <input
        ref={ref}
        value={query}
        placeholder={t("search.placeholder")}
        aria-label={t("edit.find")}
        spellCheck={false}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "F3") {
            e.preventDefault();
            onStep(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
          e.stopPropagation();
        }}
      />
      <span className="search__status muted" aria-live="polite">
        {status}
      </span>
      <button className="btn btn--ghost btn--icon btn--small" onClick={() => onStep(-1)} disabled={count === 0} aria-label={t("search.prev")} data-label={t("search.prev")}>
        <ChevronUp size={16} />
      </button>
      <button className="btn btn--ghost btn--icon btn--small" onClick={() => onStep(1)} disabled={count === 0} aria-label={t("search.next")} data-label={t("search.next")}>
        <ChevronDown size={16} />
      </button>
      <button className="btn btn--ghost btn--icon btn--small" onClick={onClose} aria-label={t("action.close")} data-label={t("action.close")}>
        <X size={16} />
      </button>
    </div>
  );
}
