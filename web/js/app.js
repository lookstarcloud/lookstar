import { startRing } from './ring.js?v=7db3c2c5';
import { startGlass } from './glass.js?v=efa4450f';
import { startTopo } from './topo.js?v=6ceac0d9';
import { startStars } from './stars.js?v=859d4250';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '—');
const EXP = 'https://robinhoodchain.blockscout.com';
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const icon = (n, cls = 'i') => `<svg class="${cls}" aria-hidden="true"><use href="/img/icons.svg#i-${n}"></use></svg>`;
const ago = (ms) => {
  if (!ms) return '—';
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return Math.round(s) + 's ago';
  if (s < 3600) return Math.round(s / 60) + 'm ago';
  if (s < 86400) return (s / 3600).toFixed(1).replace(/\.0$/, '') + 'h ago';
  return Math.round(s / 86400) + 'd ago';
};
const age = (iso) => { const t = Date.parse(iso); if (!t) return '—'; const m = (Date.now() - t) / 60000; return m < 60 ? Math.max(1, Math.round(m)) + 'm' : (m / 60).toFixed(1).replace(/\.0$/, '') + 'h'; };
const pct = (x) => (x === null || x === undefined ? '—' : Math.round(x * 1000) / 10 + '%');
const usd = (v) => (v === null || v === undefined || !isFinite(v) ? '—' : v >= 1e6 ? '$' + (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? '$' + (v / 1e3).toFixed(1) + 'k' : '$' + v.toFixed(0));
const get = async (u) => { const r = await fetch(u, { headers: { accept: 'application/json' } }); const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || 'Request failed (' + r.status + ')'), { status: r.status }); return j; };

let toastT;
function toast(msg) { const t = $('[data-toast]'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); $('[data-welcome]') && ($('[data-welcome]').hidden = true); toastT = setTimeout(() => t.classList.remove('show'), Math.max(2200, String(msg).length * 60)); }
async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); } catch { const ta = document.createElement('textarea'); ta.value = text; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
  toast('Copied ✓');
  if (btn) { btn.classList.add('ok'); setTimeout(() => btn.classList.remove('ok'), 1200); }
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-copy]'); if (b) copy(b.dataset.copy, b); });

// ---------- scroll: progress + reveal (rect checks, no observers) ----------
const reveals = $$('.reveal');
let ticking = false;
const progressBar = document.querySelector('.progress');
function onScroll() {
  ticking = false;
  const max = document.documentElement.scrollHeight - innerHeight;
  progressBar.style.setProperty('--p', max > 0 ? (scrollY / max).toFixed(4) : 0); // on the bar only: no page-wide restyle
  for (const el of reveals) if (!el.classList.contains('in') && el.getBoundingClientRect().top < innerHeight * 0.92) el.classList.add('in');
}
addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
addEventListener('resize', onScroll, { passive: true });
onScroll();

// ---------- hero ----------
startStars($('.stars'));
const glassOn = startGlass($('.glass'));
if (!glassOn) $('.glass')?.remove();
startTopo();
const ember = startRing($('.ring'), { tube: !glassOn });

const statEls = Object.fromEntries($$('[data-stat]').map((e) => [e.dataset.stat, e]));
function setStat(k, v) { const el = statEls[k]; if (!el) return; const s = String(v); if (el.textContent !== s) { el.textContent = s; el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); } }
async function loadStats() {
  try {
    const s = await get('/api/stats');
    setStat('nodesOnline', s.nodesOnline); setStat('poolsWatching', s.poolsWatching); setStat('pulls24h', s.pulls24h);
    setStat('samples', (s.rpcSamples24h ?? 0).toLocaleString()); setStat('regionsOnline', s.regionsOnline ?? '—');
    const cap = $('[data-browsers-word]'); if (cap) cap.textContent = s.nodesOnline === 1 ? 'browser is watching' : 'browsers watching';
    totalPulls = s.pullsTotal ?? null;
    ember.setNodes(s.nodesOnline);
  } catch { /* keep last values */ }
}

// ---------- watch: feed + pools ----------
let pools = [];
let filter = 'all';
function poolName(p) {
  const img = p.base?.image ? `<img src="${esc(p.base.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="ph" aria-hidden="true">${esc((p.base?.symbol || p.name || '?').slice(0, 2))}</span>`;
  return `<span class="pname">${img}<span><b>${esc(p.name || short(p.key))}</b><span class="kind">${esc(kindLabel(p))}</span></span></span>`;
}
const kindLabel = (p) => (p.dex === 'pons-v2' ? 'pons curve' : p.dex === 'pons-v3' ? 'pons v3' : p.kind);
function renderPools() {
  const box = $('[data-tiles]');
  const note = $('[data-tiles-note]');
  if (!pools.length) { note.textContent = 'No fresh pools on watch yet. New ones arrive every minute.'; return; }
  // pulled pools first so the proof is visible, then the youngest
  const young = (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt);
  const gone = pools.filter((p) => p.status !== 'watching').sort(young);
  const live = pools.filter((p) => p.status === 'watching').sort(young);
  const uniq = (a) => a.filter((p, i) => a.findIndex((x) => x.key === p.key) === i);
  const list = uniq([...gone.slice(0, Math.max(3, 10 - live.length)), ...live]).slice(0, 10);
  box.innerHTML = list.map((p) => {
    const gone = p.status === 'pulled' || p.status === 'drained';
    const left = gone ? 0 : Math.max(0, 1 - (p.drop || 0));
    const img = p.base?.image ? `<img src="${esc(p.base.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="ini" aria-hidden="true">${esc((p.base?.symbol || p.name || '?').slice(0, 2).toUpperCase())}</span>`;
    const line = gone ? (p.status === 'pulled' ? 'LP pulled' : 'drained') : `${age(p.createdAt)} · ${p.lastAt ? Math.round(left * 100) + '% of peak' : 'first read soon'}`;
    return `<button type="button" class="tile ${gone ? 'gone' : ''}" data-check-pool="${esc(p.key)}" aria-label="Check ${esc(p.name)}: ${esc(line)}">${img}<span class="tn"><b>${esc(p.name || short(p.key))}</b><span>${esc(kindLabel(p))} · ${esc(line)}</span></span><span class="lv" aria-hidden="true"><i data-w="${gone ? 100 : (left * 100).toFixed(1)}"></i></span></button>`;
  }).join('') + '<div class="tile ph"></div>'.repeat(Math.max(0, 10 - list.length));
  $$('[data-w]', box).forEach((i) => { i.style.width = i.dataset.w + '%'; });
  const pulled = pools.filter((p) => p.status !== 'watching').length;
  const onWatch = live.length;
  note.textContent = `${onWatch} newest on watch · ${pulled} recently pulled or drained · tap one to check it`;
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-check-pool]'); if (b) { $('#q').value = b.dataset.checkPool; $('#check').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth' }); runCheck(b.dataset.checkPool).then(() => { const r = $('[data-results]'); r.tabIndex = -1; r.focus({ preventScroll: true }); }); } });

