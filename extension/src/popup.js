import { BASE, BRAND } from './config.js';
const $ = (s) => document.querySelector(s);
const S = chrome.storage.local;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');
const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? s + 's ago' : s < 3600 ? Math.round(s / 60) + 'm ago' : Math.round(s / 3600) + 'h ago'; };

$('[data-brand]').textContent = BRAND.toUpperCase();
document.title = BRAND;
$('[data-site]').href = BASE;

async function render() {
  const st = { on: true, watch: [], log: [], ...(await S.get(null)) };
  const sw = $('[data-toggle]');
  sw.setAttribute('aria-pressed', String(st.on));
  sw.querySelector('.sw-label').textContent = st.on ? 'ON' : 'OFF';
  $('[data-state]').textContent = !st.on ? 'Paused. Nothing runs until you switch it on.'
    : st.lastErr && (!st.lastOk || Date.now() - st.lastOk > 90_000) ? 'Problem: ' + st.lastErr
    : st.lastOk ? `Watching Robinhood Chain · last report ${ago(st.lastOk)}` : 'Starting…';
  $('[data-state]').className = 'state ' + (st.on && st.lastOk && Date.now() - st.lastOk < 90_000 ? 'live' : '');
  const me = st.me, p = me?.progress;
  $('[data-v="points"]').textContent = me ? me.points.toLocaleString() : '—';
  $('[data-v="rank"]').textContent = me ? '#' + me.rank : '—';
  $('[data-v="streak"]').textContent = p ? p.streak : '—';
  if (p) {
    const pct = Math.min(100, (p.todayMinutes / p.streakMin) * 100);
    $('[data-today-bar]').style.width = pct + '%';
    $('[data-today]').textContent = p.todayMinutes >= p.streakMin ? `Today counts for your streak (${p.todayMinutes} min online)` : `${p.todayMinutes} of ${p.streakMin} min today for your streak`;
    $('[data-days]').innerHTML = p.days.map((d) => `<i class="${d.minutes >= p.streakMin ? 'full' : d.minutes ? 'part' : ''}" title="${d.day}: ${d.minutes} min"></i>`).join('');
    const held = p.badges.filter((b) => b.at).length;
    $('[data-bcount]').textContent = `${held}/${p.badges.length}`;
    $('[data-badges]').innerHTML = p.badges.map((b) => `<li class="${b.at ? 'on' : ''}" title="${esc(b.desc)} (+${b.points})">${esc(b.name)}</li>`).join('');
    $('[data-witness]').textContent = p.witnessedCount ? `Eyewitness to ${p.witnessedCount} pull${p.witnessedCount > 1 ? 's' : ''}: ${p.witnessed.slice(0, 3).map((w) => w.name).join(', ')}` : 'When a pool your node was reading gets pulled, it shows up here.';
    $('[data-invite]').value = `${BASE}/?ref=${me.refCode}`;
    if (me.wallet) $('[data-linked]').textContent = 'Linked to ' + short(me.wallet);
  }
  $('[data-id]').textContent = st.id ? `node ${st.id.slice(0, 10)} · code ${st.id.slice(-4).toUpperCase()}` : '';
  $('[data-refrow]').hidden = !!st.ref || (st.me && Date.now() - st.me.created > 86_400_000);
  $('[data-radar]').checked = !!st.radar;
  const ws = new Map((st.watchState || []).map((x) => [x.key, x]));
  $('[data-wcount]').textContent = st.watch.length ? `${st.watch.length}/20` : '';
  $('[data-wl]').innerHTML = st.watch.map((w) => {
    const s = ws.get(w.key);
    const tag = !s ? 'watching' : s.status === 'pulled' ? 'LP pulled' : s.status === 'drained' ? 'drained' : 'liquidity in';
    return `<li><span class="nm">${esc(w.name)}</span><span class="tg ${s && s.status !== 'watching' ? 'bad' : ''}">${tag}</span><button type="button" data-rm="${esc(w.key)}" aria-label="Remove ${esc(w.name)}">×</button></li>`;
  }).join('');
  $('[data-log]').innerHTML = st.log.slice().reverse().map((l) => `<li class="${l.cls}"><time>${new Date(l.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>${esc(l.text)}</li>`).join('');
}

$('[data-toggle]').addEventListener('click', async () => {
  const { on = true } = await S.get('on');
  await chrome.runtime.sendMessage({ cmd: 'toggle', on: !on });
  render();
});
$('[data-radar]').addEventListener('change', (e) => S.set({ radar: e.target.checked }));
$('[data-add]').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('[data-q]').value.trim().toLowerCase();
  const hint = $('[data-hint]');
  if (!/^0x[0-9a-f]{40}([0-9a-f]{24})?$/.test(q)) { hint.textContent = 'Paste a token address, pool address or v4 pool id.'; return; }
  hint.textContent = 'Looking it up on Robinhood Chain…';
  try {
    const r = await fetch(`${BASE}/api/pool?q=${q}`).then((x) => x.json());
    if (r.error) { hint.textContent = r.error; return; }
    const found = (r.pools || []).filter((x) => x.pool).map((x) => ({ key: x.pool.key, name: x.pool.name }));
    if (!found.length) { hint.textContent = 'No supported pool found for that address.'; return; }
    const { watch = [] } = await S.get('watch');
    const next = [...watch.filter((w) => !found.some((f) => f.key === w.key)), ...found].slice(-20);
    await S.set({ watch: next });
    hint.textContent = `Watching ${found.map((f) => f.name).join(', ')}. You'll get an alert if its liquidity is pulled.`;
    $('[data-q]').value = '';
    render();
  } catch { hint.textContent = 'Could not reach the site. Try again.'; }
});
$('[data-wl]').addEventListener('click', async (e) => {
  const k = e.target.closest('[data-rm]')?.dataset.rm;
  if (!k) return;
  const { watch = [] } = await S.get('watch');
  await S.set({ watch: watch.filter((w) => w.key !== k) });
  render();
});
$('[data-copy]').addEventListener('click', async (e) => { await navigator.clipboard.writeText($('[data-invite]').value); e.target.textContent = 'Copied'; setTimeout(() => (e.target.textContent = 'Copy'), 1400); });
$('[data-link]').addEventListener('click', async () => {
  const r = await chrome.runtime.sendMessage({ cmd: 'linkStart', wallet: $('[data-wallet]').value.trim() });
  $('[data-linked]').textContent = r?.error || `A tab opened. When the site asks, type this code: ${r.code}`;
});
$('[data-setref]').addEventListener('click', async () => {
  const r = await chrome.runtime.sendMessage({ cmd: 'setRef', ref: $('[data-ref]').value });
  $('[data-ref]').value = ''; $('[data-ref]').placeholder = r?.error || 'Saved. It counts if this node is new today and on a different network than your inviter.';
});
chrome.storage.onChanged.addListener(render);
render();
