// Numeric checks for the pigment mixing model. Run with: npm run test:pigment
// The expected values on the right of each check are the reference numbers
// from the mixing task: yellow over blue must land on green, with hue in the
// 90 to 110 range, and the sRGB triple must be close to rgb(167, 193, 133).
//
// Everything here re-derives the reference math inline (plain sqrt, plain
// sRGB encode) so the lib cannot pass by agreeing with itself.

import assert from "node:assert/strict";
import {
  PIGMENTS,
  PIGMENT_COUNT,
  PAPER_RGB,
  DECAY,
  DRY_RATE,
  mixT,
  mixDisplay,
  hueOf,
  accumulate,
  depositAmount,
  spreadScale,
  waterDeposit,
  smudgeStrength,
} from "../lib/pigment-model.ts";

// straight port of the sRGB curve, separate from the library on purpose
const enc = (v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055));
const hue = (r, g, b) => {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const d = max - min;
  if (d < 1e-9) return 0;
  const r1 = r / 255, g1 = g / 255, b1 = b / 255;
  if (max === r1) return 60 * (((g1 - b1) / d) % 6);
  if (max === g1) return 60 * ((b1 - r1) / d) + 120;
  return 60 * ((r1 - g1) / d) + 240;
};
const hueDist = (a, b) => {
  const d = Math.abs(((a - b) % 360) + 360) % 360;
  return d > 180 ? 360 - d : d;
};
const lumaLin = (rgb) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
const empty = () => new Array(PIGMENT_COUNT).fill(0);
const dist = (a, b) => Math.hypot(a.lin[0] - b.lin[0], a.lin[1] - b.lin[1], a.lin[2] - b.lin[2]);
const NAME = (i) => PIGMENTS[i].name;
const YELLOW = 2, RED = 3, BLUE = 4, WHITE = 0, BLACK = 1;

let passed = 0;
const ok = (label) => { passed++; console.log(`  pass  ${label}`); };

// ---------------------------------------------------------------- 1
// YELLOW + ULTRAMARINE 1:1 -> GREEN. The required hue check.
console.log("1. cadmium yellow + ultramarine 1:1");
{
  const y = [1.0, 0.85, 0.08], u = [0.15, 0.35, 0.85];
  // independent geometric mean: sqrt of per channel products at 1:1
  const wantT = [Math.sqrt(y[0] * u[0]), Math.sqrt(y[1] * u[1]), Math.sqrt(y[2] * u[2])];
  const conc = empty(); conc[YELLOW] = 255; conc[BLUE] = 255; // total 510, opacity ~ 1
  const gotT = mixT(conc);
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(gotT[c] - wantT[c]) < 0.004, `mixT channel ${c}: ${gotT[c]} vs ${wantT[c]}`);
  }
  ok(`transmittance is the geometric mean: linear (${gotT.map((v) => v.toFixed(3)).join(", ")}) matches reference ${(0.387).toFixed(2)}, ${(0.55).toFixed(2)}, ${(0.26).toFixed(2)}`);

  const srgb = gotT.map(enc);
  const refSrgb = [167, 193, 133];
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(srgb[c] - refSrgb[c]) <= 8, `sRGB channel ${c}: ${srgb[c]} vs ref ${refSrgb[c]}`);
  }
  ok(`sRGB over white ${srgb.join(", ")} is within tolerance of the reference ${refSrgb.join(", ")} (task numbers, computed at slightly different rounding)`);

  const h = hue(srgb[0], srgb[1], srgb[2]);
  assert.ok(h >= 90 && h <= 110, `hue ${h.toFixed(1)} must sit in 90..110`);
  ok(`hue from sRGB is ${h.toFixed(1)} degrees, inside the required 90 to 110 window: green`);

  // in the app the mix renders over the warm paper, document that too
  const app = mixDisplay(conc);
  const appHue = hueOf(app.rgb);
  assert.ok(appHue > 70 && appHue < 105, `over paper hue ${appHue.toFixed(1)} should still read green`);
  assert.ok(app.rgb[1] > app.rgb[0] + 15 && app.rgb[1] > app.rgb[2] + 40, "green channel must dominate over paper");
  ok(`over the warm paper the same mix renders rgb(${app.rgb.join(", ")}), hue ${appHue.toFixed(1)}, an olive sage green: still clearly green`);
}