async function loadWatch() {
  try { pools = (await get('/api/watch')).pools; renderPools(); } catch { /* keep */ }
}

let seenEvents = null;
let feedFilter = 'all';
$$('[data-feed-f]').forEach((b) => b.addEventListener('click', () => {
  if (feedFilter === b.dataset.feedF) return;
  feedFilter = b.dataset.feedF;
  $$('[data-feed-f]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  seenEvents = null; // a new filter is a new list, not 'new pulls'
  $('[data-feed]').innerHTML = '<li class="empty">Loading…</li>';
  loadFeed();
}));
async function loadFeed() {
  const ol = $('[data-feed]');
  try {
    const my = feedFilter;
    const { events, pullers } = await get('/api/feed' + (my !== 'all' ? '?f=' + my : ''));
    if (my !== feedFilter) return; // a newer filter is already loading
    const pb = $('[data-pullers]');
    pb.hidden = !pullers?.length;
    if (pullers?.length) $('ol', pb).innerHTML = pullers.map((x) => `<li><a class="mono" href="${EXP}/address/${esc(x.actor)}" target="_blank" rel="noopener">${short(x.actor)}</a><b>${x.n} pulls</b><span class="mute small">last ${ago(x.last)}</span></li>`).join('');
    $('[data-feed-updated]').textContent = 'updated ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    if (!events.length) { ol.innerHTML = feedFilter === 'all' ? '<li class="empty">No pulls caught since this server started watching. The watch is live; new pools arrive every minute.</li>' : '<li class="empty">Nothing under this filter yet. New pools arrive every minute.</li>'; $('[data-more]').hidden = true; seenEvents = new Set(); return; }
    const fresh = seenEvents ? events.filter((e) => !seenEvents.has(e.id)) : [];
    // the same wallet pulling the same pair again and again becomes one card with a count
    const groups = [];
    for (const e of events) {
      const k = (e.actor || e.id) + '|' + e.pool; // same wallet, same pool
      const g = groups.find((x) => x.k === k);
      if (g) g.n++; else groups.push({ k, e, n: 1 });
    }
    ol.innerHTML = groups.map(({ e, n }) => {
      const p = e.poolInfo || {};
      const label = e.type === 'lp_pulled' ? `LP pulled ${pct(e.pct)}` : `Drained ${pct(e.pct)}`;
      const who = e.actor ? ` · by <a href="${EXP}/address/${esc(e.actor)}" target="_blank" rel="noopener">${short(e.actor)}</a>` : '';
      const tx = e.tx ? `<a class="ev-link" href="${EXP}/tx/${esc(e.tx)}" target="_blank" rel="noopener" aria-label="Open the transaction for ${esc(p.name || 'this pull')}">tx ${icon('arrow-up-right')}</a>` : '';
      return `<li class="ev ${fresh.some((f) => f.id === e.id) ? 'new' : ''}"><span class="stamp">${e.type === 'lp_pulled' ? 'pulled' : 'drained'}</span>
        <span class="ev-main"><b><button type="button" class="pbtn" data-check-pool="${esc(e.pool)}">${esc(p.name || short(e.pool))}</button>${n > 1 ? ` <span class="times">×${n}</span>` : ''}</b>
        <span>${label} · ${who ? who.slice(3) : 'wallet unknown'}${e.actorPulls > 1 ? ` <b class="rep">· ${e.actorPulls} pulls by this wallet</b>` : ''} · ${e.data?.backfill ? 'found in chain history, pulled' : 'caught'} ${ago(e.ts)}${e.seenBy ? ` · seen by ${e.seenBy} node${e.seenBy > 1 ? 's' : ''}` : ''}</span></span>${tx}</li>`;
    }).join('');
    const more = $('[data-more]');
    more.hidden = ol.classList.contains('all') || groups.length <= 12;
    $('.btn-label', more).textContent = `Show all ${groups.length} recent${totalPulls ? ` (of ${totalPulls} pulls found)` : ''}`;
    $('[data-feed-news]').textContent = fresh.length ? `${fresh.length} new pull${fresh.length > 1 ? 's' : ''} caught` : '';
    if (fresh.length) ember.burst(30);
    seenEvents = new Set(events.map((e) => e.id));
  } catch { if (!seenEvents) ol.innerHTML = '<li class="empty">Feed unavailable right now. Retrying…</li>'; }
}

$('[data-more]').addEventListener('click', (e) => {
  $('[data-feed]').classList.add('all'); e.currentTarget.hidden = true;
  const next = $('[data-feed] > li:nth-child(13)'); if (next) { next.tabIndex = -1; next.focus(); } // keep the keyboard where the new cards start
});
let totalPulls = null;
document.addEventListener('click', (e) => { const b = e.target.closest('[data-retry]'); if (b) runCheck(b.dataset.retry).then(focusResults); });

// ---------- check ----------
const STEP_ORDER = ['find', 'read', 'history', 'verdict'];
function setStep(k, cls) { const li = $(`[data-step="${k}"]`); li.classList.remove('run', 'done', 'fail'); if (cls) li.classList.add(cls); }
const wait = (ms) => new Promise((r) => setTimeout(r, reduce ? 0 : ms));
let checking = false;
async function runCheck(q) {
  q = String(q || '').trim();
  const box = $('[data-results]');
  if (!/^0x[0-9a-fA-F]{40}([0-9a-fA-F]{24})?$/.test(q)) { box.innerHTML = '<p class="err">That doesn\'t look like an address. Paste a 0x… token or pool address (42 characters) or a v4 pool id (66).</p>'; return; }
  if (checking) return;
  checking = true;
  const btn = $('[data-check-form] .btn');
  btn.classList.add('busy');
  $('[data-steps]').hidden = false;
  STEP_ORDER.forEach((k) => setStep(k, null));
  box.innerHTML = '';
  const req = get('/api/pool?q=' + encodeURIComponent(q));
  try {
    // the steps follow the real request; each advances only while it is still running
    let done = false; req.finally(() => { done = true; });
    for (const k of STEP_ORDER.slice(0, 3)) { setStep(k, 'run'); await Promise.race([wait(k === 'find' ? 700 : 900), req.catch(() => {})]); if (!done) await wait(250); setStep(k, 'done'); }
    setStep('verdict', 'run');
    const out = await req;
    await wait(250);
    setStep('verdict', 'done');
    box.innerHTML = out.pools.map(resultCard).join('') + shareBar(q, out.pools);
    rememberCheck(q, out.pools);
    setSharePath(q);
    loadWatch();
  } catch (e) {
    STEP_ORDER.forEach((k) => { const li = $(`[data-step="${k}"]`); if (!li.classList.contains('done')) setStep(k, 'fail'); });
    box.innerHTML = `<p class="err">${esc(e.message)}</p>`;
  } finally { checking = false; btn.classList.remove('busy'); }
}
function resultCard(x) {
  const g = x.gecko || {}, p = x.pool, h = x.history || {};
  if (!p) return `<article class="result"><div><h3>${esc(g.name)}</h3><p class="meta">${esc(x.note || '')}</p></div><span class="verdict na">Not supported</span></article>`;
  let verdict, cls = '';
  if (h.error) { verdict = 'Read failed'; cls = 'na'; }
  else if (h.kind === 'curve') { verdict = p.status === 'drained' ? 'Curve drained' : 'Bonding curve'; cls = p.status === 'drained' ? '' : 'na'; }
  else if (h.ratio >= 0.5) verdict = `LP pulled ${pct(h.ratio)}`;
  else if (h.ratio > 0) { verdict = `${pct(h.ratio)} removed`; cls = 'ok'; }
  else { verdict = 'LP intact so far'; cls = 'ok'; }
  const facts = [
    ['Pool type', kindLabel(p) + (g.dex ? ' · ' + esc(g.dex) : '')],
    ['Launched', g.createdAt ? age(g.createdAt) + ' ago' : '—'],
    ['Liquidity now', usd(g.liquidityUsd)],
    ['Volume 24h', usd(g.volume24h)],
  ];
  if (h.kind && h.kind !== 'curve' && !h.error) {
    facts.push(['Liquidity removed', pct(h.ratio) + ' of all ever added']);
    if (h.provider) facts.push(['First LP provider', `<a href="${EXP}/address/${esc(h.provider)}" target="_blank" rel="noopener">${short(h.provider)}</a>`]);
    if (h.actor && h.ratio >= 0.5) facts.push(['Pulled by', `<a href="${EXP}/address/${esc(h.actor)}" target="_blank" rel="noopener">${short(h.actor)}</a>`]);
    if (h.biggestTx) facts.push(['Biggest removal', `<a href="${EXP}/tx/${esc(h.biggestTx)}" target="_blank" rel="noopener">${short(h.biggestTx)}</a>`]);
    facts.push(['Blocks replayed', (h.toBlock - h.fromBlock).toLocaleString()]);
  }
  const partial = h.partial ? `<p class="note">${esc(h.partial)}</p>` : '';
  const failed = h.error ? `<p class="err">${esc(h.error)} <button type="button" class="btn ghost sm" data-retry="${esc(p.key)}">Try again</button></p>` : '';
  facts.push(['Watched by', `${p.readers || 0} node${p.readers === 1 ? '' : 's'} + server`]);
  const holders = h.kind === 'v2' && h.holders?.length && h.ratio < 0.5 ? `<div class="holders"><span class="mute">Who holds the LP now</span><ul>${h.holders.map((o) => `<li><a href="${EXP}/address/${esc(o.address)}" target="_blank" rel="noopener">${o.burned ? 'burned (' + short(o.address) + ')' : short(o.address)}</a><span>${pct(o.share)}</span></li>`).join('')}</ul></div>` : '';
  const note = h.kind === 'curve' ? `<p class="note">${esc(h.note)}</p>` : '<p class="note">Facts from chain events at the time of the check. Not a safety rating and not financial advice: liquidity that is still in can be pulled later. This pool is now on watch for 24 hours.</p>';
  const name = `<a href="https://www.geckoterminal.com/robinhood/pools/${esc(p.key)}" target="_blank" rel="noopener">${esc(g.name || p.name)}</a>`;
  const watching = myWatch().some((w) => w.key === p.key);
  return `<article class="result"><div><h3>${name}</h3><p class="meta mono">${esc(p.key)}</p><button class="btn ghost sm watch-btn" type="button" data-watch="${esc(p.key)}" data-watch-name="${esc(g.name || p.name || '')}" aria-pressed="${watching}">${watching ? 'On your watchlist' : 'Watch this pool'}</button></div><span class="verdict ${cls}">${esc(verdict)}</span>
    <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>${holders}${failed}${partial}${note}</article>`;
}
// ---------- your recent checks (this browser) ----------
function recentChecks() { try { return JSON.parse(lsGet('recent') || '[]'); } catch { return []; } }
function rememberCheck(q, list) {
  const x = (list || []).find((r) => r.pool) || {};
  const h = x.history || {};
  const name = x.gecko?.name || x.pool?.name || short(q);
  const v = h.ratio >= 0.5 ? 'pulled ' + pct(h.ratio) : h.kind && !h.error && h.kind !== 'curve' ? 'LP still in' : '';
  lsSet('recent', JSON.stringify([{ q: q.toLowerCase(), name, v, ts: Date.now() }, ...recentChecks().filter((r) => r.q !== q.toLowerCase())].slice(0, 6)));
  renderRecent();
}
function renderRecent() {
  const box = $('[data-recent]'); const list = recentChecks();
  box.hidden = !list.length;
  box.innerHTML = '<span class="mute small">your recent checks</span>' + list.map((r) => `<button type="button" class="pill-o" data-q-recent="${esc(r.q)}">${esc(r.name)}${r.v ? ` <span class="${r.v.startsWith('pulled') ? 'rc-bad' : 'rc-ok'}">· ${esc(r.v)}</span>` : ''}</button>`).join('');
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-q-recent]'); if (b) { $('#q').value = b.dataset.qRecent; runCheck(b.dataset.qRecent).then(focusResults); } });
renderRecent();

// every check gets its own link: /t/<address> opens the page on that check, with a preview that says what we know
const shareUrl = (q) => location.origin + '/t/' + q.toLowerCase();
function setSharePath(q) { try { history.replaceState(null, '', '/t/' + q.toLowerCase() + '#check'); } catch { /* */ } }
function shareBar(q, list) {
  const x = (list || []).find((r) => r.pool) || {};
  const h = x.history || {}, g = x.gecko || {};
  const name = g.name || x.pool?.name || q.slice(0, 6) + '…' + q.slice(-4);
  const line = h.ratio >= 0.5 ? `${name}: LP pulled ${pct(h.ratio)}${h.actor ? ' by ' + short(h.actor) : ''}.` : h.kind && !h.error && h.kind !== 'curve' ? `${name}: ${h.ratio > 0 ? pct(h.ratio) + ' of its LP removed so far' : 'no LP pulled yet (it still can be)'}.` : `Checked ${name} on Robinhood Chain.`;
  const text = `${line}\nCheck any Robinhood Chain token before you buy:`;
  const intent = 'https://x.com/intent/post?text=' + encodeURIComponent(text) + '&url=' + encodeURIComponent(shareUrl(q));
  return `<div class="share-bar"><span class="mute small">Share this check</span><span class="mono small share-url">${esc(shareUrl(q).replace(/^https?:\/\//, ''))}</span>
    <button type="button" class="btn ghost sm" data-copy-share="${esc(shareUrl(q))}">Copy link</button>
    <a class="btn ghost sm" href="${esc(intent)}" target="_blank" rel="noopener">Post on X</a>${x.pool && h.ratio < 0.5 && lsGet('push') !== 'on' && pushOk ? `<button type="button" class="btn primary sm" data-watch-alert="${esc(x.pool.key)}" data-watch-name="${esc(name)}">Watch + alert me</button>` : ''}</div>`;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-copy-share]'); if (!b) return;
  copy(b.dataset.copyShare, b);
});
// hero: paste and check without scrolling first
$('[data-hero-check]')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('#hq').value.trim();
  $('#q').value = v;
  $('#check').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth' });
  const hb = $('[data-hero-check] .btn'); hb.classList.add('busy');
  runCheck(v).then(focusResults).finally(() => hb.classList.remove('busy'));
});
const focusResults = () => { const r = $('[data-results]'); r.tabIndex = -1; r.focus({ preventScroll: true }); };
$('[data-check-form]').addEventListener('submit', (e) => { e.preventDefault(); runCheck($('#q').value).then(focusResults); });
$$('[data-q]').forEach((b) => b.addEventListener('click', () => { $('#q').value = b.dataset.q; runCheck(b.dataset.q).then(focusResults); }));
{ const m = /^\/t\/(0x[0-9a-fA-F]{40}(?:[0-9a-fA-F]{24})?)\/?$/.exec(location.pathname);
  if (m) { $('#q').value = m[1]; requestAnimationFrame(() => $('#check').scrollIntoView()); runCheck(m[1]).then(focusResults); } }
