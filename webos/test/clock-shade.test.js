// TVC-17: the shade behind the clock and the status pill, as deep as their ink needs on the picture.
// Runs the page's own shade functions (between the "shade: begin/end" markers in index.src.html) with Node's test runner.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'index.src.html'), 'utf8');
const m = /\/\* shade: begin \*\/([\s\S]*?)\/\* shade: end \*\//.exec(src);
assert.ok(m, 'index.src.html has the shade: begin/end block');
const page = {};
vm.runInNewContext(m[1] + '\nthis.out = { shadeLum: shadeLum, shadeLimit: shadeLimit, shadeContrast: shadeContrast, shadeLuma: shadeLuma, shadeNeed: shadeNeed, pillLook: pillLook, CLOCK_INK: CLOCK_INK, CLOCK_CAP: CLOCK_CAP, PILL_GLASS: PILL_GLASS, DARK_INK: DARK_INK };', page);
const S = page.out;

const W = 64, H = 36;
const grid = (v) => new Array(W * H).fill(v);
// the left clock's box on the 64x36 grid: columns 3..22, rows 3..15
const box = [3, 23, 3, 16];
const clockContrast = (bg) => S.shadeContrast(S.CLOCK_INK, S.shadeLum(bg));
// the focused pill's lit glass over a picture of this value: white at PILL_GLASS over it
const glass = (v) => v + (255 - v) * S.PILL_GLASS;

test('a white picture: the clock shade is deep enough for 4.5:1 and within its cap', () => {
  const a = S.shadeNeed(grid(255), ...box);
  assert.ok(a > 0.5 && a <= S.CLOCK_CAP, `alpha ${a}`);
  assert.ok(clockContrast(255 * (1 - a)) >= 4.5, `contrast ${clockContrast(255 * (1 - a))}`);
});

test('a mid-grey picture: a light shade, just enough for 4.5:1, not deeper', () => {
  const a = S.shadeNeed(grid(128), ...box);
  assert.ok(a > 0.1 && a < 0.3, `alpha ${a}`);
  const c = clockContrast(128 * (1 - a));
  assert.ok(c >= 4.5 && c < 4.8, `contrast ${c}`);
});

test('a dark picture: no extra shade, so it looks as it does today', () => {
  assert.strictEqual(S.shadeNeed(grid(40), ...box), 0);
  assert.ok(clockContrast(40) >= 4.5);
});

test('the brightest column under the clock sets the depth; columns beyond the clock do not', () => {
  const g = grid(40);
  for (let y = 0; y < H; y++) g[y * W + 10] = 250; // a bright pole through the clock
  const a = S.shadeNeed(g, ...box);
  assert.ok(clockContrast(250 * (1 - a)) >= 4.5, 'readable over the pole');
  const h = grid(40);
  for (let y = 0; y < H; y++) h[y * W + 40] = 250; // the same pole in the middle of the screen
  assert.strictEqual(S.shadeNeed(h, ...box), 0);
});

test('an empty or missing box needs nothing', () => {
  assert.strictEqual(S.shadeNeed(grid(255), 5, 5, 3, 16), 0);
  assert.strictEqual(S.shadeNeed(null, ...box), 0);
});

test('the brightness grid reads RGBA pixels as Rec. 709 luma', () => {
  const px = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255]);
  const L = S.shadeLuma(px);
  assert.deepStrictEqual(Array.from(L, (v) => Math.round(v)), [255, 0, 54]);
});

test('the pill over a white corner: a soft 40% shade and dark ink at 4.5:1 or more', () => {
  const p = S.pillLook(255);
  assert.strictEqual(p.dark, true);
  assert.ok(Math.abs(p.a - 0.4) < 1e-9, `alpha ${p.a}`);
  assert.ok(S.shadeContrast(S.shadeLum(glass(255 * (1 - p.a))), S.DARK_INK) >= 4.5);
});

test('the pill over a mid-grey corner: dark ink at 4.5:1 or more', () => {
  const p = S.pillLook(128);
  assert.strictEqual(p.dark, true);
  assert.ok(S.shadeContrast(S.shadeLum(glass(128 * (1 - p.a))), S.DARK_INK) >= 4.5);
});

test('the pill over a dark corner: no shade, white ink as today, at 4.5:1 or more', () => {
  const p = S.pillLook(40);
  assert.strictEqual(p.a, 0); assert.strictEqual(p.dark, false);
  assert.ok(S.shadeContrast(1, S.shadeLum(glass(40))) >= 4.5);
});

test('every corner brightness: the focused pill\'s ink reaches 4.5:1, and no shade where white reads unshaded', () => {
  for (let L = 0; L <= 255; L++) {
    const p = S.pillLook(L), bg = S.shadeLum(glass(L * (1 - p.a)));
    const c = p.dark ? S.shadeContrast(bg, S.DARK_INK) : S.shadeContrast(1, bg);
    assert.ok(c >= 4.5, `L=${L}: ${p.dark ? 'dark' : 'white'} ink at ${c.toFixed(2)}:1`);
    if (S.shadeContrast(1, S.shadeLum(glass(L))) >= 4.5) assert.strictEqual(p.a, 0, `L=${L} needs no shade`);
    assert.ok(p.a <= 0.4, `L=${L}: alpha ${p.a}`);
  }
});

test('the faint band: corners at about 80 to 98 take at most a 19% shade and keep white ink', () => {
  for (let L = 82; L <= 96; L++) {
    const p = S.pillLook(L);
    assert.strictEqual(p.dark, false, `L=${L}`);
    assert.ok(p.a > 0 && p.a <= 0.2, `L=${L}: alpha ${p.a}`);
  }
});
