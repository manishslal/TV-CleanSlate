// Tests for webos/phone-svc.js, the LG helper's phone port (TVC-14). Run: node --test webos/test/
// Every test builds the module on a fresh temp folder with the fixed test token 'testtkn2' (8 letters from the token alphabet, which has no 'o') or a new one;
// no real TV, token, photo or address is used.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createPhone, isPrivate } = require('../phone-svc.js');

const ALPHABET = /^[abcdefghjkmnpqrstuvwxyz23456789]{8}$/;
const PAGE = '<!doctype html><title>phone</title>';

// a fresh folder with a dummy page, the module, and two servers: the phone port and the loopback routes
function start(opts) {
  opts = opts || {};
  const dir = opts.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'phone-svc-'));
  const pagePath = path.join(dir, 'phone.html');
  if (!fs.existsSync(pagePath)) fs.writeFileSync(pagePath, PAGE);
  if (opts.token) fs.writeFileSync(path.join(dir, 'phone-token'), opts.token);
  const phone = createPhone(Object.assign({ dir, pagePath, freeBytes: (d, cb) => cb(null, 5 * 1024 * 1024 * 1024) }, opts.phone || {}));
  const phoneSrv = http.createServer(phone.handlePhone).listen(0, '127.0.0.1');
  const localSrv = http.createServer((req, res) => { if (!phone.handleLocal(req, res)) { res.writeHead(404); res.end(); } }).listen(0, '127.0.0.1');
  return new Promise(resolve => {
    let n = 0;
    const ready = () => {
      if (++n < 2) return;
      resolve({
        phone, dir,
        port: phoneSrv.address().port,
        localPort: localSrv.address().port,
        close() {
          phoneSrv.close(); localSrv.close();
          phoneSrv.closeAllConnections(); localSrv.closeAllConnections();
          if (!opts.keep) fs.rmSync(dir, { recursive: true, force: true });
        }
      });
    };
    phoneSrv.on('listening', ready);
    localSrv.on('listening', ready);
  });
}

// one request; resolves { status, headers, body (Buffer), text, json }
function request(port, method, p, body, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: headers || {} }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json;
        try { json = JSON.parse(buf.toString('utf8')); } catch (e) { json = undefined; }
        resolve({ status: res.statusCode, headers: res.headers, body: buf, text: buf.toString('utf8'), json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.end(body); else req.end();
  });
}
const get = (port, p) => request(port, 'GET', p);
const postJson = (port, p, o) => {
  const body = typeof o === 'string' ? o : JSON.stringify(o);
  return request(port, 'POST', p, body, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
};

// ---- task 1: token, gate, rate limit, private addresses ----

test('token has 8 chars from the alphabet', async () => {
  const t = await start();
  try { assert.match(t.phone.token, ALPHABET); } finally { t.close(); }
});

test('token file is mode 600 and reused', async () => {
  const t = await start({ keep: true });
  try {
    const file = path.join(t.dir, 'phone-token');
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), t.phone.token);
    const again = createPhone({ dir: t.dir, pagePath: path.join(t.dir, 'phone.html') });
    assert.strictEqual(again.token, t.phone.token);
  } finally { t.close(); fs.rmSync(t.dir, { recursive: true, force: true }); }
});

test('deleted token file makes a new token', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-svc-'));
  try {
    const first = createPhone({ dir, pagePath: path.join(dir, 'phone.html') }).token;
    fs.unlinkSync(path.join(dir, 'phone-token'));
    const second = createPhone({ dir, pagePath: path.join(dir, 'phone.html') }).token;
    assert.match(second, ALPHABET);
    assert.ok(fs.existsSync(path.join(dir, 'phone-token')));
    assert.notStrictEqual(second, undefined);
    assert.strictEqual(typeof first, 'string');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('empty or 3-char token file makes a new token', () => {
  for (const bad of ['', 'abc', 'TESTTKN2', 'testtkn2\n', 'test1okn']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-svc-'));
    try {
      fs.writeFileSync(path.join(dir, 'phone-token'), bad);
      const t = createPhone({ dir, pagePath: path.join(dir, 'phone.html') }).token;
      assert.match(t, ALPHABET);
      assert.notStrictEqual(t, bad);
      assert.strictEqual(fs.readFileSync(path.join(dir, 'phone-token'), 'utf8'), t);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('a good token file is kept as it is', async () => {
  const t = await start({ token: 'testtkn2' });
  try { assert.strictEqual(t.phone.token, 'testtkn2'); } finally { t.close(); }
});

test('wrong or missing token is 404 with empty body', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    for (const p of ['/', '/favicon.ico', '/aaaaaaaa/', '/testtkn2x/', '/testtok/', '/TESTTKN2/', '//testtkn2/', '/x/testtkn2/']) {
      const r = await get(t.port, p);
      assert.strictEqual(r.status, 404, p);
      assert.strictEqual(r.text, '', p);
    }
  } finally { t.close(); }
});

test('right token serves the page', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const r = await get(t.port, '/testtkn2/');
    assert.strictEqual(r.status, 200);
    assert.match(r.headers['content-type'], /^text\/html/);
    assert.strictEqual(r.text, PAGE);
    const bare = await get(t.port, '/testtkn2');
    assert.strictEqual(bare.status, 301);
    assert.strictEqual(bare.headers.location, '/testtkn2/');
    const q = await get(t.port, '/testtkn2/?x=1');
    assert.strictEqual(q.status, 200);
  } finally { t.close(); }
});

test('unknown route under the token is 404 with empty body', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    for (const p of ['/testtkn2/api', '/testtkn2/api/nope', '/testtkn2/../phone-token', '/testtkn2/phone-token', '/testtkn2/%2e%2e/phone-token']) {
      const r = await get(t.port, p);
      assert.strictEqual(r.status, 404, p);
      assert.strictEqual(r.text, '', p);
    }
  } finally { t.close(); }
});