$('[data-q-live]').addEventListener('click', () => {
  const p = pools.find((x) => x.status === 'watching') || pools[0];
  if (!p) return toast('No pools on watch yet. Try again in a minute.');
  $('#q').value = p.key; runCheck(p.key).then(focusResults);
});

// ---------- how it works ----------
const FLOW = [
  ['Your tab makes a key', 'Your browser makes a P-384 key pair. The private half never leaves this browser, not even to us. The node id is a hash of the public half.', 'POST /api/node/hello\n{ "pub": "BL7x…", "tz": "Asia/Jakarta" }\n→ { "id": "a8b1334cb52e6873d413" }'],
  ['It reads fresh pools', 'Every 20 seconds it gets up to 4 pools, preferring ones under an hour old, times all 3 public RPCs, and reads each pool with the same probe.js the server runs. Raw answers go back signed, so a node can\'t "interpret" its way to a fake number.', 'eth_call StateView.getLiquidity(poolId)\neth_blockNumber ×3  → 256ms · 32ms · 192ms\nsig = ECDSA-P384(SHA-384, payload)'],
  ['The server checks the chain', 'If a reading falls 40% under the server\'s own peak, the server reads the pool itself and replays every add and remove of liquidity since launch.', 'v2: LP Transfer → 0x0 burns\nv3: Mint / Burn events\nv4: PoolManager ModifyLiquidity(id)\nremoved ÷ added ≥ 50% → pulled'],
  ['What you get', 'Only that server check writes to the feed: the pool, how much was taken, the transaction, and the wallet that sent it. Anyone can read it at /api/feed.', '{ "type": "lp_pulled", "pct": 0.9999,\n  "tx": "0x5239…83cc", "actor": "0x2ac0…82f8" }'],
];
let flowK = 0, flowAuto = !reduce, flowT;
function showFlow(k) {
  flowK = k;
  $$('.stair-card').forEach((b, i) => { b.classList.toggle('on', i === k); b.setAttribute('aria-pressed', String(i === k)); });
  const [t, p, code] = FLOW[k];
  $('[data-flow-detail]').innerHTML = `<div><h3>${esc(t)}</h3><p>${esc(p)}</p></div><pre>${esc(code)}</pre>`;
}
$$('.stair-card').forEach((b) => b.addEventListener('click', () => { flowAuto = false; clearInterval(flowT); showFlow(Number(b.dataset.k)); }));
showFlow(0);
if (flowAuto) flowT = setInterval(() => { const r = $('#how').getBoundingClientRect(); if (flowAuto && r.top < innerHeight && r.bottom > 0) showFlow((flowK + 1) % FLOW.length); }, 3800);

