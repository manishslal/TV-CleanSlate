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