test('local routes are 404 on the phone port with and without token', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    for (const route of ['/vol', '/vol?step=1', '/target?id=x', '/saver?min=1', '/net', '/news', '/bing', '/icon?id=x', '/phone/info', '/phone/inbox', '/phone/photos']) {
      for (const p of [route, '/testtkn2' + route]) {
        const r = await get(t.port, p);
        assert.strictEqual(r.status, 404, p);
        assert.strictEqual(r.text, '', p);
      }
    }
  } finally { t.close(); }
});

test('isPrivate knows home-network and public addresses', () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.5', '169.254.1.1', '::ffff:192.168.1.5', '::ffff:127.0.0.1', '::1', 'fe80::1', 'fd00::1', 'fc00::1', 'FE80::1']) {
    assert.strictEqual(isPrivate(a), true, a);
  }
  for (const a of ['172.32.0.1', '172.15.255.255', '8.8.8.8', '::ffff:8.8.8.8', '2001:db8::1', '11.0.0.1', '192.169.0.1', '', undefined, 'not-an-ip', '1.2.3']) {
    assert.strictEqual(isPrivate(a), false, String(a));
  }
});

test('public remote address is 404', async () => {
  const t = await start({ token: 'testtkn2', phone: { addressOf: () => '8.8.8.8' } });
  try {
    const r = await get(t.port, '/testtkn2/');
    assert.strictEqual(r.status, 404);
    assert.strictEqual(r.text, '');
  } finally { t.close(); }
});

test('21st wrong token in a minute blocks the address for 10 minutes', async () => {
  let clock = 1000000;
  const t = await start({ token: 'testtkn2', phone: { now: () => clock } });
  try {
    for (let i = 0; i < 20; i++) assert.strictEqual((await get(t.port, '/aaaaaaaa/')).status, 404);
    assert.strictEqual((await get(t.port, '/testtkn2/')).status, 200, 'still allowed after 20');
    assert.strictEqual((await get(t.port, '/aaaaaaaa/')).status, 404);
    const blocked = await get(t.port, '/testtkn2/');
    assert.strictEqual(blocked.status, 404, 'blocked after 21');
    assert.strictEqual(blocked.text, '');
    clock += 599999;
    assert.strictEqual((await get(t.port, '/testtkn2/')).status, 404, 'still blocked just before 10 minutes');
    clock += 2;
    assert.strictEqual((await get(t.port, '/testtkn2/')).status, 200, 'free after 10 minutes');
  } finally { t.close(); }
});

test('wrong tokens spread over more than a minute do not block', async () => {
  let clock = 1000000;
  const t = await start({ token: 'testtkn2', phone: { now: () => clock } });
  try {
    for (let i = 0; i < 40; i++) { assert.strictEqual((await get(t.port, '/aaaaaaaa/')).status, 404); clock += 4000; }
    assert.strictEqual((await get(t.port, '/testtkn2/')).status, 200);
  } finally { t.close(); }
});

test('a blocked address does not block another address', async () => {
  let who = '192.168.1.5';
  const t = await start({ token: 'testtkn2', phone: { addressOf: () => who } });
  try {
    for (let i = 0; i < 21; i++) await get(t.port, '/aaaaaaaa/');
    assert.strictEqual((await get(t.port, '/testtkn2/')).status, 404);
    who = '192.168.1.6';
    assert.strictEqual((await get(t.port, '/testtkn2/')).status, 200);
  } finally { t.close(); }
});

// ---- task 2: inbox, report and state ----

const T = '/testtkn2';
// the loopback routes need the Home key since TVC-16 (tested in tile-pictures.test.js); the inbox's tiles version is tested there too
const K = t => '?k=' + t.phone.key;
const inbox = t => get(t.localPort, '/phone/inbox' + K(t)).then(r => { delete r.json.tiles; return r.json; });
const report = (t, o) => postJson(t.localPort, '/phone/report' + K(t), o);