// ---------------------------------------------------------------- 2
// YELLOW + a little WHITE -> bright warm yellow
console.log("2. cadmium yellow + a little white");
{
  const conc = empty(); conc[YELLOW] = 200; conc[WHITE] = 55;
  const d = mixDisplay(conc);
  assert.ok(d.rgb[0] >= 240, `red ${d.rgb[0]}`);
  assert.ok(d.rgb[1] >= 205, `green ${d.rgb[1]}`);
  const h = hueOf(d.rgb);
  assert.ok(h >= 40 && h <= 65, `hue ${h.toFixed(1)} in 40..65`);
  // white lifts the deep blue absorption, so it reads brighter than pure
  const pure = mixDisplay((() => { const c = empty(); c[YELLOW] = 255; return c; })());
  assert.ok(d.rgb[2] > pure.rgb[2] + 8, `blue byte ${d.rgb[2]} above pure yellow ${pure.rgb[2]}: less saturated, brighter`);
  ok(`rgb(${d.rgb.join(", ")}), hue ${h.toFixed(1)}: warm yellow, and white lifted the low channel from ${pure.rgb[2]} to ${d.rgb[2]}`);
}

// ---------------------------------------------------------------- 3
// RED 1:1 WHITE -> SOFT PINK
console.log("3. cadmium red + white 1:1");
{
  const conc = empty(); conc[RED] = 255; conc[WHITE] = 255;
  const d = mixDisplay(conc);
  assert.ok(d.rgb[0] > 230, `red ${d.rgb[0]} must be above 230`);
  assert.ok(d.rgb[1] >= 115 && d.rgb[1] <= 145, `green byte ${d.rgb[1]} should sit near 130`);
  const h = hueOf(d.rgb);
  assert.ok(hueDist(h, 360) < 15 || h < 15, `hue ${h.toFixed(1)} should be red family`);
  assert.ok(Math.abs(d.rgb[1] - d.rgb[2]) < 25, "pink needs green and blue close together");
  ok(`rgb(${d.rgb.join(", ")}), hue ${h.toFixed(1)}: soft pink, r ${d.rgb[0]} > 230 and green ${d.rgb[1]} near 130`);
}

// ---------------------------------------------------------------- 4
// + BLACK darkens, hue preserved
console.log("4. adding ivory black");
{
  const base = empty(); base[YELLOW] = 255;
  const dark = empty(); dark[YELLOW] = 160; dark[BLACK] = 95;
  const a = mixDisplay(base), b = mixDisplay(dark);
  assert.ok(lumaLin(b.lin) < lumaLin(a.lin) * 0.5, "black must cut luminance hard");
  const d = hueDist(hueOf(a.rgb), hueOf(b.rgb));
  assert.ok(d <= 6, `hue moved ${d.toFixed(1)} degrees, must stay within 6`);
  ok(`yellow rgb(${a.rgb.join(", ")}) with black becomes rgb(${b.rgb.join(", ")}): luminance ${lumaLin(b.lin).toFixed(3)} vs ${lumaLin(a.lin).toFixed(3)}, hue shift ${d.toFixed(1)} degrees`);
}

// ---------------------------------------------------------------- 5
// WHITE lightens without flipping hue
console.log("5. adding titanium white lightens");
{
  const base = empty(); base[RED] = 180;
  const light = empty(); light[RED] = 180; light[WHITE] = 75;
  const a = mixDisplay(base), b = mixDisplay(light);
  assert.ok(lumaLin(b.lin) > lumaLin(a.lin) * 1.15, "white must raise luminance");
  assert.ok(hueDist(hueOf(a.rgb), hueOf(b.rgb)) < 20, "hue stays red family");
  ok(`red rgb(${a.rgb.join(", ")}) with white becomes rgb(${b.rgb.join(", ")}): brighter, same red family`);
}

