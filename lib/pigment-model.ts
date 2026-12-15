// The color engine for the paint craft. Each pigment is an optical filter
// with a fixed per channel transmittance, the share of light it passes when
// the film is thick. A painted pixel stores one concentration byte per
// pigment plus one byte of water, and the screen color comes from three
// steps:
//
// 1. Mix. Filters stacked in light multiply, so a pixel's transmittance per
//    channel is the concentration weighted geometric mean of the pigments:
//        T_c = product of T_pigment[c]^(conc_i / total)
//    Cadmium yellow passes red and green, ultramarine passes blue, and their
//    geometric mean passes a middle amount of everything, so yellow and blue
//    land on green where an RGB lerp would land on gray.
//
// 2. Depth. How much paper shows through comes from the total paint load in
//    the pixel, not from any blend ratio:
//        opacity = 1 - exp(-total / DECAY)   (0 on bare paper, near 1 loaded)
//    Thin paint is pale, repeated dabs darken toward the pure pigment, and
//    water cuts the deposited load, which reads as a watercolor wash.
//
// 3. Display. screenLinear_c = paperLinear_c * T_c^opacity, encoded back to
//    sRGB. Only the pigment triples, the paper color and this curve matter,
//    so this file touches no canvas and no React and the numeric checks in
//    scripts/pigment-model.test.mjs run it directly in node.
//
// Verified behaviors, with numbers, in the test file:
// - cadmium yellow and ultramarine mixed one to one land on green, hue near
//   90, close to the reference rgb(167, 193, 133)
// - red with white goes soft pink, r above 230 and green near 130
// - black darkens any mix while keeping its hue
// - white lightens a mix without flipping the hue
// - repeated strokes of one pigment deepen and approach its pure color

export type Triple = [number, number, number];

export interface Pigment {
  name: string;
  /** transmittance per linear channel (r, g, b) for a thick film */
  t: Triple;
}

export const PIGMENT_COUNT = 7;

// Transmittances, then what a thick film of each one looks like over white:
// white near 1 with a warm tilt, black near 0, yellow passes red and green
// and eats blue, red passes red and eats green and blue, ultramarine passes
// blue and absorbs red plus some green, viridian passes green with some blue,
// sienna passes a deep orange.
export const PIGMENTS: readonly Pigment[] = [
  { name: "Titanium White", t: [0.99, 0.98, 0.94] },
  { name: "Ivory Black", t: [0.03, 0.03, 0.036] },
  { name: "Cadmium Yellow", t: [1.0, 0.85, 0.08] },
  { name: "Cadmium Red", t: [0.98, 0.065, 0.075] },
  { name: "Ultramarine Blue", t: [0.15, 0.35, 0.85] },
  { name: "Viridian Green", t: [0.06, 0.42, 0.3] },
  { name: "Burnt Sienna", t: [0.35, 0.17, 0.08] },
];

// The sheet the paint sits on. #f6f3ea, warm so the page reads as paper.
export const PAPER_RGB: readonly [number, number, number] = [246, 243, 234];

// Total concentration that reads as a solid film. With the brush depositing
// around 92 per slow full load stroke, a first pass lands near three
// quarters strength and further passes approach full strength.
export const DECAY = 60;
export const INV_DECAY = 1 / DECAY;

export const MAX_CONC = 255;

/* --- sRGB <-> linear light --- */

export function srgbToLin(u: number): number {
  const c = u / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linToSrgb(v: number): number {
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

export function linByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(linToSrgb(v) * 255)));
}

export const PAPER_LIN: Triple = [
  srgbToLin(PAPER_RGB[0]),
  srgbToLin(PAPER_RGB[1]),
  srgbToLin(PAPER_RGB[2]),
];

// Log transmittances, indexed pigment*3 + channel, so the render loop can
// multiply concentrations against them without touching Math.log per pixel.
export const LN_T: Float64Array = new Float64Array(PIGMENT_COUNT * 3);
for (let p = 0; p < PIGMENT_COUNT; p++) {
  for (let c = 0; c < 3; c++) {
    LN_T[p * 3 + c] = Math.log(PIGMENTS[p].t[c]);
  }
}

/* --- display byte lookup: linear in, sRGB byte out --- */

const LUT_N = 4096;
export const BYTE_LUT = new Uint8Array(LUT_N + 1);
for (let i = 0; i <= LUT_N; i++) {
  BYTE_LUT[i] = linByte(i / LUT_N);
}

export function byteAt(v: number): number {
  const i = v <= 0 ? 0 : v >= 1 ? LUT_N : (v * LUT_N) | 0;
  return BYTE_LUT[i];
}

