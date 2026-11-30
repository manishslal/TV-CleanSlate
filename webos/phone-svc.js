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
//   POST /<token>/api/photo           a JPEG as the whole body (the phone shrinks and converts it first)
//   POST /<token>/api/photo/delete    {"id"}
//   GET  /<token>/api/photo/<id>      a stored photo
//
// Loopback routes on 127.0.0.1:8766, answered through handleLocal, for the Home page only:
//   GET  /phone/info                  {"token", "port"}, so Home can draw the QR code
//   GET  /phone/inbox                 {"seq", "change", "at"}: the phone's changes, later ones over earlier ones,
//                                     and for each field ("place" covers lat and lon) the seq it last changed at,
//                                     so Home applies only what changed since it last looked
//   POST /phone/report                Home's current choices, shown on the phone
//   GET  /phone/photos                {"photos": [id, ...]}, newest first, for the My Photos source
//   GET  /phone/photo/<id>            a stored photo
//
// Photos are <id>.jpg in phone-photos/, with ids the helper makes (16 hex). A request's id is only ever
// looked up in that list, never joined into a path. Caps: 8 MB a photo, 50 photos, 300 MB, 1 GB left free.
//
// The phone's POST routes take only an application/json (or image/jpeg) body, so a page in another origin, such as
// one open in the TV's own browser, can't send them without a CORS preflight, which this port never answers.
//
// The Home page owns its settings (localStorage); this only relays. A change goes into the inbox, Home
// polls it, applies it as if made with the remote and reports back.
//
// Rules for this file: built-in modules only and nothing newer than home-svc.js uses (the TV's Node is
// old); nothing from a request ever reaches a command, require or a file path.
const http = require('http'), fs = require('fs'), crypto = require('crypto'), path = require('path'), cp = require('child_process');

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';   // Android's, so both Homes' addresses look alike
const TOKEN_RE = /^[abcdefghjkmnpqrstuvwxyz23456789]{8}$/;
const STRIKES = 20, STRIKE_WINDOW = 60000, BLOCK_FOR = 600000;
const SOURCES = ['aerial', 'bing', 'nasa', 'wiki', 'earth', 'mix', 'plexv', 'plexp', 'phone'];
const SAVER_MINS = [0, 2, 5, 10, 20];
const MAX_JSON = 4096, HOME_OPEN = 15000, PORT = 8791;
const LIMITS = { count: 50, bytes: 314572800 };
const MAX_UPLOAD = 8388608, MIN_FREE = 1073741824;
const ID_RE = /^[0-9a-f]{16}$/, PHOTO_RE = /^([0-9a-f]{16})\.jpg$/, PART_RE = /^\.part-/;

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

// Available bytes from `df -k <dir>`. Busybox moves a long device name onto a line of its own, so the
// columns are counted from the end: ... Available Use% Mounted-on.
function parseDf(out) {
  const lines = String(out || '').trim().split('\n');
  if (lines.length < 2) return NaN;
  const f = lines[lines.length - 1].trim().split(/\s+/);
  const kb = f.length >= 4 ? f[f.length - 3] : '';
  return /^\d+$/.test(kb) ? parseInt(kb, 10) * 1024 : NaN;
}
// the folder is the helper's own constant; nothing from a request is in this command
function dfFree(dir, cb) {
  cp.execFile('df', ['-k', dir], { timeout: 5000 }, (e, out) => {
    const n = parseDf(out);
    cb(e || isNaN(n) ? (e || new Error('df')) : null, n);
  });
}

// a damaged or missing file is an empty inbox; only fields that pass today's checks are kept
// the inbox's per-field names: the city's place, lat and lon change together, as "place"
const FIELDS = { source: 'source', place: 'place', lat: 'place', lon: 'place', saverMin: 'saverMin', saverClock: 'saverClock' };

// for each field in a clean change, the seq it last changed at: from the file when it is a whole number from 1 to seq,
// else seq itself (a file written before per-field seqs, or a damaged one), so Home applies it at most once more
function cleanAt(change, at, seq) {
  const out = {};
  Object.keys(change).forEach(k => {
    const f = FIELDS[k], v = at && typeof at === 'object' && own(at, f) ? at[f] : undefined;
    out[f] = typeof v === 'number' && v >= 1 && v <= seq && Math.floor(v) === v ? v : seq;
  });
  return out;
}

