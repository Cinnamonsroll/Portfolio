"use client";

import { useEffect, useRef, useState } from "react";

const W = 500;
const H = 500;
// the ground: a titanium white canvas
const PAPER = "#f8f5ee";
const UNDO_STEPS = 12;

type Lin = [number, number, number];

// Names and hexes of the paint bases. Colors mix on reflectances, so these
// hexes read as tube paint, not screen colors.
const PIGMENTS: Array<{ name: string; hex: string }> = [
  { name: "Titanium White", hex: "#f8f5ee" },
  { name: "Ivory Black", hex: "#2a2624" },
  { name: "Cadmium Yellow", hex: "#fdd53e" },
  { name: "Cadmium Red", hex: "#e34234" },
  { name: "Ultramarine Blue", hex: "#2c4a9e" },
  { name: "Viridian", hex: "#40826d" },
  { name: "Burnt Sienna", hex: "#8a3324" },
];

/* --- sRGB <-> linear light, with LUTs so the pixel loop stays cheap --- */

const SRGB_TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LIN[i] =
    c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

const LUT_N = 4096;
const LIN_TO_SRGB = new Uint8Array(LUT_N);
for (let i = 0; i < LUT_N; i++) {
  const v = i / (LUT_N - 1);
  const s = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  LIN_TO_SRGB[i] = Math.round(Math.min(1, Math.max(0, s)) * 255);
}

const toByte = (lin: number): number => {
  const i = Math.max(0, Math.min(LUT_N - 1, (lin * (LUT_N - 1)) | 0));
  return LIN_TO_SRGB[i];
};

const hexToLin = (hex: string): Lin => [
  SRGB_TO_LIN[parseInt(hex.slice(1, 3), 16)],
  SRGB_TO_LIN[parseInt(hex.slice(3, 5), 16)],
  SRGB_TO_LIN[parseInt(hex.slice(5, 7), 16)],
];

const PIGMENT_LIN: Array<{ name: string; hex: string; lin: Lin }> =
  PIGMENTS.map((p) => ({ ...p, lin: hexToLin(p.hex) }));

const PAPER_LIN = hexToLin(PAPER);

// THE MIXING MODEL. Pigments blend by the pigment-weighted geometric mean of
// their reflectances in linear space: R' = R0^(1-w) * Rp^w per channel, then
// re-encoded to sRGB. That is the subtractive (multiplicative) blend, so
// cadmium yellow over ultramarine trends green, cadmium red over white goes
// pink, and ivory black always darkens. No RGB lerp anywhere.
const geoMix = (a: number, b: number, w: number): number =>
  w >= 1 ? b : Math.exp((1 - w) * Math.log(a) + w * Math.log(b));

type Stroke = {
  pointerId: number;
  x: number;
  y: number;
  lastT: number;
  pressure: number; // slower = higher
  residual: number; // distance carried over to the next stamp
  stamps: number;
  baseLin: Lin | null; // pixel under the brush when the stroke started
  swT: number; // swatch throttle clock
  snapTaken: boolean; // undo snapshot pushed before the first dab
};

