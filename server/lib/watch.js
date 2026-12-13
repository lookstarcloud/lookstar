// Pools on watch: pulls fresh pools from GeckoTerminal, keeps per-pool state from node readings,
// confirms liquidity pulls on-chain (event logs) before anything reaches the public feed.
import { config, V4 } from '../config.js';
import { getDb } from './db.js';
import { newPools, poolById, tokenPools } from './gecko.js';
import { plan, parse, depth, dropFrom, kindOf, isAddr, isPoolId } from './probe.js';
import { rpc, rpcAt, blockNumber, blocksPerSecond, getLogs } from './rpc.js';
import { RPCS } from '../config.js';
import { recordWitnesses } from './progress.js';
import { notifyPull, heldPools } from './push.js';

const T_TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const T_V3_MINT = '0x7a53080ba414158be7ec69b987b5fb7d07dee101fe85488f0853ae16239d0bde';
const T_V3_BURN = '0x0c396cd989a39f4459b5fa1aed6a9a8dcdbc45908acfd67e028cd568da98982c';
const T_MODIFY = '0xf208f4912782fd25c7f114ca3723a2d5dd6f3bcc3ac8db5af63baa85f711d5ec';
const ZERO_T = '0x' + '0'.repeat(64);
const DEAD = new Set(['0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dead']);
export const HISTORY_DAYS = 30;
const TRIGGER = 0.4; // a node-seen drop this large makes the server check the chain itself
export const PULL = 0.5; // share of added liquidity removed that we call "LP pulled"
const DRAIN = 0.8; // quote/ETH lost from peak that we call "drained"

export const state = { lastPull: null, lastError: null, sweeps: 0 };
// tests replace onDrop to keep the chain out of unit tests
export const hooks = { onDrop: (key, from) => queueConfirm(key, from), onNew: (key) => queueConfirm(key) };

const row2pool = (r) => r && ({
  key: r.key, kind: r.kind, dex: r.dex, name: r.name, base: JSON.parse(r.base || 'null'), quote: JSON.parse(r.quote || 'null'),
  createdAt: r.created_at, addedAt: r.added_at, watchUntil: r.watch_until, liqStart: r.liq_start, liqUsd: r.liq_usd,
  fromBlock: r.from_block, peak: r.peak, last: JSON.parse(r.last || 'null'), lastAt: r.last_at, status: r.status,
  reads: r.reads, readers: JSON.parse(r.readers || '[]').length, checkedAt: r.checked_at, addedBy: r.added_by, serverAt: r.server_at,
});
export const getPool = (key) => row2pool(getDb().prepare('SELECT * FROM pools WHERE key = ?').get(String(key).toLowerCase()));

