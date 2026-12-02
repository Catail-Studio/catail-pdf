// Catail PDF's one window: a toolbar, the page list on the left and the pages themselves, one
// under the other. The document lives in the undo reducer (lib/model.ts); file bytes and pdf.js
// live in lib/files.ts.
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
  Square,
  TextCursorInput,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { ConfirmDialog, type ConfirmRequest } from "./components/ConfirmDialog";
import { PageView, type Editing, type Tool, type ToolOptions } from "./components/PageView";
import { Sidebar } from "./components/Sidebar";
import { SignaturePad } from "./components/SignaturePad";
import { ThemeMenu } from "./components/ThemeMenu";
import { translate } from "./i18n";
import { isCatTheme, wearCat } from "./lib/cats";
import { ExportError, exportPdf } from "./lib/exportPdf";
import { OpenError, addPicture, blankSource, forget, mimeOf, openBytes, picturesForExport, sourceBytes } from "./lib/files";
import * as ipc from "./lib/ipc";
import { editedName, reduce, shownSize, startHistory, type Action, type Doc, type FontKind, type Mark, type Page, type Source } from "./lib/model";
import { load, save, type Settings } from "./lib/settings";

const POLL_MS = 3000;
const INKS = ["#1b1b1b", "#d92d20", "#1d4ed8", "#15803d", "#c9507f"];
const HIGHLIGHTS = ["#ffe14d", "#7ee08a", "#7cc8ff", "#ff9ecb"];
const WIDTHS = [1, 2, 4, 8];
const TEXT_SIZES = [10, 12, 14, 18, 24, 32, 48];
const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
/** Points to CSS pixels at 100 %. */
const PT = 96 / 72;
/** Room beside the widest page inside the scroller (its padding is already left out). */
const PAGES_GUTTER = 24;
const PDF_FILTER = [{ name: "PDF", extensions: ["pdf"] }];
const OPEN_FILTER = [{ name: "PDF / PNG / JPG", extensions: ["pdf", "png", "jpg", "jpeg"] }];
const PICTURE_FILTER = [{ name: "PNG / JPG", extensions: ["png", "jpg", "jpeg"] }];

type Toast = { kind: "ok" | "error"; text: string; key: number; path?: string };
type Opening = "replace" | "append" | "auto";

const errorCode = (e: unknown) =>
  e instanceof OpenError || e instanceof ExportError ? e.code : typeof e === "string" && /^[A-Z_]+$/.test(e) ? e : "UNKNOWN";