test('/phone/info gives token and port', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const r = await get(t.localPort, '/phone/info' + K(t));
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json, { token: 'testtkn2', port: 8791 });
    assert.strictEqual(r.headers['access-control-allow-origin'], undefined, 'no longer readable by any page (TVC-16)');
  } finally { t.close(); }
});

test('handleLocal leaves other paths alone', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    for (const p of ['/vol', '/net', '/phone', '/phone/', '/phone/nope', '/phonex/info']) assert.strictEqual((await get(t.localPort, p)).status, 404, p);
  } finally { t.close(); }
});

test('empty inbox is seq 0', async () => {
  const t = await start({ token: 'testtkn2' });
  try { assert.deepStrictEqual(await inbox(t), { seq: 0, change: {}, at: {} }); } finally { t.close(); }
});

test('known source lands in the inbox', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    for (const s of ['aerial', 'bing', 'nasa', 'wiki', 'earth', 'mix', 'plexv', 'plexp', 'phone']) {
      const r = await postJson(t.port, T + '/api/source', { source: s });
      assert.strictEqual(r.status, 200, s);
      assert.strictEqual((await inbox(t)).change.source, s);
    }
    assert.strictEqual((await inbox(t)).seq, 9);
  } finally { t.close(); }
});

test('unknown source is refused and inbox unchanged', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    for (const body of [{ source: 'plex' }, { source: '' }, { source: 1 }, {}, { source: 'constructor' }, { source: '__proto__' }, { source: ['bing'] }]) {
      const r = await postJson(t.port, T + '/api/source', body);
      assert.strictEqual(r.status, 400, JSON.stringify(body));
      assert.deepStrictEqual(r.json, { error: 'unknown source' });
    }
    assert.deepStrictEqual(await inbox(t), { seq: 0, change: {}, at: {} });
  } finally { t.close(); }
});

test('good city lands in the inbox', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const r = await postJson(t.port, T + '/api/city', { name: '  Washington ', lat: 38.9, lon: -77.04 });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual((await inbox(t)).change, { place: 'Washington', lat: 38.9, lon: -77.04 });
    assert.strictEqual((await postJson(t.port, T + '/api/city', { name: 'x'.repeat(60), lat: -90, lon: 180 })).status, 200);
  } finally { t.close(); }
});

test('city name over 60 chars refused', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const r = await postJson(t.port, T + '/api/city', { name: 'x'.repeat(61), lat: 1, lon: 1 });
    assert.strictEqual(r.status, 400);
    assert.deepStrictEqual(r.json, { error: 'bad city' });
    assert.strictEqual((await inbox(t)).seq, 0);
  } finally { t.close(); }
});

test('empty name refused', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    for (const name of ['', '   ', undefined, null, 5, ['Washington']]) {
      assert.strictEqual((await postJson(t.port, T + '/api/city', { name, lat: 1, lon: 1 })).status, 400, String(name));
    }
    assert.strictEqual((await inbox(t)).seq, 0);
  } finally { t.close(); }
});

test('lat/lon out of range or not numbers refused', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const bad = [['40', -74], [91, 0], [-91, 0], [0, 181], [0, -181], [null, 0], [undefined, 0], [0, undefined], [0, '1e2'], [true, 0]];
    for (const [lat, lon] of bad) {
      assert.strictEqual((await postJson(t.port, T + '/api/city', { name: 'x', lat, lon })).status, 400, lat + ',' + lon);
    }
    // NaN and Infinity can't be written in JSON; 1e999 parses to Infinity
    assert.strictEqual((await postJson(t.port, T + '/api/city', '{"name":"x","lat":1e999,"lon":0}')).status, 400);
    assert.strictEqual((await inbox(t)).seq, 0);
  } finally { t.close(); }
});

test('screensaver values outside 0/2/5/10/20 refused', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    for (const body of [{ saverMin: 3 }, { saverMin: '5' }, { saverMin: -1 }, { saverMin: 5.5 }, { saverClock: 'yes' }, { saverClock: 1 }, {}, { saverMin: 5, saverClock: 'no' }, { saverMin: 7, saverClock: true }]) {
      assert.strictEqual((await postJson(t.port, T + '/api/screensaver', body)).status, 400, JSON.stringify(body));
    }
    assert.strictEqual((await inbox(t)).seq, 0);
    for (const m of [0, 2, 5, 10, 20]) assert.strictEqual((await postJson(t.port, T + '/api/screensaver', { saverMin: m })).status, 200, String(m));
    assert.strictEqual((await postJson(t.port, T + '/api/screensaver', { saverClock: false })).status, 200);
    assert.deepStrictEqual((await inbox(t)).change, { saverMin: 20, saverClock: false });
    assert.strictEqual((await postJson(t.port, T + '/api/screensaver', { saverMin: 0, saverClock: true })).status, 200);
    assert.deepStrictEqual(await inbox(t), { seq: 7, change: { saverMin: 0, saverClock: true }, at: { saverMin: 7, saverClock: 7 } });
  } finally { t.close(); }
});

