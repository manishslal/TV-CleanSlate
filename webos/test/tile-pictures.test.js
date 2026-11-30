// Tests for TVC-16: tile pictures from the phone page, and the Home key that guards the helper's loopback routes.
// Run: node --test webos/test/*.test.js. Every test uses a fresh temp folder, the test token 'testtkn2' and made-up app ids.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { createPhone } = require('../phone-svc.js');

const T = '/testtkn2';
const MB2 = 2097152;
const PNG = n => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(n || 500, 3)]);
const JPG = n => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n || 500, 7)]);
const WEBP = n => Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP'), Buffer.alloc(n || 500, 1)]);
const APPS = [{ id: 'netflix', title: 'Netflix' }, { id: 'com.example.tv', title: 'Example TV' }, { id: 'youtube.leanback.v4', title: 'YouTube' }];

function start(opts) {
  opts = opts || {};
  const dir = opts.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'tile-pics-'));
  const pagePath = path.join(dir, 'phone.html');
  if (!fs.existsSync(pagePath)) fs.writeFileSync(pagePath, '<!doctype html><title>phone</title>');
  fs.writeFileSync(path.join(dir, 'phone-token'), 'testtkn2');
  const phone = createPhone(Object.assign({ dir, pagePath, freeBytes: (d, cb) => cb(null, 5 * 1024 * 1024 * 1024) }, opts.phone || {}));
  const a = http.createServer(phone.handlePhone).listen(0, '127.0.0.1');
  const b = http.createServer((req, res) => { if (!phone.handleLocal(req, res)) { res.writeHead(404); res.end(); } }).listen(0, '127.0.0.1');
  return Promise.all([new Promise(r => a.on('listening', r)), new Promise(r => b.on('listening', r))]).then(() => ({
    phone, dir, port: a.address().port, localPort: b.address().port,
    close() {
      a.close(); b.close(); a.closeAllConnections(); b.closeAllConnections();
      if (!opts.keep) fs.rmSync(dir, { recursive: true, force: true });
    }
  }));
}
function request(port, method, p, body, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: headers || {} }, res => {
      const c = [];
      res.on('data', d => c.push(d));
      res.on('end', () => {
        const buf = Buffer.concat(c);
        let json;
        try { json = JSON.parse(buf.toString('utf8')); } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, body: buf, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}
const k = t => 'k=' + t.phone.key;
const local = (t, p, headers) => request(t.localPort, 'GET', p + (p.indexOf('?') < 0 ? '?' : '&') + k(t), undefined, headers);
const report = (t, o) => {
  const body = JSON.stringify(Object.assign({ source: 'aerial', place: '', saverMin: 5, saverClock: true, seq: 0 }, o));
  return request(t.localPort, 'POST', '/phone/report?' + k(t), body, { 'content-type': 'text/plain', 'content-length': Buffer.byteLength(body) });
};
const put = (t, id, body, type) => request(t.port, 'POST', T + '/api/tile?id=' + encodeURIComponent(id), body, { 'content-type': type || 'image/png', 'content-length': body.length });
const del = (t, id) => { const b = JSON.stringify({ id }); return request(t.port, 'POST', T + '/api/tile/delete', b, { 'content-type': 'application/json', 'content-length': b.length }); };
const tilesDir = t => path.join(t.dir, 'tile-pictures');
const picFiles = t => (fs.existsSync(tilesDir(t)) ? fs.readdirSync(tilesDir(t)).filter(f => f !== 'index.json') : []);
async function ready(opts) { const t = await start(opts); await report(t, { apps: APPS }); return t; }

// ---- AC-6: the Home key ----

test('AC-6: the helper writes a Home key file next to the phone page, readable by the Home app', async () => {
  const t = await start();
  try {
    const file = path.join(t.dir, 'home-key.js');
    assert.match(t.phone.key, /^[0-9a-f]{32}$/);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), "var HOME_KEY = '" + t.phone.key + "';\n");
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o644);
  } finally { t.close(); }
});

