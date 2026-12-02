// The page's own text, laid invisibly over the drawn page in the same place, so it can be
// selected and copied, and picked for editing. Runs that an edit has replaced are left out.
import { Fragment, useEffect, useMemo, type RefObject } from "react";
import { cssTransform, type Size } from "../lib/geometry";
import type { Rotation, TextEditMark } from "../lib/model";
import { hiddenBy, type Run } from "../lib/textRuns";

let measurer: CanvasRenderingContext2D | null = null;

/** Width of text in CSS pixels at a font size, in the run's family. */
export function measureText(text: string, family: string, px: number): number {
  measurer ??= document.createElement("canvas").getContext("2d");
  if (!measurer) return text.length * px * 0.5;
  measurer.font = `${px}px ${family}`;
  return measurer.measureText(text).width;
}

type Props = {
  runs: Run[];
  size: Size;
  rotation: Rotation;
  scale: number;
  edits: TextEditMark[];
  /** Text can be selected (the select and edit tools). */
  active: boolean;
  /** Runs are picked for editing (the edit tool). */
  picking: boolean;
  layerRef: RefObject<HTMLDivElement | null>;
  onPick: (run: Run) => void;
};

export function TextLayer({ runs, size, rotation, scale, edits, active, picking, layerRef, onPick }: Props) {
  // Dragging past the end of a line would select everything after it, as the empty layer counts
  // as its end. So while selecting, an element of its own (not React's) stands right after the
  // span the selection reaches and fills the layer beneath the spans: empty space then means
  // "the end of this span", as in pdf.js.
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    const end = document.createElement("div");
    end.className = "text-layer__end";
    layer.append(end);
    let selecting = false;
    const down = () => {
      selecting = true;
      layer.classList.add("is-selecting");
    };
    const up = () => {
      if (!selecting) return;
      selecting = false;
      layer.classList.remove("is-selecting");
      layer.append(end);
    };
    const changed = () => {
      if (!selecting) return;
      const focus = window.getSelection()?.focusNode;
      const span = focus && (focus.nodeType === Node.TEXT_NODE ? focus.parentElement : (focus as Element))?.closest?.("[data-run]");
      if (span && span.parentElement === layer && span.nextSibling !== end) layer.insertBefore(end, span.nextSibling);
    };
    layer.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    document.addEventListener("selectionchange", changed);
    return () => {
      layer.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      document.removeEventListener("selectionchange", changed);
      end.remove();
    };
  }, [layerRef]);

  const spans = useMemo(
    () =>
      runs.map((run) => {
        const px = run.size * scale;
        const natural = run.str ? measureText(run.str, run.family, px) : 0;
        const stretch = natural > 0 && run.w > 0 ? (run.w * scale) / natural : 1;
        const turn = run.angle ? `rotate(${run.angle}deg) ` : "";
        return {
          left: run.x * scale,
          top: (run.base - run.ascent * run.size) * scale,
          fontSize: px,
          fontFamily: run.family,
          transformOrigin: `0 ${run.ascent * px}px`,
          transform: `${turn}scaleX(${stretch})`,
        };
      }),
    [runs, scale],
  );

  return (
    <div
      ref={layerRef}
      className={`text-layer${active ? " is-active" : ""}${picking ? " is-picking" : ""}`}
      style={{ width: size.width * scale, height: size.height * scale, transform: cssTransform(size, rotation, scale) }}
      onClick={(e) => {
        if (!picking) return;
        const span = (e.target as Element).closest?.("[data-run]");
        if (!span) return;
        // A drag that selected text is not a pick.
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed) return;
        const run = runs[Number(span.getAttribute("data-run"))];
        if (run) onPick(run);
      }}
    >
      {runs.map((run, i) =>
        hiddenBy(run, edits) ? null : (
          <Fragment key={run.index}>
            {run.str && (
              <span data-run={i} className={run.angle === 0 && run.str.trim() ? "is-editable" : undefined} style={spans[i]}>
                {run.str}
              </span>
            )}
            {run.eol && <br />}
          </Fragment>
        ),
      )}
    </div>
  );
}

/** Which characters of which runs a selection covers, for the runs of one layer. */
export function selectedParts(selection: Selection, layer: HTMLElement, runs: Run[]) {
  const parts: { run: Run; start: number; end: number }[] = [];
  for (let r = 0; r < selection.rangeCount; r++) {
    const range = selection.getRangeAt(r);
    for (const span of layer.querySelectorAll<HTMLElement>("span[data-run]")) {
      if (!range.intersectsNode(span)) continue;
      const run = runs[Number(span.dataset.run)];
      if (!run || run.angle !== 0) continue;
      const node = span.firstChild;
      let start = range.startContainer === node ? range.startOffset : 0;
      let end = range.endContainer === node ? range.endOffset : run.str.length;
      while (start < end && /\s/.test(run.str[start])) start++;
      while (end > start && /\s/.test(run.str[end - 1])) end--;
      if (end > start) parts.push({ run, start, end });
    }
  }
  return parts;
}
