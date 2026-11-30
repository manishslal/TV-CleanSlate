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

// TVC-16: the Home key. Home reads it from home-key.js beside the page, sends it on every /phone/* call, and reads it
// again once when the helper answers 403 (it restarted with a new key).
const keyCode = /\nvar homeKey = '';[\s\S]*?\nfunction phoneApps\(\) \{[\s\S]*?\n}\n/.exec(src);
function homeWith(keys, answers) {
  const seen = [], scripts = [];
  let n = 0;
  const env = {
    SVC: 'http://127.0.0.1:8766', tilesSeen: 5, phonePhotosAt: 9, allApps: [], S: { hidden: [] },
    HOME_KEY: undefined,
    document: {
      createElement: () => ({ parentNode: null }),
      head: { appendChild: s => { scripts.push(s.src); env.HOME_KEY = keys[Math.min(n++, keys.length - 1)]; s.onload(); } },
    },
    fetch: url => { seen.push(url); return Promise.resolve(answers.shift()); },
  };
  // the code is run as it stands; HOME_KEY is the one global it reads, as home-key.js sets it on the TV
  const api = new Function('env', 'code', `
    var SVC = env.SVC, allApps = env.allApps, S = env.S, document = env.document, fetch = env.fetch;
    var tilesSeen = env.tilesSeen, phonePhotosAt = env.phonePhotosAt;
    return eval(code + '\\n({ phoneFetch: phoneFetch, keyed: keyed, phoneApps: phoneApps, fitReport: fitReport, get: function () { return { homeKey: homeKey, tilesSeen: tilesSeen, phonePhotosAt: phonePhotosAt }; } })');`);
  Object.defineProperty(globalThis, 'HOME_KEY', { get: () => env.HOME_KEY, configurable: true });
  return { home: api(env, keyCode[0]), seen, scripts, env };
}
const ok = j => ({ status: 200, ok: true, json: () => Promise.resolve(j) });
const refused = { status: 403, ok: false, json: () => Promise.resolve({}) };

test('index.src.html has the Home key code', () => assert.ok(keyCode, 'homeKey .. phoneApps() not found'));

test('Home reads the key first and sends it on every call', async () => {
  const { home, seen, scripts } = homeWith(['aaaa'], [ok({ seq: 1 }), ok({ photos: [] })]);
  assert.deepStrictEqual(await home.phoneFetch('/phone/inbox'), { seq: 1 });
  await home.phoneFetch('/phone/photos');
  assert.strictEqual(scripts.length, 1);
  assert.match(scripts[0], /^home-key\.js\?t=\d+$/);
  assert.deepStrictEqual(seen, ['http://127.0.0.1:8766/phone/inbox?k=aaaa', 'http://127.0.0.1:8766/phone/photos?k=aaaa']);
  assert.strictEqual(home.keyed('/phone/tile/x?v=1'), 'http://127.0.0.1:8766/phone/tile/x?v=1&k=aaaa');
});

test('a 403 reads the key again once and retries; addresses made with the old key are made again', async () => {
  const { home, seen } = homeWith(['old', 'new'], [ok({}), refused, ok({ seq: 2 })]);
  await home.phoneFetch('/phone/info');
  assert.deepStrictEqual(await home.phoneFetch('/phone/inbox'), { seq: 2 });
  assert.deepStrictEqual(seen.slice(1), ['http://127.0.0.1:8766/phone/inbox?k=old', 'http://127.0.0.1:8766/phone/inbox?k=new']);
  assert.deepStrictEqual(home.get(), { homeKey: 'new', tilesSeen: -1, phonePhotosAt: 0 });
});

test('a second 403 gives up instead of asking again and again', async () => {
  const { home, seen } = homeWith(['k1', 'k2'], [refused, refused, ok({})]);
  await assert.rejects(home.phoneFetch('/phone/inbox'));
  assert.strictEqual(seen.length, 1);
});

test('Home reports only the apps it shows, by id and title', () => {
  const { home, env } = homeWith(['k'], []);
  env.allApps.push({ id: 'netflix', title: 'Netflix', icon: 'x' }, { id: 'hidden.app', title: 'Hidden' });
  env.S.hidden.push('hidden.app');
  assert.deepStrictEqual(home.phoneApps(), [{ id: 'netflix', title: 'Netflix' }]);
});

test('a long app list is cut to fit the helper\'s 16 KB, and the report itself still goes', () => {
  const { home } = homeWith(['k'], []);
  const apps = [];
  for (let i = 0; i < 300; i++) apps.push({ id: 'com.example.app' + i, title: 'Ünïcode app number ' + i + ' with a long name' });
  const body = home.fitReport({ source: 'aerial', seq: 3, apps });
  assert.ok(Buffer.byteLength(JSON.stringify(body)) <= 16000);
  assert.ok(body.apps.length > 100 && body.apps.length < 300);
  assert.strictEqual(body.apps[0].id, 'com.example.app0');
  assert.strictEqual(body.source, 'aerial');
});
