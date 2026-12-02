// Draw a signature once; it becomes a transparent picture to place on pages.
import { Eraser } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Props = {
  t: (key: string) => string;
  onCancel: () => void;
  onDone: (png: Uint8Array) => void;
};

const INKS = ["#1b1b1b", "#1d4ed8"];
const W = 520;
const H = 200;

export function SignaturePad({ t, onCancel, onDone }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [ink, setInk] = useState(INKS[0]);
  const [empty, setEmpty] = useState(true);
  const last = useRef<[number, number] | null>(null);
  const ratio = window.devicePixelRatio || 1;

  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onCancel]);

  const ctx = () => {
    const c = ref.current!.getContext("2d")!;
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.lineCap = "round";
    c.lineJoin = "round";
    c.lineWidth = 2.6;
    c.strokeStyle = ink;
    return c;
  };

  const at = (e: React.PointerEvent): [number, number] => {
    const r = ref.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  const clear = () => {
    const c = ref.current!.getContext("2d")!;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, ref.current!.width, ref.current!.height);
    setEmpty(true);
  };

  /** The drawn part only, cut to its edges, as PNG bytes. */
  const finish = async () => {
    const canvas = ref.current!;
    const c = canvas.getContext("2d")!;
    const { data, width, height } = c.getImageData(0, 0, canvas.width, canvas.height);
    let [minX, minY, maxX, maxY] = [width, height, -1, -1];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return;
    const pad = Math.round(4 * ratio);
    const sx = Math.max(0, minX - pad);
    const sy = Math.max(0, minY - pad);
    const sw = Math.min(width, maxX + pad) - sx;
    const sh = Math.min(height, maxY + pad) - sy;
    const out = document.createElement("canvas");
    out.width = sw;
    out.height = sh;
    out.getContext("2d")!.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
    const blob = await new Promise<Blob | null>((r) => out.toBlob(r, "image/png"));
    if (blob) onDone(new Uint8Array(await blob.arrayBuffer()));
  };

  return (
    <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="dialog dialog--wide" role="dialog" aria-labelledby="sig-title">
        <h3 id="sig-title">{t("signature.title")}</h3>
        <p className="muted">{t("signature.hint")}</p>
        <canvas
          ref={ref}
          className="signature"
          width={W * ratio}
          height={H * ratio}
          style={{ width: W, height: H }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            last.current = at(e);
            const c = ctx();
            c.beginPath();
            c.arc(last.current[0], last.current[1], 1.3, 0, Math.PI * 2);
            c.fillStyle = ink;
            c.fill();
            setEmpty(false);
          }}
          onPointerMove={(e) => {
            if (!last.current) return;
            const p = at(e);
            const c = ctx();
            c.beginPath();
            c.moveTo(...last.current);
            c.lineTo(...p);
            c.stroke();
            last.current = p;
          }}
          onPointerUp={() => (last.current = null)}
        />
        <div className="dialog__actions dialog__actions--split">
          <div className="inks">
            {INKS.map((c) => (
              <button key={c} className={`ink${c === ink ? " is-on" : ""}`} style={{ background: c }} onClick={() => setInk(c)} aria-label={c} />
            ))}
            <button className="btn btn--ghost btn--small" onClick={clear} disabled={empty}>
              <Eraser size={14} /> {t("signature.clear")}
            </button>
          </div>
          <div>
            <button className="btn btn--ghost" onClick={onCancel}>
              {t("action.cancel")}
            </button>
            <button className="btn btn--accent" disabled={empty} onClick={() => void finish()}>
              {t("signature.use")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
