// Background node: the same Lookout engine the website runs in a tab (lib/lookout.js + lib/probe.js, copied 1:1 at build),
// driven by chrome.alarms so it keeps watching with every tab closed. It also checks your watchlist and, if you ask,
// every new LP pull on Robinhood Chain, and shows a desktop notification.
import { Lookout, idbStore, sign, loadKeys, linkText } from './lib/lookout.js';
import { BASE, BRAND } from './config.js';

const S = chrome.storage.local;
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const ROUND = 'round', ALERTS = 'alerts';

async function getState() {
  return { on: true, radar: false, watch: [], log: [], since: Date.now(), ...(await S.get(null)) };
}
async function pushLog(text, cls = '') {
  const { log = [] } = await S.get('log');
  log.push({ t: Date.now(), text, cls });
  await S.set({ log: log.slice(-40) });
}

let node = null;
async function getNode() {
  if (node) return node;
  const n = new Lookout({ base: BASE, store: idbStore('lookout-ext'), tz, onEvent: () => {} });
  const { ref } = await S.get('ref');
  // register as an extension node ("agent: ext"); the key never leaves this browser
  const { kp, pub } = await loadKeys(n.store);
  n.kp = kp; n.pub = pub;
  const h = await n.api('/api/node/hello', { pub, tz, agent: 'ext', ref: ref || undefined });
  n.id = h.id;
  await S.set({ id: h.id });
  node = n; // only once hello worked
  return node;
}

let inFlight = null;
function round() { return (inFlight ||= doRound().finally(() => { inFlight = null; })); }
async function doRound() {
  const st = await getState();
  if (!st.on) return;
  try {
    const n = await getNode();
    const { out } = await n.round();
    const extra = out.badges?.length ? ` · badge: ${out.badges.join(', ')}` : '';
    await pushLog(`Signed report accepted: +${out.points + (out.bonus || 0)} points${extra}`, 'hot');
    if (out.badges?.length) notify('badge-' + Date.now(), 'New badge on ' + BRAND, out.badges.map((b) => b.replace(/_/g, ' ')).join(', '));
    const me = await n.api('/api/node/me?id=' + n.id);
    await S.set({ me, lastOk: Date.now(), lastErr: null });
  } catch (e) {
    if (e.status === 404) node = null; // the server forgot this node: register again next round
    await S.set({ lastErr: e.message });
    await pushLog(e.message, 'bad');
  }
  chrome.action.setBadgeText({ text: st.on ? 'ON' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#ff5a14' });
}

function notify(id, title, message, url) {
  chrome.notifications.create(id, { type: 'basic', iconUrl: 'icons/icon128.png', title, message, priority: 2 });
  if (url) S.set({ ['n:' + id]: url });
}

async function alerts() {
  const st = await getState();
  if (!st.on) return; // paused means paused: no polling, no notifications
  const since = Math.max(st.since || 0, Date.now() - 10 * 60_000); // never replay old pulls as new
  let newest = since;
  try {
    if (st.watch.length) {
      const r = await fetch(`${BASE}/api/alerts?pools=${st.watch.map((w) => w.key).join(',')}&since=${since}`).then((x) => x.json());
      for (const e of r.events || []) {
        newest = Math.max(newest, e.ts);
        const name = e.poolInfo?.name || st.watch.find((w) => w.key === e.pool)?.name || 'a pool you watch';
        notify('w-' + e.id, `${e.type === 'lp_pulled' ? 'LP pulled' : 'Drained'}: ${name}`, `${Math.round((e.pct || 0) * 100)}% gone${e.actor ? ' · by ' + e.actor.slice(0, 6) + '…' + e.actor.slice(-4) : ''}. This is on your watchlist.`, `${BASE}/?q=${e.pool}#check`);
      }
      await S.set({ watchState: r.pools || [] });
    }
    if (st.radar) {
      const r = await fetch(`${BASE}/api/feed`).then((x) => x.json());
      const seen = new Set(st.watch.map((w) => w.key));
      for (const e of (r.events || []).filter((x) => x.ts > since && !seen.has(x.pool)).slice(0, 3)) {
        newest = Math.max(newest, e.ts);
        notify('r-' + e.id, `Rug radar: ${e.poolInfo?.name || 'new pull'}`, `${Math.round((e.pct || 0) * 100)}% of liquidity removed${e.actorPulls > 1 ? ` · this wallet has pulled ${e.actorPulls} pools` : ''}.`, `${BASE}/?q=${e.pool}#check`);
      }
    }
    await S.set({ since: Math.max(newest, Date.now() - 60_000) });
  } catch { /* offline: try again next minute */ }
}

chrome.notifications.onClicked.addListener(async (id) => {
  const k = 'n:' + id;
  const url = (await S.get(k))[k];
  if (url) chrome.tabs.create({ url });
  chrome.notifications.clear(id);
  S.remove(k);
});
chrome.notifications.onClosed.addListener((id) => S.remove('n:' + id));

function schedule() {
  chrome.alarms.create(ROUND, { periodInMinutes: 0.5, delayInMinutes: 0.05 });
  chrome.alarms.create(ALERTS, { periodInMinutes: 1, delayInMinutes: 0.1 });
}
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install') { await S.set({ on: true, radar: false, watch: [], log: [], since: Date.now() }); await pushLog('Installed. Your node starts in a few seconds.'); }
  schedule();
});
chrome.runtime.onStartup.addListener(schedule);
chrome.alarms.onAlarm.addListener((a) => { if (a.name === ROUND) round(); else if (a.name === ALERTS) alerts(); });

// popup messages
chrome.runtime.onMessage.addListener((m, _s, reply) => {
  (async () => {
    if (m.cmd === 'toggle') { await S.set({ on: m.on }); chrome.action.setBadgeText({ text: m.on ? 'ON' : '' }); if (m.on) round(); reply({ ok: true }); }
    else if (m.cmd === 'now') { await round(); reply({ ok: true }); }
    else if (m.cmd === 'linkStart') {
      // the node signs the link message here; the website asks your wallet to sign the same text
      const n = await getNode();
      const wallet = String(m.wallet || '').toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(wallet)) return reply({ error: 'Paste a 0x… wallet address.' });
      const ts = Date.now();
      const msg = linkText(new URL(BASE).host, n.id, wallet, ts);
      const nodeSig = await sign(n.kp, msg);
      chrome.tabs.create({ url: `${BASE}/?link=${n.id}&wallet=${wallet}&ts=${ts}&sig=${nodeSig}#node` });
      reply({ ok: true, code: n.id.slice(-4).toUpperCase() });
    } else if (m.cmd === 'setRef') {
      const ref = String(m.ref || '').trim().toLowerCase().match(/(?:ref=)?([0-9a-f]{12})$/)?.[1];
      if (!ref) return reply({ error: 'Paste an invite link or its 12-character code.' });
      await S.set({ ref });
      node = null; // the next round says hello again, with the invite (accepted during the node's first day)
      reply({ ok: true });
    } else reply({ error: 'unknown' });
  })().catch((e) => reply({ error: e.message }));
  return true;
});
