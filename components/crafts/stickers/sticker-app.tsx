"use client";

import { useState, useCallback, useRef, useEffect } from "react";

const CDN = "https://cdn.jsdelivr.net/gh/twitter/twemoji@latest/assets/svg";

const EMOJIS = [
  ["1f49c", "heart"],
  ["1f44d", "thumbs up"],
  ["1f525", "fire"],
  ["2728", "sparkles"],
  ["1f31f", "glowing star"],
  ["1f389", "party popper"],
  ["1f308", "rainbow"],
  ["1f496", "sparkling heart"],
  ["1f953", "bacon"],
  ["1f34c", "banana"],
] as const;

type PlacedSticker = {
  id: number;
  emoji: string;
  x: number;
  y: number;
  rotate: number;
  entering: boolean;
};

// A sticker's live position, velocity and easing live here, outside React
// state. This map is the source of truth while something moves; state only
// catches up when a sticker settles, so re-renders stay off the hot path.
type Body = {
  x: number;
  y: number;
  vx: number;
  vy: number; // px per 16.7ms frame
  rotate: number;
  tilt: number; // leans into drag velocity, eases back to 0
  scale: number; // lifted to 1.12 while dragged, eases back to 1
  dirty: boolean;
};

type PlacedDrag = {
  id: number;
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  lastT: number;
  vx: number;
  vy: number;
  moved: boolean;
};

const OUTLINE =
  "drop-shadow(-2px 0 0 white) drop-shadow(2px 0 0 white) drop-shadow(0 -2px 0 white) drop-shadow(0 2px 0 white) drop-shadow(0 0 4px rgba(0,0,0,0.15))";

const REST_SHADOW = "drop-shadow(0 2px 6px rgba(0,0,0,0.35))";
const LIFT_SHADOW = "drop-shadow(0 10px 20px rgba(0,0,0,0.5))";

const STICKER_SZ = 44;
const HALF_SZ = STICKER_SZ / 2;

const FRICTION = 0.92; // velocity kept per frame while gliding
const BOUNCE = 0.72; // energy kept after hitting a wall
const MAX_VEL = 44; // px per frame, keeps throws playable
const REST = 0.06; // speed below which a glide ends
const LIFT = 1.12; // scale while dragged

const randomRotate = () => Math.floor(Math.random() * 24 - 12);

const VB_W = 500;
const VB_H = 500;
const PP = { x: 65, y: 20, w: 370, h: 450 };

function StickerImg({ code, size }: { code: string; size: number }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={`${CDN}/${code}.svg`}
      alt=""
      className="pointer-events-none select-none"
      draggable={false}
      style={{ width: size, height: size, filter: OUTLINE }}
    />
  );
}

