// Lookstar service worker: only for watchlist alerts. It caches nothing.
const ICON = '/img/apple-touch-icon.png';
const ago = (t) => { const m = Math.max(0, Math.round((Date.now() - t) / 60_000)); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.round(m / 60) + 'h ago'; };
const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');
async function subId() {
  const s = await self.registration.pushManager.getSubscription();
  if (!s) return null;
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s.endpoint));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}
async function show() {
  let items = [], failed = false;
  try {
    const id = await subId();
    if (id) { const r = await fetch('/api/push/pending?id=' + id, { cache: 'no-store' }); if (r.ok) items = (await r.json()).items || []; }
  } catch { failed = true; }
  if (!items.length && failed) return self.registration.showNotification('Lookstar', { body: 'Something happened on a pool you watch. Tap to see it.', icon: ICON, tag: 'lookstar', data: { url: '/#check' } });
  if (!items.length) return self.registration.showNotification('Lookstar', { body: 'Your watchlist is up to date.', icon: ICON, tag: 'lookstar', silent: true, data: { url: '/#check' } });
  for (const it of items.slice(-3)) {
    if (it.kind === 'hello') { await self.registration.showNotification('Lookstar alerts are on ✓', { body: 'You\'ll get a notification here when a pool on your watchlist is pulled, even with the tab closed.', icon: ICON, tag: 'lookstar-hello', data: { url: '/#check' } }); continue; }
    const what = it.type === 'lp_pulled' ? 'LP pulled' : 'Drained';
    await self.registration.showNotification(`${what}: ${it.name || short(it.pool)}`, {
      body: `${Math.round((it.pct || 0) * 100)}% gone${it.actor ? ' by ' + short(it.actor) : ''}, ${ago(it.ts)}. Tap for the transaction.`,
      icon: ICON, tag: 'ev' + it.id, requireInteraction: true, data: { url: '/t/' + it.pool + '#check' },
    });
  }
}
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => e.waitUntil(show()));
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin);
  if (url.origin !== self.location.origin) return;
  e.waitUntil(self.clients.openWindow(url.href));
});