test('AC-6: every loopback route refuses a missing or wrong key, with no body and no CORS header', async () => {
  const t = await start();
  try {
    for (const p of ['/phone/info', '/phone/inbox', '/phone/photos', '/phone/photo/0123456789abcdef', '/phone/tiles', '/phone/tile/netflix']) {
      for (const q of ['', '?k=', '?k=' + '0'.repeat(32), '?k=' + t.phone.key.toUpperCase()]) {
        const r = await request(t.localPort, 'GET', p + q);
        assert.strictEqual(r.status, 403, p + q);
        assert.strictEqual(r.body.length, 0, p + q);
        assert.strictEqual(r.headers['access-control-allow-origin'], undefined, p + q);
      }
    }
    const r = await request(t.localPort, 'POST', '/phone/report', '{}', { 'content-type': 'text/plain' });
    assert.strictEqual(r.status, 403);
  } finally { t.close(); }
});

test('AC-6: a page in another origin is refused even with the right key', async () => {
  const t = await start();
  try {
    for (const origin of ['http://example.com', 'https://evil.test', 'http://127.0.0.1:8791', 'http://localhost']) {
      const r = await local(t, '/phone/info', { origin });
      assert.strictEqual(r.status, 403, origin);
      assert.strictEqual(r.body.length, 0, origin);
      assert.strictEqual(r.headers['access-control-allow-origin'], undefined, origin);
    }
  } finally { t.close(); }
});

test('AC-6: the Home app (file:// page, origin null) reads the token with the key, and only its own origin is allowed', async () => {
  const t = await start();
  try {
    const r = await local(t, '/phone/info', { origin: 'null' });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json, { token: 'testtkn2', port: 8791 });
    assert.strictEqual(r.headers['access-control-allow-origin'], 'null');
    const plain = await local(t, '/phone/info');
    assert.strictEqual(plain.status, 200, 'no Origin header (an <img> or curl on the TV) is fine with the key');
    assert.strictEqual(plain.headers['access-control-allow-origin'], undefined);
  } finally { t.close(); }
});

test('AC-6: a key from an earlier helper start is refused after a restart', async () => {
  const t = await start({ keep: true });
  try {
    const old = t.phone.key;
    const again = await start({ dir: t.dir });
    try {
      assert.notStrictEqual(again.phone.key, old);
      assert.strictEqual((await request(again.localPort, 'GET', '/phone/info?k=' + old)).status, 403);
      assert.strictEqual((await local(again, '/phone/info')).status, 200);
      assert.ok(fs.readFileSync(path.join(t.dir, 'home-key.js'), 'utf8').indexOf(again.phone.key) > 0, 'the file holds the new key');
    } finally { again.close(); }
  } finally { t.close(); }
});

test('AC-6: unknown loopback paths are still left to the old routes', async () => {
  const t = await start();
  try {
    for (const p of ['/vol', '/phone', '/phone/', '/phone/nope', '/phonex/info']) assert.strictEqual((await request(t.localPort, 'GET', p)).status, 404, p);
  } finally { t.close(); }
});

// ---- AC-1: the app list ----

test('AC-1: the phone lists the apps Home reported, each with whether it has a picture', async () => {
  const t = await ready();
  try {
    let r = await request(t.port, 'GET', T + '/api/tiles');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json.apps, APPS.map(a => Object.assign({ custom: false }, a)));
    assert.deepStrictEqual(r.json.limits, { bytes: MB2, count: 100 });
    assert.strictEqual((await put(t, 'netflix', PNG())).status, 200);
    r = await request(t.port, 'GET', T + '/api/tiles');
    assert.strictEqual(r.json.apps[0].custom, true);
    assert.strictEqual(r.json.apps[1].custom, false);
  } finally { t.close(); }
});

test('AC-1: before Home has reported, the list is empty', async () => {
  const t = await start();
  try { assert.deepStrictEqual((await request(t.port, 'GET', T + '/api/tiles')).json.apps, []); } finally { t.close(); }
});

test('AC-1: the app list keeps only good ids and short titles', async () => {
  const t = await start();
  try {
    await report(t, { apps: [{ id: '../etc', title: 'x' }, { id: 'ok.app', title: 'y'.repeat(200) }, { id: 'no title' }, 'bad', { id: 'two', title: 5 }] });
    const apps = (await request(t.port, 'GET', T + '/api/tiles')).json.apps;
    assert.deepStrictEqual(apps.map(a => a.id), ['ok.app', 'two']);
    assert.strictEqual(apps[0].title.length, 60);
    assert.strictEqual(apps[1].title, 'two');
  } finally { t.close(); }
});

