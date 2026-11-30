// The phone page's network side for the LG Home (TVC-14). Loaded by home-svc.js, which runs as root, so
// everything that faces the home network lives here, small and tested (webos/test/phone-svc.test.js).
//
// Phone port, 0.0.0.0:8791. Every path starts with the 8-letter token; anything else is a 404 with an
// empty body, and 20 wrong tokens a minute from one address shut that address out for 10 minutes.
//   GET  /<token>/                    the phone page
//
// Rules for this file: built-in modules only and nothing newer than home-svc.js uses (the TV's Node is
// old); nothing from a request ever reaches a command, require or a file path.
const http = require('http'), fs = require('fs'), crypto = require('crypto'), path = require('path');

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';   // Android's, so both Homes' addresses look alike
const TOKEN_RE = /^[abcdefghjkmnpqrstuvwxyz23456789]{8}$/;
const STRIKES = 20, STRIKE_WINDOW = 60000, BLOCK_FOR = 600000;

// 8 letters with no modulo bias: bytes of 248 and up (8 x 31) are thrown away
function makeToken() {
  let t = '';
  while (t.length < 8) {
    const b = crypto.randomBytes(16);
    for (let i = 0; i < b.length && t.length < 8; i++) if (b[i] < 248) t += ALPHABET[b[i] % 31];
  }
  return t;
}

// written whole or not at all: a power cut mid-write leaves the old file, never half a new one
function writeSecret(file, data) {
  const tmp = file + '.tmp-' + crypto.randomBytes(4).toString('hex');
  try {
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);   // the umask may have taken bits away, never added; be exact anyway
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (x) {}
    throw e;
  }
}

// a good token file is kept; a missing, empty or damaged one is replaced
function loadToken(file) {
  let t = '';
  try { t = fs.readFileSync(file, 'utf8'); } catch (e) {}
  if (TOKEN_RE.test(t)) {
    try { fs.chmodSync(file, 0o600); } catch (e) {}
    return t;
  }
  t = makeToken();
  writeSecret(file, t);
  return t;
}

// loopback and the home-network ranges only, in case the TV is ever reachable from outside the home
function isPrivate(a) {
  if (typeof a !== 'string') return false;
  a = a.toLowerCase();
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (v4) {
    const o = v4.slice(1).map(Number);
    if (o.some(n => n > 255)) return false;
    return o[0] === 127 || o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) ||
      (o[0] === 192 && o[1] === 168) || (o[0] === 169 && o[1] === 254);
  }
  if (a === '::1') return true;
  // fc00::/7 (unique local) and fe80::/10 (link local); the first group is written with all four digits
  return /^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a);
}

function sameToken(a, b) {
  if (typeof a !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function createPhone(opts) {
  const dir = opts.dir, pagePath = opts.pagePath;
  const now = opts.now || Date.now;
  const addressOf = opts.addressOf || (req => req.socket.remoteAddress);
  const token = loadToken(path.join(dir, 'phone-token'));
  const strikes = new Map();   // address -> { times: [ms], until: ms }

  function blocked(addr) {
    const s = strikes.get(addr);
    return !!s && now() < s.until;
  }
  function strike(addr) {
    const t = now();
    let s = strikes.get(addr);
    if (!s) {
      // a flood of addresses can't grow the table for ever: forget the ones with nothing current
      if (strikes.size > 1000) strikes.forEach((v, k) => { if (v.until <= t && !v.times.some(x => t - x < STRIKE_WINDOW)) strikes.delete(k); });
      s = { times: [], until: 0 };
      strikes.set(addr, s);
    }
    s.times = s.times.filter(x => t - x < STRIKE_WINDOW);
    s.times.push(t);
    if (s.times.length > STRIKES) { s.until = t + BLOCK_FOR; s.times = []; }
  }

  // nothing about why: no body, and the connection is closed so an unread upload isn't waited for
  function nothing(res) {
    res.writeHead(404, { 'content-length': 0, connection: 'close' });
    res.end();
  }

  function page(res) {
    fs.readFile(pagePath, (e, html) => {
      if (e) return nothing(res);
      // no-referrer: the address holds the token, and the page looks cities up on another site
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' });
      res.end(html);
    });
  }

  // rest is the path after the token, starting with '/'
  function route(req, res, rest) {
    if (req.method === 'GET' && rest === '/') return page(res);
    nothing(res);
  }

  function handlePhone(req, res) {
    const addr = addressOf(req);
    if (!isPrivate(addr) || blocked(addr)) return nothing(res);
    const u = String(req.url || ''), q = u.indexOf('?');
    const m = /^\/([^/]*)(\/.*)?$/.exec(q < 0 ? u : u.slice(0, q));
    if (!m || !sameToken(m[1], token)) { strike(addr); return nothing(res); }
    if (m[2] === undefined) {
      // the page uses relative addresses, which need the trailing slash
      res.writeHead(301, { location: '/' + token + '/', 'content-length': 0 });
      return res.end();
    }
    route(req, res, m[2]);
  }

  // the loopback routes the Home page uses; false when the path isn't one of them
  function handleLocal(req, res) {
    return false;
  }

  function listen(port) {
    const srv = http.createServer(handlePhone);
    srv.timeout = 120000;   // a phone that stops mid-upload doesn't hold the slot for ever
    srv.listen(port || 8791, '0.0.0.0');
    return srv;
  }

  return { token, handlePhone, handleLocal, listen };
}

module.exports = { createPhone, isPrivate };
