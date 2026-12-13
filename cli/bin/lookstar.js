#!/usr/bin/env node
// lookstar: Robinhood Chain rug watch from your terminal. Reads the public Lookstar API; no keys, no wallet.
const API = (process.env.LOOKSTAR_API || 'https://lookstar.cloud').replace(/\/$/, '');
const VERSION = '0.1.0';

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const pos = args.filter((a) => !a.startsWith('--'));
const asJson = flags.has('--json');
const color = process.stdout.isTTY && !process.env.NO_COLOR && !asJson;
const c = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const dim = c('2'), bold = c('1'), red = c('31'), green = c('32'), ember = c('38;5;208');

const HEX = /^0x[0-9a-fA-F]{40}([0-9a-fA-F]{24})?$/;
const hex = (a) => (typeof a === 'string' && /^0x[0-9a-fA-F]{40}([0-9a-fA-F]{24})?$/.test(a) ? a : null); // address or 32-byte hash
const short = (a) => (hex(a) ? `${a.slice(0, 6)}…${a.slice(-4)}` : 'unknown');
const pct = (x) => `${Math.round(x * 1000) / 10}%`;
const ago = (ts) => {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 90) return `${Math.round(s)}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
const usd = (n) => (n == null ? '—' : n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}k` : `$${n.toFixed(2)}`);

// Token names and other fields come from whoever launched the token: strip control and bidi characters
// from every string before it can reach the terminal (no escape sequences, no reordered text).
const CTRL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const clean = (v) => typeof v === 'string' ? v.replace(CTRL, '') : Array.isArray(v) ? v.map(clean)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [clean(k), clean(x)])) : v;

async function get(path) {
  const r = await fetch(API + path, { headers: { 'user-agent': `lookstar-cli/${VERSION}` }, signal: AbortSignal.timeout(90_000) });
  const body = clean(await r.json().catch(() => ({})));
  if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
  return body;
}

const HELP = `${bold('lookstar')} ${dim('v' + VERSION)}: Robinhood Chain rug watch from your terminal

  ${ember('lookstar check')} <token|pool>     LP history: how much went in, how much came out, and who took it
  ${ember('lookstar feed')} [n]               latest LP pulls and drains, with tx and wallet (default 10)
  ${ember('lookstar watch')} <pool> [pool…]   wait and alert when one of these pools loses its liquidity
  ${ember('lookstar rpc')}                    public RPC health: p50, p95, lag, errors (last 24h)
  ${ember('lookstar stats')}                  network counters

  --json   raw JSON output
  Data: ${API}  (set LOOKSTAR_API to use another server)`;

async function check(q) {
  if (!q || !HEX.test(q)) throw new Error('Give a token or pool address (0x + 40 hex) or a v4 pool id (0x + 64 hex).');
  process.stderr.write(dim('Replaying liquidity events from the chain…\n'));
  const out = await get(`/api/pool?q=${q}`);
  if (asJson) return console.log(JSON.stringify(out, null, 2));
  if (!out.pools?.length) return console.log('No pool found for that address on Robinhood Chain.');
  for (const x of out.pools) {
    const g = x.gecko || {}, p = x.pool, h = x.history || {};
    console.log('\n' + bold(g.name || p?.name || short(q)) + dim(`  ${p?.kind || ''} ${g.dex || p?.dex || ''}`));
    if (!p) { console.log(dim(`  ${x.note || 'Not supported'}`)); continue; }
    let verdict;
    if (h.error) verdict = dim(`read failed: ${h.error}`);
    else if (h.kind === 'curve') verdict = p.status === 'drained' ? red('curve drained') : dim('bonding curve');
    else if (h.ratio >= 0.5) verdict = red(`LP PULLED ${pct(h.ratio)}`);
    else if (h.ratio > 0) verdict = green(`${pct(h.ratio)} of LP removed`);
    else verdict = green('LP intact so far');
    console.log('  ' + verdict);
    if (g.liquidityUsd != null) console.log(dim('  liquidity now ') + usd(g.liquidityUsd));
    if (g.createdAt) console.log(dim('  created      ') + ago(Date.parse(g.createdAt)));
    if (h.partial) console.log(dim('  note         ') + h.partial);
    for (const e of (x.events || []).slice(0, 3)) {
      console.log(dim('  pulled by    ') + (hex(e.actor) || 'unknown') + dim(`  ${ago(e.ts)}  tx ${short(e.tx)}`));
    }
    if (p.key) console.log(dim(`  ${API}/#check  ·  pool ${p.key}`));
  }
}

