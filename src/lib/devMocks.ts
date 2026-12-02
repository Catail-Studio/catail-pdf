// Development only: lets the window open in a plain browser (`npm run dev`) for UI work. Opening
// a file hands over a sample PDF made here with pdf-lib (or a sample picture), saving keeps the
// bytes in `window.__lastSave`; nothing here ships. `?open` starts with the sample already open.
// A torn-off tab comes straight back to this window as a new tab, which tries the whole trip
// (packing, unpacking, taking the files over) without a second window.
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";

const params = new URLSearchParams(location.search);

async function samplePdf(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pink = rgb(0.97, 0.7, 0.81);
  const ink = rgb(0.23, 0.09, 0.16);
  for (let n = 1; n <= 4; n++) {
    // The third page lies on its side, to try turning and fitting.
    const page = n === 3 ? pdf.addPage([841.89, 595.28]) : pdf.addPage([595.28, 841.89]);
    const { width, height } = page.getSize();
    page.drawRectangle({ x: 0, y: height - 90, width, height: 90, color: pink });
    page.drawText(`Sample document - page ${n}`, { x: 48, y: height - 58, size: 24, font: bold, color: ink });
    for (let line = 0; line < 22; line++) {
      page.drawText(`Line ${line + 1}: The quick brown fox jumps over the lazy dog. 0123456789`, {
        x: 48,
        y: height - 130 - line * 22,
        size: 11,
        font,
        color: ink,
      });
      if (n === 3 && line > 12) break;
    }
    page.drawCircle({ x: width - 90, y: 90, size: 40, borderColor: ink, borderWidth: 2 });
    page.drawText(String(n), { x: width - 98, y: 80, size: 26, font: bold, color: ink });
  }
  // One page already turned in the file itself.
  pdf.getPage(3).setRotation(degrees(90));
  return pdf.save();
}

async function samplePng(): Promise<Uint8Array> {
  const canvas = document.createElement("canvas");
  canvas.width = 240;
  canvas.height = 120;
  const c = canvas.getContext("2d")!;
  c.strokeStyle = "#c9507f";
  c.lineWidth = 6;
  c.strokeRect(6, 6, 228, 108);
  c.fillStyle = "#c9507f";
  c.font = "bold 34px sans-serif";
  c.fillText("APPROVED", 22, 74);
  const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
}

declare global {
  interface Window {
    __lastSave?: { path: string; size: number; bytes: Uint8Array };
  }
}

export function installBrowserMocks() {
  mockWindows("main");
  let savePath = "";
  const inbox: Uint8Array[] = [];
  mockIPC(
    async (cmd, args) => {
      const a = (args ?? {}) as Record<string, unknown>;
      switch (cmd) {
        case "take_startup_files":
          return params.has("open") ? ["C:\\Belgeler\\örnek.pdf"] : [];
        case "read_file": {
          const path = String(a.path);
          const bytes = /\.(png|jpe?g)$/i.test(path) ? await samplePng() : await samplePdf();
          return bytes.buffer;
        }
        case "plugin:dialog|open": {
          const options = (a.options ?? {}) as { filters?: { extensions: string[] }[]; multiple?: boolean };
          const pictures = options.filters?.[0]?.extensions.includes("pdf") === false;
          if (pictures) return "C:\\Resimler\\kaşe.png";
          return options.multiple ? ["C:\\Belgeler\\örnek.pdf"] : "C:\\Belgeler\\örnek.pdf";
        }
        case "plugin:dialog|save":
          savePath = String((a.options as { defaultPath?: string } | undefined)?.defaultPath ?? "C:\\çıktı.pdf");
          return savePath;
        case "write_file": {
          const bytes = args instanceof Uint8Array ? args : new Uint8Array();
          window.__lastSave = { path: savePath, size: bytes.length, bytes };
          console.info("[mock] write_file", savePath, bytes.length, "bytes");
          return null;
        }
        case "system_font":
          throw "no system font in the browser";
        case "studio_look":
          return { cat: null, language: null };
        case "catail_installed":
          return true;
        case "tear_off": {
          inbox.push(args instanceof Uint8Array ? args : new Uint8Array());
          setTimeout(() => void emit("pdf://receive"), 300);
          return "joined";
        }
        case "take_transfer": {
          const next = inbox.shift() ?? new Uint8Array();
          return next.buffer.slice(next.byteOffset, next.byteOffset + next.byteLength);
        }
        case "open_website":
          console.info("[mock] open_website", a.english);
          return null;
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );
}
