// Web Push for watchlists: alerts reach a browser even when no Lookstar tab is open.
// Pushes carry no payload; the service worker fetches what happened from /api/push/pending.
import { createPrivateKey, generateKeyPairSync, sign, createHash } from 'node:crypto';
import { getDb } from './db.js';
import { config } from '../config.js';
import { isAddr, isPoolId } from './probe.js';

// only real browser push services: a subscription endpoint must never point the server at anything else
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/, /^web\.push\.apple\.com$/];
const MAX_SUBS = 20_000;
const PER_NETWORK = 8; // one home or office needs a few browsers, not hundreds
const STALE = 30 * 86_400_000; // a browser that never comes back stops counting after 30 days
const FOREVER = 32_503_680_000_000; // year 3000: the VAPID key must outlive the kv cleanup

let keys = null;
function init() {
  if (keys) return keys;
  const d = getDb();
  d.exec(`CREATE TABLE IF NOT EXISTS push_subs (id TEXT PRIMARY KEY, endpoint TEXT UNIQUE NOT NULL, pools TEXT NOT NULL,
    created INTEGER NOT NULL, seen INTEGER NOT NULL, pending TEXT NOT NULL DEFAULT '[]', fails INTEGER NOT NULL DEFAULT 0)`);
  if (!d.prepare('PRAGMA table_info(push_subs)').all().some((c) => c.name === 'ipk')) d.exec("ALTER TABLE push_subs ADD COLUMN ipk TEXT NOT NULL DEFAULT ''");
  d.exec('CREATE INDEX IF NOT EXISTS push_subs_ipk ON push_subs(ipk)');
  let row = d.prepare("SELECT v FROM kv WHERE k = 'vapid'").get();
  if (!row) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    d.prepare("INSERT OR IGNORE INTO kv (k, v, exp) VALUES ('vapid', ?, ?)").run(JSON.stringify(privateKey.export({ format: 'jwk' })), FOREVER);
    row = d.prepare("SELECT v FROM kv WHERE k = 'vapid'").get();
  }
  const jwk = JSON.parse(row.v);
  keys = {
    priv: createPrivateKey({ key: jwk, format: 'jwk' }),
    pub: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url'),
  };
  return keys;
}

export const pushKey = () => init().pub;
export const subId = (endpoint) => createHash('sha256').update(String(endpoint)).digest('hex').slice(0, 32);

function validEndpoint(e) {
  if (typeof e !== 'string' || e.length > 1024) return false;
  try { const u = new URL(e); return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((re) => re.test(u.hostname)); } catch { return false; }
}
const cleanPools = (list) => [...new Set((Array.isArray(list) ? list : []).map((k) => String(k).toLowerCase()).filter((k) => isAddr(k) || isPoolId(k)))].slice(0, 20);

