// Tests for how the LG Home page picks which of the phone's choices to apply (TVC-14, QA bounce 1).
// phoneFields() is taken out of webos/index.src.html as it stands and run on its own. Run: node --test webos/test/*.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'index.src.html'), 'utf8');
const m = /\nfunction phoneFields\([\s\S]*?\n}\n/.exec(src);
const phoneFields = m ? new Function(m[0] + '\nreturn phoneFields;')() : null;

test('index.src.html has phoneFields()', () => assert.ok(phoneFields, 'function phoneFields(change, at, had) not found'));

test('turning only the clock off on the phone does not bring back an older source', () => {
  // phone set Bing at 1 (Home applied it, so it is at 1), then turned only Show Clock off at 2
  const change = { source: 'bing', saverClock: false };
  assert.deepStrictEqual(phoneFields(change, { source: 1, saverClock: 2 }, 1), { saverClock: false });
});

test('older city and delay are not applied again', () => {
  const change = { source: 'nasa', place: 'Paris', lat: 48.85, lon: 2.35, saverMin: 0, saverClock: true };
  assert.deepStrictEqual(phoneFields(change, { place: 1, saverMin: 2, source: 3, saverClock: 2 }, 2), { source: 'nasa' });
});

test('city travels with its coordinates', () => {
  const change = { place: 'Paris', lat: 48.85, lon: 2.35, source: 'bing' };
  assert.deepStrictEqual(phoneFields(change, { place: 4, source: 1 }, 3), { place: 'Paris', lat: 48.85, lon: 2.35 });
});

test('everything the phone set while Home was closed is applied', () => {
  const change = { source: 'wiki', saverMin: 10, saverClock: false };
  assert.deepStrictEqual(phoneFields(change, { source: 2, saverMin: 3, saverClock: 4 }, 1), change);
});

test('a helper that sends no per-field seqs: every field is applied, as before', () => {
  const change = { source: 'wiki', saverMin: 10 };
  assert.deepStrictEqual(phoneFields(change, undefined, 5), change);
});

test('a field without a seq of its own is not applied when the others have one', () => {
  assert.deepStrictEqual(phoneFields({ source: 'wiki', saverMin: 10 }, { saverMin: 6 }, 5), { saverMin: 10 });
});
