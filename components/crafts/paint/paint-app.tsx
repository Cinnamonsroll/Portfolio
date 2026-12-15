"use client";

import { useEffect, useRef, useState } from "react";
import {
  PIGMENTS,
  PIGMENT_COUNT,
  PAPER_RGB,
  PAPER_LIN,
  LN_T,
  INV_DECAY,
  byteAt,
  mixDisplay,
  accumulate,
  depositAmount,
  spreadScale,
  waterDeposit,
  smudgeStrength,
  SMUDGE_DRAG,
  DRY_RATE,
  tubeRgb,
  shadeRgb,
  rgbToHex,
} from "@/lib/pigment-model";

const W = 640;
const H = 480;
// seven pigment concentrations plus one byte of water per pixel
const STRIDE = PIGMENT_COUNT + 1;
const WATER = PIGMENT_COUNT;
const UNDO_STEPS = 12;

type Stroke = {
  pointerId: number;
  x: number;
  y: number;
  lastT: number;
  pressure: number; // slower pointer = higher, as before
  residual: number; // distance carried over to the next stamp
  swT: number; // swatch throttle clock
  snapTaken: boolean; // undo snapshot pushed before the first dab
};

export function PaintApp() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const layerRef = useRef<Uint8Array | null>(null);
  const imgRef = useRef<ImageData | null>(null);
  const dirtyRef = useRef({ x0: 0, y0: 0, x1: 0, y1: 0, any: false });
  const ringRef = useRef<HTMLDivElement | null>(null);
  const strokeRef = useRef<Stroke | null>(null);
  const hoverRef = useRef<{ x: number; y: number } | null>(null);
  const hoverTRef = useRef(0);
  const undoStack = useRef<Uint8Array[]>([]);

  const [pigment, setPigment] = useState(2); // start on cadmium yellow
  const [size, setSize] = useState(20);
  const [load, setLoad] = useState(80);
  const [water, setWater] = useState(15);
  const [mode, setMode] = useState<"paint" | "smudge">("paint");
  const [swatch, setSwatch] = useState(`rgb(${PAPER_RGB.join(", ")})`);
  const [hoverPig, setHoverPig] = useState<number | null>(null);
  const [undoCount, setUndoCount] = useState(0);

  // mirrors of state that the pointer path reads mid stroke
  const pigRef = useRef(pigment);
  const sizeRef = useRef(size);
  const loadRef = useRef(load);
  const waterRef = useRef(water);
  const modeRef = useRef<"paint" | "smudge">(mode);

  /* --- brush feel --- */

  const stampRadius = (pressure: number): number =>
    (sizeRef.current / 2) * spreadScale(waterRef.current) * (0.6 + 0.4 * pressure);

  const dabInner = (): number =>
    // water softens the edge: a wash spreads wide, a dry stroke stays crisp
    Math.max(0.15, 0.55 - 0.3 * (waterRef.current / 100));

  // round soft brush profile: flat inside, smoothstep falloff outside
  const profile = (t: number, inner: number): number => {
    let a = t <= inner ? 1 : 1 - (t - inner) / (1 - inner);
    if (a < 0) a = 0;
    return a * a * (3 - 2 * a);
  };

  /* --- display: concentration layer to screen color --- */

  function growDirty(x: number, y: number) {
    const d = dirtyRef.current;
    if (d.any) {
      if (x < d.x0) d.x0 = x;
      if (y < d.y0) d.y0 = y;
      if (x > d.x1) d.x1 = x;
      if (y > d.y1) d.y1 = y;
    } else {
      d.x0 = x;
      d.y0 = y;
      d.x1 = x;
      d.y1 = y;
      d.any = true;
    }
  }

  // Composite one rect of the layer over the paper and copy it to screen.
  // For each pixel: T is the pigment weighted geometric mean of the film's
  // channel transmittances, raised to the film opacity that comes from the
  // total load, times the paper color, encoded back to sRGB.
  function renderRect(x0: number, y0: number, x1: number, y1: number) {
    const L = layerRef.current;
    const img = imgRef.current;
    const ctx = ctxRef.current;
    if (!L || !img || !ctx) return;
    const d = img.data;
    const ln = LN_T;
    const paperR = PAPER_RGB[0];
    const paperG = PAPER_RGB[1];
    const paperB = PAPER_RGB[2];
    for (let py = y0; py <= y1; py++) {
      let base = (py * W + x0) * STRIDE;
      let di = (py * W + x0) * 4;
      for (let px = x0; px <= x1; px++, base += STRIDE, di += 4) {
        const c0 = L[base];
        const c1 = L[base + 1];
        const c2 = L[base + 2];
        const c3 = L[base + 3];
        const c4 = L[base + 4];
        const c5 = L[base + 5];
        const c6 = L[base + 6];
        const total = c0 + c1 + c2 + c3 + c4 + c5 + c6;
        if (total === 0) {
          d[di] = paperR;
          d[di + 1] = paperG;
          d[di + 2] = paperB;
          d[di + 3] = 255;
          continue;
        }
        const k = (1 - Math.exp(-total * INV_DECAY)) / total;
        d[di] = byteAt(
          PAPER_LIN[0] *
            Math.exp(
              k *
                (c0 * ln[0] +
                  c1 * ln[3] +
                  c2 * ln[6] +
                  c3 * ln[9] +
                  c4 * ln[12] +
                  c5 * ln[15] +
                  c6 * ln[18]),
            ),
        );
        d[di + 1] = byteAt(
          PAPER_LIN[1] *
            Math.exp(
              k *
                (c0 * ln[1] +
                  c1 * ln[4] +
                  c2 * ln[7] +
                  c3 * ln[10] +
                  c4 * ln[13] +
                  c5 * ln[16] +
                  c6 * ln[19]),
            ),
        );
        d[di + 2] = byteAt(
          PAPER_LIN[2] *
            Math.exp(
              k *
                (c0 * ln[2] +
                  c1 * ln[5] +
                  c2 * ln[8] +
                  c3 * ln[11] +
                  c4 * ln[14] +
                  c5 * ln[17] +
                  c6 * ln[20]),
            ),
        );
        d[di + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
  }

  function renderAll() {
    renderRect(0, 0, W - 1, H - 1);
  }

  function renderDirty() {
    const d = dirtyRef.current;
    if (!d.any) return;
    d.any = false;
    renderRect(d.x0, d.y0, d.x1, d.y1);
  }

  /* --- painting: deposit the picked pigment plus its water into the layer --- */

  function dab(
    cx: number,
    cy: number,
    radius: number,
    dep: number,
    waterAmt: number,
    inner: number,
  ) {
    const L = layerRef.current;
    if (!L || radius < 0.6) return;
    const radSq = radius * radius;
    const x0 = Math.max(0, Math.floor(cx - radius));
    const y0 = Math.max(0, Math.floor(cy - radius));
    const x1 = Math.min(W - 1, Math.ceil(cx + radius));
    const y1 = Math.min(H - 1, Math.ceil(cy + radius));
    const sel = pigRef.current;
    const paintWater = waterAmt > 0;
    for (let py = y0; py <= y1; py++) {
      const dy = py + 0.5 - cy;
      const dySq = dy * dy;
      let base = (py * W + x0) * STRIDE + sel;
      for (let px = x0; px <= x1; px++, base += STRIDE) {
        const dx = px + 0.5 - cx;
        const distSq = dx * dx + dySq;
        if (distSq > radSq) continue;
        const a = profile(Math.sqrt(distSq) / radius, inner);
        if (a < 0.008) continue;
        // repeated dabs approach full saturation without stepping past it
        L[base] = accumulate(L[base], a * dep);
        if (paintWater) {
          // water rides along: it is what the smudge finger reads as wetness
          const wi = base + (WATER - sel);
          L[wi] = accumulate(L[wi], a * waterAmt);
        }
        growDirty(px, py);
      }
    }
  }

  /* --- smudge: move the concentration field itself along the drag --- */

  function smudgeDab(
    cx: number,
    cy: number,
    radius: number,
    ux: number,
    uy: number,
    press: number,
  ) {
    const L = layerRef.current;
    if (!L || radius < 0.9) return;
    const drag = radius * SMUDGE_DRAG * (0.6 + 0.4 * press);
    const pad = Math.ceil(drag) + 1;
    // stamp box clamped to the canvas
    const x0 = Math.max(0, Math.floor(cx - radius));
    const y0 = Math.max(0, Math.floor(cy - radius));
    const x1 = Math.min(W - 1, Math.ceil(cx + radius));
    const y1 = Math.min(H - 1, Math.ceil(cy + radius));
    // the strip the finger gathers from, frozen so one pass cannot feed back
    const rx0 = Math.max(0, x0 - pad);
    const rx1 = Math.min(W - 1, x1 + pad);
    const ry0 = Math.max(0, y0 - pad);
    const ry1 = Math.min(H - 1, y1 + pad);
    const span = rx1 - rx0 + 1;
    const rows = ry1 - ry0 + 1;
    const temp = new Uint8Array(rows * span * STRIDE);
    for (let ry = ry0; ry <= ry1; ry++) {
      const start = (ry * W + rx0) * STRIDE;
      temp.set(L.subarray(start, start + span * STRIDE), (ry - ry0) * span * STRIDE);
    }
    const strength = 0.55 + 0.45 * press;

    for (let py = y0; py <= y1; py++) {
      const dy = py + 0.5 - cy;
      for (let px = x0; px <= x1; px++) {
        const dx = px + 0.5 - cx;
        const t = Math.sqrt(dx * dx + dy * dy) / radius;
        if (t > 1) continue;
        const a = profile(t, 0.42) * strength;
        // pull from behind the pointer: paint shifts along the drag
        const sx = px - ux * drag + 0.5 - rx0;
        const sy = py - uy * drag + 0.5 - ry0;
        let ix0 = Math.floor(sx);
        if (ix0 < 0) ix0 = 0;
        else if (ix0 > span - 1) ix0 = span - 1;
        const ixb = Math.min(span - 1, ix0 + 1);
        const wxb = Math.min(1, Math.max(0, sx - ix0));
        let iy0 = Math.floor(sy);
        if (iy0 < 0) iy0 = 0;
        else if (iy0 > rows - 1) iy0 = rows - 1;
        const iyb = Math.min(rows - 1, iy0 + 1);
        const wyb = Math.min(1, Math.max(0, sy - iy0));
        const rowA = iy0 * span * STRIDE;
        const rowB = iyb * span * STRIDE;
        const colA = ix0 * STRIDE;
        const colB = ixb * STRIDE;
        // bilinear corners of the sample point
        const w00 = (1 - wxb) * (1 - wyb);
        const w10 = wxb * (1 - wyb);
        const w01 = (1 - wxb) * wyb;
        const w11 = wxb * wyb;
        // wetness of what is under the finger sets the grip before we move
        const wet =
          (temp[rowA + colA + WATER] * w00 +
            temp[rowA + colB + WATER] * w10 +
            temp[rowB + colA + WATER] * w01 +
            temp[rowB + colB + WATER] * w11) /
          255;
        const k = Math.min(0.85, a * smudgeStrength(wet));
        // dry paint barely moves, wet paint drags
        const base = (py * W + px) * STRIDE;
        for (let p = 0; p < PIGMENT_COUNT; p++) {
          const src =
            temp[rowA + colA + p] * w00 +
            temp[rowA + colB + p] * w10 +
            temp[rowB + colA + p] * w01 +
            temp[rowB + colB + p] * w11;
          const dst = L[base + p];
          L[base + p] = dst + k * (src - dst);
        }
        // water travels with the paint
        const dstW = L[base + WATER];
        L[base + WATER] = dstW + k * (wet * 255 - dstW);
        growDirty(px, py);
      }
    }
  }

  /* --- strokes, undo, save --- */

  function snapshot() {
    const L = layerRef.current;
    if (!L) return;
    const stack = undoStack.current;
    if (stack.length >= UNDO_STEPS) stack.shift();
    stack.push(L.slice());
    setUndoCount(stack.length);
  }

  function stampOnce(x: number, y: number, ux: number, uy: number, pressure: number) {
    const s = strokeRef.current;
    if (!s) return;
    // snapshot for undo right before the stroke touches the layer
    if (!s.snapTaken) {
      s.snapTaken = true;
      snapshot();
    }
    const radius = stampRadius(pressure);
    if (modeRef.current === "paint") {
      dab(
        x,
        y,
        radius,
        depositAmount(loadRef.current, waterRef.current, pressure),
        waterDeposit(waterRef.current, pressure),
        dabInner(),
      );
    } else {
      smudgeDab(x, y, radius * 1.1, ux, uy, pressure);
    }
  }

  function undo() {
    const last = undoStack.current.pop();
    setUndoCount(undoStack.current.length);
    if (!last) return;
    const L = layerRef.current;
    if (!L) return;
    L.set(last);
    renderAll();
    const h = hoverRef.current;
    refreshSwatch(h ? h.x : null, h ? h.y : H / 2);
  }

  function clearCanvas() {
    const L = layerRef.current;
    if (!L) return;
    snapshot();
    L.fill(0);
    strokeRef.current = null;
    renderAll();
    refreshSwatch(null, H / 2);
  }

  // the canvas already holds the composited render, so the png is the
  // painting exactly as it shows on the page
  function savePng() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/png");
    a.download = "paint.png";
    a.click();
  }

  /* --- the live mix preview: the same model, on the layer under the brush --- */

  function refreshSwatch(x: number | null, y = H / 2) {
    const L = layerRef.current;
    if (!L) return;
    const conc = new Float64Array(STRIDE);
    if (x !== null) {
      // average a small patch so the preview matches what the stroke touches
      let n = 0;
      const fy = Math.floor(y);
      const fx = Math.floor(x);
      for (let py = Math.max(0, fy - 2); py <= Math.min(H - 1, fy + 2); py++) {
        for (let px = Math.max(0, fx - 2); px <= Math.min(W - 1, fx + 2); px++) {
          const base = (py * W + px) * STRIDE;
          for (let p = 0; p < STRIDE; p++) conc[p] += L[base + p];
          n++;
        }
      }
      if (n > 0) for (let p = 0; p < STRIDE; p++) conc[p] /= n;
    }
    if (modeRef.current === "paint") {
      // one more dab, roughly: this is what lands when you press
      const speedQ = 0.7;
      const pi = pigRef.current;
      conc[pi] = accumulate(
        conc[pi],
        depositAmount(loadRef.current, waterRef.current, speedQ) * 0.8,
      );
      conc[WATER] = accumulate(conc[WATER], waterDeposit(waterRef.current, speedQ) * 0.5);
    }
    const { rgb } = mixDisplay(conc);
    setSwatch(`rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`);
  }

  /* --- pointer plumbing --- */

  const canvasPos = (e: { clientX: number; clientY: number }) => {
    const c = canvasRef.current;
    if (!c) return null;
    const r = c.getBoundingClientRect();
    return {
      x: Math.min(W - 0.01, Math.max(0, ((e.clientX - r.left) / r.width) * W)),
      y: Math.min(H - 0.01, Math.max(0, ((e.clientY - r.top) / r.height) * H)),
    };
  };

  function ringUpdate(x: number, y: number, pressure: number) {
    const ring = ringRef.current;
    const c = canvasRef.current;
    if (!ring || !c) return;
    const r = c.getBoundingClientRect();
    if (r.width === 0) return;
    const rad = stampRadius(pressure) * (r.width / W);
    const dispX = (x / W) * r.width;
    const dispY = (y / H) * r.height;
    ring.style.display = "block";
    ring.style.width = `${Math.max(6, rad * 2)}px`;
    ring.style.height = `${Math.max(6, rad * 2)}px`;
    ring.style.transform = `translate3d(${dispX - rad}px, ${dispY - rad}px, 0)`;
  }

  function onCanvasDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const pos = canvasPos(e);
    const canvas = canvasRef.current;
    if (!pos || !canvas || strokeRef.current) return;
    e.preventDefault();
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // pointer already gone
    }
    strokeRef.current = {
      pointerId: e.pointerId,
      x: pos.x,
      y: pos.y,
      lastT: e.timeStamp,
      pressure: 0.85,
      residual: 0,
      swT: 0,
      snapTaken: false,
    };
    stampOnce(pos.x, pos.y, 0, 0, 0.85);
    renderDirty();
    refreshSwatch(pos.x, pos.y);
    ringUpdate(pos.x, pos.y, 0.85);
  }

  function onCanvasMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const pos = canvasPos(e);
    if (!pos) return;
    const s = strokeRef.current;

    if (!s || e.pointerId !== s.pointerId) {
      // hovering: follow with the brush ring, refresh the mix now and then
      hoverRef.current = pos;
      ringUpdate(pos.x, pos.y, 0.85);
      // event timestamps stand in for a clock here, they are safe to read
      if (e.timeStamp - hoverTRef.current > 60) {
        hoverTRef.current = e.timeStamp;
        refreshSwatch(pos.x, pos.y);
      }
      return;
    }

    // pressure from speed: slow strokes go on thick, fast ones stay thin
    const dt = Math.max(1, e.timeStamp - s.lastT);
    const dx = pos.x - s.x;
    const dy = pos.y - s.y;
    const dist = Math.hypot(dx, dy);
    const speed = dist / dt; // canvas px per ms
    const target = Math.min(1, Math.max(0.25, 1 - speed / 1.1));
    s.pressure = s.pressure * 0.72 + target * 0.28;

    if (dist > 0.01) {
      const ux = dx / dist;
      const uy = dy / dist;
      const radius = stampRadius(s.pressure);
      // stamp along the segment, spacing adapts so fast swipes stay smooth
      // and the work per event stays bounded
      const spacing = Math.max(1.5, radius * 0.28, dist / 64);
      let d0 = spacing - s.residual;
      let count = 0;
      while (d0 <= dist && count < 64) {
        stampOnce(s.x + ux * d0, s.y + uy * d0, ux, uy, s.pressure);
        d0 += spacing;
        count++;
      }
      s.residual = (s.residual + dist) % spacing;
    }

    s.x = pos.x;
    s.y = pos.y;
    s.lastT = e.timeStamp;
    renderDirty();
    ringUpdate(pos.x, pos.y, s.pressure);

    if (e.timeStamp - s.swT > 60) {
      s.swT = e.timeStamp;
      refreshSwatch(pos.x, pos.y);
    }
  }

  // wet strokes dry out between them: the smudge finger keeps working for a
  // few strokes after painting, then the surface settles
  function dryLayer() {
    const L = layerRef.current;
    if (!L) return;
    let x0 = W;
    let y0 = H;
    let x1 = -1;
    let y1 = -1;
    for (let i = WATER; i < L.length; i += STRIDE) {
      const w = L[i];
      if (w === 0) continue;
      const nw = (w * DRY_RATE) | 0;
      if (nw === w) continue;
      L[i] = nw;
      const pi = (i - WATER) / STRIDE;
      const px = pi % W;
      const py = (pi / W) | 0;
      if (px < x0) x0 = px;
      if (py < y0) y0 = py;
      if (px > x1) x1 = px;
      if (py > y1) y1 = py;
    }
    if (x1 < 0) return;
    renderRect(x0, y0, x1, y1);
  }

  function endStroke(e: React.PointerEvent<HTMLCanvasElement>) {
    const s = strokeRef.current;
    if (!s || s.pointerId !== e.pointerId) return;
    strokeRef.current = null;
    const canvas = canvasRef.current;
    if (canvas) {
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        // capture was already gone
      }
    }
    renderDirty();
    dryLayer();
    refreshSwatch(s.x, s.y);
  }

  function onCanvasLeave() {
    hoverRef.current = null;
    if (strokeRef.current) return; // pointer is captured, stroke continues
    const ring = ringRef.current;
    if (ring) ring.style.display = "none";
  }

  /* --- control handlers --- */

  function pickPigment(i: number) {
    pigRef.current = i;
    setPigment(i);
    const h = hoverRef.current;
    refreshSwatch(h ? h.x : null, h ? h.y : H / 2);
  }

  function pickSize(v: number) {
    sizeRef.current = v;
    setSize(v);
  }

  function pickLoad(v: number) {
    loadRef.current = v;
    setLoad(v);
    const h = hoverRef.current;
    refreshSwatch(h ? h.x : null, h ? h.y : H / 2);
  }

  function pickWater(v: number) {
    waterRef.current = v;
    setWater(v);
    const h = hoverRef.current;
    refreshSwatch(h ? h.x : null, h ? h.y : H / 2);
  }

  function pickMode(m: "paint" | "smudge") {
    modeRef.current = m;
    setMode(m);
    const h = hoverRef.current;
    refreshSwatch(h ? h.x : null, h ? h.y : H / 2);
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctxRef.current = ctx;
    layerRef.current = new Uint8Array(W * H * STRIDE); // zero is bare paper
    imgRef.current = ctx.createImageData(W, H);
    renderAll();
    refreshSwatch(null, H / 2);
    // canvas setup only happens once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* --- palette plumbing --- */

  const blobs = PIGMENTS.map((_, i) => {
    const tube = tubeRgb(i);
    return {
      base: rgbToHex(tube),
      hi: rgbToHex(shadeRgb(tube, 0.45)),
      lo: rgbToHex(shadeRgb(tube, -0.34)),
    };
  });

  const sliderCls = "w-20 accent-accent cursor-pointer";
  const labelCls = "flex items-center gap-2 text-[11px] text-muted select-none";
  const btnCls =
    "px-2.5 py-1.5 rounded-md text-[11px] text-secondary bg-white/5 hover:bg-accent/10 hover:text-primary transition-colors duration-200";

  return (
    <div className="flex flex-col gap-5 touch-none select-none">
      {/* the tray: tube colors as paint blobs, sitting in a wooden strip */}
      <div
        className="flex flex-wrap items-center justify-between gap-y-3 rounded-xl border border-[#2a2a2a] px-4 py-3"
        style={{
          background: "linear-gradient(180deg, #2c241b 0%, #1d1915 60%, #171412 100%)",
          boxShadow:
            "inset 0 1px 0 rgba(255,232,190,0.06), 0 4px 16px -8px rgba(0,0,0,0.6)",
        }}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          {PIGMENTS.map((p, i) => (
            <button
              key={p.name}
              type="button"
              onClick={() => pickPigment(i)}
              onMouseEnter={() => setHoverPig(i)}
              onMouseLeave={() => setHoverPig(null)}
              title={p.name}
              aria-label={p.name}
              aria-pressed={pigment === i}
              className={`size-9 rounded-full transition-transform duration-150 hover:scale-110 active:scale-95 ${
                pigment === i
                  ? "scale-[1.15] -translate-y-0.5 ring-2 ring-accent ring-offset-2 ring-offset-[#1d1915]"
                  : ""
              }`}
              style={{
                background: `radial-gradient(circle at 32% 28%, ${blobs[i].hi} 0%, ${blobs[i].base} 46%, ${blobs[i].lo} 100%)`,
                boxShadow:
                  "inset 0 2px 3px rgba(255,255,255,0.28), inset 0 -3px 5px rgba(0,0,0,0.35), 0 1px 2px rgba(0,0,0,0.45)",
              }}
            />
          ))}
        </div>
        <span className="text-[11px] tracking-wide text-secondary" aria-live="polite">
          {PIGMENTS[hoverPig ?? pigment].name}
        </span>
      </div>

      {/* controls */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-xl border border-[#2a2a2a] bg-[#1a1a1a] p-3">
        <label className={labelCls}>
          size
          <input
            type="range"
            min={4}
            max={56}
            step={1}
            value={size}
            onChange={(e) => pickSize(Number(e.target.value))}
            className={sliderCls}
          />
          <span className="w-6 tabular-nums text-secondary">{size}</span>
        </label>
        <label className={labelCls}>
          load
          <input
            type="range"
            min={10}
            max={100}
            step={1}
            value={load}
            onChange={(e) => pickLoad(Number(e.target.value))}
            className={sliderCls}
          />
          <span className="w-8 tabular-nums text-secondary">{load}%</span>
        </label>
        <label className={labelCls}>
          water
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={water}
            onChange={(e) => pickWater(Number(e.target.value))}
            className={sliderCls}
          />
          <span className="w-8 tabular-nums text-secondary">{water}%</span>
        </label>

        <span
          className="flex items-center gap-2"
          title="what the brush would set down here, through the pigment model"
        >
          <span
            className="size-8 rounded-full border border-black/40"
            style={{
              background: swatch,
              boxShadow:
                "inset 0 2px 4px rgba(255,255,255,0.35), inset 0 -2px 4px rgba(0,0,0,0.22)",
            }}
          />
          <span className="text-[10px] uppercase tracking-wider text-muted">mix</span>
        </span>

        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => pickMode(mode === "paint" ? "smudge" : "paint")}
            aria-pressed={mode === "smudge"}
            title="smudge: drag the wet paint itself around, wettest right after a stroke"
            className={`px-2.5 py-1.5 rounded-md text-[11px] transition-colors duration-200 ${
              mode === "smudge"
                ? "bg-accent/20 text-accent"
                : "bg-white/5 text-secondary hover:bg-accent/10"
            }`}
          >
            smudge
          </button>
          <button
            type="button"
            onClick={undo}
            disabled={undoCount === 0}
            title={`back one stroke, ${UNDO_STEPS} kept`}
            className={`${btnCls} ${undoCount === 0 ? "opacity-40" : ""}`}
          >
            undo
          </button>
          <button type="button" onClick={clearCanvas} title="fresh paper" className={btnCls}>
            clear
          </button>
          <button
            type="button"
            onClick={savePng}
            title="download the painting as a png"
            className={btnCls}
          >
            save
          </button>
        </div>
      </div>

      {/* the sheet: warm paper inside the dark frame */}
      <div
        className="rounded-xl border border-[#2a2a2a] bg-[#111111] p-2"
        style={{ boxShadow: "0 16px 44px -20px rgba(0,0,0,0.75)" }}
      >
        <div className="relative overflow-hidden rounded-[6px]">
          <canvas
            ref={canvasRef}
            width={W}
            height={H}
            className="block w-full touch-none cursor-crosshair"
            style={{ background: `rgb(${PAPER_RGB.join(", ")})` }}
            onPointerDown={onCanvasDown}
            onPointerMove={onCanvasMove}
            onPointerUp={endStroke}
            onPointerCancel={endStroke}
            onPointerLeave={onCanvasLeave}
          />
          <div
            className="pointer-events-none absolute inset-0 rounded-[6px]"
            style={{
              boxShadow:
                "inset 0 3px 12px rgba(45,33,22,0.32), inset 0 1px 3px rgba(45,33,22,0.25)",
            }}
          />
          <div
            ref={ringRef}
            className="absolute left-0 top-0 pointer-events-none rounded-full border-2 border-white/70 mix-blend-difference"
            style={{ display: "none" }}
          />
        </div>
      </div>

      <p className="text-xs text-muted text-center">
        pick a pigment and drag on the paper. slow strokes load more paint
        than quick ones, water thins the color and spreads it out, and smudge
        drags the wet paint itself around while it is still damp.
      </p>
    </div>
  );
}
