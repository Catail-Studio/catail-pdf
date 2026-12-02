// Printing: the document is saved to bytes as for "Kaydet" (so marks print exactly as they
// would be saved), each page is drawn to a picture, and the pictures are printed through the
// window's own print dialog. Only the print sheet shows on paper (see `.print-sheet` in app.css).
import * as pdfjs from "pdfjs-dist";

/** Pixels per point: 2 is 144 dpi, sharp enough for text without huge pictures. */
const RESOLUTION = 2;

export async function printPdf(bytes: Uint8Array, onProgress?: (done: number, total: number) => void): Promise<void> {
  const pdf = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const sheet = document.createElement("div");
  sheet.className = "print-sheet";
  const urls: string[] = [];
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const viewport = page.getViewport({ scale: RESOLUTION });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await page.render({ canvas, viewport }).promise;
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
      canvas.width = 0;
      if (!blob) continue;
      const url = URL.createObjectURL(blob);
      urls.push(url);
      const img = document.createElement("img");
      img.src = url;
      sheet.append(img);
      await img.decode().catch(() => undefined);
      onProgress?.(i, pdf.numPages);
    }
    // A sheet left from a print whose dialog never said it was done.
    document.querySelectorAll(".print-sheet").forEach((old) => old.remove());
    document.body.append(sheet);
  } catch (e) {
    urls.forEach((u) => URL.revokeObjectURL(u));
    throw e;
  } finally {
    void pdf.loadingTask.destroy();
  }
  window.addEventListener(
    "afterprint",
    () => {
      sheet.remove();
      urls.forEach((u) => URL.revokeObjectURL(u));
    },
    { once: true },
  );
  window.print();
}