export function PaintApp() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const ringRef = useRef<HTMLDivElement | null>(null);
  const strokeRef = useRef<Stroke | null>(null);
  const hoverRef = useRef<{ x: number; y: number } | null>(null);
  const hoverTRef = useRef(0);
  const undoStack = useRef<string[]>([]);

  const [pigment, setPigment] = useState(2); // start on cadmium yellow
  const [size, setSize] = useState(20);
  const [load, setLoad] = useState(80);
  const [water, setWater] = useState(15);
  const [mode, setMode] = useState<"paint" | "smudge">("paint");
  const [swatch, setSwatch] = useState("#e9d9a0");
  const [undoCount, setUndoCount] = useState(0);

  // mirrors of state that the pointer path reads mid stroke
  const pigRef = useRef(pigment);
  const sizeRef = useRef(size);
  const loadRef = useRef(load);
  const waterRef = useRef(water);
  const modeRef = useRef<"paint" | "smudge">(mode);

  /* --- brush feel --- */

  const stampRadius = (pressure: number): number => {
    const waterW = waterRef.current / 100;
    return (sizeRef.current / 2) * (0.6 + 0.4 * pressure) * (1 + 0.22 * waterW);
  };

  const strokeAlpha = (pressure: number): number => 0.35 + 0.65 * pressure;

  const effLoad = (): number => {
    const waterW = waterRef.current / 100;
    return (loadRef.current / 100) * (1 - 0.65 * waterW);
  };

  /* --- sampling: average of a small patch, in linear light --- */

  function sampleLinear(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    rad: number,
  ): Lin {
    const cx = Math.round(Math.min(W - 1, Math.max(0, x)));
    const cy = Math.round(Math.min(H - 1, Math.max(0, y)));
    const sx = Math.max(0, cx - rad);
    const sy = Math.max(0, cy - rad);
    const sw = Math.min(W - sx, rad * 2 + 1);
    const sh = Math.min(H - sy, rad * 2 + 1);
    const img = ctx.getImageData(sx, sy, sw, sh);
    const d = img.data;
    let r = 0;
    let g = 0;
    let b = 0;
    const n = sw * sh;
    for (let i = 0; i < n * 4; i += 4) {
      r += SRGB_TO_LIN[d[i]];
      g += SRGB_TO_LIN[d[i + 1]];
      b += SRGB_TO_LIN[d[i + 2]];
    }
    return [r / n, g / n, b / n];
  }

  /* --- one brush dab: this is the mixing step, per pixel --- */

  function dab(
    cx: number,
    cy: number,
    radius: number,
    alpha: number,
    dirX: number,
    dirY: number,
  ) {
    const ctx = ctxRef.current;
    if (!ctx || radius <= 0.5) return;

    const waterW = waterRef.current / 100;
    const smudgeMode = modeRef.current === "smudge";
    // water makes the edge softer and the stroke wider (it spreads)
    const inner = Math.min(0.85, 0.55 + 0.3 * waterW);
    const band = 1 - inner;

    // wet paint: sample what the brush just passed over and drag it along
    let sample: Lin | null = null;
    if (smudgeMode || waterW > 0.04) {
      const back = radius * (smudgeMode ? 1.15 : 0.9);
      sample = sampleLinear(ctx, cx - dirX * back, cy - dirY * back, 4);
    }

    // effective stroke color: the pigment, pre-mixed with the wet sample
    const pig = PIGMENT_LIN[pigRef.current].lin;
    let sR = pig[0];
    let sG = pig[1];
    let sB = pig[2];
    if (!smudgeMode && sample && waterW > 0.04) {
      const bleed = waterW * 0.4;
      sR = geoMix(pig[0], sample[0], bleed);
      sG = geoMix(pig[1], sample[1], bleed);
      sB = geoMix(pig[2], sample[2], bleed);
    }

    const loadW = effLoad();
    const R = Math.ceil(radius);
    const x0 = Math.max(0, Math.floor(cx - R));
    const y0 = Math.max(0, Math.floor(cy - R));
    const x1 = Math.min(W - 1, Math.ceil(cx + R));
    const y1 = Math.min(H - 1, Math.ceil(cy + R));
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    if (w <= 0 || h <= 0) return;

    const img = ctx.getImageData(x0, y0, w, h);
    const d = img.data;
    const invR = 1 / radius;
    const radSq = radius * radius;

    for (let py = y0; py <= y1; py++) {
      const dy = py + 0.5 - cy;
      const dySq = dy * dy;
      for (let px = x0; px <= x1; px++) {
        const dx = px + 0.5 - cx;
        const dist2 = dx * dx + dySq;
        if (dist2 > radSq) continue;
        const t = Math.sqrt(dist2) * invR;
        // round soft brush: flat inside, smooth falloff outside
        let a = alpha;
        if (t > inner) a *= 1 - (t - inner) / band;
        a = a * a * (3 - 2 * a);
        if (a < 0.004) continue;

        const i = ((py - y0) * w + (px - x0)) * 4;
        const r0 = SRGB_TO_LIN[d[i]];
        const g0 = SRGB_TO_LIN[d[i + 1]];
        const b0 = SRGB_TO_LIN[d[i + 2]];

        if (smudgeMode) {
          if (!sample) continue;
          // no fresh pigment, just drag a little of the wet paint around
          const k = Math.min(1, waterW * 0.6 * a);
          d[i] = toByte(geoMix(r0, sample[0], k));
          d[i + 1] = toByte(geoMix(g0, sample[1], k));
          d[i + 2] = toByte(geoMix(b0, sample[2], k));
        } else {
          // both sides become linear reflectance, the stroke carries weight
          // a * load, and the pigment-weighted geometric mean lands there
          const wg = Math.min(1, a * loadW);
          d[i] = toByte(geoMix(r0, sR, wg));
          d[i + 1] = toByte(geoMix(g0, sG, wg));
          d[i + 2] = toByte(geoMix(b0, sB, wg));
        }
      }
    }

    ctx.putImageData(img, x0, y0);
  }

  /* --- undo: PNG dataURL snapshots, capped so memory stays small --- */

  function snapshot() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const stack = undoStack.current;
    if (stack.length >= UNDO_STEPS) stack.shift();
    stack.push(canvas.toDataURL("image/png"));
    setUndoCount(stack.length);
  }

  function undo() {
    const last = undoStack.current.pop();
    setUndoCount(undoStack.current.length);
    if (!last) return;
    const ctx = ctxRef.current;
    if (!ctx) return;
    const img = new Image();
    img.onload = () => {
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.drawImage(img, 0, 0);
    };
    img.src = last;
  }

  function fillPaper() {
    const ctx = ctxRef.current;
    if (!ctx) return;
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  function clearCanvas() {
    snapshot();
    fillPaper();
    strokeRef.current = null;
    refreshSwatch(null);
  }

  function savePng() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/png");
    a.download = "paint.png";
    a.click();
  }

  /* --- the "what lands on the canvas" swatch --- */

  function refreshSwatch(x: number | null, y = 0) {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const base: Lin = x === null ? PAPER_LIN : sampleLinear(ctx, x, y, 2);
    const pig = PIGMENT_LIN[pigRef.current].lin;
    let r: number;
    let g: number;
    let b: number;
    if (modeRef.current === "smudge") {
      // nothing new lands in smudge mode, the brush just moves paint
      r = base[0];
      g = base[1];
      b = base[2];
    } else {
      const w = Math.min(1, Math.max(0, effLoad() * 0.9));
      r = geoMix(base[0], pig[0], w);
      g = geoMix(base[1], pig[1], w);
      b = geoMix(base[2], pig[2], w);
    }
    setSwatch(`rgb(${toByte(r)}, ${toByte(g)}, ${toByte(b)})`);
  }

  // during a stroke the swatch accumulates: after n stamps of weight w the
  // effective mix is 1 - (1-w)^n toward the pigment, computed in closed form
  function strokeSwatch() {
    const s = strokeRef.current;
    if (!s || !s.baseLin) return;
    if (modeRef.current === "smudge") {
      setSwatch(
        `rgb(${toByte(s.baseLin[0])}, ${toByte(s.baseLin[1])}, ${toByte(
          s.baseLin[2],
        )})`,
      );
      return;
    }
    const wEach = effLoad() * strokeAlpha(s.pressure);
    const wTotal = 1 - Math.pow(1 - Math.min(0.98, wEach), Math.max(1, s.stamps));
    const pig = PIGMENT_LIN[pigRef.current].lin;
    setSwatch(
      `rgb(${toByte(geoMix(s.baseLin[0], pig[0], wTotal))}, ${toByte(
        geoMix(s.baseLin[1], pig[1], wTotal),
      )}, ${toByte(geoMix(s.baseLin[2], pig[2], wTotal))})`,
    );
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

  function ringUpdate(x: number, y: number) {
    const ring = ringRef.current;
    const c = canvasRef.current;
    if (!ring || !c) return;
    const r = c.getBoundingClientRect();
    if (r.width === 0) return;
    const s = strokeRef.current;
    const p = s ? s.pressure : 0.85;
    const rad = stampRadius(p) * (r.width / W);
    const dispX = (x / W) * r.width;
    const dispY = (y / H) * r.height;
    ring.style.display = "block";
    ring.style.width = `${Math.max(6, rad * 2)}px`;
    ring.style.height = `${Math.max(6, rad * 2)}px`;
    ring.style.transform = `translate3d(${dispX - rad}px, ${dispY - rad}px, 0)`;
  }

  function stampOnce(
    x: number,
    y: number,
    ux: number,
    uy: number,
    radius: number,
    alpha: number,
  ) {
    const s = strokeRef.current;
    // snapshot for undo right before the stroke touches pixels
    if (s && !s.snapTaken) {
      s.snapTaken = true;
      snapshot();
    }
    dab(x, y, radius, alpha, ux, uy);
  }

  function onCanvasDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const pos = canvasPos(e);
    const canvas = canvasRef.current;
    const ctx = ctxRef.current;
    if (!pos || !canvas || !ctx || strokeRef.current) return;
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
      stamps: 0,
      baseLin: sampleLinear(ctx, pos.x, pos.y, 2),
      swT: 0,
      snapTaken: false,
    };
    stampOnce(pos.x, pos.y, 0, 0, stampRadius(0.85), strokeAlpha(0.85));
    strokeRef.current.stamps = 1;
    strokeSwatch();
    ringUpdate(pos.x, pos.y);
  }

  function onCanvasMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const pos = canvasPos(e);
    if (!pos) return;
    const s = strokeRef.current;

    if (!s || e.pointerId !== s.pointerId) {
      // hovering: follow with the brush ring, refresh the mix now and then
      hoverRef.current = pos;
      ringUpdate(pos.x, pos.y);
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
      const alpha = strokeAlpha(s.pressure);
      // stamp along the segment, spacing adapts so fast swipes stay smooth
      // and the work per event stays bounded
      const spacing = Math.max(1.5, radius * 0.28, dist / 64);
      let d0 = spacing - s.residual;
      let count = 0;
      while (d0 <= dist && count < 64) {
        stampOnce(s.x + ux * d0, s.y + uy * d0, ux, uy, radius, alpha);
        d0 += spacing;
        count++;
      }
      s.residual = (s.residual + dist) % spacing;
      s.stamps += count;
    }

    s.x = pos.x;
    s.y = pos.y;
    s.lastT = e.timeStamp;
    ringUpdate(pos.x, pos.y);

    if (e.timeStamp - s.swT > 60) {
      s.swT = e.timeStamp;
      strokeSwatch();
    }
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
    strokeSwatch();
  }

  function onCanvasLeave() {
    hoverRef.current = null;
    if (strokeRef.current) return; // pointer is captured, stroke continues
    const ring = ringRef.current;
    if (ring) ring.style.display = "none";
  }

  /* --- control handlers (state + mirror + swatch refresh) --- */

  function pickPigment(i: number) {
    pigRef.current = i;
    setPigment(i);
    const h = hoverRef.current;
    refreshSwatch(h ? h.x : null, h ? h.y : 0);
  }

  function pickSize(v: number) {
    sizeRef.current = v;
    setSize(v);
  }

  function pickLoad(v: number) {
    loadRef.current = v;
    setLoad(v);
    const h = hoverRef.current;
    refreshSwatch(h ? h.x : null, h ? h.y : 0);
  }

  function pickWater(v: number) {
    waterRef.current = v;
    setWater(v);
    const h = hoverRef.current;
    refreshSwatch(h ? h.x : null, h ? h.y : 0);
  }

  function pickMode(m: "paint" | "smudge") {
    modeRef.current = m;
    setMode(m);
    const h = hoverRef.current;
    refreshSwatch(h ? h.x : null, h ? h.y : 0);
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctxRef.current = ctx;
    fillPaper();
    refreshSwatch(null);
    // canvas setup only happens once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sliderCls = "w-20 accent-accent cursor-pointer";
  const labelCls =
    "flex items-center gap-2 text-[11px] text-muted select-none";
  const btnCls =
    "px-2.5 py-1.5 rounded-md text-[11px] text-secondary bg-black/5 hover:bg-accent/10 transition-colors duration-200";

  return (
    <div className="flex flex-col gap-6 touch-none select-none">
      {/* pigment palette: paint bases, not screen swatches */}
      <div className="flex flex-wrap items-center gap-3 p-3 bg-black/10 rounded-lg justify-center">
        {PIGMENT_LIN.map((p, i) => (
          <button
            key={p.name}
            type="button"
            onClick={() => pickPigment(i)}
            title={p.name}
            aria-label={p.name}
            aria-pressed={pigment === i}
            className={`size-9 rounded-full transition-transform duration-150 hover:scale-110 active:scale-95 ${
              pigment === i
                ? "ring-2 ring-accent ring-offset-2 ring-offset-bg-primary"
                : ""
            }`}
            style={{
              background: p.hex,
              boxShadow:
                "inset 0 -3px 5px rgba(0,0,0,0.28), inset 0 2px 3px rgba(255,255,255,0.4)",
            }}
          />
        ))}
      </div>

      {/* utility row */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 p-3 bg-black/10 rounded-lg">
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
          title="what lands on the canvas"
        >
          <span
            className="size-7 rounded-full border-2 border-black/40"
            style={{ background: swatch }}
          />
          <span className="text-[10px] uppercase tracking-wider text-muted">
            mix
          </span>
        </span>

        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => pickMode(mode === "paint" ? "smudge" : "paint")}
            aria-pressed={mode === "smudge"}
            title="smudge: drag the paint around while it is wet, needs water"
            className={`px-2.5 py-1.5 rounded-md text-[11px] transition-colors duration-200 ${
              mode === "smudge"
                ? "bg-accent/20 text-accent"
                : "bg-black/5 text-secondary hover:bg-accent/10"
            }`}
          >
            smudge
          </button>
          <button
            type="button"
            onClick={undo}
            disabled={undoCount === 0}
            title="undo a stroke"
            className={`${btnCls} ${undoCount === 0 ? "opacity-40" : ""}`}
          >
            undo
          </button>
          <button type="button" onClick={clearCanvas} title="start over" className={btnCls}>
            clear
          </button>
          <button type="button" onClick={savePng} title="save a png" className={btnCls}>
            save
          </button>
        </div>
      </div>

      {/* the canvas */}
      <div className="relative rounded-lg border border-border overflow-hidden bg-black/10">
        <canvas
          ref={canvasRef}
          width={W}
          height={H}
          className="block w-full touch-none cursor-crosshair"
          onPointerDown={onCanvasDown}
          onPointerMove={onCanvasMove}
          onPointerUp={endStroke}
          onPointerCancel={endStroke}
          onPointerLeave={onCanvasLeave}
        />
        <div
          ref={ringRef}
          className="absolute left-0 top-0 pointer-events-none rounded-full border-2 border-white/70 mix-blend-difference"
          style={{ display: "none" }}
        />
      </div>

      <p className="text-xs text-muted text-center">
        slow strokes go on thick and fast ones stay thin, water thins the
        paint, drag with smudge while it is wet
      </p>
    </div>
  );
}
