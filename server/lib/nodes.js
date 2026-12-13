// Browser nodes: registry, signed reports, work assignment, points, wallet links, RPC map.
// Every report is signed by the node's own P-384 key (ECDSA, SHA-384) (WebCrypto in the tab). The server re-parses the raw
// JSON-RPC results itself with probe.js, so a node cannot "interpret" its way to a false reading.
import { createHash, createPublicKey, verify as cverify } from 'node:crypto';
import { verifyMessage } from 'viem';
import { getDb } from './db.js';
import { RPCS, config } from '../config.js';
import { activePools, recordReading, getPool, serverReading } from './watch.js';
import { parse, agree, isAddr } from './probe.js';
import { rpcAt } from './rpc.js';
import { afterReport, award, progressOf } from './progress.js';

export const LIMITS = { reportGapMs: 9_000, skewMs: 120_000, maxReads: 8, newNodesPerIpHour: 6, onlineMs: 90_000 };
const TZ = new Set(Intl.supportedValuesOf('timeZone'));
const b64u = (buf) => Buffer.from(buf).toString('base64url');

/** Region label from the browser's time zone (we never look up IP locations). */
export function regionOf(tz) {
  if (typeof tz !== 'string' || !TZ.has(tz)) return 'Unknown';
  return tz;
}

function keyFromRaw(rawB64u) {
  const raw = Buffer.from(String(rawB64u), 'base64url');
  if (raw.length !== 97 || raw[0] !== 4) throw new Error('Public key must be a raw uncompressed P-384 key.');
  return createPublicKey({ key: { kty: 'EC', crv: 'P-384', x: b64u(raw.subarray(1, 49)), y: b64u(raw.subarray(49, 97)) }, format: 'jwk' });
}
export const nodeIdOf = (rawB64u) => createHash('sha256').update(Buffer.from(String(rawB64u), 'base64url')).digest('hex').slice(0, 20);

export function verifySig(pubB64u, payload, sigB64u) {
  try {
    const sig = Buffer.from(String(sigB64u), 'base64url');
    if (sig.length !== 96) return false;
    return cverify('sha384', Buffer.from(payload, 'utf8'), { key: keyFromRaw(pubB64u), dsaEncoding: 'ieee-p1363' }, sig);
  } catch { return false; }
}

const fail = (status, error) => ({ status, body: { error } });
const agentOf = (a) => (a === 'ext' ? 'ext' : 'tab');

/** POST /api/node/hello { pub, tz, agent?, ref? } — registers (or re-opens) a node. agent 'ext' only counts when the request
 *  really came from our extension (fromExt, checked by Origin in index.js). ref: the inviter's invite code. */