export async function subscribe(body, ipk = '') {
  init();
  const endpoint = body?.sub?.endpoint;
  if (!validEndpoint(endpoint)) return { status: 400, body: { error: 'This browser\'s push service is not supported.' } };
  const pools = cleanPools(body.pools);
  const d = getDb();
  const id = subId(endpoint);
  const now = Date.now();
  d.prepare('DELETE FROM push_subs WHERE seen < ?').run(now - STALE);
  const exists = d.prepare('SELECT 1 FROM push_subs WHERE id = ?').get(id);
  if (!exists) {
    if (d.prepare('SELECT COUNT(*) n FROM push_subs WHERE ipk = ?').get(String(ipk)).n >= PER_NETWORK) return { status: 429, body: { error: 'Too many browsers with alerts on this network. Turn alerts off in one first.' } };
    if (d.prepare('SELECT COUNT(*) n FROM push_subs').get().n >= MAX_SUBS) return { status: 503, body: { error: 'Alerts are full right now. Try again later.' } };
  }
  if (exists) {
    d.prepare('UPDATE push_subs SET pools = ?, seen = ?, fails = 0 WHERE id = ?').run(JSON.stringify(pools), now, id);
    return { status: 200, body: { ok: true, pools: pools.length } };
  }
  // a new subscription must be real: the push service has to accept a first push ("alerts are on") before it is stored
  d.prepare("INSERT INTO push_subs (id, endpoint, pools, created, seen, ipk, pending) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id, endpoint, JSON.stringify(pools), now, now, String(ipk), JSON.stringify([{ id: 0, ts: now, kind: 'hello', pools: pools.length }]));
  const status = await deliver(endpoint);
  if (status < 200 || status >= 300) {
    d.prepare('DELETE FROM push_subs WHERE id = ?').run(id);
    return { status: 400, body: { error: 'Your browser\'s push service refused the subscription. Try again.' } };
  }
  return { status: 200, body: { ok: true, pools: pools.length } };
}

export function unsubscribe(body) {
  const endpoint = body?.endpoint;
  if (typeof endpoint !== 'string') return { status: 400, body: { error: 'Missing endpoint.' } };
  init();
  getDb().prepare('DELETE FROM push_subs WHERE id = ?').run(subId(endpoint));
  return { status: 200, body: { ok: true } };
}

/** The service worker asks what to show; items are handed out once. */
export function takePending(id) {
  if (!/^[0-9a-f]{32}$/.test(String(id))) return { items: [] };
  init();
  const d = getDb();
  const row = d.prepare('SELECT pending FROM push_subs WHERE id = ?').get(id);
  if (!row) return { items: [] };
  // items stay for 6 hours (the push TTL): a second wake-up re-shows them under the same tag instead of a blank notice
  const fresh = JSON.parse(row.pending || '[]').filter((x) => x.kind === 'hello' ? !x.shown : x.ts > Date.now() - 6 * 3_600_000);
  d.prepare('UPDATE push_subs SET pending = ?, seen = ? WHERE id = ?').run(JSON.stringify(fresh.map((x) => (x.kind === 'hello' ? { ...x, shown: true } : x))), Date.now(), id);
  return { items: fresh };
}

/** Pools some subscriber is holding: the watch keeps them alive while the subscriber's tab is closed. */
export function heldPools() {
  init();
  const set = new Set();
  for (const r of getDb().prepare('SELECT pools FROM push_subs WHERE seen > ?').all(Date.now() - 7 * 86_400_000)) {
    for (const k of JSON.parse(r.pools || '[]')) set.add(k);
  }
  // only pools the watch still follows count; unknown keys from a subscriber cost nothing and crowd nobody out
  const live = new Set(getDb().prepare("SELECT key FROM pools WHERE status = 'watching' AND watch_until > ?").all(Date.now()).map((r) => r.key));
  return [...set].filter((k) => live.has(k));
}

function vapidHeader(endpoint) {
  const { priv, pub } = init();
  const site = String(config.siteUrl || '');
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = b64({ typ: 'JWT', alg: 'ES256' }) + '.' + b64({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: site.startsWith('https://') ? site : 'https://lookstar.cloud' });
  const sig = sign('sha256', Buffer.from(unsigned), { key: priv, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `vapid t=${unsigned}.${sig}, k=${pub}`;
}

async function deliver(endpoint) {
  try {
    const r = await fetch(endpoint, { method: 'POST', body: '', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { authorization: vapidHeader(endpoint), ttl: '21600', urgency: 'high' } });
    return r.status;
  } catch { return 0; }
}
// at most 16 pushes in flight; the rest wait their turn so one big pull can't flood the process
const queue = [];
let inFlight = 0;
function pump() {
  while (inFlight < 16 && queue.length) {
    const sub = queue.shift();
    inFlight++;
    deliver(sub.endpoint).then((status) => {
      const d = getDb();
      if (status === 404 || status === 410) d.prepare('DELETE FROM push_subs WHERE id = ?').run(sub.id); // the browser dropped it
      else if (status < 200 || status >= 300) d.prepare('UPDATE push_subs SET fails = fails + 1 WHERE id = ? AND fails < 1000').run(sub.id);
    }).finally(() => {
      inFlight--;
      if (!queue.length && !inFlight) getDb().prepare('DELETE FROM push_subs WHERE fails > 20').run();
      pump();
    });
  }
}
const send = (sub) => { if (queue.length < 50_000) { queue.push(sub); pump(); } };

/** A confirmed pull: queue it for every subscriber holding that pool and wake their browsers. */
export function notifyPull(ev, poolName) {
  try {
    init();
    const d = getDb();
    const subs = d.prepare('SELECT id, endpoint, pending FROM push_subs WHERE instr(pools, ?) > 0 ORDER BY created').all(`"${String(ev.pool).toLowerCase()}"`);
    const item = { id: ev.id, ts: ev.ts, pool: ev.pool, name: poolName || null, type: ev.type, pct: ev.pct, actor: ev.actor || null };
    const upd = d.prepare('UPDATE push_subs SET pending = ? WHERE id = ?');
    d.exec('BEGIN');
    try { for (const s of subs) upd.run(JSON.stringify([...JSON.parse(s.pending || '[]'), item].slice(-10)), s.id); d.exec('COMMIT'); } catch (e) { d.exec('ROLLBACK'); throw e; }
    for (const s of subs) send(s);
  } catch (e) { console.error(new Date().toISOString(), 'push', e?.message); }
}