/** Add (or extend) a pool on watch. gp = normalized GeckoTerminal pool. */
export function registerPool(gp, addedBy = 'feed', hours = config.watchHours) {
  const key = String(gp.address).toLowerCase();
  const kind = kindOf(gp.dex, key);
  if (!kind) return null;
  if (kind === 'v2' && !isAddr(gp.quote?.address)) return null;
  const created = Date.parse(gp.createdAt) || Date.now();
  const until = Math.max(created, Date.now()) + hours * 3_600_000;
  const d = getDb();
  const ex = d.prepare('SELECT key, watch_until FROM pools WHERE key = ?').get(key);
  if (ex) {
    // a lookup can bring a pool back on watch, but only within 7 days of its launch
    const cap = created + 30 * 86_400_000;
    if (Date.now() < cap) d.prepare('UPDATE pools SET watch_until = MAX(watch_until, ?), liq_usd = ?, status = CASE WHEN status = \'ended\' THEN \'watching\' ELSE status END WHERE key = ?')
      .run(Math.min(until, cap), gp.liquidityUsd ?? null, key);
    else d.prepare('UPDATE pools SET liq_usd = ? WHERE key = ?').run(gp.liquidityUsd ?? null, key);
  } else {
    d.prepare(`INSERT INTO pools (key, kind, dex, name, base, quote, created_at, added_at, watch_until, liq_start, liq_usd, added_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(key, kind, gp.dex, gp.name, JSON.stringify(gp.base), JSON.stringify(gp.quote),
      gp.createdAt, Date.now(), until, gp.liquidityUsd ?? null, gp.liquidityUsd ?? null, addedBy);
    // a pool can be pulled before we ever saw it: read its on-chain liquidity history once on arrival
    if (addedBy === 'feed') hooks.onNew(key);
  }
  return getPool(key);
}

export async function pullNewPools() {
  try {
    const list = await newPools();
    const fresh = Date.now() - config.watchHours * 3_600_000;
    let n = 0;
    for (const p of list) {
      if ((p.liquidityUsd ?? 0) < config.minLiqUsd) continue;
      if ((Date.parse(p.createdAt) || 0) < fresh) continue;
      if (registerPool(p, 'feed')) n++;
    }
    state.lastPull = Date.now(); state.lastError = null;
    return n;
  } catch (e) { state.lastError = e.message; return 0; }
}

export function activePools(limit = 300) {
  const d = getDb();
  d.prepare("UPDATE pools SET status = 'ended' WHERE status = 'watching' AND watch_until < ?").run(Date.now());
  return d.prepare("SELECT * FROM pools WHERE status = 'watching' ORDER BY COALESCE(last_at, 0) ASC LIMIT ?").all(limit).map(row2pool);
}

/** Store one reading. Only the server's own reads set the pool's peak and shown state (a node can't
 *  poison the baseline); a node reading can only make the server look at the chain itself, sooner. */
export function recordReading(key, { node, ipk, rpc: rpcId, reading }) {
  const d = getDb();
  const p = getPool(key);
  if (!p) return null;
  const dep = depth(p.kind, reading);
  if (dep === null) return null;
  const now = Date.now();
  // node readings start unverified (ok = 0); report() marks them ok once they agree with the server or other networks
  const ins = d.prepare('INSERT INTO readings (ts, pool, node, ipk, rpc, depth, data, ok) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(now, p.key, node, ipk ?? null, rpcId ?? null, dep.toString(), JSON.stringify(reading), node === 'server' ? 1 : 0);
  const peak = p.peak ? BigInt(p.peak) : 0n;
  if (node === 'server') {
    const newPeak = dep > peak ? dep : peak;
    d.prepare('UPDATE pools SET peak = ?, last = ?, last_at = ?, server_at = ?, reads = reads + 1 WHERE key = ?')
      .run(newPeak.toString(), JSON.stringify(reading), now, now, p.key);
    const drop = dropFrom(newPeak, dep);
    if (drop >= TRIGGER && p.status === 'watching') hooks.onDrop(p.key);
    return { drop };
  }
  const readers = new Set(JSON.parse(d.prepare('SELECT readers FROM pools WHERE key = ?').get(p.key).readers));
  readers.add(node);
  d.prepare('UPDATE pools SET last_at = ?, reads = reads + 1, readers = ? WHERE key = ?').run(now, JSON.stringify([...readers].slice(-200)), p.key);
  const drop = dropFrom(peak, dep);
  // a node's word can make the server look sooner, but no more than once per 5 minutes per pool
  if (drop >= TRIGGER && p.status === 'watching') hooks.onDrop(p.key, 'node');
  return { drop, id: Number(ins.lastInsertRowid) };
}

/** The server's latest read of a pool (the reference nodes are scored against). */
export function serverReading(key, maxAgeMs = 300_000) {
  const r = getDb().prepare("SELECT data, ts FROM readings WHERE pool = ? AND node = 'server' ORDER BY ts DESC LIMIT 1").get(key);
  return r && r.ts > Date.now() - maxAgeMs ? JSON.parse(r.data) : null;
}

// confirmations run one at a time, at most once a minute per pool
const pending = new Set();
const lastConfirm = new Map();
setInterval(() => { const old = Date.now() - 3_600_000; for (const [k, t] of lastConfirm) if (t < old) lastConfirm.delete(k); }, 15 * 60_000).unref();
let confirming = Promise.resolve();
export function queueConfirm(key, from = 'server') {
  if (pending.has(key) || (lastConfirm.get(key) ?? 0) > Date.now() - (from === 'node' ? 300_000 : 60_000)) return;
  pending.add(key);
  confirming = confirming.then(() => confirm(key).catch((e) => console.error('confirm', key, e.message))).finally(() => { pending.delete(key); lastConfirm.set(key, Date.now()); });
}

async function startBlock(p) {
  if (p.fromBlock) return p.fromBlock;
  const head = await blockNumber();
  // replay at most the last 30 days: an old pool's full history would take minutes (the result says so)
  const age = Math.min(HISTORY_DAYS * 86400, Math.max(60, (Date.now() - (Date.parse(p.createdAt) || Date.now())) / 1000));
  const fb = Math.max(0, Math.floor(head - (age + 600) * (await blocksPerSecond()) * 1.1));
  getDb().prepare('UPDATE pools SET from_block = ? WHERE key = ?').run(fb, p.key);
  return fb;
}

const txFrom = async (hash) => { try { return (await rpc('eth_getTransactionByHash', [hash]))?.from?.toLowerCase() ?? null; } catch { return null; } };
const topicAddr = (t) => '0x' + t.slice(26).toLowerCase();
const signed256 = (hex) => { let v = BigInt('0x' + hex); if (v >> 255n) v -= 1n << 256n; return v; };

/** On-chain liquidity history: how much was added, how much removed, by which txs. */
export async function lpHistory(p, { deadline } = {}) {
  const from = await startBlock(p);
  const to = await blockNumber();
  if (p.kind === 'v2') {
    const logs = await getLogs({ address: p.key, topics: [T_TRANSFER], fromBlock: from, toBlock: to, deadline });
    let added = 0n, removed = 0n; const bal = new Map(); const burns = [];
    for (const l of logs) {
      const a = topicAddr(l.topics[1]), b = topicAddr(l.topics[2]); const v = BigInt(l.data);
      if (l.topics[1] === ZERO_T) added += v;
      // LP burned by the pair itself = liquidity removed (v2 sends LP to the pair, then burns it)
      const removal = l.topics[2] === ZERO_T && a === p.key;
      if (removal) { removed += v; burns.push({ tx: l.transactionHash, v, block: Number(BigInt(l.blockNumber)) }); }
      if (l.topics[1] !== ZERO_T) bal.set(a, (bal.get(a) ?? 0n) - v);
      if (!removal) bal.set(b, (bal.get(b) ?? 0n) + v); // LP the pair burns is gone, not "burned to 0x0" by a holder
    }
    const supply = added - removed;
    const holders = [...bal].filter(([a, v]) => v > 0n && a !== p.key).sort((x, y) => (y[1] > x[1] ? 1 : -1)).slice(0, 5)
      .map(([address, v]) => ({ address, share: supply > 0n ? Number((v * 10000n) / supply) / 10000 : 0, burned: DEAD.has(address) }));
    const burnedShare = holders.filter((h) => h.burned).reduce((s, h) => s + h.share, 0);
    const biggest = burns.sort((x, y) => (y.v > x.v ? 1 : -1))[0];
    return { kind: 'v2', added: added.toString(), removed: removed.toString(), ratio: added > 0n ? Number((removed * 10000n) / added) / 10000 : 0,
      holders, burnedShare, actor: biggest ? await txFrom(biggest.tx) : null, biggestTx: biggest?.tx ?? null, biggestBlock: biggest?.block ?? null, fromBlock: from, toBlock: to };
  }
  if (p.kind === 'v3') {
    const logs = await getLogs({ address: p.key, topics: [[T_V3_MINT, T_V3_BURN]], fromBlock: from, toBlock: to, deadline });
    let added = 0n, removed = 0n; const outs = []; let firstAdd = null;
    for (const l of logs) {
      const data = l.data.slice(2);
      if (l.topics[0] === T_V3_MINT) { added += BigInt('0x' + data.slice(64, 128)); if (!firstAdd) firstAdd = l.transactionHash; }
      else { const v = BigInt('0x' + data.slice(0, 64)); if (v > 0n) { removed += v; outs.push({ tx: l.transactionHash, v, block: Number(BigInt(l.blockNumber)) }); } }
    }
    const biggest = outs.sort((x, y) => (y.v > x.v ? 1 : -1))[0];
    return { kind: 'v3', added: added.toString(), removed: removed.toString(), ratio: added > 0n ? Number((removed * 10000n) / added) / 10000 : 0,
      provider: firstAdd ? await txFrom(firstAdd) : null, actor: biggest ? await txFrom(biggest.tx) : null, biggestTx: biggest?.tx ?? null, biggestBlock: biggest?.block ?? null, fromBlock: from, toBlock: to };
  }
  if (p.kind === 'v4') {
    const logs = await getLogs({ address: V4.poolManager, topics: [T_MODIFY, p.key], fromBlock: from, toBlock: to, deadline });
    let added = 0n, removed = 0n; const outs = []; let firstAdd = null;
    for (const l of logs) {
      const data = l.data.slice(2);
      const delta = signed256(data.slice(128, 192));
      if (delta > 0n) { added += delta; if (!firstAdd) firstAdd = l.transactionHash; } else if (delta < 0n) { removed += -delta; outs.push({ tx: l.transactionHash, v: -delta, block: Number(BigInt(l.blockNumber)) }); }
    }
    const biggest = outs.sort((x, y) => (y.v > x.v ? 1 : -1))[0];
    return { kind: 'v4', added: added.toString(), removed: removed.toString(), ratio: added > 0n ? Number((removed * 10000n) / added) / 10000 : 0,
      provider: firstAdd ? await txFrom(firstAdd) : null, actor: biggest ? await txFrom(biggest.tx) : null, biggestTx: biggest?.tx ?? null, biggestBlock: biggest?.block ?? null, fromBlock: from, toBlock: to };
  }
  return { kind: 'curve', note: 'Bonding curve: there is no LP to pull. Nodes watch the quote held by the curve instead.' };
}

function seenBy(key) {
  const p = getPool(key);
  const peak = p?.peak ? BigInt(p.peak) : 0n;
  const rows = getDb().prepare("SELECT node, depth FROM readings WHERE pool = ? AND ts > ? AND node != 'server' AND ok = 1").all(key, Date.now() - 900_000);
  const nodes = new Set(rows.filter((r) => dropFrom(peak, BigInt(r.depth)) >= TRIGGER).map((r) => r.node));
  return nodes.size;
}

function addEvent(p, type, pct, tx, actor, data, ts = Date.now()) {
  const r = getDb().prepare('INSERT OR IGNORE INTO events (ts, pool, type, pct, tx, actor, seen_by, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(ts, p.key, type, pct, tx, actor, seenBy(p.key), JSON.stringify(data ?? {}));
  // the history label only changes how a pull is shown; whoever watches the pool is always told
  if (r.changes) {
    if (!data?.backfill) recordWitnesses(Number(r.lastInsertRowid), p.key); // eyewitness credit only for live catches
    notifyPull({ id: Number(r.lastInsertRowid), ts, pool: p.key, type, pct, actor }, p.name); // the real pull time, so the alert says how long ago
  }
}

/** Watchlists: events for the pools someone holds, and keep those pools on watch while anyone does (max 20 per call). */
export function alertsFor(keys, since = 0, extend = false) {
  const list = [...new Set(keys.map((k) => String(k).toLowerCase()).filter((k) => isAddr(k) || isPoolId(k)))].slice(0, 20);
  if (!list.length) return { events: [], pools: [] };
  const d = getDb();
  const now = Date.now();
  const ph = list.map(() => '?').join(',');
  // a watchlist keeps a pool on watch a little longer, but never revives an ended one and never past 7 days after launch
  if (extend) d.prepare(`UPDATE pools SET watch_until = MAX(watch_until, MIN(?, COALESCE(CAST(strftime('%s', created_at) AS INTEGER) * 1000, added_at) + 30 * 86400000)) WHERE key IN (${ph}) AND status = 'watching' AND watch_until > ?`).run(now + 6 * 3_600_000, ...list, now);
  const events = d.prepare(`SELECT * FROM events WHERE pool IN (${ph}) AND ts > ? ORDER BY ts DESC LIMIT 50`).all(...list, Number(since) || 0).map(ev2json).map((e) => ({ ...e, poolInfo: summary(getPool(e.pool)) }));
  const pools = list.map((k) => summary(getPool(k))).filter(Boolean);
  return { events, pools };
}

/** Server-side confirmation. Only this function can write to the public feed. */
export async function confirm(key) {
  const p = getPool(key);
  if (!p) return null;
  await serverRead(p).catch(() => {});
  const fresh = getPool(key);
  const peak = fresh.peak ? BigInt(fresh.peak) : 0n;
  const nowDepth = depth(fresh.kind, fresh.last);
  const drop = dropFrom(peak, nowDepth);
  getDb().prepare('UPDATE pools SET checked_at = ? WHERE key = ?').run(Date.now(), key);
  if (fresh.kind === 'curve') {
    if (drop >= DRAIN) {
      addEvent(fresh, 'drained', drop, null, null, { peak: peak.toString(), now: nowDepth?.toString() });
      getDb().prepare("UPDATE pools SET status = 'drained' WHERE key = ?").run(key);
    }
    return { drop };
  }
  const h = await lpHistory(fresh);
  if (h.ratio >= PULL && BigInt(h.removed) > 0n) {
    const actor = h.actor ?? (h.biggestTx ? await txFrom(h.biggestTx) : null);
    // a pull that happened before the server first saw this pool is history, not a live catch
    let at = Date.now(), old = false;
    if (h.biggestBlock) {
      const b = await rpc('eth_getBlockByNumber', ['0x' + Number(h.biggestBlock).toString(16), false]).catch(() => null);
      const bt = b?.timestamp ? parseInt(b.timestamp, 16) * 1000 : 0;
      if (bt && fresh.addedAt && bt < fresh.addedAt - 60_000) { at = bt; old = true; }
    }
    addEvent(fresh, 'lp_pulled', h.ratio, h.biggestTx, actor, { added: h.added, removed: h.removed, block: h.biggestBlock, ...(old ? { backfill: true } : {}) }, at);
    getDb().prepare("UPDATE pools SET status = 'pulled' WHERE key = ?").run(key);
  } else if (fresh.kind === 'v2' && fresh.last?.quote && drop < TRIGGER) {
    // LP intact; check the quote side for a dump
    const qs = getDb().prepare("SELECT data FROM readings WHERE pool = ? AND node = 'server' ORDER BY ts ASC").all(key).map((r) => BigInt(JSON.parse(r.data).quote || '0'));
    const qPeak = qs.reduce((a, b) => (b > a ? b : a), 0n);
    const qDrop = dropFrom(qPeak, BigInt(fresh.last.quote));
    if (qDrop >= DRAIN) addEvent(fresh, 'drained', qDrop, null, null, {});
  }
  return { drop, history: h };
}

/** The server reads one pool itself (same plan/parse code the nodes run). */
export async function serverRead(p) {
  const ep = RPCS[Math.floor(Math.random() * RPCS.length)];
  const calls = plan({ kind: p.kind, target: p.key, quote: p.quote?.address });
  let res;
  try { res = await Promise.all(calls.map(([m, a]) => rpcAt(ep.url, m, a).then((x) => x.result))); }
  catch { res = await Promise.all(calls.map(([m, a]) => rpc(m, a))); }
  const reading = parse(p.kind, res);
  recordReading(p.key, { node: 'server', rpc: ep.id, reading });
  return reading;
}

/** Backup sweep: the server reads pools no node has read in the last few minutes, so the feed never stalls. */
export async function serverSweep() {
  // the server audits every watched pool itself at least every 5 minutes, nodes or not
  const stale = Date.now() - 300_000;
  const todo = activePools(400).filter((p) => (p.serverAt ?? 0) < stale).sort((a, b) => (a.serverAt ?? 0) - (b.serverAt ?? 0)).slice(0, 80);
  let i = 0;
  const worker = async () => { while (i < todo.length) { const p = todo[i++]; await serverRead(p).catch(() => {}); } };
  await Promise.all([worker(), worker(), worker()]);
  state.sweeps++;
  return todo.length;
}

/** Look up anything a trader pastes: v4 pool id, pool address, or token address. Adds results to watch (24h). */
export async function lookup(q) {
  q = String(q).trim().toLowerCase();
  let pools = [];
  if (isPoolId(q)) { const gp = await poolById(q); if (gp) pools = [gp]; }
  else if (isAddr(q)) {
    const tp = await tokenPools(q);
    if (tp && tp.length) pools = tp.sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0)).slice(0, 3);
    else { const gp = await poolById(q); if (gp) pools = [gp]; }
  } else return { error: 'Paste a token address, pool address (0x… 42 chars) or a v4 pool id (66 chars).' };
  if (!pools.length) return { error: 'No pool found for that address on Robinhood Chain (GeckoTerminal has none indexed yet).' };
  // the (up to 3) pools are replayed side by side; each replay stops itself at its deadline, so the lookup slot is held only while work runs
  const out = await Promise.all(pools.map(async (gp) => {
    const reg = registerPool(gp, 'user', 24);
    if (!reg) return { gecko: gp, pool: null, note: 'Pool type not supported yet.' };
    let history = null;
    try {
      await serverRead(reg).catch(() => {}); // a few eth_calls, each with its own 10 s RPC timeout
      history = await lpHistory(getPool(reg.key), { deadline: Date.now() + 45_000 });
      if (Date.now() - (Date.parse(gp.createdAt) || Date.now()) > HISTORY_DAYS * 86_400_000) history.partial = `Last ${HISTORY_DAYS} days of liquidity events only (this pool is older).`;
    } catch (e) { history = { error: e.message === 'slow' ? 'This pool has too much history to replay right now. Try again in a minute.' : 'Chain read failed. Try again shortly.' }; }
    return { gecko: gp, pool: getPool(reg.key), history, events: eventsFor(reg.key) };
  }));
  return { pools: out };
}

export const eventsFor = (key) => getDb().prepare('SELECT * FROM events WHERE pool = ? ORDER BY ts DESC').all(key).map(ev2json);
const ev2json = (e) => ({ id: e.id, ts: e.ts, pool: e.pool, type: e.type, pct: e.pct, tx: e.tx, actor: e.actor, seenBy: e.seen_by, data: JSON.parse(e.data || '{}') });

// feed filters: 'live' = caught by the watch (not chain-history backfill), 'big' = pools that started with >= $10K liquidity
const FEED_WHERE = {
  all: '',
  live: "WHERE json_extract(e.data, '$.backfill') IS NULL",
  big: "WHERE p.liq_start BETWEEN 10000 AND 5000000 AND COALESCE(p.added_by, 'feed') = 'feed'",
};
export function feed(limit = 50, filter = 'all') {
  const d = getDb();
  const counts = new Map(d.prepare("SELECT actor, COUNT(*) n FROM events WHERE type = 'lp_pulled' AND actor IS NOT NULL GROUP BY actor").all().map((r) => [r.actor, r.n]));
  const where = FEED_WHERE[filter] ?? '';
  const events = d.prepare(`SELECT e.* FROM events e LEFT JOIN pools p ON p.key = e.pool ${where} ORDER BY e.ts DESC LIMIT ?`).all(limit).map(ev2json)
    .map((e) => ({ ...e, actorPulls: e.actor ? counts.get(e.actor) ?? 0 : 0, poolInfo: summary(getPool(e.pool)) }));
  return events;
}

/** What a shared /t/<address> link previews: the newest pool we know for that token or pool, and its latest pull. DB only, no chain calls. */
let baseIndex = false;
export function shareInfo(q) {
  q = String(q).toLowerCase();
  const d = getDb();
  if (!baseIndex) { d.exec("CREATE INDEX IF NOT EXISTS pools_base_addr ON pools (lower(json_extract(base, '$.address')))"); baseIndex = true; }
  const row = d.prepare('SELECT * FROM pools WHERE key = ?').get(q)
    ?? d.prepare("SELECT * FROM pools WHERE lower(json_extract(base, '$.address')) = ? ORDER BY created_at DESC LIMIT 1").get(q);
  const p = row2pool(row);
  if (!p) return null;
  const ev = d.prepare('SELECT * FROM events WHERE pool = ? ORDER BY ts DESC LIMIT 1').get(p.key);
  return { name: p.name, status: p.status, liqStart: p.liqStart, event: ev ? ev2json(ev) : null };
}

/** What happened while you were away: pulls caught live since ts, and the biggest few. */
export function since(ts) {
  ts = Math.max(Number(ts) || 0, Date.now() - 30 * 86_400_000);
  const d = getDb();
  const live = "json_extract(e.data, '$.backfill') IS NULL";
  const n = d.prepare(`SELECT COUNT(*) n FROM events e WHERE e.ts > ? AND e.type = 'lp_pulled' AND ${live}`).get(ts).n;
  // one row per pair name; starting liquidity over $5M on a fresh pool is a price-feed artifact, not a headline
  const top = d.prepare(`SELECT e.*, MAX(p.liq_start) liq_start, p.name FROM events e JOIN pools p ON p.key = e.pool
    WHERE e.ts > ? AND e.type = 'lp_pulled' AND ${live} AND p.liq_start BETWEEN 1 AND 5000000 GROUP BY p.name ORDER BY liq_start DESC LIMIT 3`).all(ts)
    .map((r) => ({ pool: r.pool, name: r.name, type: r.type, pct: r.pct, actor: r.actor, liqStart: r.liq_start, ts: r.ts }));
  return { since: ts, pulls: n, top };
}

/** Wallets that pulled liquidity from more than one pool we watched. */
export function pullers(limit = 8) {
  return getDb().prepare(`SELECT actor, COUNT(*) n, MAX(ts) last, MIN(ts) first FROM events WHERE type = 'lp_pulled' AND actor IS NOT NULL
    GROUP BY actor HAVING n >= 2 ORDER BY n DESC, last DESC LIMIT ?`).all(limit);
}
export const summary = (p) => p && ({ key: p.key, kind: p.kind, dex: p.dex, name: p.name, base: p.base, createdAt: p.createdAt, liqStart: p.liqStart, status: p.status, readers: p.readers, reads: p.reads, lastAt: p.lastAt,
  drop: dropFrom(p.peak ? BigInt(p.peak) : 0n, depth(p.kind, p.last)) });

export function watchList(limit = 60) {
  return getDb().prepare("SELECT * FROM pools WHERE status IN ('watching','pulled','drained') AND watch_until > ? ORDER BY created_at DESC LIMIT ?")
    .all(Date.now() - 3_600_000, limit).map(row2pool).map(summary);
}

export function startWatch() {
  const tick = () => pullNewPools().catch(() => {});
  tick();
  setInterval(tick, config.newPoolsEvery * 1000).unref();
  setInterval(() => serverSweep().catch(() => {}), config.serverSweepEvery * 1000).unref();
  // pools on someone's push watchlist stay on watch while their tab is closed (same limits as an open watchlist)
  const hold = () => { try { const all = heldPools(); for (let i = 0; i < all.length; i += 20) alertsFor(all.slice(i, i + 20), Date.now(), true); } catch { /* next round */ } };
  hold(); setInterval(hold, 30 * 60_000).unref();
}
