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
vm.runInNewContext(m[1] + '\nthis.out = { shadeLum: shadeLum, shadeLimit: shadeLimit, shadeContrast: shadeContrast, shadeLuma: shadeLuma, shadeNeed: shadeNeed, pillLook: pillLook, topShadeAt: topShadeAt, TOP_SHADE: TOP_SHADE, TINTS: TINTS, CLOCK_INK: CLOCK_INK, CLOCK_CAP: CLOCK_CAP, GLASS_TOP: GLASS_TOP, GLASS_BOTTOM: GLASS_BOTTOM, DARK_INK: DARK_INK };', page);
const S = page.out;

const W = 64, H = 36;
const grid = (v) => new Array(W * H).fill(v);
// the left clock's box on the 64x36 grid: columns 3..22, rows 3..15
const box = [3, 23, 3, 16];
const clockContrast = (bg) => S.shadeContrast(S.CLOCK_INK, S.shadeLum(bg));
// the focused pill's glass (#pill.f) runs from white .3 to .14 top to bottom; behind its text, .26 to .18
const glass = (v, g) => v + (255 - v) * g;
// what the picture's corner reads on screen under the Home's own top shade and tint, then the pill's shade
const onScreen = (L, u, a, side) => {
  if (u) L = L * (1 - (side === 'white' ? u.lo : u.hi)) * (1 - u.ta) + u.ta * u.tl;
  return L * (1 - a);
};
// the pill's ink against the worse end of its glass: the bright end for white ink, the dim end for dark ink
const pillContrast = (L, p, u) => p.dark
  ? S.shadeContrast(S.shadeLum(glass(onScreen(L, u, p.a, 'dark'), S.GLASS_BOTTOM)), S.DARK_INK)
  : S.shadeContrast(1, S.shadeLum(glass(onScreen(L, u, p.a, 'white'), S.GLASS_TOP)));
// the layers over the picture at the pill: the top shade where the pill sits (.23 to .26), and each tint
const TOP = { lo: 0.23, hi: 0.26, ta: 0, tl: 0 };
const UNDERS = [null, TOP, { ...TOP, ta: 0.3, tl: 0 }, { ...TOP, ta: 0.12, tl: 0 }, { ...TOP, ta: 0.14, tl: 169 }, { ...TOP, ta: 0.14, tl: 115 }];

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

test('the pill over a white corner: a soft shade and dark ink at 4.5:1 or more', () => {
  const p = S.pillLook(255);
  assert.strictEqual(p.dark, true);
  assert.ok(p.a > 0.3 && p.a <= 0.4, `alpha ${p.a}`);
  assert.ok(pillContrast(255, p) >= 4.5);
});

test('the pill over a light grey corner: dark ink at 4.5:1 or more', () => {
  const p = S.pillLook(140);
  assert.strictEqual(p.dark, true);
  assert.ok(pillContrast(140, p) >= 4.5);
});

test('the pill over a dark corner: no shade, white ink as today, at 4.5:1 or more', () => {
  const p = S.pillLook(40);
  assert.strictEqual(p.a, 0); assert.strictEqual(p.dark, false);
  assert.ok(pillContrast(40, p) >= 4.5);
});

test('screenshot regression: a 110 corner under the Home\'s top shade shows near 83, so the pill keeps white ink, shaded to 4.5:1', () => {
  // TVC-17 QA: dark ink was picked from the raw 110 and measured 3.45:1 on screen
  const p = S.pillLook(110, TOP);
  assert.strictEqual(p.dark, false);
  assert.ok(pillContrast(110, p, TOP) >= 4.5, `contrast ${pillContrast(110, p, TOP)}`);
});

