import { describe, expect, it } from "vitest";
import type { Doc, Source } from "./model";
import { findInPage, fold, pageText } from "./search";
import { isDirty, newTab, noTabs, tabOfFile, tabsReduce, type Tabs } from "./tabs";
import { packTab, picturesUsed, unpackTab } from "./transfer";

const doc = (n: number): Doc => ({ pages: Array.from({ length: n }, (_, i) => ({ key: `p${i}`, source: "s", index: i, rotation: 0 })), marks: {} });
const source: Source = { id: "s", kind: "pdf", name: "a.pdf", path: "C:\\a.pdf", boxes: [{ x0: 0, y0: 0, width: 100, height: 100, rotate: 0 }] };

function three(): Tabs {
  let s = noTabs();
  for (const id of ["a", "b", "c"]) s = tabsReduce(s, { type: "open", tab: newTab(id, doc(1), { s: source }, `${id}.pdf`) });
  return s;
}

describe("tabs", () => {
  it("opens tabs at the end, or next to the one in front, and shows the new one", () => {
    let s = three();
    expect(s.tabs.map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect(s.active).toBe("c");
    s = tabsReduce(s, { type: "activate", id: "a" });
    s = tabsReduce(s, { type: "open", tab: newTab("d", doc(1), {}, "d"), nextToActive: true });
    expect(s.tabs.map((t) => t.id)).toEqual(["a", "d", "b", "c"]);
    expect(s.active).toBe("d");
  });

  it("closing the tab in front shows its neighbour", () => {
    let s = tabsReduce(three(), { type: "activate", id: "b" });
    s = tabsReduce(s, { type: "close", id: "b" });
    expect(s.active).toBe("c");
    s = tabsReduce(s, { type: "close", id: "c" });
    expect(s.active).toBe("a");
    s = tabsReduce(s, { type: "close", id: "a" });
    expect(s).toEqual({ tabs: [], active: null });
  });

  it("closing another tab keeps the one in front", () => {
    const s = tabsReduce(three(), { type: "close", id: "a" });
    expect(s.active).toBe("c");
  });

  it("steps through the tabs both ways, wrapping around", () => {
    let s = three();
    s = tabsReduce(s, { type: "cycle", by: 1 });
    expect(s.active).toBe("a");
    s = tabsReduce(s, { type: "cycle", by: -1 });
    expect(s.active).toBe("c");
  });

  it("moves a tab", () => {
    const s = tabsReduce(three(), { type: "move", id: "c", to: 0 });
    expect(s.tabs.map((t) => t.id)).toEqual(["c", "a", "b"]);
    expect(tabsReduce(s, { type: "move", id: "c", to: 0 })).toBe(s);
  });

  it("keeps each tab's own undo history and unsaved state", () => {
    let s = three();
    expect(s.tabs.some(isDirty)).toBe(false);
    s = tabsReduce(s, { type: "doc", id: "a", action: { type: "rotate", keys: ["p0"], by: 90 } });
    s = tabsReduce(s, { type: "doc", id: "b", action: { type: "delete", keys: ["p0"] } });
    const [a, b, c] = s.tabs;
    expect(isDirty(a)).toBe(true);
    // No pages left: nothing to lose.
    expect(isDirty(b)).toBe(false);
    expect(isDirty(c)).toBe(false);
    s = tabsReduce(s, { type: "doc", id: "a", action: { type: "undo" } });
    expect(isDirty(s.tabs[0])).toBe(false);
    expect(s.tabs[1].history.present.pages).toHaveLength(0);
  });

  it("finds the tab of a file whatever its case", () => {
    let s = three();
    s = tabsReduce(s, { type: "patch", id: "b", patch: { openedFrom: "C:\\Docs\\Report.pdf" } });
    expect(tabOfFile(s, "c:\\docs\\report.PDF")?.id).toBe("b");
    expect(tabOfFile(s, "C:\\other.pdf")).toBeUndefined();
  });
});

describe("carrying a tab to another window", () => {
  it("packs and unpacks the document, its history, files and pictures", () => {
    let s = three();
    const mark = { id: "m", type: "image" as const, x: 1, y: 2, w: 3, h: 4, image: "pic" };
    s = tabsReduce(s, { type: "doc", id: "a", action: { type: "addMark", page: "p0", mark } });
    s = tabsReduce(s, { type: "patch", id: "a", patch: { zoom: 1.5, fit: null, path: "C:\\out.pdf" } });
    const tab = s.tabs[0];
    expect(picturesUsed(tab.history)).toEqual(new Set(["pic"]));

    const pdf = Uint8Array.from([37, 80, 68, 70, 1, 2, 3]);
    const png = Uint8Array.from([137, 80, 78, 71]);
    const packed = packTab(tab, () => pdf, { pic: { bytes: png, mime: "image/png" }, other: { bytes: png, mime: "image/png" } });
    const back = unpackTab(packed);

    expect(back.tab.history.present).toEqual(tab.history.present);
    expect(back.tab.history.past).toHaveLength(1);
    expect(back.tab).toMatchObject({ zoom: 1.5, fit: null, path: "C:\\out.pdf", name: "a.pdf" });
    expect(Array.from(back.sources.s)).toEqual(Array.from(pdf));
    // Only the pictures it uses.
    expect(Object.keys(back.pictures)).toEqual(["pic"]);
    expect(back.pictures.pic.mime).toBe("image/png");
    // Still unsaved after the trip, and saved again after an undo.
    expect(isDirty(back.tab)).toBe(true);
    const undone = tabsReduce({ tabs: [back.tab], active: "a" }, { type: "doc", id: "a", action: { type: "undo" } });
    expect(isDirty(undone.tabs[0])).toBe(false);
  });

  it("refuses bytes that are not a packed tab", () => {
    expect(() => unpackTab(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9]))).toThrow();
  });
});

describe("search", () => {
  const run = (str: string, x: number, base: number, eol = false) => ({ str, x, w: str.length * 5, base, size: 10, eol });

  it("ignores case and the dotted and dotless i", () => {
    expect(fold("İSTANBUL Iğdır")).toBe("istanbul iğdir");
    expect(fold("ǅ")).toHaveLength(1);
  });

  it("joins runs of a line, with a space only where there is a gap", () => {
    const { text } = pageText([run("Hel", 0, 10), run("lo", 15, 10), run("world", 40, 10, true), run("next", 0, 30)]);
    expect(text).toBe("hello world\nnext");
  });

  it("finds every place, also over two runs", () => {
    const runs = [run("The quick", 0, 10), run(" brown fox", 45, 10, true), run("QUICK", 0, 30)];
    const hits = findInPage("p", runs, "quick");
    expect(hits).toHaveLength(2);
    expect(hits[0].parts).toEqual([{ run: 0, start: 4, end: 9 }]);
    expect(hits[1].parts).toEqual([{ run: 2, start: 0, end: 5 }]);
    const over = findInPage("p", runs, "quick brown");
    expect(over[0].parts).toEqual([
      { run: 0, start: 4, end: 9 },
      { run: 1, start: 0, end: 6 },
    ]);
  });

  it("finds nothing for an empty query or across lines", () => {
    expect(findInPage("p", [run("a", 0, 10)], "  ")).toEqual([]);
    expect(findInPage("p", [run("end", 0, 10, true), run("start", 0, 30)], "end start")).toEqual([]);
  });
});