// ---------- RPC map ----------
const COLORS = { official: '#ff6b1f', drpc: '#f4ede5', publicnode: '#a39587' };
let rpcs = [];
async function loadStatus() {
  try {
    const s = await get('/api/status');
    rpcs = s.endpoints;
    const best = s.endpoints.filter((e) => e.p50 !== null && (e.okRate ?? 0) >= 0.9).sort((a, b) => a.p50 - b.p50)[0];
    const ranked = s.endpoints.filter((e) => e.p50 !== null).sort((a, b) => a.p50 - b.p50);
    const fast = ranked[0], slow = ranked[ranked.length - 1];
    const nm = (e) => e.name.replace(' (official)', '');
    if (fast && slow && fast !== slow) {
      $('[data-mega-slow]').textContent = slow.p50 + 'ms'; $('[data-mega-fast]').textContent = fast.p50 + 'ms';
      $('[data-mega-cap]').textContent = `median response: ${nm(slow)} (slowest) vs ${nm(fast)} (fastest), ${ranked.reduce((n, e) => n + e.samples, 0).toLocaleString()} samples`;
      $('[data-bar-fast-v]').textContent = fast.p50 + 'ms'; $('[data-bar-slow-v]').textContent = slow.p50 + 'ms';
      $('[data-bar-fast-n]').textContent = nm(fast); $('[data-bar-slow-n]').textContent = nm(slow);
      $('[data-bar-fast]').style.height = Math.max(6, (fast.p50 / slow.p50) * 82) + '%';
      $('[data-bar-slow]').style.height = '82%';
      $('[data-bar-x]').textContent = (slow.p50 / fast.p50).toFixed(1) + '×';
    }
    $('[data-rpc-cards]').innerHTML = s.endpoints.map((e) => `<article class="panel rpc-card ${best && e.id === best.id ? 'best' : ''}">
      <h3>${esc(e.name)}</h3><p class="url">${esc(e.url.replace('https://', ''))}</p>
      <p class="big">${e.p50 ?? '—'}<small> ms median</small></p>
      <dl class="kv"><dt>p95</dt><dd>${e.p95 ?? '—'}${e.p95 ? ' ms' : ''}</dd><dt>Answered</dt><dd>${e.okRate === null ? '—' : pct(e.okRate)}</dd>
      <dt>Blocks behind</dt><dd>${e.lagAvg ?? '—'}</dd><dt>429s</dt><dd>${e.err429}</dd><dt>Samples</dt><dd>${e.samples.toLocaleString()}</dd><dt>From</dt><dd>${e.nodes} source${e.nodes === 1 ? '' : 's'}</dd></dl></article>`).join('');
    // hourly sparkline
    const svg = $('[data-spark]');
    const thin = s.hourly.filter((h) => s.endpoints.some((e) => h[e.id] !== null)).length < 4;
    const hrs = thin && s.recent ? s.recent : s.hourly; const vals = hrs.flatMap((h) => s.endpoints.map((e) => h[e.id]).filter((v) => v !== null));
    const max = Math.max(200, ...vals) * 1.1;
    const X = (i) => (i / Math.max(1, hrs.length - 1)) * 600, Y = (v) => 150 - (v / max) * 140;
    let out = [0.25, 0.5, 0.75].map((f) => `<line class="grid" x1="0" x2="600" y1="${150 - f * 140}" y2="${150 - f * 140}"/>`).join('');
    for (const e of s.endpoints) {
      let d = '', pen = false;
      hrs.forEach((h, i) => { const v = h[e.id]; if (v === null || v === undefined) { pen = false; return; } d += `${pen ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(v).toFixed(1)} `; pen = true; });
      if (d) out += `<path class="s" d="${d}" stroke="${COLORS[e.id]}"${e.id === 'publicnode' ? ' stroke-dasharray="5 5"' : ''}/>`;
      if (hrs.length < 40) hrs.forEach((h, i) => { const v = h[e.id]; if (v !== null && v !== undefined) out += `<circle cx="${X(i).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="3" fill="${COLORS[e.id]}"/>`; });
    }
    svg.innerHTML = out;
    $('[data-legend]').innerHTML = s.endpoints.map((e) => `<span class="c-${e.id}">${esc(e.name.replace(' (official)', ''))}</span>`).join('') + `<span class="mute">${thin ? '10-min' : 'hourly'} · max ${Math.round(max)}ms</span>`;
    const nameOf = Object.fromEntries(s.endpoints.map((e) => [e.id, e.name.replace(' (official)', '')]));
    $('[data-regions]').innerHTML = s.regions.length ? s.regions.map((r) => {
      const b = r.per.find((x) => x.id === r.best);
      return `<tr><td>${esc(r.region.replace(/_/g, ' '))}</td><td class="mono">${b ? esc(nameOf[b.id]) + ' · ' + b.p50 + 'ms' : '—'}</td><td class="r mono">${r.samples.toLocaleString()}</td></tr>`;
    }).join('') : '<tr><td colspan="3" class="empty">No samples yet.</td></tr>';
  } catch { /* keep */ }
}
// this tab's own measurement
let mine = null;
async function measureHere() {
  if (!rpcs.length) { try { rpcs = (await get('/api/config')).rpcs; } catch { return; } }
  const res = await Promise.all(rpcs.map(async (e) => {
    const t0 = performance.now();
    try { const r = await fetch(e.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}', signal: AbortSignal.timeout(6000) }); const j = await r.json(); if (!j.result) throw 0; return { e, ms: Math.round(performance.now() - t0) }; }
    catch { return { e, ms: null }; }
  }));
  const ok = res.filter((x) => x.ms !== null).sort((a, b) => a.ms - b.ms);
  mine = ok[0]?.e ?? null;
  $('[data-you]').textContent = ok.length ? 'This tab: ' + res.map((x) => `${x.e.name.replace(' (official)', '')} ${x.ms ?? '✕'}${x.ms !== null ? 'ms' : ''}`).join(' · ') : 'This tab could not reach any public RPC.';
  $('[data-add-rpc]').disabled = !mine; $('[data-copy-rpc]').disabled = !mine;
  if (mine) $('[data-add-rpc] .btn-label').textContent = 'Add ' + mine.name.replace(' (official)', '') + ' to wallet';
}
$('[data-copy-rpc]').addEventListener('click', (e) => mine && copy(mine.url, e.currentTarget));
$('[data-add-rpc]').addEventListener('click', async (ev) => {
  const btn = ev.currentTarget;
  if (!mine) return;
  if (!window.ethereum) return toast('No browser wallet found. Copy the URL instead.');
  btn.classList.add('busy');
  try {
    await window.ethereum.request({ method: 'wallet_addEthereumChain', params: [{ chainId: '0x1237', chainName: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: [mine.url], blockExplorerUrls: [EXP] }] });
    toast('Sent to your wallet ✓');
  } catch (e) { toast(e?.code === 4001 ? 'Cancelled in wallet.' : 'Your wallet refused. Copy the URL and add it by hand.'); }
  finally { btn.classList.remove('busy'); }
});

// ---------- node ----------
let worker = null, nodeOn = false, nodeId = null, reads = 0;
const logEl = $('[data-log]');
function log(text, cls = '') {
  const li = document.createElement('li');
  li.innerHTML = `<span class="t">${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span><span class="${cls}">${esc(text)}</span>`;
  logEl.append(li);
  while (logEl.children.length > 120) logEl.firstChild.remove();
  logEl.scrollTop = logEl.scrollHeight;
}
const setN = (k, v) => { const el = $(`[data-n="${k}"]`); if (el) el.textContent = v; };
function syncToggles() {
  document.body.classList.toggle('node-on', nodeOn);
  $$('[data-node-toggle]').forEach((b) => b.setAttribute('aria-pressed', String(nodeOn)));
  $('.node-pill .pill-label').textContent = nodeOn ? 'node on' : 'node off';
  $('.hero-cta [data-node-toggle] .btn-label').textContent = nodeOn ? 'Watching · stop' : 'Start a node';
  $('.split-r [data-node-toggle] .btn-label').textContent = nodeOn ? 'This tab is watching · stop' : 'Start a node in this tab';
  $('.power').setAttribute('aria-label', nodeOn ? 'Stop node' : 'Start node');
  setN('status', nodeOn ? 'Watching' : 'Off');
}
async function refreshMe() {
  if (!nodeId) return;
  try { const m = await get('/api/node/me?id=' + nodeId); setN('points', m.points.toLocaleString()); setN('rank', '#' + m.rank); if (m.wallet && !window.__linking) $('[data-link-status]').textContent = 'Linked to ' + short(m.wallet); renderProgress(m); } catch { /* */ }
}
function onWorker(ev) {
  const m = ev.data || {};
  if (m.type === 'hello') { nodeId = m.id; setN('id', m.id.slice(0, 10)); log('Registered. Node id ' + m.id + ' (hash of this tab\'s public key).', 'hot'); refreshMe(); }
  else if (m.type === 'work') log(m.pools.length ? `Got ${m.pools.length} pool${m.pools.length > 1 ? 's' : ''}: ${m.pools.map((p) => p.name).join(', ')}` : 'No pools to read this round. Timing RPCs only.');
  else if (m.type === 'rpc') log('RPC  ' + m.rpc.map((r) => `${r.rpc} ${r.ok ? r.ms + 'ms' : '✕ ' + r.code}`).join(' · '));
  else if (m.type === 'report') { reads += m.reads; setN('reads', reads.toLocaleString()); log(`Signed report accepted: +${m.points + (m.bonus || 0)} points${m.counted === false ? ' (another node on your network gets the online minutes)' : ''}${m.badges?.length ? ' · new badge: ' + m.badges.map((b) => b.replace(/_/g, ' ')).join(', ') : ''}`, 'hot'); if (m.badges?.length) toast('New badge: ' + m.badges.map((b) => b.replace(/_/g, ' ')).join(', ')); ember.burst(14); refreshMe(); loadStats(); }
  else if (m.type === 'error') log(`${m.message}. Retrying in ${m.retryIn}s.`, 'bad');
  else if (m.type === 'stopped') log('Stopped. Nothing runs until you press start again.');
  else if (m.type === 'linkMessage') signLink(m);
  else if (m.type === 'linked') { $('[data-link-status]').textContent = 'Linked to ' + short(m.wallet); toast('Wallet linked ✓'); $('[data-link]').classList.remove('busy'); }
  else if (m.type === 'linkError') { toast(m.message); $('[data-link]').classList.remove('busy'); }
}
function startNode() {
  if (!worker) {
    try { worker = new Worker('/js/node-worker.js?v=0d23e053', { type: 'module' }); } catch { toast('This browser can\'t run a node (module workers unsupported).'); return; }
    worker.onmessage = onWorker;
    worker.onerror = () => log('The node stopped with an error. Reload to try again.', 'bad');
  }
  worker.postMessage({ cmd: 'start', tz: Intl.DateTimeFormat().resolvedOptions().timeZone, ref: lsGet('ref') });
  nodeOn = true; syncToggles();
  log('Starting…');
  try { localStorage.setItem('node', 'on'); } catch { /* */ }
}
function stopNode() {
  worker?.postMessage({ cmd: 'stop' });
  nodeOn = false; syncToggles();
  try { localStorage.setItem('node', 'off'); } catch { /* */ }
}
$$('[data-node-toggle]').forEach((b) => b.addEventListener('click', () => (nodeOn ? stopNode() : startNode())));
// you turned it on before: keep watching after a reload
{ const r = new URLSearchParams(location.search).get('ref'); try { if (/^[0-9a-f]{12}$/.test(r || '') && !localStorage.getItem('ref')) localStorage.setItem('ref', r); } catch { /* */ } }
try { if (localStorage.getItem('node') === 'on') startNode(); } catch { /* */ }

let linkWallet = null;
$('[data-link]').addEventListener('click', async (ev) => {
  if (!nodeOn || !nodeId) return toast('Start your node first.');
  if (!window.ethereum) return toast('No browser wallet found.');
  const btn = ev.currentTarget; btn.classList.add('busy');
  try {
    const [acct] = await window.ethereum.request({ method: 'eth_requestAccounts' });
    linkWallet = acct;
    worker.postMessage({ cmd: 'linkMessage', wallet: acct });
  } catch { btn.classList.remove('busy'); toast('Cancelled in wallet.'); }
});
async function signLink(m) {
  try {
    const hex = '0x' + [...new TextEncoder().encode(m.msg)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const walletSig = await window.ethereum.request({ method: 'personal_sign', params: [hex, linkWallet] });
    worker.postMessage({ cmd: 'link', wallet: linkWallet, ts: m.ts, msg: m.msg, walletSig });
  } catch { $('[data-link]').classList.remove('busy'); toast('Cancelled in wallet.'); }
}

// ---------- board ----------
async function loadBoard() {
  try {
    const { rows } = await get('/api/leaderboard');
    $('[data-board]').innerHTML = rows.length ? rows.map((r) => `<tr><td class="mono">${r.rank}</td><td class="mono">${r.online ? '<span class="live-dot inline" role="img" aria-label="online"></span>' : ''}${esc(r.who)}${r.nodes > 1 ? ` <span class="mute">· ${r.nodes} nodes</span>` : ''}</td>
      <td class="r mono">${r.points.toLocaleString()}</td><td class="r mono">${r.hours}</td><td class="r mono">${r.reads.toLocaleString()}</td></tr>`).join('')
      : '<tr><td colspan="5" class="empty">No points yet. Start a node and you\'re first.</td></tr>';
  } catch { /* */ }
}

// ---------- polling (slower when the tab is hidden) ----------
const every = (fn, ms) => { fn(); setInterval(() => { if (!document.hidden) fn(); }, ms); };
const always = (fn, ms) => { fn(); setInterval(fn, ms); }; // for alerts: they matter most when you're on another tab
every(loadStats, 10_000);
every(loadWatch, 20_000);
every(loadFeed, 15_000);
every(loadStatus, 60_000);
every(loadBoard, 30_000);
measureHere(); setInterval(() => { if (!document.hidden) measureHere(); }, 120_000);


// ---------- progress: streak, badges, eyewitness, invites ----------
function renderProgress(m) {
  const p = m.progress; if (!p) return;
  $('[data-prog]').hidden = false;
  $('[data-p-streak]').textContent = p.streak;
  $('[data-p-today]').textContent = p.todayMinutes >= p.streakMin ? 'today counts ✓' : `${p.todayMinutes}/${p.streakMin} min today`;
  $('[data-p-bar]').style.width = Math.min(100, (p.todayMinutes / p.streakMin) * 100) + '%';
  $('[data-p-days]').innerHTML = p.days.map((d) => `<i class="${d.minutes >= p.streakMin ? 'full' : d.minutes ? 'part' : ''}" title="${d.day}: ${d.minutes} min"></i>`).join('');
  $('[data-p-bcount]').textContent = `${p.badges.filter((b) => b.at).length}/${p.badges.length}`;
  $('[data-p-badges]').innerHTML = p.badges.map((b) => `<li class="${b.at ? 'on' : ''}" title="${esc(b.desc)} (+${b.points} points)">${esc(b.name)}</li>`).join('');
  $('[data-p-witness]').textContent = p.witnessedCount ? `Eyewitness to ${p.witnessedCount} pull${p.witnessedCount > 1 ? 's' : ''}: ${p.witnessed.slice(0, 3).map((w) => w.name || short(w.pool)).join(', ')}.` : 'Eyewitness: when a pool your node was reading gets pulled, you get the credit here.';
  $('[data-p-invited]').textContent = p.invited ? `${p.invited} invited · +${p.refPoints} pts` : '';
  $('[data-p-invite]').value = `${location.origin}/?ref=${m.refCode}`;
}
$('[data-p-copy]').addEventListener('click', async () => { if (!$('[data-p-invite]').value) return toast('Start your node first: your invite link appears here.'); try { await navigator.clipboard.writeText($('[data-p-invite]').value); toast('Invite link copied ✓'); } catch { toast('Copy failed. Select the link and copy it.'); } });

// ---------- watchlist (this browser) ----------
function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch { /* */ } }
function myWatch() { try { return JSON.parse(lsGet('watchlist') || '[]'); } catch { return []; } }
function setWatch(list) { const v = JSON.stringify(list.slice(-20)); lsSet('watchlist', v); if (lsGet('watchlist') !== v) toast('This browser blocks site storage, so the watchlist can\'t be saved.'); renderWatch(); }
let watchState = new Map();
function renderWatch() {
  const list = myWatch();
  $('[data-mywatch]').classList.toggle('empty-state', !list.length);
  if (!list.length) { $('[data-mywatch-n]').textContent = ''; $('[data-mw-list]').innerHTML = '<li class="mw-empty">Check any token above, then press <b>Watch this pool</b>. If its LP gets pulled, this page (or the extension) tells you who did it.</li>'; return; }
  $('[data-mywatch-n]').textContent = `${list.length}/20`;
  $('[data-mw-list]').innerHTML = list.map((w) => {
    const st = watchState.get(w.key);
    const bad = st && st.status !== 'watching';
    return `<li><button type="button" class="pbtn" data-check-pool="${esc(w.key)}">${esc(w.name || short(w.key))}</button><span class="mw-st ${bad ? 'bad' : ''}">${!st ? 'on watch' : st.status === 'pulled' ? 'LP pulled' : st.status === 'drained' ? 'drained' : st.status === 'watching' ? 'liquidity still in' : 'watch ended · check again'}</span><button type="button" class="mw-rm" data-unwatch="${esc(w.key)}" aria-label="Stop watching ${esc(w.name)}">×</button></li>`;
  }).join('');
  $$('[data-watch]').forEach((b) => { const on = list.some((w) => w.key === b.dataset.watch); b.setAttribute('aria-pressed', String(on)); b.textContent = on ? 'On your watchlist' : 'Watch this pool'; });
  const pushOn = lsGet('push') === 'on';
  $('[data-notify]').hidden = pushOn || !pushOk;
  $('[data-push-off]').hidden = !pushOn;
  $('[data-mw-note]').textContent = pushOn ? 'Alerts on: you get a notification within minutes when a pool on this list is pulled, even with this tab closed (the browser must be running).' : !pushOk ? 'This browser can\'t send alerts with the tab closed. Keep this tab open, or use the extension.' : 'One click, no signup. Your browser gets a notification within minutes of a pull on this list.';
  if (pushOn) syncPush();
}
document.addEventListener('click', (e) => {
  const w = e.target.closest('[data-watch]');
  if (w) {
    const list = myWatch();
    if (list.some((x) => x.key === w.dataset.watch)) setWatch(list.filter((x) => x.key !== w.dataset.watch));
    else { setWatch([...list, { key: w.dataset.watch, name: w.dataset.watchName }]); toast('On your watchlist. You\'ll hear about it if the LP is pulled.'); checkAlerts(); }
  }
  const u = e.target.closest('[data-unwatch]');
  if (u) setWatch(myWatch().filter((x) => x.key !== u.dataset.unwatch));
});
// ---------- push alerts (work with the tab closed) ----------
const pushOk = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const b64u = (s) => { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)); return Uint8Array.from(b, (c) => c.charCodeAt(0)); };
const post = async (u, body) => { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Request failed (' + r.status + ')'); return j; };
let syncT, synced = '';
function syncPush() {
  const sig = myWatch().map((w) => w.key).join(',');
  if (sig === synced) return; // only when the list changed (and once per page load)
  synced = sig;
  clearTimeout(syncT);
  syncT = setTimeout(async () => {
    try {
      const reg = await navigator.serviceWorker.getRegistration('/');
      const sub = await reg?.pushManager.getSubscription();
      if (!sub) { lsSet('push', ''); renderWatch(); return; }
      await post('/api/push/subscribe', { sub: sub.toJSON(), pools: myWatch().map((w) => w.key) });
    } catch { synced = ''; /* the next render retries */ }
  }, 600);
}
async function enablePush() {
  const btn = $('[data-notify]');
  btn.classList.add('busy'); btn.disabled = true;
  try { await enablePushInner(); } finally { btn.classList.remove('busy'); btn.disabled = false; }
}
async function enablePushInner() {
  if (!pushOk) return toast('This browser can\'t do background alerts. Keep this tab open, or use the extension.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return toast('Notifications are blocked for this site in your browser settings.');
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
    const { pushKey } = await get('/api/config');
    const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(pushKey) });
    await post('/api/push/subscribe', { sub: sub.toJSON(), pools: myWatch().map((w) => w.key) });
    lsSet('push', 'on');
    toast('Alerts on ✓ You\'ll hear about it even with this tab closed.');
  } catch (e) {
    const brave = navigator.brave && await navigator.brave.isBrave?.().catch(() => false);
    toast(brave ? 'Brave: turn on "Use Google services for push messaging" in brave://settings/privacy, then try again.' : 'Couldn\'t turn on alerts: ' + (e.message || 'push service unavailable'));
  }
  renderWatch();
}
async function disablePush() {
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = await reg?.pushManager.getSubscription();
    if (sub) { await post('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
  } catch { /* */ }
  lsSet('push', ''); toast('Alerts off.'); renderWatch();
}
$('[data-notify]').addEventListener('click', enablePush);
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-watch-alert]'); if (!b) return;
  if (!myWatch().some((w) => w.key === b.dataset.watchAlert)) setWatch([...myWatch(), { key: b.dataset.watchAlert, name: b.dataset.watchName }]);
  await enablePush();
  if (lsGet('push') === 'on') b.remove();
});
$('[data-push-off]').addEventListener('click', disablePush);
async function checkAlerts() {
  const list = myWatch(); if (!list.length) return;
  const since = Math.max(Number(lsGet('alertsSince')) || 0, Date.now() - 10 * 60_000); // never replay old pulls as new
  try {
    const r = await get(`/api/alerts?pools=${list.map((w) => w.key).join(',')}&since=${since}`);
    watchState = new Map(r.pools.map((p) => [p.key, p]));
    let newest = since;
    for (const ev of r.events) {
      newest = Math.max(newest, ev.ts);
      const name = ev.poolInfo?.name || list.find((w) => w.key === ev.pool)?.name || 'A pool you watch';
      const text = `${ev.type === 'lp_pulled' ? 'LP pulled' : 'Drained'}: ${name}, ${Math.round((ev.pct || 0) * 100)}% gone${ev.actor ? ' by ' + short(ev.actor) : ''}`;
      toast(text);
      if (lsGet('push') !== 'on' && 'Notification' in window && Notification.permission === 'granted') { try { new Notification(text, { body: 'This pool is on your watchlist.', icon: '/img/apple-touch-icon.png', tag: 'ev' + ev.id }); } catch { /* */ } }
    }
    lsSet('alertsSince', String(Math.max(newest, Date.now() - 60_000)));
    renderWatch();
  } catch { /* try again next round */ }
}
renderWatch();
always(checkAlerts, 30_000);

