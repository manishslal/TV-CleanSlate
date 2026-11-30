// The phone page's network side for the LG Home (TVC-14). Loaded by home-svc.js, which runs as root, so
// everything that faces the home network lives here, small and tested (webos/test/phone-svc.test.js).
//
// Phone port, 0.0.0.0:8791. Every path starts with the 8-letter token; anything else is a 404 with an
// empty body, and 20 wrong tokens a minute from one address shut that address out for 10 minutes.
//   GET  /<token>/                    the phone page
//   GET  /<token>/api/state           what the TV shows now, and whether the last change has reached it
//   POST /<token>/api/source          {"source": id}
//   POST /<token>/api/city            {"name", "lat", "lon"} (the phone looks the city up itself)
//   POST /<token>/api/screensaver     {"saverMin": 0|2|5|10|20, "saverClock": bool}, either or both
//
// Loopback routes on 127.0.0.1:8766, answered through handleLocal, for the Home page only:
//   GET  /phone/info                  {"token", "port"}, so Home can draw the QR code
//   GET  /phone/inbox                 {"seq", "change"}: the phone's changes, later ones over earlier ones
//   POST /phone/report                Home's current choices, shown on the phone
//
// The Home page owns its settings (localStorage); this only relays. A change goes into the inbox, Home
// polls it, applies it as if made with the remote and reports back.
//
// Rules for this file: built-in modules only and nothing newer than home-svc.js uses (the TV's Node is
// old); nothing from a request ever reaches a command, require or a file path.
const http = require('http'), fs = require('fs'), crypto = require('crypto'), path = require('path');

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';   // Android's, so both Homes' addresses look alike
const TOKEN_RE = /^[abcdefghjkmnpqrstuvwxyz23456789]{8}$/;
const STRIKES = 20, STRIKE_WINDOW = 60000, BLOCK_FOR = 600000;
const SOURCES = ['aerial', 'bing', 'nasa', 'wiki', 'earth', 'mix', 'plexv', 'plexp', 'phone'];
const SAVER_MINS = [0, 2, 5, 10, 20];
const MAX_JSON = 4096, HOME_OPEN = 15000, PORT = 8791;
const LIMITS = { count: 50, bytes: 314572800 };

// Each check takes a value from a request and returns it clean, or undefined when it is no good.
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const okSource = v => (typeof v === 'string' && SOURCES.indexOf(v) >= 0 ? v : undefined);
const okMin = v => (typeof v === 'number' && SAVER_MINS.indexOf(v) >= 0 ? v : undefined);
const okClock = v => (typeof v === 'boolean' ? v : undefined);
const okCoord = (v, max) => (typeof v === 'number' && isFinite(v) && v >= -max && v <= max ? v : undefined);
function okPlace(v) {
  if (typeof v !== 'string') return undefined;
  v = v.trim();
  return v.length >= 1 && v.length <= 60 ? v : undefined;
}
// the fields of an inbox change that pass their checks; used for requests and for the file on start-up
function cleanChange(c) {
  const out = {};
  if (!c || typeof c !== 'object' || Array.isArray(c)) return out;
  if (okSource(c.source) !== undefined) out.source = c.source;
  if (okPlace(c.place) !== undefined && okCoord(c.lat, 90) !== undefined && okCoord(c.lon, 180) !== undefined) {
    out.place = okPlace(c.place); out.lat = c.lat; out.lon = c.lon;
  }
  if (okMin(c.saverMin) !== undefined) out.saverMin = c.saverMin;
  if (okClock(c.saverClock) !== undefined) out.saverClock = c.saverClock;
  return out;
}

// a body of at most `max` bytes, parsed as a JSON object; answers 413 or 400 itself
function readJson(req, res, max, cb) {
  const fail = (code, o) => {
    res.writeHead(code, { 'content-type': 'application/json', connection: 'close' });
    res.end(JSON.stringify(o), () => req.destroy());
  };
  if (parseInt(req.headers['content-length'], 10) > max) return fail(413, { error: 'too big' });
  const chunks = [];
  let size = 0, over = false;
  req.on('data', d => {
    if (over) return;
    size += d.length;
    if (size > max) { over = true; return fail(413, { error: 'too big' }); }
    chunks.push(d);
  });
  req.on('end', () => {
    if (over) return;
    let o;
    try { o = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) {}
    if (!o || typeof o !== 'object' || Array.isArray(o)) return fail(400, { error: 'bad json' });
    cb(o);
  });
}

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

