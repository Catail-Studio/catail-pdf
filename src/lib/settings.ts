// Catail PDF's own choices, kept in the window's storage.
import { CAT_THEMES, type CatTheme } from "./cats";
import { systemLanguage, type Lang } from "../i18n";

export type Settings = {
  cat: CatTheme;
  lang: Lang;
  /** Wear the cat and language of the studio's other apps (Catail-SS first). */
  followStudio: boolean;
  /** Files opened or saved lately, newest first (Dosya → Son açılanlar). */
  recent: string[];
  /** The page list on the left is shown. */
  sidebar: boolean;
};

/** How many files Son açılanlar keeps. */
export const RECENT_LIMIT = 8;

/** The list with `path` put first, once. */
export function withRecent(list: string[], path: string): string[] {
  const rest = list.filter((p) => p.toLowerCase() !== path.toLowerCase());
  return [path, ...rest].slice(0, RECENT_LIMIT);
}

const KEY = "catail.pdf.settings.v1";

export const defaults = (): Settings => ({ cat: "orange", lang: systemLanguage(), followStudio: true, recent: [], sidebar: true });

export function load(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings>;
    const d = defaults();
    return {
      cat: CAT_THEMES.includes(raw.cat as CatTheme) ? (raw.cat as CatTheme) : d.cat,
      lang: raw.lang === "tr" || raw.lang === "en" ? raw.lang : d.lang,
      followStudio: typeof raw.followStudio === "boolean" ? raw.followStudio : d.followStudio,
      recent: Array.isArray(raw.recent) ? raw.recent.filter((p): p is string => typeof p === "string").slice(0, RECENT_LIMIT) : d.recent,
      sidebar: typeof raw.sidebar === "boolean" ? raw.sidebar : d.sidebar,
    };
  } catch {
    return defaults();
  }
}

export function save(settings: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Storage blocked: the choice lasts until the window closes.
  }
}