test('later changes overwrite earlier fields', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    await postJson(t.port, T + '/api/source', { source: 'bing' });
    await postJson(t.port, T + '/api/city', { name: 'Paris', lat: 48.85, lon: 2.35 });
    await postJson(t.port, T + '/api/source', { source: 'nasa' });
    assert.deepStrictEqual(await inbox(t), { seq: 3, change: { source: 'nasa', place: 'Paris', lat: 48.85, lon: 2.35 }, at: { source: 3, place: 2 } });
  } finally { t.close(); }
});

test('JSON body over 4 KB is 413', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const big = JSON.stringify({ source: 'bing', pad: 'x'.repeat(4100) });
    const r = await postJson(t.port, T + '/api/source', big);
    assert.strictEqual(r.status, 413);
    // without a length: sent chunked, cut off once it passes 4 KB
    const r2 = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: t.port, method: 'POST', path: T + '/api/source', headers: { 'content-type': 'application/json' } }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', () => resolve('closed'));
      req.write(big.slice(0, 2000)); req.write(big.slice(2000)); req.end();
    });
    assert.ok(r2 === 413 || r2 === 'closed', String(r2));
    assert.strictEqual((await inbox(t)).seq, 0);
  } finally { t.close(); }
});

test('invalid JSON is 400', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    for (const body of ['{', 'null', '"bing"', '[1]', '']) assert.strictEqual((await postJson(t.port, T + '/api/source', body)).status, 400, body);
  } finally { t.close(); }
});

test('GET on a POST route is 404', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    for (const p of ['/api/source', '/api/city', '/api/screensaver']) assert.strictEqual((await get(t.port, T + p)).status, 404, p);
    assert.strictEqual((await postJson(t.port, T + '/api/state', {})).status, 404);
  } finally { t.close(); }
});

test('state reports pending until the page reports the seq', async () => {
  let clock = 5000000;
  const t = await start({ token: 'testtkn2', phone: { now: () => clock } });
  try {
    let s = (await get(t.port, T + '/api/state')).json;
    assert.strictEqual(s.report, null);
    assert.strictEqual(s.pending, false);
    assert.strictEqual(s.homeOpen, false);
    assert.deepStrictEqual(s.photos, []);
    assert.deepStrictEqual(s.limits, { count: 50, bytes: 314572800 });
    const r = await postJson(t.port, T + '/api/source', { source: 'bing' });
    assert.strictEqual(r.json.pending, true, 'the answer to a change is the new state');
    const ok = await report(t, { source: 'bing', place: 'Washington', saverMin: 5, saverClock: true, seq: 1 });
    assert.deepStrictEqual(ok.json, { returnValue: true });
    s = (await get(t.port, T + '/api/state')).json;
    assert.strictEqual(s.pending, false);
    assert.strictEqual(s.homeOpen, true);
    assert.deepStrictEqual(s.report, { source: 'bing', place: 'Washington', saverMin: 5, saverClock: true, seq: 1, at: 5000000 });
  } finally { t.close(); }
});

test('report keeps only the known fields', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    await report(t, { source: 'bing', place: 'x'.repeat(200), saverMin: 'lots', saverClock: 'yes', seq: 'a', evil: '<script>' });
    const s = (await get(t.port, T + '/api/state')).json;
    assert.deepStrictEqual(Object.keys(s.report).sort(), ['at', 'place', 'saverClock', 'saverMin', 'seq', 'source']);
    assert.strictEqual(s.report.place.length, 60);
    assert.strictEqual(s.report.saverMin, null);
    assert.strictEqual(s.report.saverClock, null);
    assert.strictEqual(s.report.seq, 0);
    assert.strictEqual((await report(t, '{')).status, 400);
  } finally { t.close(); }
});

test('homeOpen false after 15 s', async () => {
  let clock = 5000000;
  const t = await start({ token: 'testtkn2', phone: { now: () => clock } });
  try {
    await report(t, { source: 'bing', place: '', saverMin: 5, saverClock: true, seq: 0 });
    clock += 15000;
    assert.strictEqual((await get(t.port, T + '/api/state')).json.homeOpen, true);
    clock += 1;
    assert.strictEqual((await get(t.port, T + '/api/state')).json.homeOpen, false);
  } finally { t.close(); }
});