export function StickerApp() {
  const [placed, setPlaced] = useState<PlacedSticker[]>([]);
  const idCounter = useRef(0);
  const [poof, setPoof] = useState<{ x: number; y: number; id: number } | null>(
    null,
  );
  const [drag, setDrag] = useState<{
    emoji: string;
    x: number;
    y: number;
  } | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [exitingId, setExitingId] = useState<number | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    emoji: string;
    isDragging: boolean;
  } | null>(null);
  const poofTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  const bodies = useRef<Map<number, Body>>(new Map());
  const nodes = useRef<Map<number, HTMLButtonElement>>(new Map());
  const placedDragRef = useRef<PlacedDrag | null>(null);
  const animRef = useRef(0);
  const lastTRef = useRef(0);
  const boundsRef = useRef({ w: VB_W, h: VB_H });

  useEffect(() => {
    const bodyMap = bodies.current;
    const nodeMap = nodes.current;
    return () => {
      if (animRef.current) cancelAnimationFrame(animRef.current);
      bodyMap.clear();
      nodeMap.clear();
      clearTimeout(poofTimer.current);
    };
  }, []);

  // One write per sticker per frame: translate, lean and lift in a single
  // transform string.
  const paint = useCallback((id: number) => {
    const el = nodes.current.get(id);
    const b = bodies.current.get(id);
    if (!el || !b) return;
    el.style.transform = `translate3d(${b.x}px, ${b.y}px, 0) rotate(${
      b.rotate + b.tilt
    }deg) scale(${b.scale})`;
  }, []);

  // Hand settled positions back to React once. The style prop then renders
  // the exact same transform string, so nothing jumps.
  const settle = useCallback((landed: Array<[number, number, number]>) => {
    if (landed.length === 0) return;
    setPlaced((prev) =>
      prev.map((s) => {
        const found = landed.find(([id]) => id === s.id);
        return found ? { ...s, x: found[1], y: found[2] } : s;
      }),
    );
  }, []);

  // The physics loop only runs while some sticker has velocity or easing
  // left to do. Friction, wall bounces and the settle write all happen here,
  // straight to the DOM.
  const tickRef = useRef<(now: number) => void>(() => {});
  useEffect(() => {
    tickRef.current = (now: number) => {
      const dtRaw = lastTRef.current ? now - lastTRef.current : 16.7;
      lastTRef.current = now;
      const dt = Math.min(Math.max(dtRaw, 4), 50) / 16.7;

      const draggedId = placedDragRef.current?.id ?? -1;
      const landed: Array<[number, number, number]> = [];
      let active = false;

      bodies.current.forEach((b, id) => {
        if (id === draggedId) return; // driven by the pointer, not the loop

        let moving = false;

        if (b.vx !== 0 || b.vy !== 0) {
          const wall = boundsRef.current;
          b.x += b.vx * dt;
          b.y += b.vy * dt;
          if (b.vx !== 0) {
            if (b.x < 0) {
              b.x = 0;
              b.vx = Math.abs(b.vx) * BOUNCE;
            } else if (b.x > wall.w - STICKER_SZ) {
              b.x = wall.w - STICKER_SZ;
              b.vx = -Math.abs(b.vx) * BOUNCE;
            }
          }
          if (b.vy !== 0) {
            if (b.y < 0) {
              b.y = 0;
              b.vy = Math.abs(b.vy) * BOUNCE;
            } else if (b.y > wall.h - STICKER_SZ) {
              b.y = wall.h - STICKER_SZ;
              b.vy = -Math.abs(b.vy) * BOUNCE;
            }
          }
          const f = Math.pow(FRICTION, dt);
          b.vx *= f;
          b.vy *= f;
          if (Math.abs(b.vx) < REST) b.vx = 0;
          if (Math.abs(b.vy) < REST) b.vy = 0;
          if (b.vx !== 0 || b.vy !== 0) moving = true;
        }

        if (b.scale !== 1) {
          b.scale += (1 - b.scale) * Math.min(1, 0.16 * dt);
          if (Math.abs(b.scale - 1) < 0.002) b.scale = 1;
          else moving = true;
        }
        if (b.tilt !== 0) {
          b.tilt *= Math.pow(0.86, dt);
          if (Math.abs(b.tilt) < 0.05) b.tilt = 0;
          else moving = true;
        }

        if (moving) {
          paint(id);
          active = true;
        } else if (b.dirty) {
          b.dirty = false;
          landed.push([id, b.x, b.y]);
        }
      });

      if (landed.length > 0) settle(landed);

      if (active) {
        animRef.current = requestAnimationFrame(tickRef.current);
      } else {
        animRef.current = 0;
      }
    };
  }, [paint, settle]);

  const wake = useCallback(() => {
    if (!animRef.current) {
      lastTRef.current = 0;
      animRef.current = requestAnimationFrame(tickRef.current);
    }
  }, []);

  const attachSticker = useCallback((el: HTMLButtonElement | null) => {
    if (!el) return;
    const id = Number(el.dataset.id);
    if (Number.isNaN(id)) return;
    nodes.current.set(id, el);
    return () => {
      nodes.current.delete(id);
    };
  }, []);

  /* --- tray: drag a fresh sticker onto the notebook --- */

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    const target = e.currentTarget as HTMLElement;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // pointer already gone
    }
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      emoji: target.dataset.emoji ?? "",
      isDragging: false,
    };
  }, []);

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    if (!d.isDragging) {
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      if (Math.abs(dx) + Math.abs(dy) <= 8) return;
      d.isDragging = true;
    }
    setDrag({ emoji: d.emoji, x: e.clientX, y: e.clientY });
  }, []);

  const handlePointerUp = useCallback((e: React.PointerEvent) => {
    const d = dragRef.current;
    dragRef.current = null;
    setDrag(null);

    if (!d?.isDragging) return;

    const el = surfaceRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    boundsRef.current.w = r.width;
    boundsRef.current.h = r.height;

    const sx = r.width / VB_W;
    const sy = r.height / VB_H;
    const halfW = (HALF_SZ / r.width) * VB_W;
    const halfH = (HALF_SZ / r.height) * VB_H;
    const onPaper =
      e.clientX >= r.left + (PP.x + halfW) * sx &&
      e.clientX <= r.left + (PP.x + PP.w - halfW) * sx &&
      e.clientY >= r.top + (PP.y + halfH) * sy &&
      e.clientY <= r.top + (PP.y + PP.h - halfH) * sy;

    if (!onPaper) {
      const id = Date.now() + Math.random();
      setPoof({ x: e.clientX, y: e.clientY, id });
      clearTimeout(poofTimer.current);
      poofTimer.current = setTimeout(
        () => setPoof((p) => (p?.id === id ? null : p)),
        400,
      );
      return;
    }

    const newId = idCounter.current++;
    const x = e.clientX - r.left - HALF_SZ;
    const y = e.clientY - r.top - HALF_SZ;
    const rotate = randomRotate();
    bodies.current.set(newId, {
      x,
      y,
      vx: 0,
      vy: 0,
      rotate,
      tilt: 0,
      scale: 1,
      dirty: false,
    });
    setPlaced((prev) => [
      ...prev,
      { id: newId, emoji: d.emoji, x, y, rotate, entering: true },
    ]);
    setSelectedId(newId);
  }, []);

  const handlePointerCancel = useCallback(() => {
    dragRef.current = null;
    setDrag(null);
  }, []);

  /* --- placed stickers: pick up, drag, throw --- */

  const placedDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      const el = e.currentTarget;
      const id = Number(el.dataset.id);
      const b = bodies.current.get(id);
      if (b === undefined || placedDragRef.current || exitingId === id) return;

      // catching a sticker mid glide: freeze it and get state in sync
      if (b.vx !== 0 || b.vy !== 0) {
        b.vx = 0;
        b.vy = 0;
        b.dirty = true;
        wake();
      }

      placedDragRef.current = {
        id,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        lastT: e.timeStamp,
        vx: 0,
        vy: 0,
        moved: false,
      };
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // pointer already released
      }
    },
    [exitingId, wake],
  );

  const placedMove = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      const d = placedDragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      const b = bodies.current.get(d.id);
      if (!b) return;

      const dtRaw = e.timeStamp - d.lastT;
      const dt = dtRaw > 0 ? Math.min(dtRaw, 60) : 16.7;
      const dx = e.clientX - d.lastX;
      const dy = e.clientY - d.lastY;
      d.lastX = e.clientX;
      d.lastY = e.clientY;
      d.lastT = e.timeStamp;

      if (!d.moved) {
        if (
          Math.abs(e.clientX - d.startX) + Math.abs(e.clientY - d.startY) <
          5
        ) {
          return;
        }
        d.moved = true;
        const el = nodes.current.get(d.id);
        if (el) {
          el.style.zIndex = "30";
          el.style.filter = LIFT_SHADOW;
        }
      }

      // velocity in px per 16.7ms frame, smoothed over recent events
      const vxNow = (dx / dt) * 16.7;
      const vyNow = (dy / dt) * 16.7;
      d.vx = d.vx * 0.6 + vxNow * 0.4;
      d.vy = d.vy * 0.6 + vyNow * 0.4;

      // stay inside the canvas while held
      const wall = boundsRef.current;
      b.x = Math.min(Math.max(b.x + dx, 0), wall.w - STICKER_SZ);
      b.y = Math.min(Math.max(b.y + dy, 0), wall.h - STICKER_SZ);

      b.scale += (LIFT - b.scale) * 0.4;
      const tiltTarget = Math.max(-9, Math.min(9, d.vx * 0.28));
      b.tilt += (tiltTarget - b.tilt) * 0.35;
      paint(d.id);
    },
    [paint],
  );

  const placedUp = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      const d = placedDragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      placedDragRef.current = null;

      const el = nodes.current.get(d.id);
      const b = bodies.current.get(d.id);
      if (el) {
        try {
          el.releasePointerCapture(e.pointerId);
        } catch {
          // capture was already gone
        }
      }

      if (!d.moved || !b || !el) {
        // a plain click just selects
        setSelectedId((prev) => (prev === d.id ? null : d.id));
        return;
      }

      // throw it: keep the pointer velocity, the loop carries on from here
      const speed = Math.hypot(d.vx, d.vy);
      if (speed > MAX_VEL) {
        const k = MAX_VEL / speed;
        d.vx *= k;
        d.vy *= k;
      }
      b.vx = d.vx;
      b.vy = d.vy;
      b.dirty = true;
      el.style.zIndex = "10";
      el.style.filter = REST_SHADOW;
      setSelectedId(d.id);
      wake();
    },
    [wake],
  );

  const placedCancel = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      const d = placedDragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      placedDragRef.current = null;
      const el = nodes.current.get(d.id);
      const b = bodies.current.get(d.id);
      if (el) {
        el.style.zIndex = selectedId === d.id ? "10" : "1";
        el.style.filter = REST_SHADOW;
      }
      if (b) {
        b.dirty = true;
        wake();
      }
    },
    [wake, selectedId],
  );

  const onStickerDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      const id = Number((e.currentTarget as HTMLElement).dataset.id);
      if (placedDragRef.current || exitingId === id) return;
      const b = bodies.current.get(id);
      if (!b) return;
      b.vx = 0;
      b.vy = 0;
      setExitingId(id);
    },
    [exitingId],
  );

  const endEntry = useCallback((id: number) => {
    setPlaced((prev) =>
      prev.map((s) => (s.id === id ? { ...s, entering: false } : s)),
    );
  }, []);

  const finishExit = useCallback((id: number) => {
    bodies.current.delete(id);
    nodes.current.delete(id);
    setExitingId((prev) => (prev === id ? null : prev));
    setPlaced((prev) => prev.filter((s) => s.id !== id));
    setSelectedId((prev) => (prev === id ? null : prev));
  }, []);

  const rotateSticker = useCallback(
    (id: number, deg: number) => {
      const b = bodies.current.get(id);
      if (!b) return;
      b.rotate += deg;
      // keep state in step so the toolbar and re-renders agree with the DOM
      setPlaced((prev) =>
        prev.map((s) =>
          s.id === id ? { ...s, x: b.x, y: b.y, rotate: b.rotate } : s,
        ),
      );
      paint(id);
    },
    [paint],
  );

  const removeSticker = useCallback((id: number) => {
    bodies.current.delete(id);
    nodes.current.delete(id);
    setPlaced((prev) => prev.filter((s) => s.id !== id));
    setSelectedId((prev) => (prev === id ? null : prev));
  }, []);

  const selected = placed.find((s) => s.id === selectedId);

  return (
    <>
      <div className="flex flex-col gap-6 touch-none">
        <div className="flex flex-wrap gap-2 p-3 bg-black/10 rounded-lg justify-center">
          {EMOJIS.map(([code, label]) => (
            <button
              key={code}
              type="button"
              data-emoji={code}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerCancel}
              className="size-10 flex items-center justify-center rounded-md bg-black/5 hover:bg-accent/10 transition-colors duration-200 cursor-grab active:cursor-grabbing select-none"
              aria-label={label}
              style={{ touchAction: "none" }}
            >
              <StickerImg code={code} size={22} />
            </button>
          ))}
        </div>

        <div
          ref={surfaceRef}
          className="relative w-full overflow-hidden select-none aspect-500/500"
        >
          <svg
            viewBox="0 0 500 500"
            className="w-full h-full pointer-events-none"
          >
            <defs>
              <linearGradient id="page" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#f8f4ec" />
                <stop offset="100%" stopColor="#efe8dc" />
              </linearGradient>
              <linearGradient id="shadow" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="rgba(0,0,0,0.12)" />
                <stop offset="100%" stopColor="rgba(0,0,0,0)" />
              </linearGradient>
            </defs>

            <rect
              x="73"
              y="28"
              width="370"
              height="450"
              rx="4"
              fill="rgba(0,0,0,0.06)"
            />
            <rect
              x="65"
              y="20"
              width="370"
              height="450"
              rx="4"
              fill="url(#page)"
            />
            <rect
              x="65"
              y="20"
              width="370"
              height="450"
              rx="4"
              fill="url(#shadow)"
            />

            <g fill="#130f0c" fillOpacity="0.55">
              {[52, 92, 132, 172, 212, 252, 292, 332, 372, 412, 452].map(
                (y) => (
                  <circle key={y} cx="81" cy={y} r="4.5" />
                ),
              )}
            </g>
            {[43, 83, 123, 163, 203, 243, 283, 323, 363, 403, 443].map((y) => (
              <path
                key={y}
                d={`M81 ${y} Q91 ${y - 2} 88 ${y + 5}`}
                fill="none"
                stroke="#999"
                strokeWidth="1.5"
              />
            ))}

            {[
              68, 92, 116, 140, 164, 188, 212, 236, 260, 284, 308, 332, 356,
              380, 404, 428, 452,
            ].map((y) => (
              <line
                key={y}
                x1="105"
                y1={y}
                x2="415"
                y2={y}
                stroke="#d5cdc0"
                strokeWidth="0.5"
              />
            ))}
            <line
              x1="130"
              y1="50"
              x2="130"
              y2="440"
              stroke="#e8b4b4"
              strokeWidth="0.5"
              opacity="0.3"
              strokeDasharray="4 3"
            />

            <g opacity="0.12">
              {[
                "M143 78 Q158 73 173 78 T203 78",
                "M143 102 Q158 97 173 102 T198 102",
                "M143 126 Q168 121 188 126 T218 126",
                "M143 150 Q158 146 173 150 T208 150",
                "M143 174 Q158 169 173 174 T198 174",
              ].map((d, i) => (
                <path
                  key={i}
                  d={d}
                  stroke="#a89f93"
                  strokeWidth="1"
                  fill="none"
                />
              ))}
            </g>
            <g opacity="0.08">
              {[
                "M228 78 Q248 73 263 78",
                "M223 102 Q238 97 253 102",
                "M238 126 Q258 121 273 126",
              ].map((d, i) => (
                <path
                  key={i}
                  d={d}
                  stroke="#a89f93"
                  strokeWidth="1"
                  fill="none"
                />
              ))}
            </g>

            <g opacity="0.2">
              <path
                d="M380 230 L383 237 L390 237 L384 242 L386 249 L380 244 L374 249 L376 242 L370 237 L377 237 Z"
                stroke="#e8c44a"
                strokeWidth="0.8"
                fill="none"
              />
              <path
                d="M370 250 L390 250"
                stroke="#e8c44a"
                strokeWidth="0.8"
                fill="none"
                opacity="0.15"
              />
            </g>
            <path d="M435 20 L435 32 L423 20 Z" fill="#e5ddd0" />
          </svg>

          {placed.map((s) => (
            <button
              key={s.id}
              ref={attachSticker}
              type="button"
              data-id={s.id}
              onPointerDown={placedDown}
              onPointerMove={placedMove}
              onPointerUp={placedUp}
              onPointerCancel={placedCancel}
              onDoubleClick={onStickerDoubleClick}
              className="absolute cursor-grab active:cursor-grabbing select-none touch-none transition-[filter] duration-200"
              style={{
                left: 0,
                top: 0,
                filter: REST_SHADOW,
                transform: `translate3d(${s.x}px, ${s.y}px, 0) rotate(${s.rotate}deg) scale(1)`,
                zIndex: selectedId === s.id ? 10 : 1,
              }}
              aria-label={`Sticker ${s.emoji}`}
            >
              {/* hover lift + wiggle sits on the inner span so it can't
                  fight the per-frame transform on the button itself */}
              <span
                className="block transition-transform duration-200 ease-out hover:scale-105 hover:-rotate-3"
                style={{
                  animation: s.entering
                    ? "bounce-in 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275)"
                    : exitingId === s.id
                      ? "lift-away 0.35s ease-in forwards"
                      : undefined,
                }}
                onAnimationEnd={(e) => {
                  if (e.animationName === "bounce-in") endEntry(s.id);
                  else if (e.animationName === "lift-away") finishExit(s.id);
                }}
              >
                <StickerImg code={s.emoji} size={STICKER_SZ} />
              </span>
            </button>
          ))}

          {selected && (
            <div
              className="absolute flex items-center gap-1 z-20"
              style={{
                left: (selected?.x ?? 0) + HALF_SZ,
                top: (selected?.y ?? 0) - 24,
                transform: "translateX(-50%)",
              }}
            >
              <button
                onClick={() => selected && rotateSticker(selected.id, -5)}
                className="size-6 flex items-center justify-center rounded bg-black/70 hover:bg-accent text-white text-xs transition-colors duration-200"
                title="rotate left"
              >
                ↺
              </button>
              <button
                onClick={() => selected && rotateSticker(selected.id, 5)}
                className="size-6 flex items-center justify-center rounded bg-black/70 hover:bg-accent text-white text-xs transition-colors duration-200"
                title="rotate right"
              >
                ↻
              </button>
              <button
                onClick={() => selected && removeSticker(selected.id)}
                className="size-6 flex items-center justify-center rounded bg-black/70 hover:bg-red-400 text-white text-xs transition-colors duration-200"
                title="remove"
              >
                ✕
              </button>
            </div>
          )}
        </div>

        <p className="text-xs text-muted text-center">
          drag a sticker out of the tray, throw one to watch it bounce, double
          click to peel it off
        </p>

        {poof && (
          <div
            key={poof.id}
            className="fixed pointer-events-none text-3xl z-50"
            style={{
              left: poof.x,
              top: poof.y,
              transform: "translate(-50%, -50%)",
              animation: "poof 0.35s ease-out forwards",
            }}
          >
            💨
          </div>
        )}
      </div>

      {drag && (
        <div
          className="fixed pointer-events-none z-50"
          style={{ left: drag.x - HALF_SZ, top: drag.y - HALF_SZ }}
        >
          <StickerImg code={drag.emoji} size={STICKER_SZ} />
        </div>
      )}
    </>
  );
}
