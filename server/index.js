// HTTP server: JSON API + static site. One process, no framework.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize, sep } from 'node:path';
import { config, ROOT, RPCS } from './config.js';
import { getDb, big } from './lib/db.js';
import { BusyError } from './lib/gecko.js';
import { startWatch, feed, shareInfo, since, pullers, watchList, lookup, alertsFor, state as watchState } from './lib/watch.js';
import { hello, work, report, link, me, leaderboard, rpcMap, networkStats, serverRpcSample } from './lib/nodes.js';
import { blockNumber } from './lib/rpc.js';
import { pushKey, subscribe, unsubscribe, takePending } from './lib/push.js';

const WEB = join(ROOT, 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json', '.jpg': 'image/jpeg', '.xml': 'application/xml; charset=utf-8' };
const SUBST = new Set(['.html', '.txt', '.xml', '.webmanifest']);
const siteUrl = () => String(config.siteUrl || '').replace(/\/+$/, '');
// the brand name lives only in .env (BRAND_NAME) until the final name is picked
const fill = (t) => t.split('%SITE_URL%').join(siteUrl()).split('%BRAND%').join(config.brand).split('%BRAND_LC%').join(config.brand.toLowerCase()).split('%BRAND_UC%').join(config.brand.toUpperCase());

// per-network token bucket
const buckets = new Map();
// IPv6 is grouped by /48: one host often holds a whole /56 or /48, so /64 would hand it thousands of 'networks'
export const bucketKey = (ip) => { const v = String(ip).replace(/^::ffff:/, ''); if (!v.includes(':')) return v; const full = v.includes('::') ? (() => { const [a, b] = v.split('::'); const A = a ? a.split(':') : [], B = b ? b.split(':') : []; return [...A, ...Array(8 - A.length - B.length).fill('0'), ...B]; })() : v.split(':'); return full.slice(0, 3).map((x) => x.toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/48'; };
// once published, pin the extension id (EXT_ID in .env); until then any extension origin may post signed node calls
const EXT_RE = process.env.EXT_ID ? new RegExp('^chrome-extension://' + process.env.EXT_ID + '$') : /^chrome-extension:\/\/[a-p]{32}$/;
let statusCache = new Map();
const extendUse = new Map(); // ipk -> { hour, n }
function extendBudget(ipk) {
  const hour = Math.floor(Date.now() / 3_600_000);
  const u = extendUse.get(ipk);
  if (!u || u.hour !== hour) { if (extendUse.size > 20_000) extendUse.clear(); extendUse.set(ipk, { hour, n: 1 }); return true; }
  return ++u.n <= 90; // a watchlist polled every 30-60 s from one or two places fits easily
}
function allow(ipk, cost = 1, cap = 40, refill = 1) {
  const now = Date.now();
  const b = buckets.get(ipk) ?? { t: cap, at: now };
  b.t = Math.min(cap, b.t + ((now - b.at) / 1000) * refill);
  b.at = now;
  if (b.t < cost) { buckets.set(ipk, b); return false; }
  b.t -= cost; buckets.set(ipk, b); return true;
}
setInterval(() => { const cut = Date.now() - 600_000; for (const [k, v] of buckets) if (v.at < cut) buckets.delete(k); }, 300_000).unref();

const rpcOrigins = RPCS.map((r) => new URL(r.url).origin).join(' ');
const SEC = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY', 'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': `default-src 'self'; img-src 'self' data: https:; style-src 'self'; script-src 'self'; worker-src 'self'; connect-src 'self' ${rpcOrigins}; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
};
const send = (res, status, body, headers = {}) => { res.writeHead(status, { ...SEC, ...headers }); res.end(body); };
const json = (res, status, obj, maxAge = 0, extra = {}) =>
  send(res, status, JSON.stringify(obj, big), { 'content-type': 'application/json; charset=utf-8', 'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store', ...extra });
const OPEN = { 'access-control-allow-origin': '*' }; // open data: anyone may read it

let health = null;
// short in-memory cache for public reads that every visitor triggers
const memoMap = new Map();
function memo(k, ms, fn) {
  const hit = memoMap.get(k);
  if (hit && hit.exp > Date.now()) return hit.v;
  if (memoMap.size > 500) memoMap.clear();
  const v = fn(); memoMap.set(k, { v, exp: Date.now() + ms }); return v;
}
const inflight = new Map();
const once = (key, fn) => { if (!inflight.has(key)) inflight.set(key, fn().finally(() => inflight.delete(key))); return inflight.get(key); };
let lookups = 0;

function clientKey(req) {
  const peer = req.socket.remoteAddress;
  const fromProxy = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  return bucketKey((config.trustProxy && fromProxy && req.headers['x-real-ip']) || peer);
}
async function api(req, res, url) {
  const ipk = clientKey(req);
  const p = url.pathname;

  if (req.method === 'POST') {
    // other websites may not post here; the browser extension may (its node signs every report itself)
    const fromExt = EXT_RE.test(req.headers.origin || '') && p.startsWith('/api/node/');
    if (req.headers['sec-fetch-site'] === 'cross-site' && !fromExt) return json(res, 403, { error: 'Cross-site requests are not allowed.' });
    if (!/^application\/json/i.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'Send JSON.' });
    if (!allow(ipk, 1)) return json(res, 429, { error: 'Slow down a little.' }, 0, { 'retry-after': '10' });
    let body;
    try { body = await readJson(req, 16_384); } catch (e) { return json(res, e.status || 400, { error: e.message || 'Bad JSON.' }); }
    const own = req.headers['sec-fetch-site'] === 'same-origin';
    const out = p === '/api/node/hello' ? hello(body, ipk, fromExt) : p === '/api/node/report' ? report(body, ipk) : p === '/api/node/link' ? await link(body)
      : p === '/api/push/subscribe' && own ? (allow(ipk, 3) ? await subscribe(body, ipk) : { status: 429, body: { error: 'Slow down a little.' } })
      : p === '/api/push/unsubscribe' && own ? unsubscribe(body)
      : { status: 404, body: { error: 'Not found' } };
    return json(res, out.status, out.body);
  }

  if (p === '/api/health') {
    if (!health || health.at < Date.now() - 5000) health = { at: Date.now(), block: await blockNumber().catch(() => null) };
    return json(res, 200, { ok: true, block: health.block, watch: { lastPull: watchState.lastPull, sweeps: watchState.sweeps, upstream: watchState.lastError ? 'error' : 'ok' } });
  }
  if (!allow(ipk, 0.5)) return json(res, 429, { error: 'Slow down a little.' }, 0, { 'retry-after': '5' });
  if (p === '/api/config') return json(res, 200, { brand: config.brand, siteUrl: siteUrl(), explorer: config.explorer, chainId: 4663, rpcs: RPCS, pushKey: pushKey() }, 300);
  if (p === '/api/push/pending') return json(res, 200, takePending(url.searchParams.get('id')));
  if (p === '/api/since') { const t = Math.floor((Number(url.searchParams.get('ts')) || 0) / 600_000) * 600_000; return json(res, 200, memo('since:' + t, 60_000, () => since(t)), 60, OPEN); }
  if (p === '/api/stats') return json(res, 200, networkStats(), 10, OPEN);
  if (p === '/api/feed') { const f = ['live', 'big'].includes(url.searchParams.get('f')) ? url.searchParams.get('f') : 'all'; return json(res, 200, memo('feed:' + f, 10_000, () => ({ events: feed(60, f), pullers: pullers(8) })), 10, OPEN); }
  if (p === '/api/watch') return json(res, 200, { pools: watchList(80) }, 10, OPEN);
  if (p === '/api/status') {
    // snap to a fixed set so the cache holds at most 5 entries
    const want = Number(url.searchParams.get('hours')) || 24;
    const hours = [1, 6, 24, 72, 168].find((h) => want <= h) ?? 168;
    const c = statusCache.get(hours);
    if (!c || c.at < Date.now() - 30_000) statusCache.set(hours, { at: Date.now(), body: rpcMap(hours) });
    return json(res, 200, statusCache.get(hours).body, 30, OPEN);
  }
  if (p === '/api/alerts') {
    const keys = (url.searchParams.get('pools') || '').split(',').filter(Boolean);
    // only our own pages and extension may keep a pool on watch a bit longer; everyone else just reads
    // headers only say who CLAIMS to call; a per-network budget keeps a script from holding many pools on watch
    const own = (req.headers['sec-fetch-site'] === 'same-origin' || EXT_RE.test(req.headers.origin || '')) && extendBudget(ipk);
    return json(res, 200, alertsFor(keys, url.searchParams.get('since'), own), 0, OPEN);
  }
  if (p === '/api/leaderboard') return json(res, 200, { rows: leaderboard(50) }, 30, OPEN);
  const id = url.searchParams.get('id') || '';
  if (p === '/api/node/work') { const o = work(id, ipk); return json(res, o.status, o.body); }
  if (p === '/api/node/me') { const o = me(id); return json(res, o.status, o.body); }
  if (p === '/api/pool') {
    if (req.headers['sec-fetch-site'] === 'cross-site' && !EXT_RE.test(req.headers.origin || '')) return json(res, 403, { error: 'Cross-site requests are not allowed.' });
    const q = (url.searchParams.get('q') || '').trim().toLowerCase();
    if (!/^0x[0-9a-f]{40}([0-9a-f]{24})?$/.test(q)) return json(res, 400, { error: 'Paste a token address, pool address (42 chars) or a v4 pool id (66 chars).' });
    if (!allow(ipk, 4)) return json(res, 429, { error: 'Slow down a little — try again in a few seconds.' }, 0, { 'retry-after': '5' });
    if (!inflight.has(q) && lookups >= 4) return json(res, 503, { error: 'Busy checking other pools. Try again in a few seconds.' }, 0, { 'retry-after': '5' });
    const out = await once(q, async () => { lookups++; try { return await lookup(q); } finally { lookups--; } });
    return json(res, out.error ? 404 : 200, out);
  }
  return json(res, 404, { error: 'Not found' });
}

const attr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const SHARE_RE = /^\/t\/(0x[0-9a-fA-F]{40}(?:[0-9a-fA-F]{24})?)\/?$/;
// /t/<token or pool>: the same page, opened on that check, with a link preview that says what we know
let indexTpl = null; // index.html is read once; it only changes on deploy, which restarts the process
async function sharePage(req, res, q) {
  q = q.toLowerCase();
  if (!allow(clientKey(req), 0.5)) return send(res, 429, 'Slow down a little.', { 'retry-after': '5' });
  const info = shareInfo(q);
  const shortQ = q.slice(0, 6) + '…' + q.slice(-4);
  const pctTxt = (x) => Math.round(Math.min(1, Number(x) || 0) * 100) + '%';
  let title, desc;
  if (info?.event) {
    const what = info.event.type === 'lp_pulled' ? `LP pulled ${pctTxt(info.event.pct)}` : `Drained ${pctTxt(info.event.pct)}`;
    title = `${info.name || shortQ}: ${what}`;
    desc = `${what} on Robinhood Chain${info.event.actor ? ', by ' + info.event.actor.slice(0, 6) + '…' + info.event.actor.slice(-4) : ''}. See the transaction and the full liquidity history on ${config.brand}.`;
  } else if (info) {
    // no recorded pull is not proof of safety (old pools are only replayed on demand), so the preview stays neutral
    title = `${info.name || shortQ}: check its liquidity history`;
    desc = `How much liquidity this Robinhood Chain pool got, how much was pulled, and by whom. Read live from the chain on ${config.brand}.`;
  } else {
    title = `Check ${shortQ} before you buy`;
    desc = `Liquidity history for this Robinhood Chain token: how much was added, how much was pulled, and by whom. Free, no signup.`;
  }
  const full = `${title} · ${config.brand}`;
  const url = `${siteUrl()}/t/${q}`;
  if (!indexTpl) indexTpl = fill((await readFile(join(WEB, 'index.html'))).toString('utf8'));
  let html = indexTpl;
  // replacement functions, never strings: a pool name with '$&' must stay literal text
  const set = (re, v) => { html = html.replace(re, (m, a) => a + attr(v) + '"'); };
  html = html.replace(/<title>[^<]*<\/title>/, () => `<title>${attr(full)}</title>`);
  set(/(<meta property="og:title" content=")[^"]*"/, full);
  set(/(<meta name="twitter:title" content=")[^"]*"/, full);
  set(/(<meta property="og:description" content=")[^"]*"/, desc);
  set(/(<meta name="twitter:description" content=")[^"]*"/, desc);
  set(/(<meta property="og:url" content=")[^"]*"/, url);
  set(/(<link rel="canonical" href=")[^"]*"/, url);
  set(/(<meta name="description" content=")[^"]*"/, desc);
  send(res, 200, html, { 'content-type': TYPES['.html'], 'cache-control': 'no-cache' });
}

async function staticFile(req, res, url) {
  const share = SHARE_RE.exec(url.pathname);
  if (share) return sharePage(req, res, share[1]);
  // nodes run the exact probe code the server runs
  if (url.pathname === '/js/probe.js') return send(res, 200, await readFile(join(ROOT, 'server/lib/probe.js')), { 'content-type': TYPES['.js'], 'cache-control': 'public, max-age=300' });
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { return send(res, 400, 'Bad request'); }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = normalize(join(WEB, rel));
  if (file !== WEB && !file.startsWith(WEB + sep)) return send(res, 403, 'Forbidden');
  let f = file;
  let s = await stat(f).catch(() => null);
  if (!s && !extname(f)) { f += '.html'; s = await stat(f).catch(() => null); }
  if (!s || !s.isFile()) {
    const nf = await readFile(join(WEB, '404.html')).catch(() => 'Not found');
    return send(res, 404, fill(nf.toString()), { 'content-type': TYPES['.html'] });
  }
  const ext = extname(f);
  let body = await readFile(f);
  if (SUBST.has(ext)) body = fill(body.toString('utf8'));
  send(res, 200, body, { 'content-type': TYPES[ext] || 'application/octet-stream',
    'cache-control': ext === '.html' || rel === '/sw.js' ? 'no-cache' : url.searchParams.has('v') || ext === '.woff2' ? 'public, max-age=31536000, immutable' : 'public, max-age=300' });
}

export function createApp() {
  return createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url, 'http://local'); } catch { return send(res, 400, 'Bad request'); }
    try {
      const isApi = url.pathname.startsWith('/api/');
      if (req.method === 'POST' && !isApi) return send(res, 405, 'Method not allowed');
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') return send(res, 405, 'Method not allowed');
      if (isApi) return await api(req, res, url);
      return await staticFile(req, res, url);
    } catch (e) {
      if (e instanceof BusyError) { if (!res.headersSent) json(res, 503, { error: 'Busy right now. Try again in a few seconds.' }, 0, { 'retry-after': '5' }); return; }
      console.error(new Date().toISOString(), url.pathname, e?.message);
      if (!res.headersSent) json(res, 502, { error: 'Upstream data source failed. Try again shortly.' });
    }
  });
}

process.on('unhandledRejection', (e) => console.error(new Date().toISOString(), 'unhandled', e?.message || e));

function readJson(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = []; let over = false;
    req.on('data', (c) => { if (over) return; size += c.length; if (size > max) { over = true; reject(Object.assign(new Error('Request too large.'), { status: 413 })); } else chunks.push(c); });
    req.on('end', () => { if (over) return; try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(); resolve(v); } catch { reject(Object.assign(new Error('Bad JSON.'), { status: 400 })); } });
    req.on('error', reject);
  });
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('server/index.js')) {
  getDb();
  createApp().listen(config.port, config.host, () => {
    console.log(`ready on http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
    if (process.env.WATCH !== 'off') {
      startWatch();
      const s = () => serverRpcSample().catch(() => {});
      s(); setInterval(s, 60_000).unref();
    }
  });
}