test('AC-1: a report without apps keeps the list it had', async () => {
  const t = await ready();
  try {
    await report(t, {});
    assert.strictEqual((await request(t.port, 'GET', T + '/api/tiles')).json.apps.length, 3);
  } finally { t.close(); }
});

test('AC-1: a report of up to 16 KB is taken; more is 413', async () => {
  const t = await start();
  try {
    const base = JSON.stringify({ source: 'aerial', place: '', saverMin: 5, saverClock: true, seq: 0, apps: [], pad: '' });
    const at = n => '{"source":"aerial","place":"","saverMin":5,"saverClock":true,"seq":0,"apps":[],"pad":"' + 'p'.repeat(n - base.length) + '"}';
    const send = b => request(t.localPort, 'POST', '/phone/report?' + k(t), b, { 'content-type': 'text/plain', 'content-length': Buffer.byteLength(b) });
    assert.strictEqual(Buffer.byteLength(at(16384)), 16384);
    assert.strictEqual((await send(at(16384))).status, 200);
    assert.strictEqual((await send(at(16385))).status, 413);
    // the phone's own JSON routes keep their 4 KB limit
    const big = JSON.stringify({ source: 'bing', pad: 'p'.repeat(5000) });
    assert.strictEqual((await request(t.port, 'POST', T + '/api/source', big, { 'content-type': 'application/json', 'content-length': big.length })).status, 413);
  } finally { t.close(); }
});

test('AC-1: the phone gets the app\'s own icon through the helper, only for listed apps', async () => {
  const seen = [];
  const icon = (id, res) => { seen.push(id); res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG(10)); };
  const t = await ready({ phone: { icon } });
  try {
    assert.strictEqual((await request(t.port, 'GET', T + '/api/icon/netflix')).status, 200);
    assert.strictEqual((await request(t.port, 'GET', T + '/api/icon/not.listed')).status, 404);
    assert.strictEqual((await request(t.port, 'GET', T + '/api/icon/..%2F..%2Fetc')).status, 404);
    assert.deepStrictEqual(seen, ['netflix']);
  } finally { t.close(); }
});

// ---- AC-2: upload ----

test('AC-2: PNG, JPEG and WebP are each saved under the app and served back as sent', async () => {
  const t = await ready();
  try {
    for (const [id, body, type] of [['netflix', PNG(), 'image/png'], ['com.example.tv', JPG(), 'image/jpeg'], ['youtube.leanback.v4', WEBP(), 'image/webp']]) {
      const r = await put(t, id, body, type);
      assert.strictEqual(r.status, 200, id);
      assert.strictEqual(r.json.saved, true);
      const got = await request(t.port, 'GET', T + '/api/tile/' + encodeURIComponent(id));
      assert.strictEqual(got.status, 200, id);
      assert.strictEqual(got.headers['content-type'], type);
      assert.ok(got.body.equals(body), id);
      const home = await local(t, '/phone/tile/' + encodeURIComponent(id));
      assert.strictEqual(home.status, 200);
      assert.ok(home.body.equals(body));
    }
    assert.strictEqual(picFiles(t).length, 3);
    assert.strictEqual(fs.statSync(tilesDir(t)).mode & 0o777, 0o700);
    picFiles(t).forEach(f => {
      assert.match(f, /^[0-9a-f]{32}\.(png|jpg|webp)$/, 'named by a hash, never by the id');
      assert.strictEqual(fs.statSync(path.join(tilesDir(t), f)).mode & 0o777, 0o600);
    });
  } finally { t.close(); }
});

test('AC-2: a new picture replaces the old one, also when the format changes', async () => {
  const t = await ready();
  try {
    await put(t, 'netflix', PNG());
    await put(t, 'netflix', JPG(), 'image/jpeg');
    assert.strictEqual(picFiles(t).length, 1);
    assert.strictEqual((await request(t.port, 'GET', T + '/api/tile/netflix')).headers['content-type'], 'image/jpeg');
  } finally { t.close(); }
});