function loadInbox(file) {
  let o = null;
  try { o = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {}
  const ok = o && typeof o === 'object' && typeof o.seq === 'number' && o.seq >= 0 && Math.floor(o.seq) === o.seq &&
    o.change && typeof o.change === 'object' && !Array.isArray(o.change);
  if (!ok) return { seq: 0, change: {}, at: {} };
  const change = cleanChange(o.change);
  return { seq: o.seq, change, at: cleanAt(change, o.at, o.seq) };
}

// compared as bytes: a path with characters outside ASCII has more bytes than letters, and must not throw
function sameToken(a, b) {
  if (typeof a !== 'string') return false;
  const x = Buffer.from(a, 'utf8'), y = Buffer.from(b, 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const isJson = req => String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() === 'application/json';

function createPhone(opts) {
  const dir = opts.dir, pagePath = opts.pagePath;
  const now = opts.now || Date.now;
  const addressOf = opts.addressOf || (req => req.socket.remoteAddress);
  const freeBytes = opts.freeBytes || dfFree;
  const token = loadToken(path.join(dir, 'phone-token'));
  const strikes = new Map();   // address -> { times: [ms], until: ms }
  const inboxFile = path.join(dir, 'phone-inbox.json');
  let inbox = loadInbox(inboxFile);
  let report = null;
  const photoDir = path.join(dir, 'phone-photos');
  let busy = false;   // one upload written at a time

  // the folder is root's alone; parts left by a power cut mid-upload are thrown away
  try { fs.mkdirSync(photoDir, 0o700); } catch (e) {}
  try { fs.chmodSync(photoDir, 0o700); } catch (e) {}
  try { fs.readdirSync(photoDir).forEach(f => { if (PART_RE.test(f)) try { fs.unlinkSync(path.join(photoDir, f)); } catch (e) {} }); } catch (e) {}

  // the stored photos, newest first: [{ id, bytes, file }]
  function photos() {
    let names = [];
    try { names = fs.readdirSync(photoDir); } catch (e) {}
    const list = [];
    names.forEach(n => {
      const m = PHOTO_RE.exec(n);
      if (!m) return;
      try { const st = fs.statSync(path.join(photoDir, n)); if (st.isFile()) list.push({ id: m[1], bytes: st.size, at: st.mtime.getTime() }); } catch (e) {}
    });
    list.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
    return list;
  }
  // the stored photo with this id, or null; the id only ever selects from the list
  function findPhoto(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return null;
    const hit = photos().filter(p => p.id === id)[0];
    return hit ? path.join(photoDir, hit.id + '.jpg') : null;
  }

  function addChange(change) {
    const seq = inbox.seq + 1, at = Object.assign({}, inbox.at);
    Object.keys(change).forEach(k => { at[FIELDS[k]] = seq; });
    inbox = { seq, change: Object.assign({}, inbox.change, change), at };
    try { writeSecret(inboxFile, JSON.stringify(inbox)); } catch (e) {}   // kept in memory either way
  }

  function state() {
    return {
      report,
      pending: inbox.seq > (report ? report.seq : 0),
      homeOpen: !!report && now() - report.at <= HOME_OPEN,
      photos: photos().map(p => ({ id: p.id, bytes: p.bytes })),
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

  // a body that a page in another origin could send without asking first; the phone page always sends JSON
  function notJson(req, res) {
    res.writeHead(415, { 'content-type': 'application/json', connection: 'close' });
    res.end(JSON.stringify({ error: 'send application/json' }), () => req.destroy());
  }

  // a POST route: read the body, check it, put the clean change in the inbox, answer with the state
  function change(req, res, pick, error) {
    if (!isJson(req)) return notJson(req, res);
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

  function servePhoto(res, file, headers) {
    fs.readFile(file, (e, jpg) => {
      if (e) return nothing(res);
      res.writeHead(200, Object.assign({ 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' }, headers));
      res.end(jpg);
    });
  }

  function deletePhoto(req, res) {
    if (!isJson(req)) return notJson(req, res);
    readJson(req, res, MAX_JSON, b => {
      const file = findPhoto(b.id);
      if (!file) return json(res, 404, { error: 'unknown photo' });
      fs.unlink(file, () => json(res, 200, state()));
    });
  }

  // A JPEG as the whole body, streamed to a part file and renamed only when complete and checked.
  function upload(req, res) {
    let settled = false;
    const answer = (code, o) => {
      if (settled) return;
      settled = true;
      res.writeHead(code, { 'content-type': 'application/json', connection: code === 200 ? 'keep-alive' : 'close' });
      res.end(JSON.stringify(o), () => { if (code !== 200) req.destroy(); });
    };
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (type !== 'image/jpeg') return answer(400, { error: 'not a jpeg' });
    const len = req.headers['content-length'] === undefined ? -1 : parseInt(req.headers['content-length'], 10);
    if (len > MAX_UPLOAD) return answer(413, { error: 'too big' });
    if (busy) return answer(409, { error: 'busy' });
    busy = true;
    const list = photos(), used = list.reduce((n, p) => n + p.bytes, 0);
    const incoming = len >= 0 ? len : MAX_UPLOAD;   // without a length, assume the most it may be
    const refuse = reason => { busy = false; answer(507, { error: 'full', reason }); };
    if (list.length + 1 > LIMITS.count) return refuse('count');
    if (used + incoming > LIMITS.bytes) return refuse('bytes');
    freeBytes(photoDir, (e, free) => {
      if (e || !(free - incoming >= MIN_FREE)) return refuse('disk');
      if (req.destroyed) { busy = false; settled = true; return; }   // the phone gave up while df ran
      write();
    });

    function write() {
      const id = crypto.randomBytes(8).toString('hex');
      const part = path.join(photoDir, '.part-' + id), final = path.join(photoDir, id + '.jpg');
      const out = fs.createWriteStream(part, { flags: 'wx', mode: 0o600 });
      let size = 0, head = Buffer.alloc(0), finished = false, closed = false;
      out.on('close', () => { closed = true; });
      // anything short of a whole, checked photo: no file left, slot free. The file is removed only once the stream
      // has closed, since a stream stopped before its file opened still creates the file afterwards.
      const stop = (code, o) => {
        if (finished) return;
        finished = true;
        const remove = () => fs.unlink(part, () => { busy = false; if (code) answer(code, o); else settled = true; });
        if (closed) return remove();
        out.once('close', remove);
        out.destroy();
      };
      out.on('error', () => stop(500, { error: 'write failed' }));
      req.on('aborted', () => stop());
      req.on('error', () => stop());
      res.on('close', () => { if (!settled) stop(); });
      req.on('data', d => {
        if (finished) return;
        size += d.length;
        if (size > MAX_UPLOAD) return stop(413, { error: 'too big' });
        if (head.length < 3) {
          head = Buffer.concat([head, d.slice(0, 3 - head.length)]);
          if (head.length === 3 && !(head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)) return stop(400, { error: 'not a jpeg' });
        }
        out.write(d);
      });
      req.on('end', () => {
        if (finished) return;
        if (head.length < 3) return stop(400, { error: 'not a jpeg' });
        out.end(() => {
          if (finished) return;
          fs.rename(part, final, e => {
            if (e) return stop(500, { error: 'write failed' });
            finished = true;
            try { fs.chmodSync(final, 0o600); } catch (x) {}
            busy = false;
            answer(200, { saved: true, id });
          });
        });
      });
    }
  }

  // rest is the path after the token, starting with '/'
  function route(req, res, rest) {
    const get = req.method === 'GET', post = req.method === 'POST';
    if (get && rest === '/') return page(res);
    if (post && rest === '/api/photo') return upload(req, res);
    if (post && rest === '/api/photo/delete') return deletePhoto(req, res);
    const pm = get && /^\/api\/photo\/([^/]*)$/.exec(rest);
    if (pm) { const file = findPhoto(pm[1]); return file ? servePhoto(res, file) : nothing(res); }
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
    if (req.method === 'GET' && p === '/phone/photos') { send(200, { photos: photos().map(x => x.id) }); return true; }
    const pm = req.method === 'GET' && /^\/phone\/photo\/([^/]*)$/.exec(p);
    if (pm) {
      const file = findPhoto(pm[1]);
      if (file) servePhoto(res, file, { 'access-control-allow-origin': '*' });
      else { res.writeHead(404, { 'access-control-allow-origin': '*' }); res.end(); }
      return true;
    }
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

module.exports = { createPhone, isPrivate, parseDf };