test('inbox survives a restart', async () => {
  const t = await start({ token: 'testtkn2', keep: true });
  try {
    await postJson(t.port, T + '/api/source', { source: 'wiki' });
    await postJson(t.port, T + '/api/screensaver', { saverMin: 10 });
    const file = path.join(t.dir, 'phone-inbox.json');
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
    const again = await start({ dir: t.dir });
    try { assert.deepStrictEqual(await inbox(again), { seq: 2, change: { source: 'wiki', saverMin: 10 }, at: { source: 1, saverMin: 2 } }); } finally { again.close(); }
  } finally { t.close(); }
});

test('corrupt inbox file starts empty', async () => {
  for (const bad of ['{"seq":', '', 'null', '{"seq":"x","change":{}}', '{"seq":3,"change":[]}', '{"seq":-1,"change":{}}', '{"seq":2,"change":{"source":"rm -rf"}}']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-svc-'));
    fs.writeFileSync(path.join(dir, 'phone-inbox.json'), bad);
    const t = await start({ dir, token: 'testtkn2' });
    try {
      const b = await inbox(t);
      assert.ok(b.seq === 0 || bad.indexOf('rm -rf') > 0, bad);
      assert.strictEqual(b.change.source, undefined, bad);
      await postJson(t.port, T + '/api/source', { source: 'bing' });
      assert.strictEqual((await inbox(t)).change.source, 'bing');
    } finally { t.close(); }
  }
});

// ---- task 3: photos ----

const { parseDf } = require('../phone-svc.js');
const MB8 = 8388608;
const jpeg = n => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n || 1000, 7)]);
const photosDir = t => path.join(t.dir, 'phone-photos');
const files = t => fs.readdirSync(photosDir(t));
const upload = (t, body, type) => request(t.port, 'POST', T + '/api/photo', body, { 'content-type': type || 'image/jpeg', 'content-length': body.length });
const wait = ms => new Promise(r => setTimeout(r, ms));
// a file of the given size that takes no space (sparse), named like a stored photo
function seed(t, bytes) {
  const id = require('crypto').randomBytes(8).toString('hex');
  const fd = fs.openSync(path.join(photosDir(t), id + '.jpg'), 'w');
  fs.ftruncateSync(fd, bytes);
  fs.closeSync(fd);
  return id;
}
// starts an upload and hands back the request so a test can write, wait and stop it
function openUpload(t, headers) {
  let resolve;
  const done = new Promise(r => { resolve = r; });
  const req = http.request({ host: '127.0.0.1', port: t.port, method: 'POST', path: T + '/api/photo', headers: Object.assign({ 'content-type': 'image/jpeg' }, headers) }, res => {
    const c = [];
    res.on('data', d => c.push(d));
    res.on('end', () => { let json; try { json = JSON.parse(Buffer.concat(c).toString()); } catch (e) {} resolve({ status: res.statusCode, json }); });
  });
  req.on('error', () => resolve({ status: 'closed' }));
  return { req, done };
}

test('saved photo is listed and served', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    assert.strictEqual(fs.statSync(photosDir(t)).mode & 0o777, 0o700);
    const body = jpeg(5000);
    const r = await upload(t, body);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.saved, true);
    assert.match(r.json.id, /^[0-9a-f]{16}$/);
    const file = path.join(photosDir(t), r.json.id + '.jpg');
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepStrictEqual(files(t), [r.json.id + '.jpg']);
    const back = await get(t.port, T + '/api/photo/' + r.json.id);
    assert.strictEqual(back.status, 200);
    assert.strictEqual(back.headers['content-type'], 'image/jpeg');
    assert.ok(back.body.equals(body));
    assert.deepStrictEqual((await get(t.localPort, '/phone/photos' + K(t))).json, { photos: [r.json.id] });
    const local = await get(t.localPort, '/phone/photo/' + r.json.id + K(t));
    assert.strictEqual(local.status, 200);
    assert.strictEqual(local.headers['access-control-allow-origin'], undefined, 'no longer readable by any page (TVC-16)');
    assert.ok(local.body.equals(body));
    const s = (await get(t.port, T + '/api/state')).json;
    assert.deepStrictEqual(s.photos, [{ id: r.json.id, bytes: body.length }]);
  } finally { t.close(); }
});

test('photos are listed newest first', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const a = (await upload(t, jpeg())).json.id;
    fs.utimesSync(path.join(photosDir(t), a + '.jpg'), new Date(1e12), new Date(1e12));
    const b = (await upload(t, jpeg())).json.id;
    assert.deepStrictEqual((await get(t.localPort, '/phone/photos' + K(t))).json.photos, [b, a]);
  } finally { t.close(); }
});

test('delete removes the file', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const a = (await upload(t, jpeg())).json.id, b = (await upload(t, jpeg())).json.id;
    const r = await postJson(t.port, T + '/api/photo/delete', { id: a });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json.photos.map(p => p.id), [b]);
    assert.deepStrictEqual(files(t), [b + '.jpg']);
    assert.strictEqual((await get(t.port, T + '/api/photo/' + a)).status, 404);
  } finally { t.close(); }
});