test('AC-2: exactly 2 MB is accepted', async () => {
  const t = await ready();
  try { assert.strictEqual((await put(t, 'netflix', PNG(MB2 - 8))).status, 200); } finally { t.close(); }
});

// ---- AC-3: Home sees it, and it survives a restart ----

test('AC-3: each change moves the tiles version in the inbox, and Home lists the pictures', async () => {
  const t = await ready();
  try {
    const v0 = (await local(t, '/phone/inbox')).json.tiles;
    assert.strictEqual(typeof v0, 'number');
    await put(t, 'netflix', PNG());
    const v1 = (await local(t, '/phone/inbox')).json.tiles;
    assert.ok(v1 > v0);
    assert.deepStrictEqual((await local(t, '/phone/tiles')).json, { v: v1, ids: ['netflix'] });
    await del(t, 'netflix');
    const v2 = (await local(t, '/phone/inbox')).json.tiles;
    assert.ok(v2 > v1);
    assert.deepStrictEqual((await local(t, '/phone/tiles')).json, { v: v2, ids: [] });
  } finally { t.close(); }
});

test('AC-3: pictures and the version survive a restart (a TV reboot), before Home reports again', async () => {
  const t = await ready({ keep: true });
  try {
    await put(t, 'netflix', PNG());
    const v = (await local(t, '/phone/tiles')).json.v;
    const again = await start({ dir: t.dir });
    try {
      assert.deepStrictEqual((await local(again, '/phone/tiles')).json, { v, ids: ['netflix'] });
      const r = await local(again, '/phone/tile/netflix');
      assert.strictEqual(r.status, 200);
      assert.ok(r.body.equals(PNG()));
    } finally { again.close(); }
  } finally { t.close(); }
});

test('AC-3: a damaged index or a missing file starts clean without a crash', async () => {
  const t = await ready({ keep: true });
  try {
    await put(t, 'netflix', PNG());
    await put(t, 'com.example.tv', PNG());
    fs.unlinkSync(path.join(tilesDir(t), picFiles(t)[0]));
    const one = await start({ dir: t.dir, keep: true });
    try { assert.strictEqual((await local(one, '/phone/tiles')).json.ids.length, 1); } finally { one.close(); }
    for (const bad of ['{', 'null', '{"v":"x","ids":[]}', '{"v":1,"ids":{"../x":"png","ok":"exe"}}']) {
      fs.writeFileSync(path.join(tilesDir(t), 'index.json'), bad);
      const two = await start({ dir: t.dir, keep: true });
      try { assert.deepStrictEqual((await local(two, '/phone/tiles')).json.ids, [], bad); } finally { two.close(); }
    }
  } finally { t.close(); }
});

// ---- AC-4: remove ----

test('AC-4: Remove deletes the picture, so the tile goes back to its logo', async () => {
  const t = await ready();
  try {
    await put(t, 'netflix', PNG());
    const r = await del(t, 'netflix');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.removed, true);
    assert.deepStrictEqual(picFiles(t), []);
    assert.strictEqual((await request(t.port, 'GET', T + '/api/tile/netflix')).status, 404);
    assert.strictEqual((await local(t, '/phone/tile/netflix')).status, 404);
    assert.strictEqual((await del(t, 'netflix')).status, 404, 'nothing left to remove');
  } finally { t.close(); }
});

// ---- AC-5: refusals leave nothing behind ----

test('AC-5: a file that is not a picture, or not the type it says, is refused and nothing is written', async () => {
  const t = await ready();
  try {
    for (const [body, type] of [[Buffer.from('hello world, not a picture'), 'image/png'], [JPG(), 'image/png'], [PNG(), 'image/webp'], [Buffer.alloc(0), 'image/png'], [Buffer.from('RIFF0000AVI '), 'image/webp']]) {
      const r = await put(t, 'netflix', body, type);
      assert.strictEqual(r.status, 400, type);
      assert.ok(r.json.error);
    }
    for (const type of ['image/gif', 'text/plain', 'application/json', 'image/svg+xml']) {
      const r = await put(t, 'netflix', PNG(), type);
      assert.strictEqual(r.status, 415, type);
      assert.ok(r.json.error);
    }
    assert.deepStrictEqual(picFiles(t), []);
  } finally { t.close(); }
});