export const refCodeOf = (id) => createHash('sha256').update('ref:' + id).digest('hex').slice(0, 12);
export function hello({ pub, tz, agent, ref }, ipk, fromExt = false) {
  agent = fromExt && agent === 'ext' ? 'ext' : 'tab';
  try { keyFromRaw(pub); } catch (e) { return fail(400, e.message); }
  const id = nodeIdOf(pub);
  const d = getDb();
  const ex = d.prepare('SELECT id, ref, created FROM nodes WHERE id = ?').get(id);
  const inviterOf = () => { const inv = /^[0-9a-f]{12}$/.test(String(ref || '')) ? d.prepare('SELECT id, ipk FROM nodes WHERE ref_code = ?').get(String(ref)) : null; return inv && inv.id !== id && inv.ipk !== ipk ? inv.id : null; };
  if (!ex) {
    const recent = d.prepare('SELECT COUNT(*) n FROM nodes WHERE ipk = ? AND created > ?').get(ipk, Date.now() - 3_600_000).n;
    if (recent >= LIMITS.newNodesPerIpHour) return fail(429, 'Too many new nodes from your network this hour.');
    // an invite only counts from another network, and only when the node is new
    const refId = inviterOf();
    d.prepare('INSERT INTO nodes (id, pub, created, ipk, region, last_seen, agent, ref, ref_code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, String(pub), Date.now(), ipk, regionOf(tz), Date.now(), agentOf(agent), refId, refCodeOf(id));
  } else {
    d.prepare('UPDATE nodes SET region = ?, ipk = ?, agent = ? WHERE id = ?').run(regionOf(tz), ipk, agentOf(agent), id);
    // an invite can still be added during a node's first day (the extension registers before you can paste one)
    if (!ex.ref && ref && ex.created > Date.now() - 86_400_000) {
      const refId = inviterOf();
      // no invite loops (A invites B invites A), and a late invite pays only for minutes from now on
      const loop = refId && d.prepare('SELECT ref FROM nodes WHERE id = ?').get(refId)?.ref === id;
      if (refId && !loop) d.prepare('UPDATE nodes SET ref = ?, ref_given = minutes / 10 WHERE id = ? AND ref IS NULL').run(refId, id);
    }
  }
  return { status: 200, body: { id, rpcs: RPCS, intervalSec: 20 } };
}

// work assignment: each pool should be read by ~3 different nodes every couple of minutes
const assigned = new Map(); // pool -> [{node, at}]
export function work(id, ipk) {
  const n = getDb().prepare('SELECT id, ipk FROM nodes WHERE id = ?').get(String(id));
  if (!n) return fail(404, 'Unknown node. Reload the page to register again.');
  // only the network the node last said hello from may ask for its work (a 404 makes the node say hello again)
  if (ipk && n.ipk && n.ipk !== ipk) return fail(404, 'Network changed. Registering again.');
  const now = Date.now();
  const pools = activePools(400);
  // a node gets at most 8 different pools per 3 minutes: asking again repeats the ones it already has
  const mineNow = pools.filter((p) => (assigned.get(p.key) || []).some((x) => x.node === id && x.at > now - 180_000));
  // capped: no new pools until the oldest assignment runs out (the node still times the RPCs)
  if (mineNow.length >= 8) return { status: 200, body: { now, rpcs: RPCS.map((r) => ({ id: r.id, url: r.url })), pools: [], nextSec: 20 } };
  const score = (p) => {
    const a = (assigned.get(p.key) || []).filter((x) => x.at > now - 180_000); // same window the report accepts
    assigned.set(p.key, a);
    const young = Date.parse(p.createdAt) > now - 3_600_000 ? 0 : 1; // first hour = rug window
    return { p, a, s: a.length * 10 + young * 3 + (a.some((x) => x.node === id) ? 100 : 0) };
  };
  const picked = pools.map(score).sort((x, y) => x.s - y.s || (x.p.lastAt ?? 0) - (y.p.lastAt ?? 0)).slice(0, 4);
  for (const { p, a } of picked) a.push({ node: id, at: now });
  return { status: 200, body: { now, rpcs: RPCS.map((r) => ({ id: r.id, url: r.url })), pools: picked.map(({ p }) => ({ key: p.key, kind: p.kind, target: p.key, quote: p.quote?.address ?? null, name: p.name })), nextSec: 20 } };
}

// one counted node per network for online minutes
const owner = new Map(); // ipk -> { id, at }
function countsOnline(id, ipk, now) {
  const o = owner.get(ipk);
  if (!o || o.at < now - LIMITS.onlineMs || o.id === id) { owner.set(ipk, { id, at: now }); return true; }
  return false;
}

/** POST /api/node/report { payload, sig } — payload is the exact signed JSON string. */
export function report({ payload, sig }, ipk) {
  if (typeof payload !== 'string' || payload.length > 12_000) return fail(400, 'Bad payload.');
  let m;
  try { m = JSON.parse(payload); } catch { return fail(400, 'Bad payload.'); }
  const d = getDb();
  const node = d.prepare('SELECT * FROM nodes WHERE id = ?').get(String(m.id));
  if (!node) return fail(404, 'Unknown node.');
  if (!verifySig(node.pub, payload, sig)) return fail(401, 'Bad signature.');
  const now = Date.now();
  const ts = Number(m.ts);
  if (!Number.isFinite(ts) || Math.abs(ts - now) > LIMITS.skewMs) return fail(400, 'Clock is off. Check your device time.');
  if (ts <= node.last_ts) return fail(409, 'Old or repeated report.');
  if (node.last_seen && now - node.last_seen < LIMITS.reportGapMs && node.last_ts) return fail(429, 'Reporting too fast.');

  let points = 0, minutes = 0, reads = 0, strikes = 0;
  // online time: credited for the gap since the last report, capped, once per network
  const online = countsOnline(node.id, ipk, now);
  if (online && node.last_seen && now - node.last_seen <= LIMITS.onlineMs) {
    const ms = now - node.last_seen;
    const carry = (onlineCarry.get(node.id) || 0) + ms;
    minutes = Math.floor(carry / 60_000);
    onlineCarry.set(node.id, carry % 60_000);
    points += minutes;
  }

  // RPC samples
  // a claimed head must sit near the head the server itself sees, else the sample is dropped (no points, not on the map)
  const sh = serverHead();
  const plausible = (h) => Number.isSafeInteger(h) && (!sh || (h >= sh.head - 5_000 && h <= sh.head + Math.ceil(((now - sh.at) / 1000) * 15) + 1_000));
  const seen = new Set();
  const samples = (Array.isArray(m.rpc) ? m.rpc : []).slice(0, RPCS.length)
    .filter((s) => RPCS.some((r) => r.id === s.rpc) && !seen.has(s.rpc) && seen.add(s.rpc))
    .filter((s) => !s.ok || plausible(s.head));
  const heads = samples.filter((s) => s.ok && Number.isSafeInteger(s.head)).map((s) => s.head);
  const top = heads.length ? Math.max(...heads) : null;
  const ins = d.prepare('INSERT INTO rpc_samples (ts, node, region, rpc, ms, head, lag, ok, code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  // only the one counted node per network goes on the public RPC map (throwaway nodes can't skew it)
  for (const s of online ? samples : []) {
    const ok = !!s.ok && Number.isSafeInteger(s.head);
    const ms = Math.max(0, Math.min(30_000, Math.round(Number(s.ms) || 0)));
    ins.run(now, node.id, node.region, s.rpc, ms, ok ? s.head : null, ok && top !== null ? Math.max(0, Math.min(10_000, top - s.head)) : null, ok ? 1 : 0, ok ? null : String(s.code ?? 'err').slice(0, 12));
    // sample points only for the one counted node per network, and only for believable timings
    points += ok && sh && online && ms >= 5 ? 1 : 0;
  }

  // pool reads — only pools on watch; raw results parsed here
  const done = new Set();
  for (const r of (Array.isArray(m.reads) ? m.reads : []).slice(0, LIMITS.maxReads)) {
    const p = getPool(String(r.pool || '').toLowerCase());
    if (!p || p.status === 'ended' || done.has(p.key)) continue; // one read per pool per report
    done.add(p.key);
    // only pools /work handed to this node in the last few minutes count (no self-chosen farming)
    const mine = (assigned.get(p.key) || []).some((x) => x.node === node.id && x.at > now - 180_000);
    if (!mine) continue;
    let reading;
    try { reading = parse(p.kind, r.results); } catch { continue; }
    // references: the server's own read, or nodes on OTHER networks (a node can't vouch for itself)
    const ref = serverReading(p.key);
    const others = d.prepare("SELECT data, ipk FROM readings WHERE pool = ? AND ts > ? AND node != 'server' AND node != ? AND ipk IS NOT NULL AND ipk != ? AND ok = 1").all(p.key, now - 90_000, node.id, ipk ?? '');
    const agreeNets = () => new Set(others.filter((o) => agree(p.kind, reading, JSON.parse(o.data))).map((o) => o.ipk)).size;
    const rec = recordReading(p.key, { node: node.id, ipk, rpc: RPCS.some((x) => x.id === r.rpc) ? r.rpc : null, reading });
    const verified = () => { reads++; if (rec?.id) d.prepare('UPDATE readings SET ok = 1 WHERE id = ?').run(rec.id); }; // only matched reads count
    // read points: only the counted node per network earns them (more tabs on one network add coverage, not points)
    if (ref) { if (agree(p.kind, reading, ref)) { points += online ? 2 : 0; verified(); } else strikes++; continue; } // the server's own read decides alone
    if (agreeNets() >= 2) { points += online ? 2 : 0; verified(); } // two other distinct networks agree, with verified readings
    // otherwise unverified: stored, no points
  }

  d.prepare('UPDATE nodes SET last_seen = ?, last_ts = ?, points = points + ?, minutes = minutes + ?, reads = reads + ?, strikes = strikes + ?, ipk = ? WHERE id = ?')
    .run(now, ts, points, minutes, reads, strikes, ipk, node.id);
  const prog = afterReport(node, { minutes, reads }, now);
  return { status: 200, body: { ok: true, points, reads, counted: online, total: node.points + points + prog.bonus, bonus: prog.bonus, badges: prog.badges, streak: prog.streak } };
}
const onlineCarry = new Map();
// long-running process: drop map entries nobody can use any more
setInterval(() => {
  const old = Date.now() - 3_600_000;
  for (const [k, a] of assigned) { const keep = a.filter((x) => x.at > old); if (keep.length) assigned.set(k, keep); else assigned.delete(k); }
  for (const [k, o] of owner) if (o.at < old) owner.delete(k);
  if (onlineCarry.size > 5000) onlineCarry.clear(); // under a minute of credit each; losing it is harmless
}, 15 * 60_000).unref();

const SITE_HOST = new URL(config.siteUrl).host;
export const linkMessage = (id, wallet, ts) => `Link my browser node to this wallet.\nSite: ${SITE_HOST}\nNode: ${id}\nWallet: ${wallet.toLowerCase()}\nTime: ${ts}`;

/** POST /api/node/link { id, wallet, ts, nodeSig, walletSig } — both the node and the wallet must sign. */
export async function link({ id, wallet, ts, nodeSig, walletSig }) {
  if (!isAddr(wallet)) return fail(400, 'Bad wallet address.');
  const node = getDb().prepare('SELECT * FROM nodes WHERE id = ?').get(String(id));
  if (!node) return fail(404, 'Unknown node.');
  if (!Number.isFinite(Number(ts)) || Math.abs(Number(ts) - Date.now()) > 600_000) return fail(400, 'Link request expired. Try again.');
  const msg = linkMessage(node.id, wallet, Number(ts));
  if (!verifySig(node.pub, msg, nodeSig)) return fail(401, 'Node signature does not match.');
  let ok = false;
  try { ok = await verifyMessage({ address: wallet, message: msg, signature: walletSig }); } catch {}
  if (!ok) return fail(401, 'Wallet signature does not match.');
  const n = getDb().prepare('SELECT COUNT(*) n FROM nodes WHERE wallet = ? AND id != ?').get(wallet.toLowerCase(), node.id).n;
  if (n >= 5) return fail(409, 'This wallet already has 5 nodes.');
  getDb().prepare('UPDATE nodes SET wallet = ? WHERE id = ?').run(wallet.toLowerCase(), node.id);
  award(node.id, 'linked');
  return { status: 200, body: { ok: true, wallet: wallet.toLowerCase() } };
}

export function me(id) {
  const n = getDb().prepare('SELECT id, region, wallet, points, minutes, reads, strikes, created, last_seen, agent, ref_code refCode FROM nodes WHERE id = ?').get(String(id));
  if (!n) return fail(404, 'Unknown node.');
  // same grouping as the scoreboard: linked nodes count together under their wallet
  const who = n.wallet || 'node:' + n.id;
  const mine = getDb().prepare("SELECT SUM(points) p FROM nodes WHERE COALESCE(wallet, 'node:' || id) = ?").get(who).p ?? 0;
  const rank = getDb().prepare("SELECT COUNT(*) + 1 r FROM (SELECT SUM(points) p FROM nodes GROUP BY COALESCE(wallet, 'node:' || id)) WHERE p > ?").get(mine).r;
  return { status: 200, body: { ...n, rank, online: Date.now() - (n.last_seen ?? 0) < LIMITS.onlineMs, progress: progressOf(n.id) } };
}

const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : null);
export function leaderboard(limit = 50) {
  const rows = getDb().prepare(`SELECT COALESCE(wallet, 'node:' || id) who, SUM(points) points, SUM(minutes) minutes, SUM(reads) reads, COUNT(*) nodes, MAX(last_seen) seen
    FROM nodes GROUP BY who HAVING points > 0 ORDER BY points DESC LIMIT ?`).all(limit);
  return rows.map((r, i) => ({ rank: i + 1, who: r.who.startsWith('node:') ? 'node ' + r.who.slice(5, 13) : short(r.who), linked: !r.who.startsWith('node:'),
    points: r.points, hours: Math.round((r.minutes / 60) * 10) / 10, reads: r.reads, nodes: r.nodes, online: Date.now() - (r.seen ?? 0) < LIMITS.onlineMs }));
}