test('non-JPEG body refused, nothing written', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(1000)]);
    assert.strictEqual((await upload(t, png)).status, 400);
    assert.strictEqual((await upload(t, jpeg(), 'image/png')).status, 400);
    assert.strictEqual((await upload(t, jpeg(), 'application/octet-stream')).status, 400);
    assert.strictEqual((await upload(t, Buffer.alloc(0))).status, 400);
    assert.strictEqual((await upload(t, Buffer.from([0xff, 0xd8]))).status, 400);
    assert.strictEqual((await request(t.port, 'GET', T + '/api/photo')).status, 404);
    await wait(50);
    assert.deepStrictEqual(files(t), []);
    assert.strictEqual((await upload(t, jpeg(), 'image/jpeg; charset=binary')).status, 200, 'parameters after the type are fine');
  } finally { t.close(); }
});

test('content-length over 8 MB refused before reading', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const u = openUpload(t, { 'content-length': MB8 + 1 });
    u.req.flushHeaders();   // headers only: the answer must come without any body
    const r = await Promise.race([u.done, wait(3000).then(() => ({ status: 'timeout' }))]);
    u.req.destroy();
    assert.strictEqual(r.status, 413);
    assert.deepStrictEqual(files(t), []);
    assert.strictEqual((await upload(t, jpeg())).status, 200, 'the slot is free again');
  } finally { t.close(); }
});

test('chunked body over 8 MB cut off, no file left', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const u = openUpload(t, {});
    u.req.write(jpeg(1024 * 1024));
    const block = Buffer.alloc(1024 * 1024, 1);
    for (let i = 0; i < 8; i++) u.req.write(block);
    u.req.end();
    const r = await u.done;
    assert.ok(r.status === 413 || r.status === 'closed', String(r.status));
    await wait(100);
    assert.deepStrictEqual(files(t), []);
    assert.strictEqual((await upload(t, jpeg())).status, 200, 'the slot is free again');
  } finally { t.close(); }
});

test('exactly 8 MB is accepted', async () => {
  const t = await start({ token: 'testtkn2' });
  try { assert.strictEqual((await upload(t, jpeg(MB8 - 4))).status, 200); } finally { t.close(); }
});

test('client disconnects mid-upload leaves no file and frees the slot', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const u = openUpload(t, { 'content-length': 2000000 });
    u.req.write(jpeg(500000));
    await wait(100);
    assert.strictEqual(files(t).filter(f => f.indexOf('.part-') === 0).length, 1, 'a part file while it comes in');
    u.req.destroy();
    await wait(200);
    assert.deepStrictEqual(files(t), []);
    assert.strictEqual((await upload(t, jpeg())).status, 200);
  } finally { t.close(); }
});

test('second concurrent upload gets 409', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const body = jpeg(100000);
    const u = openUpload(t, { 'content-length': body.length });
    u.req.write(body.slice(0, 50000));
    await wait(100);
    const second = await upload(t, jpeg());
    assert.strictEqual(second.status, 409);
    u.req.end(body.slice(50000));
    assert.strictEqual((await u.done).status, 200);
    assert.strictEqual(files(t).length, 1);
  } finally { t.close(); }
});

test('51st photo refused', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    for (let i = 0; i < 49; i++) seed(t, 1000);
    assert.strictEqual((await upload(t, jpeg())).status, 200, 'the 50th is fine');
    const r = await upload(t, jpeg());
    assert.strictEqual(r.status, 507);
    assert.deepStrictEqual(r.json, { error: 'full', reason: 'count' });
    assert.strictEqual(files(t).length, 50);
  } finally { t.close(); }
});

test('over 300 MB refused', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    seed(t, 314572000);
    const r = await upload(t, jpeg(1000));
    assert.strictEqual(r.status, 507);
    assert.deepStrictEqual(r.json, { error: 'full', reason: 'bytes' });
    assert.strictEqual(files(t).length, 1);
    assert.strictEqual((await upload(t, jpeg(500))).status, 200, '314,572,000 + 504 fits');
  } finally { t.close(); }
});

test('under 1 GB free refused', async () => {
  let free = 1073741824 + 500, err = null;
  const t = await start({ token: 'testtkn2', phone: { freeBytes: (d, cb) => cb(err, free) } });
  try {
    let r = await upload(t, jpeg(1000));
    assert.strictEqual(r.status, 507);
    assert.deepStrictEqual(r.json, { error: 'full', reason: 'disk' });
    err = new Error('df failed'); free = 1e12;
    r = await upload(t, jpeg(1000));
    assert.strictEqual(r.status, 507, 'no answer from df counts as no room');
    assert.strictEqual(r.json.reason, 'disk');
    err = null;
    assert.strictEqual((await upload(t, jpeg(1000))).status, 200);
    assert.strictEqual(files(t).length, 1);
  } finally { t.close(); }
});