/* --- the model --- */

// Film opacity from total paint load: thin wash pale, loaded pixels solid.
export function opacity(total: number): number {
  return 1 - Math.exp(-total * INV_DECAY);
}

// Transmittance of the mixed film alone, opacity 1. Used by the checks.
export function mixT(conc: ArrayLike<number>): Triple {
  let total = 0;
  for (let i = 0; i < PIGMENT_COUNT; i++) total += conc[i];
  if (total <= 0) return [1, 1, 1];
  const out: Triple = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let s = 0;
    for (let p = 0; p < PIGMENT_COUNT; p++) {
      s += conc[p] * LN_T[p * 3 + c];
    }
    out[c] = Math.exp(s / total);
  }
  return out;
}

export interface MixColor {
  /** linear display: paper times the film's transmittance to op power */
  lin: Triple;
  /** sRGB bytes */
  rgb: Triple;
}

// Full screen color of one pixel's concentrations through the model.
export function mixDisplay(conc: ArrayLike<number>): MixColor {
  let total = 0;
  for (let i = 0; i < PIGMENT_COUNT; i++) total += conc[i];
  if (total <= 0) {
    return { lin: [...PAPER_LIN] as Triple, rgb: [...PAPER_RGB] as Triple };
  }
  const k = opacity(total) / total;
  const lin: Triple = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let s = 0;
    for (let p = 0; p < PIGMENT_COUNT; p++) {
      s += conc[p] * LN_T[p * 3 + c];
    }
    lin[c] = PAPER_LIN[c] * Math.exp(k * s);
  }
  return {
    lin,
    rgb: [linByte(lin[0]), linByte(lin[1]), linByte(lin[2])],
  };
}

// Hue in degrees from sRGB bytes, 0 for gray.
export function hueOf(rgb: Triple): number {
  const r = rgb[0] / 255;
  const g = rgb[1] / 255;
  const b = rgb[2] / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d < 1e-9) return 0;
  if (max === r) return 60 * (((g - b) / d) % 6);
  if (max === g) return 60 * ((b - r) / d) + 120;
  return 60 * ((r - g) / d) + 240;
}

export function rgbToHex(rgb: Triple): string {
  const h = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${h(rgb[0])}${h(rgb[1])}${h(rgb[2])}`;
}

/* --- brush level pieces, shared by the app and the checks --- */

// Concentration a dab deposits, in pigment units of 255. Load sets how much
// paint is on the brush, water dilutes it, and speed01 near 1 means a slow
// pointer, so slow strokes transfer more.
export const BASE_DEPOSIT = 92;
export function depositAmount(
  loadPct: number,
  waterPct: number,
  speed01: number,
): number {
  return (
    BASE_DEPOSIT *
    (loadPct / 100) *
    (1 - 0.55 * (waterPct / 100)) *
    (0.35 + 0.65 * speed01)
  );
}

// Water spreads the stroke, like a watercolor wash bleeding out.
export function spreadScale(waterPct: number): number {
  return 1 + 0.5 * (waterPct / 100);
}

// Water laid down with the stroke, which is what the smudge finger reads.
export function waterDeposit(waterPct: number, speed01: number): number {
  return 225 * (waterPct / 100) * (0.35 + 0.65 * speed01);
}

// Concentration accumulation: repeated dabs on the same spot approach full
// saturation without ever stepping past it.
export function accumulate(current: number, amount: number): number {
  const w = Math.min(1, amount / MAX_CONC);
  return current + w * (MAX_CONC - current);
}

// Smudge grip from how wet the paint is: wet paint drags, dry paint barely.
export function smudgeStrength(wet01: number): number {
  return 0.15 + 0.72 * wet01;
}

// How far the smudge finger pulls paint, as a fraction of the brush radius.
export const SMUDGE_DRAG = 0.5;

// Water left in a stroke dries between strokes.
export const DRY_RATE = 0.94;

/* --- tube colors for the palette blobs --- */

// A thick film over white, which is what the tube color reads as.
export function tubeRgb(i: number): Triple {
  const t = PIGMENTS[i].t;
  return [linByte(t[0]), linByte(t[1]), linByte(t[2])];
}

// k above 0 lightens toward white, k below 0 darkens toward black.
export function shadeRgb(rgb: Triple, k: number): Triple {
  const one = k > 0 ? 255 : 0;
  return [
    Math.round(rgb[0] + (one - rgb[0]) * k),
    Math.round(rgb[1] + (one - rgb[1]) * k),
    Math.round(rgb[2] + (one - rgb[2]) * k),
  ];
}
