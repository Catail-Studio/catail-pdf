// A Catail PDF window: the menu bar, one tab per open document, the toolbar, the page list on the
// left and the pages themselves, one under the other. The documents live in the tabs reducer
// (lib/tabs.ts), each with its own undo history (lib/model.ts); file bytes and pdf.js live in
// lib/files.ts. A tab dragged out of the window travels to another one (lib/transfer.ts).
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import * as dialog from "@tauri-apps/plugin-dialog";
import {
  Eraser,
  FilePlus2,
  FolderOpen,
  FolderSearch,
  Highlighter,
  ImagePlus,
  ListPlus,
  MousePointer2,
  MoveHorizontal,
  PenLine,
  Redo2,
  Save,
  Signature,
  TextCursorInput,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { version } from "../package.json";
import { ConfirmDialog, type ConfirmRequest } from "./components/ConfirmDialog";
import { AboutDialog, ShortcutsDialog } from "./components/InfoDialogs";
import { MenuBar, type Menu, type MenuItem } from "./components/MenuBar";
import { PageView, type Editing, type Tool, type ToolOptions } from "./components/PageView";
import { SearchBar } from "./components/SearchBar";
import { ShapeIcon, ShapePicker } from "./components/ShapePicker";
import { Sidebar } from "./components/Sidebar";
import { SignaturePad } from "./components/SignaturePad";
import { TabBar } from "./components/TabBar";
import { measureText } from "./components/TextLayer";
import { ThemeMenu } from "./components/ThemeMenu";
import { LANGUAGES, translate } from "./i18n";
import { CAT_THEMES, isCatTheme, wearCat } from "./lib/cats";
import { ExportError, exportPdf } from "./lib/exportPdf";
import { OpenError, addPicture, adoptSource, blankSource, forget, mimeOf, openBytes, picturesForExport, sourceBytes, textRuns } from "./lib/files";
import { shownRect } from "./lib/geometry";
import * as ipc from "./lib/ipc";
import { editedName, newId, shownSize, turn, type Action, type Doc, type FontKind, type HistoryAction, type Mark, type Page, type Source } from "./lib/model";
import { printPdf } from "./lib/print";
import { findInPage } from "./lib/search";
import { load, save, withRecent, type Settings } from "./lib/settings";
import { SHAPE_KINDS, isLine, type ShapeKind } from "./lib/shapes";
import { KEYS } from "./lib/shortcuts";
import { isDirty, newTab, noTabs, tabOfFile, tabsReduce, type Fit, type Tab } from "./lib/tabs";
import { hiddenBy, runPart, type Rect } from "./lib/textRuns";
import { packTab, unpackTab } from "./lib/transfer";

const POLL_MS = 3000;
const INKS = ["#1b1b1b", "#d92d20", "#1d4ed8", "#15803d", "#c9507f"];
const HIGHLIGHTS = ["#ffe14d", "#7ee08a", "#7cc8ff", "#ff9ecb"];
/** Insides for shapes; null leaves them open. */
const FILLS: (string | null)[] = [null, "#ffffff", "#ffe14d", "#7cc8ff", "#7ee08a", "#ff9ecb", "#1b1b1b"];
const WIDTHS = [1, 2, 4, 8];
const TEXT_SIZES = [10, 12, 14, 18, 24, 32, 48];
const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
/** The zooms the zoom box offers. */
const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
/** Points to CSS pixels at 100 %. */
const PT = 96 / 72;
/** Room beside the widest page inside the scroller (its padding is already left out). */
const PAGES_GUTTER = 24;
/** Room above and below a page fitted whole. */
const PAGE_ROOM = 52;
const PDF_FILTER = [{ name: "PDF", extensions: ["pdf"] }];
const OPEN_FILTER = [{ name: "PDF / PNG / JPG", extensions: ["pdf", "png", "jpg", "jpeg"] }];
const PICTURE_FILTER = [{ name: "PNG / JPG", extensions: ["png", "jpg", "jpeg"] }];
const TOOL_KEYS: Record<string, Tool> = { v: "select", t: "text", e: "editText", p: "pen", h: "highlight", u: "shape", w: "whiteout" };

type Toast = { kind: "ok" | "error"; text: string; key: number; path?: string };
type Found = { page: string; rects: Rect[] };
type Search = { open: boolean; query: string; found: Found[]; index: number; looking: boolean; focusKey: number };

const closedSearch: Search = { open: false, query: "", found: [], index: 0, looking: false, focusKey: 0 };

const errorCode = (e: unknown) =>
  e instanceof OpenError || e instanceof ExportError ? e.code : typeof e === "string" && /^[A-Z_]+$/.test(e) ? e : "UNKNOWN";

/** The window's label: "main", or "doc-N" for a window a tab was torn off into. */
const windowLabel = () => {
  try {
    return getCurrentWindow().label;
  } catch {
    return "main";
  }
};

export function App() {
  const [settings, setSettings] = useState<Settings>(load);
  const lang = settings.lang;
  const t = useCallback((key: string, vars?: Record<string, string | number>) => translate(lang, key, vars), [lang]);

  const [state, dispatchTabs] = useReducer(tabsReduce, undefined, noTabs);
  const tab = state.tabs.find((x) => x.id === state.active) ?? null;
  const doc = tab?.history.present ?? null;
  const pages = doc?.pages ?? [];

  const [tool, setTool] = useState<Tool>("select");
  const [options, setOptions] = useState<ToolOptions>({
    color: INKS[0],
    highlight: HIGHLIGHTS[0],
    width: 2,
    textSize: 14,
    picture: null,
    shape: "rect",
    fill: null,
  });
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [pagesSize, setPagesSize] = useState({ width: 0, height: 0 });
  const [search, setSearch] = useState<Search>(closedSearch);
  const [pageBox, setPageBox] = useState<string | null>(null);

  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [signing, setSigning] = useState(false);
  const [info, setInfo] = useState<"shortcuts" | "about" | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [catail, setCatail] = useState(false);

  const pagesRef = useRef<HTMLElement>(null);
  const pageInputRef = useRef<HTMLInputElement>(null);
  const tabbarRef = useRef<HTMLDivElement>(null);
  /** Windows fonts for saving, read once each. */
  const fonts = useRef<Partial<Record<FontKind, Uint8Array | null>>>({});
  /** Where each tab was scrolled to, kept outside React (scrolling is frequent). */
  const scrolls = useRef<Record<string, number>>({});
  /** Files being read into tabs right now, so a second request for one waits for the first. */
  const opening = useRef(new Set<string>());

  // The latest state, for handlers registered once (events, keys, closing).
  const live = useRef({ state, tab, selected, editing, settings });
  live.current = { state, tab, selected, editing, settings };

  const activeId = state.active;
  /** A change to the document in front, through its own undo history. */
  const dispatch = useCallback((action: Action | HistoryAction) => {
    const id = live.current.state.active;
    if (id) dispatchTabs({ type: "doc", id, action });
  }, []);
  const patch = useCallback((p: Partial<Omit<Tab, "id" | "history">>, id = live.current.state.active) => {
    if (id) dispatchTabs({ type: "patch", id, patch: p });
  }, []);

  const update = useCallback(
    (p: Partial<Settings> | ((s: Settings) => Partial<Settings>)) =>
      setSettings((s) => {
        const next = { ...s, ...(typeof p === "function" ? p(s) : p) };
        save(next);
        return next;
      }),
    [],
  );
  const remember = useCallback((path: string) => update((s) => ({ recent: withRecent(s.recent, path) })), [update]);

  // Another window changed the settings (recent files, the cat).
  useEffect(() => {
    const changed = (e: StorageEvent) => {
      if (e.key === null || e.key.startsWith("catail.pdf.settings")) setSettings(load());
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);

  // Dress the window and tell the other apps.
  useEffect(() => {
    wearCat(settings.cat);
    document.documentElement.lang = lang;
    void ipc.announce(settings.cat, lang).catch(() => undefined);
  }, [settings.cat, lang]);

  // Wear the studio's cat and language while asked to.
  useEffect(() => {
    if (!settings.followStudio) return;
    const follow = async () => {
      try {
        const look = await ipc.studioLook();
        const p: Partial<Settings> = {};
        if (look.cat && isCatTheme(look.cat) && look.cat !== settings.cat) p.cat = look.cat;
        const l = look.language ? (look.language.startsWith("tr") ? "tr" : "en") : null;
        if (l && l !== settings.lang) p.lang = l;
        if (Object.keys(p).length > 0) update(p);
      } catch {
        // Outside the app.
      }
    };
    void follow();
    const timer = setInterval(follow, POLL_MS);
    return () => clearInterval(timer);
  }, [settings.followStudio, settings.cat, settings.lang, update]);

  const notify = useCallback((kind: Toast["kind"], text: string, path?: string) => setToast({ kind, text, path, key: Date.now() }), []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.path ? 9000 : toast.kind === "error" ? 7000 : 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  const failed = useCallback((e: unknown) => notify("error", t(`error.${errorCode(e)}`)), [notify, t]);

  const dirty = tab ? isDirty(tab) : false;
  // The window's title names the file and shows unsaved changes.
  useEffect(() => {
    const title = tab ? `${dirty ? "• " : ""}${tab.name} — Catail PDF` : "Catail PDF";
    document.title = title;
    void getCurrentWindow().setTitle(title).catch(() => undefined);
  }, [tab?.name, dirty]);

  // A different tab in front: nothing chosen or being edited carries over, and it is scrolled
  // where it was left.
  useEffect(() => {
    setSelected(null);
    setEditing(null);
    setPageBox(null);
    setSearch((s) => (s.open ? { ...s, found: [], index: 0 } : s));
  }, [activeId]);
  useLayoutEffect(() => {
    const el = pagesRef.current;
    if (el && activeId) el.scrollTop = scrolls.current[activeId] ?? 0;
  }, [activeId]);

  // --- Opening ---

  /** Opens files: each in a tab of its own ("tabs"; a file already open shows its tab), or as
   * pages added to the end of the document in front ("append"). */
  const openPaths = useCallback(
    async (paths: string[], how: "tabs" | "append") => {
      if (paths.length === 0) return;
      const into = how === "append" ? live.current.tab : null;
      setBusy(true);
      const opened: { source: Source; pages: Page[]; path: string }[] = [];
      let problem: unknown = null;
      const claimed: string[] = [];
      for (const path of paths) {
        if (!into) {
          const there = tabOfFile(live.current.state, path);
          if (there) {
            dispatchTabs({ type: "activate", id: there.id });
            continue;
          }
          const key = path.toLowerCase();
          if (opening.current.has(key)) continue;
          opening.current.add(key);
          claimed.push(key);
        }
        const fileName = ipc.fileName(path);
        try {
          if (!fileName.toLowerCase().endsWith(".pdf") && !mimeOf(fileName)) throw new OpenError("UNSUPPORTED");
          const bytes = await ipc.readFile(path);
          opened.push({ ...(await openBytes(fileName, path, bytes)), path });
          remember(path);
        } catch (e) {
          problem = e instanceof OpenError ? e : typeof e === "string" && e === "UNSUPPORTED" ? new OpenError("UNSUPPORTED") : new OpenError("BROKEN");
        }
      }
      setBusy(false);
      // The tabs open below, before the next file request can look.
      setTimeout(() => claimed.forEach((key) => opening.current.delete(key)), 0);
      if (problem) failed(problem);
      if (opened.length === 0) return;

      if (into) {
        const newPages = opened.flatMap((o) => o.pages);
        dispatchTabs({ type: "addSources", id: into.id, sources: Object.fromEntries(opened.map((o) => [o.source.id, o.source])) });
        dispatchTabs({ type: "doc", id: into.id, action: { type: "addPages", pages: newPages } });
        notify("ok", t("open.added", { count: newPages.length }));
        // Show where the new pages begin.
        requestAnimationFrame(() =>
          pagesRef.current?.querySelector(`[data-page="${newPages[0].key}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" }),
        );
        return;
      }
      for (const o of opened) {
        const fresh: Doc = { pages: o.pages, marks: {} };
        const id = newId("t");
        scrolls.current[id] = 0;
        dispatchTabs({
          type: "open",
          tab: newTab(id, fresh, { [o.source.id]: o.source }, o.source.name, { openedFrom: o.path, folder: ipc.folderOf(o.path) }),
        });
      }
    },
    [failed, notify, remember, t],
  );

  const askToOpen = useCallback(
    async (how: "tabs" | "append") => {
      let picked: string | string[] | null = null;
      try {
        picked = await dialog.open({ multiple: true, filters: OPEN_FILTER });
      } catch {
        return;
      }
      const paths = picked === null ? [] : Array.isArray(picked) ? picked : [picked];
      void openPaths(paths, how);
    },
    [openPaths],
  );

  /** A new document of one blank page, in a tab of its own. */
  const newBlank = useCallback(() => {
    const { source, page } = blankSource(t("pages.blankName"));
    const id = newId("t");
    // A new blank document counts as unsaved.
    const tab = newTab(id, { pages: [page], marks: {} }, { [source.id]: source }, t("pages.untitled"));
    dispatchTabs({ type: "open", tab: { ...tab, saved: { pages: [], marks: {} } } });
  }, [t]);

  /** A blank page in the document in front: after the chosen pages, or after the page in view. */
  const addBlankPage = () => {
    if (!tab || !doc) return;
    const { source, page } = blankSource(t("pages.blankName"));
    dispatchTabs({ type: "addSources", id: tab.id, sources: { [source.id]: source } });
    const anchors = tab.selection.length ? tab.selection : tab.current ? [tab.current] : [];
    const at = anchors.length ? Math.max(...anchors.map((k) => doc.pages.findIndex((p) => p.key === k))) + 1 : doc.pages.length;
    dispatch({ type: "addPages", pages: [page], at });
    patch({ selection: [page.key] });
    requestAnimationFrame(() => showPage(page.key));
  };

  // --- Tabs between windows ---

  /** Opens the tabs other windows sent here. */
  const receive = useCallback(async () => {
    for (;;) {
      let bytes: Uint8Array;
      try {
        bytes = await ipc.takeTransfer();
      } catch {
        return;
      }
      if (bytes.length === 0) return;
      try {
        const { tab: arrived, sources, pictures } = unpackTab(bytes);
        for (const source of Object.values(arrived.sources)) await adoptSource(source, sources[source.id] ?? new Uint8Array());
        for (const [id, p] of Object.entries(pictures)) await addPicture(p.bytes, p.mime, id);
        // Its own id here, in case the same tab comes back to a window that still knows it.
        const id = live.current.state.tabs.some((x) => x.id === arrived.id) ? newId("t") : arrived.id;
        scrolls.current[id] = arrived.scrollTop;
        dispatchTabs({ type: "open", tab: { ...arrived, id } });
      } catch {
        failed("BROKEN");
      }
    }
  }, [failed]);

  /** A tab dragged out of the row: to another window, or into a new one. */
  const tearOff = useCallback(
    async (id: string) => {
      const { state: s } = live.current;
      const leaving = s.tabs.find((x) => x.id === id);
      if (!leaving) return;
      const alone = s.tabs.length === 1;
      let result: "joined" | "window" | "stay";
      try {
        const packed = packTab({ ...leaving, scrollTop: scrolls.current[id] ?? 0 }, sourceBytes, picturesForExport());
        result = await ipc.tearOff(packed, alone);
      } catch {
        failed("UNKNOWN");
        return;
      }
      if (result === "stay") return;
      dispatchTabs({ type: "close", id });
      forget(Object.keys(leaving.sources));
      // A window a tab was torn off into goes away with its last tab.
      if (alone && windowLabel() !== "main") void getCurrentWindow().destroy().catch(() => undefined);
    },
    [failed],
  );

  // --- Closing ---

  const closeTab = useCallback(
    (id: string) => {
      const closing = live.current.state.tabs.find((x) => x.id === id);
      if (!closing) return;
      const done = () => {
        dispatchTabs({ type: "close", id });
        forget(Object.keys(closing.sources));
        delete scrolls.current[id];
        if (live.current.state.tabs.length === 1 && windowLabel() !== "main") void getCurrentWindow().destroy().catch(() => undefined);
      };
      if (!isDirty(closing)) {
        done();
        return;
      }
      dispatchTabs({ type: "activate", id });
      setConfirm({
        title: t("confirm.closeTitle"),
        body: t("confirm.closeTabBody", { name: closing.name }),
        action: t("confirm.closeAction"),
        danger: true,
        onYes: done,
      });
    },
    [t],
  );

  // Files from the start, from a second launch, from other windows, and dropped on the window.
  // Show the window once the first frame is painted, so it never flashes empty.
  useEffect(() => {
    requestAnimationFrame(() => void getCurrentWindow().show().catch(() => undefined));
    if (windowLabel() === "main")
      void ipc
        .takeStartupFiles()
        .then((files) => openPaths(files, "tabs"))
        .catch(() => undefined);
    void receive();
    void ipc.catailInstalled().then(setCatail).catch(() => undefined);

    const offs: (() => void)[] = [];
    let gone = false;
    const keep = (p: Promise<() => void>) => p.then((off) => (gone ? off() : offs.push(off))).catch(() => undefined);
    keep(ipc.onOpenFiles((paths) => void openPaths(paths, "tabs")));
    keep(ipc.onTransfer(() => void receive()));
    try {
      keep(
        getCurrentWebview().onDragDropEvent((e) => {
          const p = e.payload;
          if (p.type === "enter" || p.type === "over") setDragging(true);
          else if (p.type === "leave") setDragging(false);
          else if (p.type === "drop") {
            setDragging(false);
            // On the tab row, or with nothing open: new tabs. On the pages: added to the end.
            const row = tabbarRef.current?.getBoundingClientRect();
            const y = p.position.y / (window.devicePixelRatio || 1);
            const onRow = row ? y <= row.bottom + 4 : false;
            void openPaths(p.paths, live.current.tab && !onRow ? "append" : "tabs");
          }
        }),
      );
    } catch {
      // Browser preview.
    }
    return () => {
      gone = true;
      offs.forEach((off) => off());
    };
  }, [openPaths, receive]);

  // Closing the window with unsaved tabs asks first.
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    try {
      const win = getCurrentWindow();
      win
        .onCloseRequested((e) => {
          const unsaved = live.current.state.tabs.filter(isDirty);
          if (unsaved.length === 0) return;
          e.preventDefault();
          setConfirm({
            title: t("confirm.closeTitle"),
            body: unsaved.length === 1 ? t("confirm.closeTabBody", { name: unsaved[0].name }) : t("confirm.closeManyBody", { count: unsaved.length }),
            action: t("confirm.closeAction"),
            danger: true,
            onYes: () => void win.destroy(),
          });
        })
        .then((fn) => (gone ? fn() : (off = fn)))
        .catch(() => undefined);
    } catch {
      // Browser preview.
    }
    return () => {
      gone = true;
      off?.();
    };
  }, [t]);

  // --- Saving and printing ---

  const exportBytes = useCallback(async (from: Tab, only?: string[], report?: { covered: number }) => {
    const present = from.history.present;
    // The serif and monospaced fonts only when edited text is set in them.
    const kinds = new Set<FontKind>(["sans"]);
    for (const list of Object.values(present.marks)) for (const m of list) if (m.type === "textEdit") kinds.add(m.font);
    for (const kind of kinds) {
      if (fonts.current[kind] !== undefined) continue;
      fonts.current[kind] = await ipc.systemFont(kind === "sans" ? undefined : kind).catch(() => null);
    }
    return exportPdf({
      doc: present,
      sources: from.sources,
      sourceBytes,
      images: picturesForExport(),
      font: fonts.current.sans ?? null,
      fonts: { serif: fonts.current.serif ?? null, mono: fonts.current.mono ?? null },
      only,
      report,
    });
  }, []);

  /** "Save" writes over the file this tab was last saved as; the first time, and for "Save as"
   * and saving chosen pages, it asks where. Gives the path written, or null. */
  const saveTab = useCallback(
    async (how: "save" | "saveAs", only?: string[]): Promise<string | null> => {
      const from = live.current.tab;
      if (!from || from.history.present.pages.length === 0 || busy) return null;
      let path = how === "save" && !only ? from.path : null;
      if (!path) {
        const suggested = from.path && !only ? ipc.fileName(from.path) : editedName(from.name, t(only ? "save.pagesSuffix" : "save.suffix"));
        try {
          path = await dialog.save({ defaultPath: from.folder ? `${from.folder}\\${suggested}` : suggested, filters: PDF_FILTER });
        } catch {
          return null;
        }
        if (!path) return null;
        if (!path.toLowerCase().endsWith(".pdf")) path += ".pdf";
      }
      setBusy(true);
      try {
        const report = { covered: 0 };
        const bytes = await exportBytes(from, only, report);
        await ipc.writeFile(path, bytes);
        if (!only) patch({ saved: from.history.present, path, name: ipc.fileName(path), folder: ipc.folderOf(path) }, from.id);
        remember(path);
        const done = t(only ? "save.pagesDone" : "save.done", { name: ipc.fileName(path) });
        notify("ok", report.covered > 0 ? `${done} ${t("save.coveredOnly")}` : done, path);
        return path;
      } catch (e) {
        failed(e instanceof ExportError ? e : "WRITE");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [busy, exportBytes, failed, notify, patch, remember, t],
  );

  const print = useCallback(async () => {
    const from = live.current.tab;
    if (!from || from.history.present.pages.length === 0 || busy) return;
    setBusy(true);
    try {
      const bytes = await exportBytes(from);
      setBusy(false);
      await printPdf(bytes);
    } catch (e) {
      failed(e instanceof ExportError ? e : "PRINT");
    } finally {
      setBusy(false);
    }
  }, [busy, exportBytes, failed]);

  /** Hands the document's file to Catail-SS's queue, saving it first when it has changes. */
  const toCatail = useCallback(async () => {
    const from = live.current.tab;
    if (!from) return;
    let path = isDirty(from) ? null : (from.path ?? (from.openedFrom?.toLowerCase().endsWith(".pdf") ? from.openedFrom : null));
    if (!path) path = await saveTab("save");
    if (!path) return;
    try {
      await ipc.sendToCatail([path]);
      notify("ok", t("save.sent"));
    } catch (e) {
      failed(e);
    }
  }, [failed, notify, saveTab, t]);

  // --- Pictures and signatures ---

  const placePicture = (id: string) => {
    setOptions((o) => ({ ...o, picture: id }));
    setTool("picture");
    setSelected(null);
  };

  const pickPicture = async () => {
    try {
      const path = await dialog.open({ multiple: false, filters: PICTURE_FILTER });
      if (typeof path !== "string") return;
      const mime = mimeOf(path);
      if (!mime) throw new OpenError("UNSUPPORTED");
      placePicture(await addPicture(await ipc.readFile(path), mime));
    } catch (e) {
      failed(e instanceof OpenError ? e : new OpenError("BROKEN"));
    }
  };

  // --- Marks ---

  const pageOfMark = (id: string) => {
    const marks = live.current.tab?.history.present.marks ?? {};
    return Object.keys(marks).find((k) => marks[k].some((m) => m.id === id));
  };
  const selectedMark = useMemo(() => {
    if (!selected || !doc) return null;
    for (const list of Object.values(doc.marks)) {
      const m = list.find((x) => x.id === selected);
      if (m) return m;
    }
    return null;
  }, [doc, selected]);

  /** A changed option also changes the chosen mark, when it has that option. */
  const setOption = (p: Partial<ToolOptions>) => {
    setOptions((o) => ({ ...o, ...p }));
    const m = selectedMark;
    const page = m && pageOfMark(m.id);
    if (!m || !page) return;
    let next: Mark | null = null;
    if (p.color && (m.type === "ink" || m.type === "shape" || m.type === "text" || m.type === "textEdit")) next = { ...m, color: p.color };
    if (p.highlight && m.type === "highlight") next = { ...m, color: p.highlight };
    if (p.width && (m.type === "ink" || m.type === "shape")) next = { ...m, width: p.width };
    if (p.textSize && (m.type === "text" || m.type === "textEdit")) next = { ...m, size: p.textSize };
    if ("fill" in p && m.type === "shape") next = { ...m, fill: p.fill ?? null };
    // A box can become another box, a line an arrow; not a box a line.
    if (p.shape && m.type === "shape" && isLine(p.shape) === isLine(m.shape)) {
      const even = p.shape === "square" || p.shape === "circle";
      const side = Math.max(m.w, m.h);
      next = { ...m, shape: p.shape, ...(even ? { w: side, h: side } : {}) };
    }
    if (next) dispatch({ type: "updateMark", page, mark: next });
  };

  const removeSelected = useCallback(() => {
    const id = live.current.selected;
    if (!id) return false;
    const page = pageOfMark(id);
    if (page) dispatch({ type: "removeMark", page, id });
    setSelected(null);
    return true;
  }, [dispatch]);

  const chooseTool = (next: Tool) => {
    setTool(next);
    setSelected(null);
    setEditing(null);
  };

  const chooseShape = (kind: ShapeKind) => {
    setOptions((o) => ({ ...o, shape: kind }));
    chooseTool("shape");
  };

  // --- Pages and zoom ---

  const showPage = (key: string, smooth = true) =>
    pagesRef.current?.querySelector(`[data-page="${key}"]`)?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });

  const widest = useMemo(() => {
    let w = 0;
    for (const p of pages) {
      const box = tab?.sources[p.source]?.boxes[p.index];
      if (box) w = Math.max(w, shownSize(box, p.rotation).width);
    }
    return w || 595;
  }, [pages, tab?.sources]);

  const currentSize = useMemo(() => {
    const p = pages.find((x) => x.key === tab?.current) ?? pages[0];
    const box = p && tab?.sources[p.source]?.boxes[p.index];
    return box ? shownSize(box, p.rotation) : { width: 595, height: 842 };
  }, [pages, tab?.current, tab?.sources]);

  const hasDoc = pages.length > 0;
  useEffect(() => {
    const el = pagesRef.current;
    if (!el) return;
    const watcher = new ResizeObserver(([entry]) => setPagesSize({ width: entry.contentRect.width, height: (entry.target as HTMLElement).clientHeight }));
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [hasDoc, settings.sidebar, activeId]);

  const fitWidth = pagesSize.width > 0 ? Math.max(0.25, Math.min(3, (pagesSize.width - PAGES_GUTTER) / (widest * PT))) : 1;
  const fitPage =
    pagesSize.width > 0
      ? Math.max(0.1, Math.min(3, (pagesSize.width - PAGES_GUTTER) / (currentSize.width * PT), (pagesSize.height - PAGE_ROOM) / (currentSize.height * PT)))
      : 1;
  const fit: Fit = tab?.fit ?? "width";
  const shownZoom = fit === "width" ? fitWidth : fit === "page" ? fitPage : (tab?.zoom ?? 1);
  const scale = shownZoom * PT;

  const setZoom = useCallback(
    (zoom: number | Fit) => {
      if (zoom === "page") {
        patch({ fit: "page" });
        // A whole page in view: the current one, from its top.
        const key = live.current.tab?.current;
        if (key) requestAnimationFrame(() => showPage(key, false));
      } else if (zoom === "width" || zoom === null) patch({ fit: zoom ?? "width" });
      else patch({ fit: null, zoom });
    },
    [patch],
  );

  const stepZoom = useCallback(
    (dir: 1 | -1) => {
      const from = shownZoom;
      const next = dir > 0 ? ZOOMS.find((z) => z > from + 0.001) : [...ZOOMS].reverse().find((z) => z < from - 0.001);
      setZoom(next ?? from);
    },
    [setZoom, shownZoom],
  );

  // Which page is in view: the one under the scroller's upper third.
  const findCurrent = useCallback(() => {
    const el = pagesRef.current;
    const now = live.current.tab;
    if (!el || !now) return;
    scrolls.current[now.id] = el.scrollTop;
    const line = el.getBoundingClientRect().top + el.clientHeight / 3;
    let found: string | null = null;
    for (const page of el.querySelectorAll<HTMLElement>("[data-page]")) {
      if (page.getBoundingClientRect().top <= line) found = page.dataset.page ?? null;
      else break;
    }
    const current = found ?? now.history.present.pages[0]?.key ?? null;
    if (current !== now.current) patch({ current }, now.id);
  }, [patch]);
  const scrollFrame = useRef(0);
  const onScroll = () => {
    cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = requestAnimationFrame(findCurrent);
  };

  // Ctrl + wheel zooms.
  useEffect(() => {
    const el = pagesRef.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      stepZoom(e.deltaY < 0 ? 1 : -1);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [stepZoom, hasDoc, activeId]);

  // Pages that are gone leave the selection.
  useEffect(() => {
    if (!tab) return;
    const keys = new Set(pages.map((p) => p.key));
    const p: Partial<Tab> = {};
    if (!tab.selection.every((k) => keys.has(k))) p.selection = tab.selection.filter((k) => keys.has(k));
    if (tab.current && !keys.has(tab.current)) p.current = pages[0]?.key ?? null;
    if (Object.keys(p).length > 0) patch(p, tab.id);
  }, [pages, tab, patch]);

  const goToPage = (n: number) => {
    const page = pages[Math.max(1, Math.min(pages.length, Math.round(n))) - 1];
    if (!page) return;
    patch({ current: page.key });
    showPage(page.key);
  };

  const focusPageBox = () => {
    pageInputRef.current?.focus();
    pageInputRef.current?.select();
  };

  // --- Search ---

  const openSearch = () => setSearch((s) => ({ ...s, open: true, focusKey: s.focusKey + 1 }));
  const closeSearch = () => setSearch(closedSearch);

  // Look for the words in every page's own text, a moment after typing stops.
  const query = search.open ? search.query.trim() : "";
  useEffect(() => {
    if (!query || !tab) {
      setSearch((s) => (s.found.length || s.looking ? { ...s, found: [], index: 0, looking: false } : s));
      return;
    }
    let current = true;
    setSearch((s) => ({ ...s, looking: true }));
    const timer = setTimeout(async () => {
      const found: Found[] = [];
      for (const page of tab.history.present.pages) {
        const source = tab.sources[page.source];
        if (!source || source.kind !== "pdf") continue;
        const runs = await textRuns(source, page.index);
        if (!current) return;
        // Text that was edited away is no longer there to find.
        const edits = (tab.history.present.marks[page.key] ?? []).filter((m) => m.type === "textEdit");
        for (const hit of findInPage(page.key, runs, query)) {
          if (hit.parts.some((p) => hiddenBy(runs[p.run], edits))) continue;
          const rects = hit.parts.map((p) => {
            const run = runs[p.run];
            const { textX: _x, ...rect } = runPart(run, p.start, p.end, (s) => measureText(s, run.family, 100));
            return rect;
          });
          found.push({ page: page.key, rects });
        }
      }
      if (!current) return;
      setSearch((s) => ({ ...s, found, index: 0, looking: false }));
      if (found.length > 0) showFound(found[0]);
    }, 160);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // The pages and their edits, not the whole tab: zooming or scrolling must not search again.
  }, [query, tab?.history.present, tab?.sources]);

  /** Scrolls a found place into view, a third of the way down. */
  const showFound = (f: Found) => {
    const el = pagesRef.current;
    const now = live.current.tab;
    const page = now?.history.present.pages.find((p) => p.key === f.page);
    const holder = el?.querySelector<HTMLElement>(`[data-page="${f.page}"]`);
    const box = page && now?.sources[page.source]?.boxes[page.index];
    if (!el || !page || !holder || !box) return;
    const at = shownRect(f.rects[0], box, turn(box.rotate + page.rotation));
    const pageTop = holder.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
    const k = holder.clientWidth / shownSize(box, page.rotation).width;
    el.scrollTo({ top: Math.max(0, pageTop + at.y * k - el.clientHeight / 3), behavior: "smooth" });
  };

  const stepSearch = (by: 1 | -1) => {
    if (search.found.length === 0) return;
    const index = (search.index + by + search.found.length) % search.found.length;
    setSearch((s) => ({ ...s, index }));
    showFound(search.found[index]);
  };

  const hitsByPage = useMemo(() => {
    const out: Record<string, { rect: Rect; current: boolean }[]> = {};
    search.found.forEach((f, i) => {
      for (const rect of f.rects) (out[f.page] ??= []).push({ rect, current: i === search.index });
    });
    return out;
  }, [search.found, search.index]);

  // --- Menus and keys ---

  const deleteSomething = () => {
    if (removeSelected()) return;
    if (tab && tab.selection.length > 0) {
      dispatch({ type: "delete", keys: tab.selection });
      patch({ selection: [] });
    }
  };

  const selectAllPages = () => patch({ selection: pages.map((p) => p.key) });

  const rotatePages = (by: 90 | -90) => {
    if (!tab) return;
    const keys = tab.selection.length > 0 ? tab.selection : tab.current ? [tab.current] : [];
    if (keys.length > 0) dispatch({ type: "rotate", keys, by });
  };

  // What the keys do; the menus show the same shortcuts (lib/shortcuts.ts).
  const commands = useRef<Record<string, () => void>>({});
  commands.current = {
    open: () => void askToOpen("tabs"),
    add: () => void (tab ? askToOpen("append") : askToOpen("tabs")),
    blank: newBlank,
    save: () => void saveTab("save"),
    saveAs: () => void saveTab("saveAs"),
    print: () => void print(),
    closeTab: () => tab && closeTab(tab.id),
    undo: () => dispatch({ type: "undo" }),
    redo: () => dispatch({ type: "redo" }),
    selectAll: selectAllPages,
    find: () => hasDoc && openSearch(),
    findNext: () => (search.open ? stepSearch(1) : hasDoc && openSearch()),
    findPrev: () => search.open && stepSearch(-1),
    goTo: () => hasDoc && focusPageBox(),
    zoomIn: () => hasDoc && stepZoom(1),
    zoomOut: () => hasDoc && stepZoom(-1),
    actualSize: () => hasDoc && setZoom(1),
    fitPage: () => hasDoc && setZoom("page"),
    fitWidth: () => hasDoc && setZoom("width"),
    sidebar: () => update((s) => ({ sidebar: !s.sidebar })),
    nextTab: () => dispatchTabs({ type: "cycle", by: 1 }),
    prevTab: () => dispatchTabs({ type: "cycle", by: -1 }),
    shortcuts: () => setInfo("shortcuts"),
  };

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      const run = (name: string) => {
        e.preventDefault();
        commands.current[name]?.();
      };
      const target = e.target as HTMLElement | null;
      if (document.querySelector(".scrim")) return;
      const k = e.key.toLowerCase();
      // Tabs switch even from a text box.
      if (e.ctrlKey && k === "tab") return run(e.shiftKey ? "prevTab" : "nextTab");
      if (target?.closest?.("input, textarea, select, [contenteditable]")) return;
      if (e.key === "F1") return run("shortcuts");
      if (e.key === "F3") return run(e.shiftKey ? "findPrev" : "findNext");
      if (e.key === "F4") return run("sidebar");
      if (e.ctrlKey && !e.altKey) {
        const byKey: Record<string, string> = {
          z: e.shiftKey ? "redo" : "undo",
          y: "redo",
          s: e.shiftKey ? "saveAs" : "save",
          o: e.shiftKey ? "add" : "open",
          n: "blank",
          p: "print",
          w: "closeTab",
          f: "find",
          g: "goTo",
          a: "selectAll",
          "=": "zoomIn",
          "+": "zoomIn",
          "-": "zoomOut",
          "0": "fitPage",
          "1": "actualSize",
          "2": "fitWidth",
        };
        const name = byKey[k];
        if (name) run(name);
        return;
      }
      if (e.altKey || e.metaKey) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        if (live.current.selected) {
          e.preventDefault();
          removeSelected();
        }
      } else if (e.key === "Escape") {
        if (search.open) closeSearch();
        setSelected(null);
        setTool("select");
      } else if (hasDoc && !e.ctrlKey && TOOL_KEYS[k]) {
        e.preventDefault();
        chooseTool(TOOL_KEYS[k]);
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });

  const toolList: [Tool, ReactNode, string][] = [
    ["select", <MousePointer2 size={17} />, t("tools.select")],
    ["text", <Type size={17} />, t("tools.text")],
    ["editText", <TextCursorInput size={17} />, t("tools.editText")],
    ["pen", <PenLine size={17} />, t("tools.pen")],
    ["highlight", <Highlighter size={17} />, t("tools.highlight")],
  ];

  const item = (label: string, onSelect: () => void, extra: Partial<Extract<MenuItem, { kind: "item" }>> = {}): MenuItem => ({ kind: "item", label, onSelect, ...extra });
  const sep: MenuItem = { kind: "sep" };
  const noDoc = !hasDoc || busy;
  const fileName = (path: string) => ipc.fileName(path);
  const menus: Menu[] = [
    {
      id: "file",
      label: t("menu.file"),
      items: [
        item(t("file.openMenu"), commands.current.open, { shortcut: KEYS.open, icon: <FolderOpen size={14} />, disabled: busy }),
        item(t("file.addMenu"), commands.current.add, { shortcut: KEYS.add, disabled: noDoc }),
        item(t("file.blank"), newBlank, { shortcut: KEYS.blank }),
        {
          kind: "sub",
          label: t("file.recent"),
          items:
            settings.recent.length === 0
              ? [{ kind: "note", label: t("file.recentNone") }]
              : [
                  ...settings.recent.map((path) => item(fileName(path), () => void openPaths([path], "tabs"))),
                  sep,
                  item(t("file.recentClear"), () => update({ recent: [] })),
                ],
        },
        sep,
        item(t("file.save"), commands.current.save, { shortcut: KEYS.save, icon: <Save size={14} />, disabled: noDoc }),
        item(t("file.saveAsMenu"), commands.current.saveAs, { shortcut: KEYS.saveAs, disabled: noDoc }),
        item(t("file.extractMenu"), () => tab && void saveTab("saveAs", tab.selection), { disabled: noDoc || !tab?.selection.length }),
        sep,
        item(t("file.printMenu"), commands.current.print, { shortcut: KEYS.print, disabled: noDoc }),
        ...(catail ? [item(t("save.toCatail"), () => void toCatail(), { disabled: noDoc })] : []),
        sep,
        item(t("file.closeTab"), commands.current.closeTab, { shortcut: KEYS.closeTab, disabled: !tab }),
        item(t("file.closeWindow"), () => void getCurrentWindow().close().catch(() => undefined), { shortcut: "Alt+F4" }),
      ],
    },
    {
      id: "edit",
      label: t("menu.edit"),
      items: [
        item(t("edit.undoPlain"), commands.current.undo, { shortcut: KEYS.undo, disabled: !tab?.history.past.length }),
        item(t("edit.redoPlain"), commands.current.redo, { shortcut: KEYS.redo, disabled: !tab?.history.future.length }),
        sep,
        item(t("edit.delete"), deleteSomething, { shortcut: KEYS.delete, disabled: !selected && !tab?.selection.length }),
        item(t("edit.selectAll"), selectAllPages, { shortcut: KEYS.selectAll, disabled: !hasDoc }),
        sep,
        item(t("edit.findMenu"), commands.current.find, { shortcut: KEYS.find, disabled: !hasDoc }),
        item(t("view.goToMenu"), commands.current.goTo, { shortcut: KEYS.goTo, disabled: !hasDoc }),
      ],
    },
    {
      id: "view",
      label: t("menu.view"),
      items: [
        item(t("view.zoomIn"), commands.current.zoomIn, { shortcut: KEYS.zoomIn, disabled: !hasDoc }),
        item(t("view.zoomOut"), commands.current.zoomOut, { shortcut: KEYS.zoomOut, disabled: !hasDoc }),
        item(t("view.actualSize"), commands.current.actualSize, { shortcut: KEYS.actualSize, disabled: !hasDoc, checked: hasDoc && fit === null && tab?.zoom === 1 }),
        item(t("view.fitPage"), commands.current.fitPage, { shortcut: KEYS.fitPage, disabled: !hasDoc, checked: hasDoc && fit === "page" }),
        item(t("view.fit"), commands.current.fitWidth, { shortcut: KEYS.fitWidth, disabled: !hasDoc, checked: hasDoc && fit === "width" }),
        sep,
        item(t("pages.rotateRight"), () => rotatePages(90), { disabled: !hasDoc }),
        item(t("pages.rotateLeft"), () => rotatePages(-90), { disabled: !hasDoc }),
        sep,
        item(t("view.sidebar"), commands.current.sidebar, { shortcut: KEYS.sidebar, checked: settings.sidebar }),
        {
          kind: "sub",
          label: t("app.theme"),
          items: [
            ...CAT_THEMES.map((cat) => item(t(`cats.${cat}`), () => update({ cat, followStudio: false }), { checked: settings.cat === cat })),
            sep,
            item(t("app.follow"), () => update((s) => ({ followStudio: !s.followStudio })), { checked: settings.followStudio }),
          ],
        },
        {
          kind: "sub",
          label: t("app.language"),
          items: LANGUAGES.map(([code, name]) => item(name, () => update({ lang: code, followStudio: false }), { checked: lang === code })),
        },
      ],
    },
    {
      id: "tools",
      label: t("menu.tools"),
      items: [
        ...toolList.map(([id, , label]) => item(label, () => chooseTool(id), { shortcut: KEYS[id as keyof typeof KEYS], checked: tool === id, disabled: !hasDoc })),
        {
          kind: "sub",
          label: t("tools.shapes"),
          disabled: !hasDoc,
          items: SHAPE_KINDS.map((kind) =>
            item(t(`shapes.${kind}`), () => chooseShape(kind), { icon: <ShapeIcon kind={kind} size={14} />, checked: tool === "shape" && options.shape === kind }),
          ),
        },
        item(t("tools.whiteout"), () => chooseTool("whiteout"), { shortcut: KEYS.whiteout, checked: tool === "whiteout", disabled: !hasDoc }),
        sep,
        item(t("tools.signatureMenu"), () => setSigning(true), { disabled: !hasDoc }),
        item(t("tools.imageMenu"), () => void pickPicture(), { disabled: !hasDoc }),
      ],
    },
    {
      id: "help",
      label: t("menu.help"),
      items: [
        item(t("help.shortcutsMenu"), () => setInfo("shortcuts"), { shortcut: KEYS.shortcuts }),
        item(t("help.website"), () => void ipc.openWebsite(lang === "en").catch(failed)),
        sep,
        item(t("help.aboutMenu"), () => setInfo("about")),
      ],
    },
  ];

  // --- Drawing ---

  const numberOf = (key: string | null) => (key ? pages.findIndex((p) => p.key === key) + 1 : 0);
  const toolButton = (id: Tool, icon: ReactNode, label: string) => (
    <button
      key={id}
      className={`btn btn--ghost btn--icon tool${tool === id ? " is-on" : ""}`}
      aria-pressed={tool === id}
      onClick={() => chooseTool(id)}
      data-label={`${label} (${KEYS[id as keyof typeof KEYS]})`}
      aria-label={label}
      disabled={!hasDoc}
    >
      {icon}
    </button>
  );

  const optionTool: Tool | null =
    tool === "select" && selectedMark
      ? selectedMark.type === "ink"
        ? "pen"
        : selectedMark.type === "textEdit"
          ? "text"
          : selectedMark.type === "image" || selectedMark.type === "whiteout"
            ? null
            : (selectedMark.type as Tool)
      : tool;
  const shownOptions = {
    color: selectedMark && "color" in selectedMark && selectedMark.type !== "highlight" ? selectedMark.color : options.color,
    highlight: selectedMark?.type === "highlight" ? selectedMark.color : options.highlight,
    width: selectedMark && "width" in selectedMark ? selectedMark.width : options.width,
    textSize: selectedMark?.type === "text" || selectedMark?.type === "textEdit" ? selectedMark.size : options.textSize,
    shape: selectedMark?.type === "shape" ? selectedMark.shape : options.shape,
    fill: selectedMark?.type === "shape" ? selectedMark.fill : options.fill,
  };
  const zoomValue = fit === "width" || fit === "page" ? fit : String(shownZoom);

  return (
    <div className="shell">
      <MenuBar menus={menus} />
      {state.tabs.length > 0 && (
        <div ref={tabbarRef}>
          <TabBar
            tabs={state.tabs.map((x) => ({ id: x.id, name: x.name, dirty: isDirty(x) }))}
            active={state.active}
            t={t}
            onActivate={(id) => dispatchTabs({ type: "activate", id })}
            onClose={closeTab}
            onMove={(id, to) => dispatchTabs({ type: "move", id, to })}
            onTearOff={(id) => void tearOff(id)}
            onNew={() => void askToOpen("tabs")}
          />
        </div>
      )}
      <header className="top">
        <div className="brand">
          <span className="brand__logo" role="img" aria-label="Catail Studio" />
          <h1>PDF</h1>
        </div>
        <div className="group">
          <button className="btn btn--small" onClick={() => void askToOpen("tabs")} disabled={busy} data-label={`${t("file.openHint")} (${KEYS.open})`}>
            <FolderOpen size={15} /> {t("file.open")}
          </button>
          <button className="btn btn--small" onClick={() => void askToOpen("append")} disabled={busy || !hasDoc} data-label={t("file.addHint")}>
            <ListPlus size={15} /> {t("file.add")}
          </button>
          <button className="btn btn--small btn--accent" onClick={() => void saveTab("save")} disabled={busy || !hasDoc} data-label={KEYS.save}>
            <Save size={15} /> {t("file.save")}
          </button>
        </div>
        <div className="group group--tools" role="toolbar" aria-label={t("tools.label")}>
          {toolList.map(([id, icon, label]) => toolButton(id, icon, label))}
          <ShapePicker kind={options.shape} on={tool === "shape"} disabled={!hasDoc} t={t} onPick={chooseShape} />
          {toolButton("whiteout", <Eraser size={17} />, t("tools.whiteout"))}
          <span className="divider" />
          <button className="btn btn--ghost btn--icon tool" onClick={() => setSigning(true)} disabled={!hasDoc} data-label={t("tools.signature")} aria-label={t("tools.signature")}>
            <Signature size={17} />
          </button>
          <button className="btn btn--ghost btn--icon tool" onClick={() => void pickPicture()} disabled={!hasDoc} data-label={t("tools.image")} aria-label={t("tools.image")}>
            <ImagePlus size={17} />
          </button>
        </div>
        <div className="group">
          <button className="btn btn--ghost btn--icon" onClick={() => dispatch({ type: "undo" })} disabled={!tab?.history.past.length} data-label={t("edit.undo")} aria-label={t("edit.undo")}>
            <Undo2 size={17} />
          </button>
          <button className="btn btn--ghost btn--icon" onClick={() => dispatch({ type: "redo" })} disabled={!tab?.history.future.length} data-label={t("edit.redo")} aria-label={t("edit.redo")}>
            <Redo2 size={17} />
          </button>
        </div>
        <div className="top__end">
          <ThemeMenu settings={settings} t={t} onChange={update} />
        </div>
      </header>

      {hasDoc && tab && (
        <div className="options">
          <div className="options__tool">
            {tool === "picture" && (
              <span className="hint">
                {t("tools.pictureHint")}
                <button className="btn btn--ghost btn--small" onClick={() => chooseTool("select")}>
                  <X size={14} /> {t("action.cancel")}
                </button>
              </span>
            )}
            {optionTool === "shape" && (
              <div className="segmented segmented--shapes" role="radiogroup" aria-label={t("tools.shapes")}>
                {SHAPE_KINDS.filter((k) => selectedMark?.type !== "shape" || isLine(k) === isLine(selectedMark.shape)).map((k) => (
                  <button key={k} role="radio" aria-checked={shownOptions.shape === k} className={shownOptions.shape === k ? "is-on" : undefined} onClick={() => setOption({ shape: k })} aria-label={t(`shapes.${k}`)} data-label={t(`shapes.${k}`)}>
                    <ShapeIcon kind={k} size={16} />
                  </button>
                ))}
              </div>
            )}
            {(optionTool === "pen" || optionTool === "shape" || optionTool === "text") && (
              <div className="swatches" role="radiogroup" aria-label={t(optionTool === "shape" ? "options.stroke" : "options.color")}>
                {optionTool === "shape" && <span className="muted swatches__label">{t("options.stroke")}</span>}
                {INKS.map((c) => (
                  <button key={c} role="radio" aria-checked={shownOptions.color === c} aria-label={c} className={`ink${shownOptions.color === c ? " is-on" : ""}`} style={{ background: c }} onClick={() => setOption({ color: c })} />
                ))}
              </div>
            )}
            {optionTool === "shape" && !isLine(shownOptions.shape) && (
              <div className="swatches" role="radiogroup" aria-label={t("options.fill")}>
                <span className="muted swatches__label">{t("options.fill")}</span>
                {FILLS.map((c) => (
                  <button
                    key={c ?? "none"}
                    role="radio"
                    aria-checked={shownOptions.fill === c}
                    aria-label={c ?? t("options.noFill")}
                    data-label={c ? undefined : t("options.noFill")}
                    className={`ink${c ? "" : " ink--none"}${shownOptions.fill === c ? " is-on" : ""}`}
                    style={c ? { background: c } : undefined}
                    onClick={() => setOption({ fill: c })}
                  />
                ))}
              </div>
            )}
            {optionTool === "highlight" && (
              <div className="swatches" role="radiogroup" aria-label={t("options.color")}>
                {HIGHLIGHTS.map((c) => (
                  <button key={c} role="radio" aria-checked={shownOptions.highlight === c} aria-label={c} className={`ink${shownOptions.highlight === c ? " is-on" : ""}`} style={{ background: c }} onClick={() => setOption({ highlight: c })} />
                ))}
              </div>
            )}
            {(optionTool === "pen" || optionTool === "shape") && (
              <div className="segmented" aria-label={t("options.width")}>
                {WIDTHS.map((w) => (
                  <button key={w} className={shownOptions.width === w ? "is-on" : undefined} onClick={() => setOption({ width: w })} aria-label={`${w} pt`}>
                    <i className="stroke" style={{ height: Math.max(1.5, w * 0.9) }} />
                  </button>
                ))}
              </div>
            )}
            {optionTool === "text" && (
              <label className="field">
                <span className="muted">{t("options.size")}</span>
                <select value={shownOptions.textSize} onChange={(e) => setOption({ textSize: Number(e.target.value) })}>
                  {/* Edited text keeps its own size, which may not be one of the usual ones. */}
                  {(TEXT_SIZES.includes(shownOptions.textSize) ? TEXT_SIZES : [...TEXT_SIZES, shownOptions.textSize].sort((a, b) => a - b)).map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {tool === "select" && !selectedMark && <span className="muted">{t("tools.selectHint")}</span>}
            {tool === "whiteout" && <span className="muted">{t("tools.whiteoutHint")}</span>}
            {tool === "editText" && <span className="muted">{t("tools.editTextHint")}</span>}
            {tool === "select" && selectedMark?.type === "textEdit" && <span className="muted">{t("tools.editedHint")}</span>}
          </div>
          <div className="options__view">
            <label className="page-of muted">
              <span>{t("pages.pageLabel")}</span>
              <input
                ref={pageInputRef}
                className="page-of__box"
                inputMode="numeric"
                aria-label={t("view.goTo")}
                value={pageBox ?? String(numberOf(tab.current) || 1)}
                onFocus={(e) => {
                  setPageBox(e.target.value);
                  e.target.select();
                }}
                onChange={(e) => setPageBox(e.target.value.replace(/\D/g, ""))}
                onBlur={() => setPageBox(null)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    if (pageBox) goToPage(Number(pageBox));
                    e.currentTarget.blur();
                  } else if (e.key === "Escape") e.currentTarget.blur();
                }}
              />
              <span>/ {pages.length}</span>
            </label>
            <button className="btn btn--ghost btn--icon btn--small" onClick={() => stepZoom(-1)} data-label={`${t("view.zoomOut")} (${KEYS.zoomOut})`} aria-label={t("view.zoomOut")}>
              <ZoomOut size={16} />
            </button>
            <select
              className="zoom"
              aria-label={t("view.zoom")}
              value={zoomValue}
              onChange={(e) => {
                const v = e.target.value;
                setZoom(v === "width" || v === "page" ? v : Number(v));
              }}
            >
              <option value="page">{t("view.fitPage")}</option>
              <option value="width">{t("view.fit")}</option>
              {(fit === null && !ZOOM_PRESETS.includes(shownZoom) ? [...ZOOM_PRESETS, shownZoom].sort((a, b) => a - b) : ZOOM_PRESETS).map((z) => (
                <option key={z} value={String(z)}>
                  {Math.round(z * 100)}%
                </option>
              ))}
            </select>
            {fit !== null && <span className="zoom__now muted">{Math.round(shownZoom * 100)}%</span>}
            <button className="btn btn--ghost btn--icon btn--small" onClick={() => stepZoom(1)} data-label={`${t("view.zoomIn")} (${KEYS.zoomIn})`} aria-label={t("view.zoomIn")}>
              <ZoomIn size={16} />
            </button>
            <button className={`btn btn--ghost btn--icon btn--small${fit === "width" ? " is-on" : ""}`} onClick={() => setZoom("width")} data-label={`${t("view.fit")} (${KEYS.fitWidth})`} aria-label={t("view.fit")} aria-pressed={fit === "width"}>
              <MoveHorizontal size={16} />
            </button>
          </div>
        </div>
      )}

      {hasDoc && tab && doc ? (
        <div className="workspace">
          {settings.sidebar && (
            <Sidebar
              key={tab.id}
              pages={doc.pages}
              sources={tab.sources}
              marks={doc.marks}
              selection={tab.selection}
              current={tab.current}
              t={t}
              onSelection={(selection) => patch({ selection })}
              onShow={showPage}
              onMove={(keys, to) => dispatch({ type: "move", keys, to })}
              onRotate={(by) => dispatch({ type: "rotate", keys: tab.selection, by })}
              onDuplicate={() => dispatch({ type: "duplicate", keys: tab.selection })}
              onDelete={() => {
                dispatch({ type: "delete", keys: tab.selection });
                patch({ selection: [] });
              }}
              onBlank={addBlankPage}
              onExtract={() => void saveTab("saveAs", tab.selection)}
            />
          )}
          <div className="pages-area">
            {search.open && (
              <SearchBar
                query={search.query}
                index={search.index}
                count={search.found.length}
                looking={search.looking}
                focusKey={search.focusKey}
                t={t}
                onQuery={(q) => setSearch((s) => ({ ...s, query: q }))}
                onStep={stepSearch}
                onClose={closeSearch}
              />
            )}
            <main
              key={tab.id}
              className={`pages tool-is-${tool}`}
              ref={pagesRef}
              onScroll={onScroll}
              onPointerDown={(e) => e.target === e.currentTarget && setSelected(null)}
            >
              {doc.pages.map((page, i) => {
                const source = tab.sources[page.source];
                if (!source) return null;
                return (
                  <PageView
                    key={page.key}
                    page={page}
                    source={source}
                    number={i + 1}
                    marks={doc.marks[page.key] ?? []}
                    scale={scale}
                    tool={tool}
                    options={options}
                    selected={selected}
                    editing={editing}
                    hits={hitsByPage[page.key]}
                    dispatch={dispatch}
                    onSelect={setSelected}
                    onEdit={setEditing}
                    onPicturePlaced={(id) => {
                      setTool("select");
                      setSelected(id);
                    }}
                  />
                );
              })}
            </main>
          </div>
        </div>
      ) : (
        <main className={`empty${dragging ? " is-dragging" : ""}`}>
          <div className="empty__cat" aria-hidden="true">
            <span className="empty__head" />
            <span className="empty__front" />
          </div>
          <h2>{t("empty.title")}</h2>
          <p className="muted">{t("empty.body")}</p>
          <div className="empty__actions">
            <button className="btn btn--accent" onClick={() => void askToOpen("tabs")} disabled={busy}>
              <FolderOpen size={16} /> {t("file.open")}
            </button>
            <button className="btn" onClick={newBlank}>
              <FilePlus2 size={16} /> {t("empty.blank")}
            </button>
          </div>
          {settings.recent.length > 0 && (
            <div className="empty__recent">
              <span className="muted">{t("file.recent")}</span>
              {settings.recent.slice(0, 5).map((path) => (
                <button key={path} className="linkish" title={path} onClick={() => void openPaths([path], "tabs")}>
                  {fileName(path)}
                </button>
              ))}
            </div>
          )}
          <p className="empty__note muted">{t("empty.private")}</p>
        </main>
      )}

      {hasDoc && dragging && (
        <div className="dropping" aria-hidden="true">
          <span>{t("open.dropToAdd")}</span>
        </div>
      )}
      {busy && <div className="busy" aria-live="polite">{t("app.working")}</div>}

      {signing && (
        <SignaturePad
          t={t}
          onCancel={() => setSigning(false)}
          onDone={(png) => {
            setSigning(false);
            void addPicture(png, "image/png").then(placePicture).catch(failed);
          }}
        />
      )}
      {info === "shortcuts" && <ShortcutsDialog t={t} onClose={() => setInfo(null)} />}
      {info === "about" && <AboutDialog t={t} version={version} onClose={() => setInfo(null)} onWebsite={() => void ipc.openWebsite(lang === "en").catch(failed)} />}
      {confirm && <ConfirmDialog request={confirm} cancel={t("action.cancel")} onClose={() => setConfirm(null)} />}
      {toast && (
        <div key={toast.key} className={`toast toast--${toast.kind}`} role="status">
          <span>{toast.text}</span>
          {toast.path && (
            <span className="toast__actions">
              <button className="btn btn--small" onClick={() => void ipc.revealInFolder(toast.path!).catch(failed)}>
                <FolderSearch size={14} /> {t("save.reveal")}
              </button>
              {catail && (
                <button
                  className="btn btn--small"
                  onClick={() => {
                    const path = toast.path!;
                    setToast(null);
                    void ipc
                      .sendToCatail([path])
                      .then(() => notify("ok", t("save.sent")))
                      .catch(failed);
                  }}
                >
                  {t("save.toCatail")}
                </button>
              )}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