const pct = (arr, q) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

/** RPC map: per endpoint and per region, last 24h. */
export function rpcMap(hours = 24) {
  const since = Date.now() - hours * 3_600_000;
  // each node counts for at most its latest 60 samples per endpoint, so one noisy node can't steer the map
  const all = getDb().prepare('SELECT ts, node, region, rpc, ms, lag, ok, code FROM rpc_samples WHERE ts > ? ORDER BY ts DESC').all(since);
  const per = new Map();
  const rows = all.filter((r) => { const k = r.node + '|' + r.rpc; const n = per.get(k) || 0; per.set(k, n + 1); return n < 60; });
  const by = (f) => rows.reduce((m, r) => { const k = f(r); (m[k] ||= []).push(r); return m; }, {});
  const agg = (list) => {
    const ok = list.filter((r) => r.ok);
    return { samples: list.length, okRate: list.length ? ok.length / list.length : null, p50: pct(ok.map((r) => r.ms), 0.5), p95: pct(ok.map((r) => r.ms), 0.95),
      lagAvg: ok.length ? Math.round((ok.reduce((s, r) => s + (r.lag ?? 0), 0) / ok.length) * 10) / 10 : null,
      nodes: new Set(list.map((r) => r.node)).size, err429: list.filter((r) => r.code === '429').length };
  };
  const endpoints = RPCS.map((e) => ({ id: e.id, name: e.name, url: e.url, ...agg(rows.filter((r) => r.rpc === e.id)) }));
  const regions = Object.entries(by((r) => r.region)).map(([region, list]) => {
    const per = RPCS.map((e) => ({ id: e.id, ...agg(list.filter((r) => r.rpc === e.id)) }));
    const best = per.filter((x) => x.p50 !== null && (x.okRate ?? 0) >= 0.9).sort((a, b) => a.p50 - b.p50)[0]?.id ?? null;
    return { region, samples: list.length, nodes: new Set(list.map((r) => r.node)).size, best, per };
  }).sort((a, b) => b.samples - a.samples);
  // hourly p50 per endpoint
  const hourly = [];
  const h0 = Math.floor(since / 3_600_000) * 3_600_000;
  for (let h = h0; h <= Date.now(); h += 3_600_000) {
    const inH = rows.filter((r) => r.ts >= h && r.ts < h + 3_600_000 && r.ok);
    hourly.push({ hour: h, ...Object.fromEntries(RPCS.map((e) => [e.id, pct(inH.filter((r) => r.rpc === e.id).map((r) => r.ms), 0.5)])) });
  }
  // 10-minute medians for the last 3 hours (a young network has too few hours to draw)
  const recent = [];
  const r0 = Math.floor((Date.now() - 3 * 3_600_000) / 600_000) * 600_000;
  for (let t = r0; t <= Date.now(); t += 600_000) {
    const inB = rows.filter((r) => r.ts >= t && r.ts < t + 600_000 && r.ok);
    recent.push({ t, ...Object.fromEntries(RPCS.map((e) => [e.id, pct(inB.filter((r) => r.rpc === e.id).map((r) => r.ms), 0.5)])) });
  }
  return { hours, endpoints, regions: regions.slice(0, 40), hourly, recent, nodes: new Set(rows.map((r) => r.node)).size, samples: rows.length };
}