async function feed(n = 10) {
  const out = await get('/api/feed');
  if (asJson) return console.log(JSON.stringify(out, null, 2));
  const ev = (out.events || []).slice(0, Math.max(1, Math.min(60, Number(n) || 10)));
  if (!ev.length) return console.log('No pulls yet.');
  for (const e of ev) {
    const name = e.poolInfo?.name || short(e.pool);
    const what = e.type === 'lp_pulled' ? red(`LP pulled ${pct(e.pct ?? 1)}`) : red('drained');
    const rep = e.actorPulls > 1 ? ember(` · ${e.actorPulls} pulls by this wallet`) : '';
    console.log(`${bold(name.padEnd(24))} ${what}  ${dim('by')} ${short(e.actor)}${rep}  ${dim(ago(e.ts))}`);
  }
  console.log(dim(`\n${API}/#feed`));
}

async function watch(keys) {
  if (!keys.length || !keys.every((k) => HEX.test(k))) throw new Error('Give one or more pool addresses or v4 pool ids.');
  if (keys.length > 20) throw new Error('Up to 20 pools at a time.');
  let since = Date.now() - 60_000;
  const seen = new Set();
  // a check puts the pool on Lookstar's watch list (fresh pools only), so the server reads it and catches a pull
  for (const k of keys) {
    try {
      const out = await get(`/api/pool?q=${k}`);
      const x = out.pools?.[0], h = x?.history || {};
      const state = !x?.pool ? 'not a supported pool' : h.ratio >= 0.5 ? `already pulled (${pct(h.ratio)})` : x.pool.status === 'watching' ? 'on watch' : `status: ${x.pool.status}`;
      console.log(`${bold(x?.gecko?.name || x?.pool?.name || short(k))}  ${dim(state)}`);
    } catch (err) { console.log(`${short(k)}  ${dim('check failed: ' + clean(String(err.message)))}`); }
  }
  console.log(`Watching ${keys.length} pool${keys.length > 1 ? 's' : ''}. Checks every 30 seconds; Ctrl+C to stop.`);
  for (;;) {
    try {
      const out = await get(`/api/alerts?pools=${keys.join(',')}&since=${since}`);
      for (const e of out.events || []) {
        if (seen.has(e.id)) continue;
        seen.add(e.id);
        since = Math.max(since, e.ts);
        const line = `${e.type === 'lp_pulled' ? 'LP PULLED' : 'DRAINED'} ${e.poolInfo?.name || short(e.pool)} by ${hex(e.actor) || 'unknown'}  tx ${hex(e.tx) || '—'}`;
        if (asJson) console.log(JSON.stringify(e)); else console.log('\x07' + red(bold(line)));
      }
    } catch (err) { process.stderr.write(dim(`(${clean(String(err.message))}; retrying)\n`)); }
    await new Promise((r) => setTimeout(r, 30_000));
  }
}

async function rpcMap() {
  const out = await get('/api/status?hours=24');
  if (asJson) return console.log(JSON.stringify(out, null, 2));
  console.log(dim('endpoint                    ok     p50     p95   lag(blocks)'));
  for (const e of out.endpoints || []) {
    const ok = e.okRate == null ? '—' : pct(e.okRate);
    console.log(`${e.name.padEnd(26)} ${ok.padStart(6)} ${String(e.p50 ?? '—').padStart(5)}ms ${String(e.p95 ?? '—').padStart(5)}ms ${String(e.lagAvg ?? '—').padStart(8)}`);
    console.log(dim(`  ${e.url}`));
  }
}

async function stats() {
  const s = await get('/api/stats');
  if (asJson) return console.log(JSON.stringify(s, null, 2));
  console.log(`${bold(s.pulls24h ?? '—')} LP pulls in 24h · ${bold(s.pullsTotal ?? '—')} total`);
  console.log(`${bold(s.poolsWatching ?? '—')} pools on watch · ${bold(s.nodesOnline ?? '—')} browser nodes online`);
}

const cmds = { check: () => check(pos[1]), feed: () => feed(pos[1]), watch: () => watch(pos.slice(1)), rpc: rpcMap, stats };
if (flags.has('--version') || flags.has('-v')) console.log(VERSION);
else if (!pos[0] || flags.has('--help') || !cmds[pos[0]]) console.log(HELP);
else cmds[pos[0]]().catch((e) => { console.error(red(clean(String(e.message)))); process.exit(1); });