test('every corner brightness, tint and top shade: the focused pill reaches 4.5:1, no shade where white reads unshaded', () => {
  for (const u of UNDERS) for (let L = 0; L <= 255; L++) {
    const p = S.pillLook(L, u), c = pillContrast(L, p, u);
    assert.ok(c >= 4.5, `L=${L} ${JSON.stringify(u)}: ${p.dark ? 'dark' : 'white'} ink at ${c.toFixed(2)}:1`);
    if (pillContrast(L, { a: 0, dark: false }, u) >= 4.5) assert.strictEqual(p.a, 0, `L=${L} ${JSON.stringify(u)} needs no shade`);
    assert.ok(p.a >= 0 && p.a <= 0.4, `L=${L}: alpha ${p.a}`);
  }
});

test('the in-between band: white ink with a shade of at most 37%, where neither ink reads unshaded', () => {
  let band = 0;
  for (let L = 0; L <= 255; L++) {
    const p = S.pillLook(L);
    if (!p.dark && p.a > 0) { band++; assert.ok(p.a <= 0.37, `L=${L}: alpha ${p.a}`); }
  }
  assert.ok(band > 20 && band < 40, `${band} values`);
});

test('the top shade and tint tables match the page\'s CSS', () => {
  const rules = [...src.matchAll(/^(body[.\w]*) #shade \{ background-image: radial-gradient\((\d+)% (\d+)% at (\d+%?) (\d+%?), rgba\(0,0,0,([.\d]+)\), rgba\(0,0,0,0\) (\d+)%\), linear-gradient\(180deg, rgba\(0,0,0,\.3\) 0, rgba\(0,0,0,\.04\) 40%, rgba\(0,0,0,\.34\) 100%\); \}$/gm)];
  const base = /^#shade \{ transition: opacity \.8s; background-image: radial-gradient\(62% 58% at 0 0, rgba\(0,0,0,\.62\), rgba\(0,0,0,0\) 72%\), linear-gradient\(180deg, rgba\(0,0,0,\.3\) 0, rgba\(0,0,0,\.04\) 40%, rgba\(0,0,0,\.34\) 100%\); \}$/m;
  assert.ok(base.test(src), 'the base #shade rule');
  assert.deepStrictEqual(Array.from(S.TOP_SHADE.left), [62, 58, 0, 0, 0.62, 72]);
  assert.strictEqual(rules.length, 5);
  for (const [, sel, rx, ry, cx, cy, a, stop] of rules) {
    const key = (sel.includes('huge') ? 'huge' : '') + (sel.includes('middle') ? 'middle' : sel.includes('right') ? 'right' : 'left');
    assert.deepStrictEqual(Array.from(S.TOP_SHADE[key]), [+rx, +ry, parseFloat(cx), parseFloat(cy), +a, +stop], key);
  }
  assert.ok(/body\.tintdim #tint \{ background: #000; opacity: \.3; \}/.test(src) && S.TINTS.dim[0] === 0.3 && S.TINTS.dim[1] === 0);
  assert.ok(/body\.light\.tintdim #tint \{ opacity: \.12; \}/.test(src) && S.TINTS.lightdim[0] === 0.12);
  assert.ok(/body\.tintwarm #tint \{ background: #ff9f0a; opacity: \.14; \}/.test(src) && S.TINTS.warm[0] === 0.14 && Math.round(S.TINTS.warm[1]) === 169);
  assert.ok(/body\.tintcool #tint \{ background: #0a84ff; opacity: \.14; \}/.test(src) && S.TINTS.cool[0] === 0.14 && Math.round(S.TINTS.cool[1]) === 115);
});

test('the top shade: .3 at the top edge, .04 at 40% down, nothing from the clock\'s corner glow across the screen', () => {
  assert.ok(Math.abs(S.topShadeAt('right', 1, 0) - (1 - 0.7 * (1 - 0.62))) < 1e-9);
  assert.ok(Math.abs(S.topShadeAt('left', 0.9, 0) - 0.3) < 1e-9);
  assert.ok(Math.abs(S.topShadeAt('left', 0.9, 0.4) - 0.04) < 1e-9);
  assert.ok(S.topShadeAt('hugemiddle', 0.9, 0.08) > S.topShadeAt('middle', 0.9, 0.08), 'the huge middle glow reaches the pill');
});