let lastHead = null;
export const serverHead = () => lastHead;
export const setServerHead = (h) => { lastHead = h; }; // tests

/** The server measures too (labelled "server"), so the map is never empty. */
export async function serverRpcSample() {
  const res = await Promise.all(RPCS.map(async (e) => {
    try { const { result, ms } = await rpcAt(e.url, 'eth_blockNumber', [], 8000); return { rpc: e.id, ok: true, ms, head: Number(BigInt(result)) }; }
    catch (err) { return { rpc: e.id, ok: false, ms: err.ms ?? 8000, code: err.code ?? 'timeout' }; }
  }));
  const top = Math.max(...res.filter((r) => r.ok).map((r) => r.head), 0);
  if (top) lastHead = { head: top, at: Date.now() };
  const ins = getDb().prepare('INSERT INTO rpc_samples (ts, node, region, rpc, ms, head, lag, ok, code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const r of res) ins.run(Date.now(), 'server', 'Server', r.rpc, r.ms, r.ok ? r.head : null, r.ok ? top - r.head : null, r.ok ? 1 : 0, r.ok ? null : String(r.code));
  return res;
}

export function networkStats() {
  const d = getDb();
  const now = Date.now();
  const on = d.prepare('SELECT COUNT(*) n, COUNT(DISTINCT region) r FROM nodes WHERE last_seen > ?').get(now - LIMITS.onlineMs);
  return {
    nodesOnline: on.n, regionsOnline: on.r,
    nodesTotal: d.prepare('SELECT COUNT(*) n FROM nodes').get().n,
    wallets: d.prepare('SELECT COUNT(DISTINCT wallet) n FROM nodes WHERE wallet IS NOT NULL').get().n,
    poolsWatching: d.prepare("SELECT COUNT(*) n FROM pools WHERE status = 'watching' AND watch_until > ?").get(now).n,
    reads24h: d.prepare("SELECT COUNT(*) n FROM readings WHERE ts > ? AND node != 'server'").get(now - 86_400_000).n,
    serverReads24h: d.prepare("SELECT COUNT(*) n FROM readings WHERE ts > ? AND node = 'server'").get(now - 86_400_000).n,
    rpcSamples24h: d.prepare("SELECT COUNT(*) n FROM rpc_samples WHERE ts > ? AND node != 'server'").get(now - 86_400_000).n,
    pulls24h: d.prepare("SELECT COUNT(*) n FROM events WHERE type = 'lp_pulled' AND ts > ?").get(now - 86_400_000).n,
    pullsTotal: d.prepare("SELECT COUNT(*) n FROM events WHERE type = 'lp_pulled'").get().n,
  };
}