// ---------- links that arrive with the URL ----------
const qs = new URLSearchParams(location.search);
// invites: remember who sent you (a 12-hex invite code); used once, when this browser's node registers
/* invite saved earlier, before the node can auto-start */
// a desktop alert opens /?q=<pool>#check
if (/^0x[0-9a-fA-F]{40}([0-9a-fA-F]{24})?$/.test(qs.get('q') || '')) { $('#q').value = qs.get('q'); runCheck(qs.get('q')); }
// the extension signed a link request; your wallet signs the same text here
const L = { id: qs.get('link'), wallet: (qs.get('wallet') || '').toLowerCase(), ts: Number(qs.get('ts')), sig: qs.get('sig') };
if (/^[0-9a-f]{20}$/.test(L.id || '') && /^0x[0-9a-f]{40}$/.test(L.wallet) && Number.isFinite(L.ts) && L.sig) {
  const status = $('[data-link-status]');
  // anyone can craft this URL, so the person must prove the request came from THEIR extension: its popup shows the code
  const code = L.id.slice(-4).toUpperCase();
  window.__linking = true;
  status.textContent = `An extension node wants to link to ${short(L.wallet)}. Only continue if YOU pressed Link in your own extension: type the 4-character code its popup shows.`;
  const btn = $('[data-link]');
  btn.querySelector('.btn-label').textContent = 'Sign to link the extension node';
  const codeIn = Object.assign(document.createElement('input'), { className: 'link-code', maxLength: 4, placeholder: 'CODE', spellcheck: false, autocomplete: 'off' });
  codeIn.setAttribute('aria-label', 'Code shown in your extension popup');
  btn.before(codeIn);
  codeIn.focus({ preventScroll: true });
  btn.addEventListener('click', async (ev) => {
    ev.stopImmediatePropagation();
    const typed = codeIn.value.trim().toUpperCase();
    if (typed !== code) return toast('That code does not match. If you did not start this from your own extension, close this page.');
    if (!window.ethereum) return toast('No browser wallet found.');
    btn.classList.add('busy');
    try {
      const [acct] = await window.ethereum.request({ method: 'eth_requestAccounts' });
      if (acct.toLowerCase() !== L.wallet) throw new Error(`Switch your wallet to ${short(L.wallet)} first.`);
      const msg = `Link my browser node to this wallet.\nSite: ${location.host}\nNode: ${L.id}\nWallet: ${L.wallet}\nTime: ${L.ts}`;
      const hex = '0x' + [...new TextEncoder().encode(msg)].map((b) => b.toString(16).padStart(2, '0')).join('');
      const walletSig = await window.ethereum.request({ method: 'personal_sign', params: [hex, acct] });
      const r = await fetch('/api/node/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: L.id, wallet: L.wallet, ts: L.ts, nodeSig: L.sig, walletSig }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Link failed.');
      status.textContent = 'Extension node linked to ' + short(L.wallet) + ' ✓';
      toast('Extension node linked ✓');
      history.replaceState(null, '', location.pathname + '#node');
      window.__linking = false;
      btn.querySelector('.btn-label').textContent = 'Linked ✓';
      btn.disabled = true;
      codeIn.remove();
    } catch (e) { toast(e?.code === 4001 ? 'Cancelled in wallet.' : e.message); }
    finally { btn.classList.remove('busy'); }
  }, { capture: true });
}