test('delete with unknown or malformed id is 404', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const id = (await upload(t, jpeg())).json.id;
    const bad = ['0123456789abcdef', id.toUpperCase(), id.slice(1), id + '0', '', 5, null, [id], { id }, id + '.jpg', ' ' + id];
    for (const b of bad) {
      const r = await postJson(t.port, T + '/api/photo/delete', { id: b });
      assert.strictEqual(r.status, 404, JSON.stringify(b));
    }
    assert.deepStrictEqual(files(t), [id + '.jpg']);
  } finally { t.close(); }
});

test('path traversal in photo id is 404', async () => {
  const t = await start({ token: 'testtkn2', keep: true });
  try {
    await upload(t, jpeg());
    for (const id of ['../phone-token', '..%2fphone-token', '%2e%2e%2fphone-token', '..', '.', '../../etc/passwd']) {
      assert.strictEqual((await postJson(t.port, T + '/api/photo/delete', { id })).status, 404, id);
      const r = await get(t.port, T + '/api/photo/' + id);
      assert.strictEqual(r.status, 404, id);
      assert.strictEqual(r.text, '', id);
      assert.strictEqual((await get(t.localPort, '/phone/photo/' + id + K(t))).status, 404, id);
    }
    assert.ok(fs.existsSync(path.join(t.dir, 'phone-token')));
    assert.strictEqual(files(t).length, 1);
  } finally { t.close(); fs.rmSync(t.dir, { recursive: true, force: true }); }
});

test('stale part files are removed at start-up', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-svc-'));
  fs.mkdirSync(path.join(dir, 'phone-photos'), { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'phone-photos', '.part-0123456789abcdef'), 'half');
  fs.writeFileSync(path.join(dir, 'phone-photos', '0123456789abcdef.jpg'), jpeg());
  const t = await start({ dir, token: 'testtkn2' });
  try {
    assert.deepStrictEqual(files(t), ['0123456789abcdef.jpg']);
    assert.strictEqual(fs.statSync(photosDir(t)).mode & 0o777, 0o700, 'an existing folder is closed up too');
  } finally { t.close(); }
});

test('parseDf reads the free space from df -k', () => {
  const plain = 'Filesystem           1K-blocks      Used Available Use% Mounted on\n/dev/mmcblk0p30        4096000   2252800   1843200  55% /media/developer\n';
  assert.strictEqual(parseDf(plain), 1843200 * 1024);
  // busybox puts a long device name on its own line
  const wrapped = 'Filesystem           1K-blocks      Used Available Use% Mounted on\n/dev/mapper/cryptofs-very-long-name\n                       4096000   2252800   1843200  55% /media/developer\n';
  assert.strictEqual(parseDf(wrapped), 1843200 * 1024);
  assert.ok(isNaN(parseDf('')));
  assert.ok(isNaN(parseDf('garbage')));
});

// ---- task 4: the helper loads the module, and carries on without it ----

test('helper serves 8766 when phone module throws on load', () => {
  // requiring home-svc.js must start nothing (no listener, no luna-send) when it isn't the program
  const svc = require('../home-svc.js');
  assert.strictEqual(typeof svc.loadPhone, 'function');
  assert.strictEqual(svc.loadPhone(() => { throw new Error('missing'); }), null);
  assert.strictEqual(svc.loadPhone(() => ({ createPhone: () => { throw new Error('bad dir'); } })), null);
  const fake = { token: 'testtkn2', listen() { return { on() {} }; } };
  assert.strictEqual(svc.loadPhone(() => ({ createPhone: () => fake })), fake);
});

test('without the phone module, /phone/info says unavailable and old routes still answer', async () => {
  const svc = require('../home-svc.js');
  const srv = http.createServer(svc.makeHandler(null)).listen(0, '127.0.0.1');
  await new Promise(r => srv.on('listening', r));
  try {
    const port = srv.address().port;
    assert.deepStrictEqual((await get(port, '/phone/info')).json, { available: false });
    // no luna-send off the TV: the old route still answers, with its usual "no"
    assert.deepStrictEqual((await get(port, '/vol')).json, { returnValue: false });
    assert.strictEqual((await get(port, '/phone/inbox')).status, 404);
    assert.strictEqual((await get(port, '/nope')).status, 404);
  } finally { srv.close(); }
});

test('with the phone module, its loopback routes answer before the old ones', async () => {
  const svc = require('../home-svc.js');
  const t = await start({ token: 'testtkn2' });
  const srv = http.createServer(svc.makeHandler(t.phone)).listen(0, '127.0.0.1');
  await new Promise(r => srv.on('listening', r));
  try {
    const port = srv.address().port;
    assert.deepStrictEqual((await get(port, '/phone/info' + K(t))).json, { token: 'testtkn2', port: 8791 });
    assert.strictEqual((await get(port, '/phone/info')).status, 403, 'and with no key, refused before the old routes');
    assert.strictEqual((await get(port, '/nope')).status, 404);
  } finally { srv.close(); t.close(); }
});

