// A tab packed into bytes, to carry it to another window (tearing a tab off, or dropping it on
// another window). The Rust side only holds the bytes until the other window takes them; nothing
// leaves the computer.
//
// Layout: "CPDT", a little-endian u32 with the JSON's length, the JSON (UTF-8), then the files
// one after another, where the JSON's `blobs` say.
import type { ImageData } from "./exportPdf";
import type { Doc, History } from "./model";
import type { Tab } from "./tabs";

const MAGIC = "CPDT";

type Part = { kind: "source" | "picture"; id: string; offset: number; length: number; mime?: ImageData["mime"] };

/** Where the last saved state is in the history, since identity does not survive JSON. */
type SavedAt = { in: "past" | "future"; at: number } | { in: "present" } | { in: "doc"; doc: Doc };

type Header = { tab: Omit<Tab, "saved">; saved: SavedAt; blobs: Part[] };

export type Unpacked = {
  tab: Tab;
  sources: Record<string, Uint8Array>;
  pictures: Record<string, ImageData>;
};

/** Every picture the tab's documents use, the undo history included. */
export function picturesUsed(history: History): Set<string> {
  const used = new Set<string>();
  for (const doc of [...history.past, history.present, ...history.future])
    for (const marks of Object.values(doc.marks)) for (const m of marks) if (m.type === "image") used.add(m.image);
  return used;
}

function savedAt(tab: Tab): SavedAt {
  const { history: h, saved } = tab;
  if (saved === h.present) return { in: "present" };
  const p = h.past.indexOf(saved);
  if (p >= 0) return { in: "past", at: p };
  const f = h.future.indexOf(saved);
  if (f >= 0) return { in: "future", at: f };
  return { in: "doc", doc: saved };
}

export function packTab(tab: Tab, sourceBytes: (id: string) => Uint8Array, pictures: Record<string, ImageData>): Uint8Array {
  const files: { blob: Omit<Part, "offset" | "length">; bytes: Uint8Array }[] = [];
  for (const id of Object.keys(tab.sources)) files.push({ blob: { kind: "source", id }, bytes: sourceBytes(id) });
  for (const id of picturesUsed(tab.history)) {
    const p = pictures[id];
    if (p) files.push({ blob: { kind: "picture", id, mime: p.mime }, bytes: p.bytes });
  }
  let offset = 0;
  const blobs: Part[] = files.map(({ blob, bytes }) => {
    const b = { ...blob, offset, length: bytes.length };
    offset += bytes.length;
    return b;
  });
  const { saved: _saved, ...rest } = tab;
  const header: Header = { tab: rest, saved: savedAt(tab), blobs };
  const json = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(8 + json.length + offset);
  out.set(new TextEncoder().encode(MAGIC), 0);
  new DataView(out.buffer).setUint32(4, json.length, true);
  out.set(json, 8);
  let at = 8 + json.length;
  for (const { bytes } of files) {
    out.set(bytes, at);
    at += bytes.length;
  }
  return out;
}

export function unpackTab(bytes: Uint8Array): Unpacked {
  if (bytes.length < 8 || new TextDecoder().decode(bytes.subarray(0, 4)) !== MAGIC) throw new Error("not a packed tab");
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length))) as Header;
  const start = 8 + length;
  const sources: Record<string, Uint8Array> = {};
  const pictures: Record<string, ImageData> = {};
  for (const b of header.blobs) {
    // A copy, so the big buffer can go.
    const data = bytes.slice(start + b.offset, start + b.offset + b.length);
    if (b.kind === "source") sources[b.id] = data;
    else if (b.mime) pictures[b.id] = { bytes: data, mime: b.mime };
  }
  const h = header.tab.history;
  const s = header.saved;
  let saved: Doc;
  switch (s.in) {
    case "present":
      saved = h.present;
      break;
    case "doc":
      saved = s.doc;
      break;
    default:
      saved = (s.in === "past" ? h.past : h.future)[s.at];
  }
  return { tab: { ...header.tab, saved }, sources, pictures };
}