test('AC-5: over 2 MB is refused, by its length or while reading, and nothing is written', async () => {
  const t = await ready();
  try {
    let r = await put(t, 'netflix', PNG(MB2));
    assert.strictEqual(r.status, 413);
    assert.ok(r.json.error);
    // no length given: cut off once it passes 2 MB
    r = await request(t.port, 'POST', T + '/api/tile?id=netflix', PNG(MB2 + 100), { 'content-type': 'image/png', 'transfer-encoding': 'chunked' }).catch(() => ({ status: 'closed' }));
    assert.ok(r.status === 413 || r.status === 'closed', String(r.status));
    assert.deepStrictEqual(picFiles(t), []);
  } finally { t.close(); }
});

test('AC-5: an unknown or malformed app id is refused and nothing is written', async () => {
  const t = await ready();
  try {
    for (const id of ['not.listed', '../../etc/passwd', '', 'a/b', '..', 'x'.repeat(200), 'netflix\u0000']) {
      const r = await put(t, id, PNG());
      assert.strictEqual(r.status, 400, JSON.stringify(id));
      assert.ok(r.json.error);
    }
    assert.strictEqual((await request(t.port, 'POST', T + '/api/tile', PNG(), { 'content-type': 'image/png', 'content-length': PNG().length })).status, 400);
    assert.strictEqual((await del(t, '../x')).status, 404);
    assert.deepStrictEqual(picFiles(t), []);
    assert.strictEqual((await request(t.port, 'GET', T + '/api/tile/..%2F..%2Fetc%2Fpasswd')).status, 404);
  } finally { t.close(); }
});

test('AC-5: the 101st picture is refused; replacing one of the 100 is still fine', async () => {
  const t = await start();
  try {
    const apps = Array.from({ length: 101 }, (_, i) => ({ id: 'app' + i, title: 'App ' + i }));
    await report(t, { apps });
    for (let i = 0; i < 100; i++) assert.strictEqual((await put(t, 'app' + i, PNG(20))).status, 200, i);
    const r = await put(t, 'app100', PNG(20));
    assert.strictEqual(r.status, 507);
    assert.ok(r.json.error);
    assert.strictEqual((await put(t, 'app5', JPG(20), 'image/jpeg')).status, 200);
    assert.strictEqual(picFiles(t).length, 100);
  } finally { t.close(); }
});

test('AC-5: too little space left on the TV is refused', async () => {
  const t = await ready({ phone: { freeBytes: (d, cb) => cb(null, 1024 * 1024 * 1024) } });
  try {
    const r = await put(t, 'netflix', PNG());
    assert.strictEqual(r.status, 507);
    assert.deepStrictEqual(picFiles(t), []);
  } finally { t.close(); }
});

test('AC-5: delete needs a JSON body, so another page cannot send it without asking first', async () => {
  const t = await ready();
  try {
    await put(t, 'netflix', PNG());
    const b = JSON.stringify({ id: 'netflix' });
    assert.strictEqual((await request(t.port, 'POST', T + '/api/tile/delete', b, { 'content-type': 'text/plain', 'content-length': b.length })).status, 415);
    assert.strictEqual(picFiles(t).length, 1);
  } finally { t.close(); }
});

test('tile routes sit behind the phone token like the rest', async () => {
  const t = await ready();
  try {
    assert.strictEqual((await request(t.port, 'GET', '/wrongtkn/api/tiles')).status, 404);
    assert.strictEqual((await request(t.port, 'POST', '/wrongtkn/api/tile?id=netflix', PNG(), { 'content-type': 'image/png' })).status, 404);
    assert.deepStrictEqual(picFiles(t), []);
  } finally { t.close(); }
});

// the hash the helper names files by, so a test can tell a file belongs to an app without trusting the id as a path
test('files are named by a hash of the app id', async () => {
  const t = await ready();
  try {
    await put(t, 'netflix', PNG());
    assert.deepStrictEqual(picFiles(t), [crypto.createHash('sha256').update('netflix').digest('hex').slice(0, 32) + '.png']);
  } finally { t.close(); }
});