// ---- QA bounce 1 (PR #15): each change carries its own seq, so Home applies only what is new ----

test('each field records the seq it last changed at', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    await postJson(t.port, T + '/api/source', { source: 'bing' });
    await postJson(t.port, T + '/api/screensaver', { saverMin: 0 });
    await postJson(t.port, T + '/api/screensaver', { saverClock: false });
    const b = await inbox(t);
    assert.strictEqual(b.seq, 3);
    assert.deepStrictEqual(b.at, { source: 1, saverMin: 2, saverClock: 3 }, 'turning only the clock off leaves source and delay at their old seq');
  } finally { t.close(); }
});

test('an inbox file from before per-field seqs counts every field at the file seq', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-svc-'));
  fs.writeFileSync(path.join(dir, 'phone-inbox.json'), JSON.stringify({ seq: 4, change: { source: 'nasa', place: 'Paris', lat: 48.85, lon: 2.35 } }));
  const t = await start({ dir, token: 'testtkn2' });
  try { assert.deepStrictEqual((await inbox(t)).at, { source: 4, place: 4 }); } finally { t.close(); }
});

test('bad per-field seqs in the inbox file are replaced by the file seq', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-svc-'));
  fs.writeFileSync(path.join(dir, 'phone-inbox.json'), JSON.stringify({ seq: 5, change: { source: 'nasa', saverMin: 2, saverClock: true }, at: { source: 'x', saverMin: 9, saverClock: 3, evil: 1 } }));
  const t = await start({ dir, token: 'testtkn2' });
  try { assert.deepStrictEqual((await inbox(t)).at, { source: 5, saverMin: 5, saverClock: 3 }); } finally { t.close(); }
});

// a request straight to the handler, for paths Node's own parser would turn away first
function direct(phone, url) {
  let status;
  const res = { writeHead(s) { status = s; return res; }, setHeader() {}, end() {} };
  phone.handlePhone({ method: 'GET', url, headers: {}, socket: { remoteAddress: '127.0.0.1' } }, res);
  return status;
}

test('a token with non-ASCII characters is 404, not a crash', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    for (const p of ['/\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9/', '/testtkn\u00e9/', '/\u{1F600}\u{1F600}\u{1F600}\u{1F600}/']) {
      assert.strictEqual(direct(t.phone, p), 404, JSON.stringify(p));
    }
    assert.strictEqual((await get(t.port, T + '/')).status, 200, 'the right token still works');
  } finally { t.close(); }
});

test('changes and deletes need a JSON body type, so another page cannot send them without asking first', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const id = (await upload(t, jpeg())).json.id;
    const plain = (p, o) => request(t.port, 'POST', T + p, JSON.stringify(o), { 'content-type': 'text/plain' });
    const form = (p, o) => request(t.port, 'POST', T + p, JSON.stringify(o), { 'content-type': 'application/x-www-form-urlencoded' });
    const none = (p, o) => request(t.port, 'POST', T + p, JSON.stringify(o), {});
    for (const send of [plain, form, none]) {
      assert.strictEqual((await send('/api/source', { source: 'bing' })).status, 415);
      assert.strictEqual((await send('/api/city', { name: 'Paris', lat: 48.85, lon: 2.35 })).status, 415);
      assert.strictEqual((await send('/api/screensaver', { saverMin: 2 })).status, 415);
      assert.strictEqual((await send('/api/photo/delete', { id })).status, 415);
    }
    assert.deepStrictEqual(await inbox(t), { seq: 0, change: {}, at: {} });
    assert.deepStrictEqual(files(t), [id + '.jpg']);
    const body = JSON.stringify({ source: 'bing' });
    const ok = await request(t.port, 'POST', T + '/api/source', body, { 'content-type': 'Application/JSON; charset=utf-8' });
    assert.strictEqual(ok.status, 200, 'JSON with a charset is fine');
  } finally { t.close(); }
});

test('the phone port answers no CORS preflight', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const r = await request(t.port, 'OPTIONS', T + '/api/source', undefined, { origin: 'http://example.test', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' });
    assert.strictEqual(r.status, 404);
    assert.strictEqual(r.headers['access-control-allow-origin'], undefined);
  } finally { t.close(); }
});

test('a refused upload never leaves a part file, even when refused before the file has opened', async () => {
  const t = await start({ token: 'testtkn2' });
  try {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(100)]);
    for (let i = 0; i < 60; i++) {
      assert.strictEqual((await upload(t, i % 2 ? png : Buffer.from([0xff, 0xd8]))).status, 400);
    }
    await wait(100);
    assert.deepStrictEqual(files(t), []);
    assert.strictEqual((await upload(t, jpeg())).status, 200, 'the slot is free again');
  } finally { t.close(); }
});