// ---------- the logo watches you ----------
(() => {
  const mk = $('.live-mark'); if (!mk || reduce) return;
  const pupil = mk.querySelector('.pupil');
  let tx = 0, ty = 0, x = 0, y = 0, raf = 0;
  const step = () => { x += (tx - x) * 0.2; y += (ty - y) * 0.2; pupil.style.setProperty('--px', x.toFixed(2) + 'px'); pupil.style.setProperty('--py', y.toFixed(2) + 'px'); raf = Math.abs(tx - x) + Math.abs(ty - y) > 0.02 ? requestAnimationFrame(step) : 0; };
  addEventListener('pointermove', (e) => {
    const r = mk.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    const d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 260);
    tx = (dx / d) * 6 * k; ty = (dy / d) * 2.6 * k; // in SVG units: the almond is wide and short
    if (!raf) raf = requestAnimationFrame(step);
  }, { passive: true });
})();

// ---------- since your last visit ----------
{
  const last = Number(lsGet('lastVisit')) || 0;
  const mark = () => lsSet('lastVisit', String(Date.now()));
  mark(); setInterval(mark, 60_000);
  if (last && Date.now() - last > 30 * 60_000) (async () => {
    try {
      const watch = myWatch();
      const [s, mine] = await Promise.all([get('/api/since?ts=' + last), watch.length ? get(`/api/alerts?pools=${watch.map((w) => w.key).join(',')}&since=${last}`) : { events: [] }]);
      if (!s.pulls && !mine.events.length) return;
      const box = $('[data-welcome]');
      $('[data-welcome-ago]', box).textContent = ago(last);
      $('[data-welcome-n]', box).textContent = mine.events.length ? `${mine.events.length} pull${mine.events.length > 1 ? 's' : ''} on your watchlist · ${s.pulls.toLocaleString()} on the chain` : `${s.pulls.toLocaleString()} LP pull${s.pulls === 1 ? '' : 's'} caught on Robinhood Chain`;
      const seenN = new Set();
      const rows = [...mine.events.slice(0, 3).map((e) => ({ pool: e.pool, name: e.poolInfo?.name, pct: e.pct, mine: true })), ...s.top.map((t) => ({ pool: t.pool, name: t.name, pct: t.pct, usd: t.liqStart }))]
        .filter((x) => { const k = x.name || x.pool; if (seenN.has(k)) return false; seenN.add(k); return true; }).slice(0, 4);
      $('[data-welcome-list]', box).innerHTML = rows.map((r) => `<li><button type="button" class="pbtn" data-check-pool="${esc(r.pool)}">${esc(r.name || short(r.pool))}</button><span>${r.mine ? 'on your list · ' : ''}${r.usd ? 'started with ' + usd(r.usd) + ' · ' : ''}${pct(r.pct)} pulled</span></li>`).join('');
      box.hidden = false;
    } catch { /* quiet */ }
  })();
  $('[data-welcome-x]').addEventListener('click', () => { $('[data-welcome]').hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('[data-welcome]').hidden = true; });
  $('[data-welcome-go]').addEventListener('click', () => { $('[data-welcome]').hidden = true; });
  document.addEventListener('click', (e) => { if (e.target.closest('[data-welcome] [data-check-pool]')) $('[data-welcome]').hidden = true; });
}
