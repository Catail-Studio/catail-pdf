// The window's open documents, one tab each: its pages and marks with their own undo history,
// where it was saved, and how it was being looked at. Plain data changed only through
// `tabsReduce`, like the document itself (model.ts).
import { reduce, startHistory, type Doc, type History, type HistoryAction, type Source } from "./model";

/** How the zoom follows the window: the widest page fills the width, the page in view fits
 * whole, or a fixed zoom. */
export type Fit = "width" | "page" | null;

export type Tab = {
  id: string;
  history: History;
  sources: Record<string, Source>;
  /** Shown on the tab and in the window's title. */
  name: string;
  /** Where "Save" writes without asking: the file this tab was last saved as. */
  path: string | null;
  /** The file this tab was opened from, so opening it again shows this tab. */
  openedFrom: string | null;
  /** Where the save dialog starts. */
  folder: string | null;
  /** The document as last saved (or opened); anything else is unsaved. */
  saved: Doc;
  selection: string[];
  current: string | null;
  zoom: number;
  fit: Fit;
  scrollTop: number;
};

export type Tabs = { tabs: Tab[]; active: string | null };

export const noTabs = (): Tabs => ({ tabs: [], active: null });

export function newTab(id: string, doc: Doc, sources: Record<string, Source>, name: string, patch: Partial<Tab> = {}): Tab {
  return {
    id,
    history: startHistory(doc),
    sources,
    name,
    path: null,
    openedFrom: null,
    folder: null,
    saved: doc,
    selection: [],
    current: doc.pages[0]?.key ?? null,
    zoom: 1,
    fit: "width",
    scrollTop: 0,
    ...patch,
  };
}

/** Unsaved: has pages and is not what was last saved. */
export const isDirty = (tab: Tab) => tab.history.present.pages.length > 0 && tab.history.present !== tab.saved;

export type TabsAction =
  | { type: "open"; tab: Tab; /** Put it right after the active tab instead of at the end. */ nextToActive?: boolean }
  | { type: "close"; id: string }
  | { type: "activate"; id: string }
  /** Steps through the tabs, wrapping around (Ctrl+Tab, Ctrl+Shift+Tab). */
  | { type: "cycle"; by: 1 | -1 }
  | { type: "move"; id: string; to: number }
  /** A change to a tab's document, through its own undo history. */
  | { type: "doc"; id: string; action: HistoryAction }
  | { type: "patch"; id: string; patch: Partial<Omit<Tab, "id" | "history">> }
  | { type: "addSources"; id: string; sources: Record<string, Source> };

const mapTab = (state: Tabs, id: string, change: (tab: Tab) => Tab): Tabs => {
  const i = state.tabs.findIndex((t) => t.id === id);
  if (i < 0) return state;
  const next = change(state.tabs[i]);
  if (next === state.tabs[i]) return state;
  const tabs = state.tabs.slice();
  tabs[i] = next;
  return { ...state, tabs };
};

export function tabsReduce(state: Tabs, action: TabsAction): Tabs {
  switch (action.type) {
    case "open": {
      const at = action.nextToActive ? state.tabs.findIndex((t) => t.id === state.active) + 1 : -1;
      const tabs = at > 0 ? [...state.tabs.slice(0, at), action.tab, ...state.tabs.slice(at)] : [...state.tabs, action.tab];
      return { tabs, active: action.tab.id };
    }
    case "close": {
      const i = state.tabs.findIndex((t) => t.id === action.id);
      if (i < 0) return state;
      const tabs = state.tabs.filter((t) => t.id !== action.id);
      // Closing the tab in front shows its right neighbour, or the left one at the end.
      const active = state.active === action.id ? (tabs[Math.min(i, tabs.length - 1)]?.id ?? null) : state.active;
      return { tabs, active };
    }
    case "activate":
      return state.tabs.some((t) => t.id === action.id) && state.active !== action.id ? { ...state, active: action.id } : state;
    case "cycle": {
      if (state.tabs.length < 2) return state;
      const i = state.tabs.findIndex((t) => t.id === state.active);
      const n = state.tabs.length;
      return { ...state, active: state.tabs[(((i + action.by) % n) + n) % n].id };
    }
    case "move": {
      const tab = state.tabs.find((t) => t.id === action.id);
      if (!tab) return state;
      const rest = state.tabs.filter((t) => t.id !== action.id);
      const at = Math.max(0, Math.min(action.to, rest.length));
      const tabs = [...rest.slice(0, at), tab, ...rest.slice(at)];
      return tabs.every((t, i) => t === state.tabs[i]) ? state : { ...state, tabs };
    }
    case "doc":
      return mapTab(state, action.id, (tab) => {
        const history = reduce(tab.history, action.action);
        return history === tab.history ? tab : { ...tab, history };
      });
    case "patch":
      return mapTab(state, action.id, (tab) => ({ ...tab, ...action.patch }));
    case "addSources":
      return mapTab(state, action.id, (tab) => ({ ...tab, sources: { ...tab.sources, ...action.sources } }));
  }
}

/** The tab already showing this file, if any. Paths compare without case, as on Windows. */
export const tabOfFile = (state: Tabs, path: string) =>
  state.tabs.find((t) => [t.openedFrom, t.path].some((p) => p && p.toLowerCase() === path.toLowerCase()));