export function App() {
  const [settings, setSettings] = useState<Settings>(load);
  const lang = settings.lang;
  const t = useCallback((key: string, vars?: Record<string, string | number>) => translate(lang, key, vars), [lang]);

  const [history, dispatchHistory] = useReducer(reduce, undefined, () => startHistory());
  const doc = history.present;
  const [sources, setSources] = useState<Record<string, Source>>({});
  const [name, setName] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [saved, setSaved] = useState<Doc>(doc);

  const [tool, setTool] = useState<Tool>("select");
  const [options, setOptions] = useState<ToolOptions>({ color: INKS[0], highlight: HIGHLIGHTS[0], width: 2, textSize: 14, picture: null });
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [fit, setFit] = useState(true);
  const [pagesWidth, setPagesWidth] = useState(0);

  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [signing, setSigning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [catail, setCatail] = useState(false);

  const pagesRef = useRef<HTMLElement>(null);
  /** Windows fonts for saving, read once each. */
  const fonts = useRef<Partial<Record<FontKind, Uint8Array | null>>>({});

  const dirty = doc.pages.length > 0 && doc !== saved;
  // The latest state, for handlers registered once (events, keys, closing).
  const live = useRef({ doc, sources, dirty, selected, editing });
  live.current = { doc, sources, dirty, selected, editing };

  const dispatch = useCallback((action: Action) => dispatchHistory(action), []);

  const update = (patch: Partial<Settings>) =>
    setSettings((s) => {
      const next = { ...s, ...patch };
      save(next);
      return next;
    });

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
        const patch: Partial<Settings> = {};
        if (look.cat && isCatTheme(look.cat) && look.cat !== settings.cat) patch.cat = look.cat;
        const l = look.language ? (look.language.startsWith("tr") ? "tr" : "en") : null;
        if (l && l !== settings.lang) patch.lang = l;
        if (Object.keys(patch).length > 0) update(patch);
      } catch {
        // Outside the app.
      }
    };
    void follow();
    const timer = setInterval(follow, POLL_MS);
    return () => clearInterval(timer);
  }, [settings.followStudio, settings.cat, settings.lang]);

  const notify = useCallback((kind: Toast["kind"], text: string, path?: string) => setToast({ kind, text, path, key: Date.now() }), []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.path ? 9000 : toast.kind === "error" ? 7000 : 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  const failed = useCallback((e: unknown) => notify("error", t(`error.${errorCode(e)}`)), [notify, t]);

  // The window's title names the file and shows unsaved changes.
  useEffect(() => {
    const title = name ? `${dirty ? "• " : ""}${name} — Catail PDF` : "Catail PDF";
    document.title = title;
    void getCurrentWindow().setTitle(title).catch(() => undefined);
  }, [name, dirty]);

  // --- Opening ---

  const openPaths = useCallback(
    async (paths: string[], how: Opening) => {
      if (paths.length === 0) return;
      setBusy(true);
      const opened: { source: Source; pages: Page[] }[] = [];
      let problem: unknown = null;
      for (const path of paths) {
        const fileName = ipc.fileName(path);
        try {
          if (!fileName.toLowerCase().endsWith(".pdf") && !mimeOf(fileName)) throw new OpenError("UNSUPPORTED");
          const bytes = await ipc.readFile(path);
          opened.push(await openBytes(fileName, path, bytes));
        } catch (e) {
          problem = e instanceof OpenError ? e : typeof e === "string" && e === "UNSUPPORTED" ? new OpenError("UNSUPPORTED") : new OpenError("BROKEN");
        }
      }
      setBusy(false);
      if (problem) failed(problem);
      if (opened.length === 0) return;

      const before = live.current;
      const replace = how === "replace" || (how === "auto" && before.doc.pages.length === 0);
      const newSources = Object.fromEntries(opened.map((o) => [o.source.id, o.source]));
      const newPages = opened.flatMap((o) => o.pages);
      if (replace) {
        forget(Object.keys(before.sources));
        const fresh: Doc = { pages: newPages, marks: {} };
        setSources(newSources);
        dispatchHistory({ type: "reset", doc: fresh });
        setSaved(fresh);
        setName(opened[0].source.name);
        setFolder(opened[0].source.path ? ipc.folderOf(opened[0].source.path) : null);
        setSelection([]);
        setSelected(null);
        setEditing(null);
        setCurrent(newPages[0]?.key ?? null);
        pagesRef.current?.scrollTo({ top: 0 });
      } else {
        setSources((s) => ({ ...s, ...newSources }));
        dispatchHistory({ type: "addPages", pages: newPages });
        notify("ok", t("open.added", { count: newPages.length }));
        // Show where the new pages begin.
        requestAnimationFrame(() =>
          pagesRef.current?.querySelector(`[data-page="${newPages[0].key}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" }),
        );
      }
    },
    [failed, notify, t],
  );

  const askToOpen = useCallback(async (how: "replace" | "append") => {
    let picked: string | string[] | null = null;
    try {
      picked = await dialog.open({ multiple: true, filters: OPEN_FILTER });
    } catch {
      return;
    }
    const paths = picked === null ? [] : Array.isArray(picked) ? picked : [picked];
    if (paths.length === 0) return;
    if (how === "replace" && live.current.dirty) {
      setConfirm({
        title: t("confirm.replaceTitle"),
        body: t("confirm.replaceBody"),
        action: t("confirm.replaceAction"),
        danger: true,
        onYes: () => void openPaths(paths, "replace"),
      });
      return;
    }
    void openPaths(paths, how);
  }, [openPaths, t]);

  const startBlank = () => {
    const { source, page } = blankSource(t("pages.blankName"));
    setSources((s) => ({ ...s, [source.id]: source }));
    if (doc.pages.length === 0) {
      const fresh: Doc = { pages: [page], marks: {} };
      dispatchHistory({ type: "reset", doc: fresh });
      setName(t("pages.untitled"));
      setFolder(null);
      // A new blank document counts as unsaved.
      setSaved({ pages: [], marks: {} });
      setCurrent(page.key);
      return;
    }
    // After the chosen pages, or else after the page in view.
    const anchors = selection.length ? selection : current ? [current] : [];
    const at = anchors.length ? Math.max(...anchors.map((k) => doc.pages.findIndex((p) => p.key === k))) + 1 : doc.pages.length;
    dispatch({ type: "addPages", pages: [page], at });
    setSelection([page.key]);
    requestAnimationFrame(() => showPage(page.key));
  };

  // Files from the start, from a second launch, and dropped on the window. Show the window once
  // the first frame is painted, so it never flashes empty.
  useEffect(() => {
    requestAnimationFrame(() => void getCurrentWindow().show().catch(() => undefined));
    void ipc
      .takeStartupFiles()
      .then((files) => openPaths(files, "auto"))
      .catch(() => undefined);
    void ipc.catailInstalled().then(setCatail).catch(() => undefined);

    const offs: (() => void)[] = [];
    let gone = false;
    const keep = (p: Promise<() => void>) =>
      p.then((off) => (gone ? off() : offs.push(off))).catch(() => undefined);
    keep(ipc.onOpenFiles((paths) => void openPaths(paths, "auto")));
    try {
      keep(
        getCurrentWebview().onDragDropEvent((e) => {
          const p = e.payload;
          if (p.type === "enter" || p.type === "over") setDragging(true);
          else if (p.type === "leave") setDragging(false);
          else if (p.type === "drop") {
            setDragging(false);
            void openPaths(p.paths, "auto");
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
  }, [openPaths]);

  // Closing with unsaved changes asks first.
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    try {
      const win = getCurrentWindow();
      win
        .onCloseRequested((e) => {
          if (!live.current.dirty) return;
          e.preventDefault();
          setConfirm({
            title: t("confirm.closeTitle"),
            body: t("confirm.closeBody"),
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

  // --- Saving ---

  const saveAs = useCallback(
    async (only?: string[]) => {
      const state = live.current;
      if (state.doc.pages.length === 0 || busy) return;
      const base = name ?? t("pages.untitled");
      const suggested = editedName(base, t(only ? "save.pagesSuffix" : "save.suffix"));
      let path: string | null = null;
      try {
        path = await dialog.save({ defaultPath: folder ? `${folder}\\${suggested}` : suggested, filters: PDF_FILTER });
      } catch {
        return;
      }
      if (!path) return;
      if (!path.toLowerCase().endsWith(".pdf")) path += ".pdf";
      setBusy(true);
      try {
        // The serif and monospaced fonts only when edited text is set in them.
        const kinds = new Set<FontKind>(["sans"]);
        for (const list of Object.values(state.doc.marks)) for (const m of list) if (m.type === "textEdit") kinds.add(m.font);
        for (const kind of kinds) {
          if (fonts.current[kind] !== undefined) continue;
          fonts.current[kind] = await ipc.systemFont(kind === "sans" ? undefined : kind).catch(() => null);
        }
        const report = { covered: 0 };
        const bytes = await exportPdf({
          doc: state.doc,
          sources: state.sources,
          sourceBytes,
          images: picturesForExport(),
          font: fonts.current.sans ?? null,
          fonts: { serif: fonts.current.serif ?? null, mono: fonts.current.mono ?? null },
          only,
          report,
        });
        await ipc.writeFile(path, bytes);
        if (!only) {
          setSaved(state.doc);
          setName(ipc.fileName(path));
          setFolder(ipc.folderOf(path));
        }
        const done = t(only ? "save.pagesDone" : "save.done", { name: ipc.fileName(path) });
        notify("ok", report.covered > 0 ? `${done} ${t("save.coveredOnly")}` : done, path);
      } catch (e) {
        failed(e instanceof ExportError ? e : "WRITE");
      } finally {
        setBusy(false);
      }
    },
    [busy, failed, folder, name, notify, t],
  );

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

  const pageOfMark = (id: string) => Object.keys(live.current.doc.marks).find((k) => live.current.doc.marks[k].some((m) => m.id === id));
  const selectedMark = useMemo(() => {
    if (!selected) return null;
    for (const list of Object.values(doc.marks)) {
      const m = list.find((x) => x.id === selected);
      if (m) return m;
    }
    return null;
  }, [doc.marks, selected]);

  /** A changed option also changes the chosen mark, when it has that option. */
  const setOption = (patch: Partial<ToolOptions>) => {
    setOptions((o) => ({ ...o, ...patch }));
    const m = selectedMark;
    const page = m && pageOfMark(m.id);
    if (!m || !page) return;
    let next: Mark | null = null;
    if (patch.color && (m.type === "ink" || m.type === "rect" || m.type === "text" || m.type === "textEdit")) next = { ...m, color: patch.color };
    if (patch.highlight && m.type === "highlight") next = { ...m, color: patch.highlight };
    if (patch.width && (m.type === "ink" || m.type === "rect")) next = { ...m, width: patch.width };
    if (patch.textSize && (m.type === "text" || m.type === "textEdit")) next = { ...m, size: patch.textSize };
    if (next) dispatch({ type: "updateMark", page, mark: next });
  };

  const removeSelected = useCallback(() => {
    const id = live.current.selected;
    if (!id) return;
    const page = Object.keys(live.current.doc.marks).find((k) => live.current.doc.marks[k].some((m) => m.id === id));
    if (page) dispatch({ type: "removeMark", page, id });
    setSelected(null);
  }, [dispatch]);

  const chooseTool = (next: Tool) => {
    setTool(next);
    setSelected(null);
    setEditing(null);
  };

  // --- Pages and zoom ---

  const showPage = (key: string) =>
    pagesRef.current?.querySelector(`[data-page="${key}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });

  const widest = useMemo(() => {
    let w = 0;
    for (const p of doc.pages) {
      const box = sources[p.source]?.boxes[p.index];
      if (box) w = Math.max(w, shownSize(box, p.rotation).width);
    }
    return w || 595;
  }, [doc.pages, sources]);

  useEffect(() => {
    const el = pagesRef.current;
    if (!el) return;
    const watcher = new ResizeObserver(([entry]) => setPagesWidth(entry.contentRect.width));
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [doc.pages.length > 0]);

  const fitZoom = pagesWidth > 0 ? Math.max(0.25, Math.min(3, (pagesWidth - PAGES_GUTTER) / (widest * PT))) : 1;
  const shownZoom = fit ? fitZoom : zoom;
  const scale = shownZoom * PT;

  const stepZoom = useCallback(
    (dir: 1 | -1) => {
      const from = fit ? fitZoom : zoom;
      const next = dir > 0 ? ZOOMS.find((z) => z > from + 0.001) : [...ZOOMS].reverse().find((z) => z < from - 0.001);
      setZoom(next ?? from);
      setFit(false);
    },
    [fit, fitZoom, zoom],
  );

  // Which page is in view: the one under the scroller's upper third.
  const findCurrent = useCallback(() => {
    const el = pagesRef.current;
    if (!el) return;
    const line = el.getBoundingClientRect().top + el.clientHeight / 3;
    let found: string | null = null;
    for (const page of el.querySelectorAll<HTMLElement>("[data-page]")) {
      if (page.getBoundingClientRect().top <= line) found = page.dataset.page ?? null;
      else break;
    }
    setCurrent(found ?? live.current.doc.pages[0]?.key ?? null);
  }, []);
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
  }, [stepZoom, doc.pages.length > 0]);

  // Pages that are gone leave the selection.
  useEffect(() => {
    const keys = new Set(doc.pages.map((p) => p.key));
    setSelection((s) => (s.every((k) => keys.has(k)) ? s : s.filter((k) => keys.has(k))));
    if (current && !keys.has(current)) setCurrent(doc.pages[0]?.key ?? null);
  }, [doc.pages, current]);

  // --- Keys ---

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable]")) return;
      if (document.querySelector(".scrim")) return;
      const k = e.key.toLowerCase();
      if (e.ctrlKey && !e.altKey) {
        if (k === "z" && !e.shiftKey) dispatchHistory({ type: "undo" });
        else if (k === "y" || (k === "z" && e.shiftKey)) dispatchHistory({ type: "redo" });
        else if (k === "s") void saveAs();
        else if (k === "o") void askToOpen("replace");
        else if (k === "=" || k === "+") stepZoom(1);
        else if (k === "-") stepZoom(-1);
        else if (k === "0") setFit(true);
        else return;
        e.preventDefault();
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && live.current.selected) {
        e.preventDefault();
        removeSelected();
      } else if (e.key === "Escape") {
        setSelected(null);
        setTool("select");
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [askToOpen, removeSelected, saveAs, stepZoom]);

  // --- Drawing ---

  const hasDoc = doc.pages.length > 0;
  const numberOf = (key: string | null) => (key ? doc.pages.findIndex((p) => p.key === key) + 1 : 0);
  const toolButton = (id: Tool, icon: ReactNode, label: string, onClick = () => chooseTool(id)) => (
    <button
      className={`btn btn--ghost btn--icon tool${tool === id ? " is-on" : ""}`}
      aria-pressed={tool === id}
      onClick={onClick}
      data-label={label}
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
  };

  return (
    <div className="shell">
      <header className="top">
        <div className="brand">
          <span className="brand__logo" role="img" aria-label="Catail Studio" />
          <h1>PDF</h1>
        </div>
        <div className="group">
          <button className="btn btn--small" onClick={() => void askToOpen("replace")} disabled={busy}>
            <FolderOpen size={15} /> {t("file.open")}
          </button>
          <button className="btn btn--small" onClick={() => void askToOpen("append")} disabled={busy || !hasDoc} data-label={t("file.addHint")}>
            <ListPlus size={15} /> {t("file.add")}
          </button>
          <button className="btn btn--small btn--accent" onClick={() => void saveAs()} disabled={busy || !hasDoc}>
            <Save size={15} /> {t("file.save")}
          </button>
        </div>
        <div className="group group--tools" role="toolbar" aria-label={t("tools.label")}>
          {toolButton("select", <MousePointer2 size={17} />, t("tools.select"))}
          {toolButton("text", <Type size={17} />, t("tools.text"))}
          {toolButton("editText", <TextCursorInput size={17} />, t("tools.editText"))}
          {toolButton("pen", <PenLine size={17} />, t("tools.pen"))}
          {toolButton("highlight", <Highlighter size={17} />, t("tools.highlight"))}
          {toolButton("rect", <Square size={17} />, t("tools.rect"))}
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
          <button className="btn btn--ghost btn--icon" onClick={() => dispatchHistory({ type: "undo" })} disabled={history.past.length === 0} data-label={t("edit.undo")} aria-label={t("edit.undo")}>
            <Undo2 size={17} />
          </button>
          <button className="btn btn--ghost btn--icon" onClick={() => dispatchHistory({ type: "redo" })} disabled={history.future.length === 0} data-label={t("edit.redo")} aria-label={t("edit.redo")}>
            <Redo2 size={17} />
          </button>
        </div>
        <div className="top__end">
          <ThemeMenu settings={settings} t={t} onChange={update} />
        </div>
      </header>

      {hasDoc && (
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
            {(optionTool === "pen" || optionTool === "rect" || optionTool === "text") && (
              <div className="swatches" role="radiogroup" aria-label={t("options.color")}>
                {INKS.map((c) => (
                  <button key={c} role="radio" aria-checked={shownOptions.color === c} aria-label={c} className={`ink${shownOptions.color === c ? " is-on" : ""}`} style={{ background: c }} onClick={() => setOption({ color: c })} />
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
            {(optionTool === "pen" || optionTool === "rect") && (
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
            <span className="muted page-of">{t("pages.of", { n: numberOf(current) || 1, count: doc.pages.length })}</span>
            <button className="btn btn--ghost btn--icon btn--small" onClick={() => stepZoom(-1)} data-label={t("view.zoomOut")} aria-label={t("view.zoomOut")}>
              <ZoomOut size={16} />
            </button>
            <span className="zoom">{Math.round(shownZoom * 100)}%</span>
            <button className="btn btn--ghost btn--icon btn--small" onClick={() => stepZoom(1)} data-label={t("view.zoomIn")} aria-label={t("view.zoomIn")}>
              <ZoomIn size={16} />
            </button>
            <button className={`btn btn--ghost btn--icon btn--small${fit ? " is-on" : ""}`} onClick={() => setFit(true)} data-label={t("view.fit")} aria-label={t("view.fit")} aria-pressed={fit}>
              <MoveHorizontal size={16} />
            </button>
          </div>
        </div>
      )}

      {hasDoc ? (
        <div className="workspace">
          <Sidebar
            pages={doc.pages}
            sources={sources}
            marks={doc.marks}
            selection={selection}
            current={current}
            t={t}
            onSelection={setSelection}
            onShow={showPage}
            onMove={(keys, to) => dispatch({ type: "move", keys, to })}
            onRotate={(by) => dispatch({ type: "rotate", keys: selection, by })}
            onDuplicate={() => dispatch({ type: "duplicate", keys: selection })}
            onDelete={() => {
              dispatch({ type: "delete", keys: selection });
              setSelection([]);
            }}
            onBlank={startBlank}
            onExtract={() => void saveAs(selection)}
          />
          <main className={`pages tool-is-${tool}`} ref={pagesRef} onScroll={onScroll} onPointerDown={(e) => e.target === e.currentTarget && setSelected(null)}>
            {doc.pages.map((page, i) => {
              const source = sources[page.source];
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
      ) : (
        <main className={`empty${dragging ? " is-dragging" : ""}`}>
          <div className="empty__cat" aria-hidden="true">
            <span className="empty__head" />
            <span className="empty__front" />
          </div>
          <h2>{t("empty.title")}</h2>
          <p className="muted">{t("empty.body")}</p>
          <div className="empty__actions">
            <button className="btn btn--accent" onClick={() => void askToOpen("replace")} disabled={busy}>
              <FolderOpen size={16} /> {t("file.open")}
            </button>
            <button className="btn" onClick={startBlank}>
              <FilePlus2 size={16} /> {t("empty.blank")}
            </button>
          </div>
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