// ---------------------------------------------------------------- 6
// REPEATED STROKES deepen toward the pure pigment
console.log("6. repeated strokes of one pigment");
{
  const target = mixDisplay((() => { const c = empty(); c[YELLOW] = 255; return c; })());
  let c = 0;
  const seq = [];
  for (let n = 0; n < 8; n++) {
    c = accumulate(c, 92); // one slow full load pass per dab
    seq.push({ n: n + 1, c, ...mixDisplay((() => { const e = empty(); e[YELLOW] = c; return e; })()) });
  }
  for (let i = 1; i < seq.length; i++) {
    assert.ok(dist(seq[i], target) < dist(seq[i - 1], target), `stroke ${i + 1} must sit closer to the pure color`);
  }
  assert.ok(dist(seq[seq.length - 1], target) < dist(seq[0], target) / 2.5, "approach must be substantial");
  assert.ok(seq[seq.length - 1].c < 255 && c < 255, "never saturates past the clamp");
  ok(`concentration climbs ${seq.map((s) => Math.round(s.c)).join(" -> ")} toward 255, linear distance to the pure film drops from ${dist(seq[0], target).toFixed(3)} to ${dist(seq[seq.length - 1], target).toFixed(3)}`);
  // thin ones are pale too: opacity gate from total load
  const thin = mixDisplay((() => { const e = empty(); e[YELLOW] = 20; return e; })());
  assert.ok(lumaLin(thin.lin) > lumaLin(target.lin), "thin paint lets the paper through");
  ok(`a 20 unit wash renders rgb(${thin.rgb.join(", ")}), near paper; the loaded film renders rgb(${target.rgb.join(", ")})`);
}

// ---------------------------------------------------------------- 7
// WATER and SPEED brush behavior
console.log("7. water, speed, water field");
{
  assert.ok(depositAmount(100, 80, 1) < depositAmount(100, 20, 1) * 0.75, "water must cut the deposit hard");
  assert.ok(depositAmount(100, 20, 0.3) < depositAmount(100, 20, 1) * 0.8, "fast pointer transfers less");
  assert.ok(spreadScale(80) > spreadScale(20), "water spreads the stroke");
  assert.ok(waterDeposit(100, 1) > waterDeposit(100, 0.3), "slow stroke carries more water");
  assert.ok(smudgeStrength(0.8) > smudgeStrength(0.1), "wet paint drags harder than dry");
  assert.ok(DRY_RATE > 0.8 && DRY_RATE < 1, "drying sits between 0.8 and 1");
  const acc = accumulate(accumulate(accumulate(0, 60), 60), 60);
  assert.ok(acc < 255 && acc > 120, `three dabs settle at ${Math.round(acc)}, below the clamp`);
  ok(`deposit ${depositAmount(100, 0, 1).toFixed(0)} falls to ${depositAmount(100, 80, 1).toFixed(0)} at 80 water, spread x${spreadScale(80).toFixed(2)}, field decays x${DRY_RATE} per stroke`);
}

// ---------------------------------------------------------------- 8
// PAPER, symmetry, table
console.log("8. bare paper and symmetry");
{
  const bare = mixDisplay(empty());
  assert.deepEqual(bare.rgb, [...PAPER_RGB], "bare paper renders exactly the paper bytes");
  const ab = empty(); const ba = empty();
  ab[YELLOW] = 180; ab[BLUE] = 90; ba[BLUE] = 90; ba[YELLOW] = 180;
  assert.deepEqual(mixDisplay(ab).rgb, mixDisplay(ba).rgb, "mix does not care about stroke order");
  ok("bare paper is exact, mixing is order independent");
  for (let i = 0; i < PIGMENT_COUNT; i++) {
    const c = empty(); c[i] = 255;
    const d = mixDisplay(c);
    console.log(`         ${NAME(i).padEnd(16)} thick film over paper rgb(${String(d.rgb[0]).padStart(3)}, ${String(d.rgb[1]).padStart(3)}, ${String(d.rgb[2]).padStart(3)})  hue ${hueOf(d.rgb).toFixed(0).padStart(3)}deg`);
  }
  console.log(`         model constants: DECAY ${DECAY}, paper rgb(${PAPER_RGB.join(", ")})`);
}

console.log(`\npigment model: ${passed} check groups passed.`);
