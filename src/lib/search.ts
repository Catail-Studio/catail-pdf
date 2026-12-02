// Finding words in the page's own text (Ctrl+F). The runs of a page are joined into lines, so a
// word split over two runs is still found; a hit is then given back as the parts of runs it
// covers.
import type { Run } from "./textRuns";

export type HitPart = { run: number; start: number; end: number };
export type Hit = { page: string; parts: HitPart[] };

/** Lower case, letter for letter (so places in the text stay put), with the Turkish dotted and
 * dotless i all the same: "İSTANBUL", "istanbul" and "Istanbul" match. */
export function fold(text: string): string {
  let out = "";
  for (const c of text) {
    if (c === "İ" || c === "I" || c === "ı") {
      out += "i";
      continue;
    }
    const lower = c.toLowerCase();
    out += lower.length === c.length ? lower : c;
  }
  return out;
}

type Piece = { run: number; from: number; to: number };

/** The page's text as one string, and where each run sits in it. Runs on one baseline join
 * directly (with a space where there is a gap and none was written); lines join with a newline. */
export function pageText(runs: Pick<Run, "str" | "x" | "w" | "base" | "size" | "eol">[]): { text: string; pieces: Piece[] } {
  let text = "";
  const pieces: Piece[] = [];
  runs.forEach((run, i) => {
    if (i > 0) {
      const prev = runs[i - 1];
      const sameLine = !prev.eol && Math.abs(prev.base - run.base) < Math.max(prev.size, run.size) * 0.5;
      if (!sameLine) text += "\n";
      else {
        const gap = run.x - (prev.x + prev.w);
        const spaced = /\s$/.test(prev.str) || /^\s/.test(run.str);
        if (!spaced && gap > Math.min(prev.size, run.size) * 0.15) text += " ";
      }
    }
    pieces.push({ run: i, from: text.length, to: text.length + run.str.length });
    text += fold(run.str);
  });
  return { text, pieces };
}

/** Every place `query` appears in the page's text, case and dotted i ignored. */
export function findInPage(page: string, runs: Pick<Run, "str" | "x" | "w" | "base" | "size" | "eol">[], query: string): Hit[] {
  const needle = fold(query.trim());
  if (!needle) return [];
  const { text, pieces } = pageText(runs);
  const hits: Hit[] = [];
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
    const end = at + needle.length;
    const parts = pieces
      .filter((p) => p.from < end && p.to > at)
      .map((p) => ({ run: p.run, start: Math.max(0, at - p.from), end: Math.min(p.to, end) - p.from }));
    if (parts.length > 0) hits.push({ page, parts });
  }
  return hits;
}