// a damaged or missing file is an empty inbox; only fields that pass today's checks are kept
function loadInbox(file) {
  let o = null;
  try { o = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {}
  const ok = o && typeof o === 'object' && typeof o.seq === 'number' && o.seq >= 0 && Math.floor(o.seq) === o.seq &&
    o.change && typeof o.change === 'object' && !Array.isArray(o.change);
  return ok ? { seq: o.seq, change: cleanChange(o.change) } : { seq: 0, change: {} };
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
  const inboxFile = path.join(dir, 'phone-inbox.json');
  let inbox = loadInbox(inboxFile);
  let report = null;

  function addChange(change) {
    inbox = { seq: inbox.seq + 1, change: Object.assign({}, inbox.change, change) };
    try { writeSecret(inboxFile, JSON.stringify(inbox)); } catch (e) {}   // kept in memory either way
  }

  function state() {
    return {
      report,
      pending: inbox.seq > (report ? report.seq : 0),
      homeOpen: !!report && now() - report.at <= HOME_OPEN,
      photos: [],
      limits: LIMITS
    };
  }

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

  function json(res, code, o) {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(JSON.stringify(o));
  }

  // a POST route: read the body, check it, put the clean change in the inbox, answer with the state
  function change(req, res, pick, error) {
    readJson(req, res, MAX_JSON, body => {
      const c = pick(body);
      if (!c) return json(res, 400, { error });
      addChange(c);
      json(res, 200, state());
    });
  }
  const pickSource = b => (okSource(b.source) !== undefined ? { source: b.source } : null);
  function pickCity(b) {
    const place = okPlace(b.name), lat = okCoord(b.lat, 90), lon = okCoord(b.lon, 180);
    return place !== undefined && lat !== undefined && lon !== undefined ? { place, lat, lon } : null;
  }
  function pickSaver(b) {
    const hasMin = own(b, 'saverMin'), hasClock = own(b, 'saverClock');
    if (!hasMin && !hasClock) return null;
    if ((hasMin && okMin(b.saverMin) === undefined) || (hasClock && okClock(b.saverClock) === undefined)) return null;
    const c = {};
    if (hasMin) c.saverMin = b.saverMin;
    if (hasClock) c.saverClock = b.saverClock;
    return c;
  }

  // rest is the path after the token, starting with '/'
  function route(req, res, rest) {
    const get = req.method === 'GET', post = req.method === 'POST';
    if (get && rest === '/') return page(res);
    if (get && rest === '/api/state') return json(res, 200, state());
    if (post && rest === '/api/source') return change(req, res, pickSource, 'unknown source');
    if (post && rest === '/api/city') return change(req, res, pickCity, 'bad city');
    if (post && rest === '/api/screensaver') return change(req, res, pickSaver, 'bad screensaver');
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
    const u = String(req.url || ''), q = u.indexOf('?'), p = q < 0 ? u : u.slice(0, q);
    const send = (code, o) => {
      res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
      res.end(JSON.stringify(o));
    };
    if (req.method === 'GET' && p === '/phone/info') { send(200, { token, port: PORT }); return true; }
    if (req.method === 'GET' && p === '/phone/inbox') { send(200, inbox); return true; }
    if (req.method === 'POST' && p === '/phone/report') {
      // Home posts text/plain so the browser sends it without asking first (the helper has no OPTIONS)
      readJson(req, res, MAX_JSON, b => {
        const seq = typeof b.seq === 'number' && b.seq >= 0 && Math.floor(b.seq) === b.seq ? b.seq : 0;
        report = {
          source: okSource(b.source) === undefined ? null : b.source,
          place: typeof b.place === 'string' ? b.place.slice(0, 60) : '',
          saverMin: typeof b.saverMin === 'number' && b.saverMin >= 0 ? b.saverMin : null,
          saverClock: typeof b.saverClock === 'boolean' ? b.saverClock : null,
          seq,
          at: now()
        };
        send(200, { returnValue: true });
      });
      return true;
    }
    return false;
  }

  function listen(port) {
    const srv = http.createServer(handlePhone);
    srv.timeout = 120000;   // a phone that stops mid-upload doesn't hold the slot for ever
    srv.listen(port || PORT, '0.0.0.0');
    return srv;
  }

  return { token, handlePhone, handleLocal, listen };
}

module.exports = { createPhone, isPrivate };
