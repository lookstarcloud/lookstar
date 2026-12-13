// Node core: runs inside a Web Worker in the visitor's tab (and in tests under Node).
// It only talks to this site's API and the three public Robinhood Chain RPCs. It never sees other tabs,
// cookies of other sites, or wallet keys: the browser sandbox guarantees that, not a promise.
import { plan } from './probe.js?v=d0c7c3ce';

const enc = new TextEncoder();
const b64u = (buf) => {
  let s = ''; const b = new Uint8Array(buf);
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** Keys live in IndexedDB as non-extractable CryptoKeys (the private half can't be read out, even by us). */
export async function loadKeys(store) {
  let kp = await store.get('kp');
  if (!kp) {
    kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, false, ['sign', 'verify']);
    await store.set('kp', kp);
  }
  const pub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
  return { kp, pub };
}

export async function sign(kp, text) {
  return b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-384' }, kp.privateKey, enc.encode(text)));
}

let rid = 1;
async function call(url, method, params, timeout = 8000) {
  const t0 = performance.now();
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: rid++, method, params }), signal: AbortSignal.timeout(timeout) });
  const ms = Math.round(performance.now() - t0);
  if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { code: String(r.status), ms });
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(j.error.message || 'rpc'), { code: String(j.error.code ?? 'err'), ms });
  return { result: j.result, ms };
}

/** The text both the node and the wallet sign to link them (the site is in it, so it can't be reused elsewhere). */
export const linkText = (host, id, wallet, ts) => `Link my browser node to this wallet.\nSite: ${host}\nNode: ${id}\nWallet: ${String(wallet).toLowerCase()}\nTime: ${ts}`;

export class Lookout {
  constructor({ base = '', store, tz = 'UTC', agent = 'tab', ref = null, onEvent = () => {} }) {
    this.base = base; this.store = store; this.tz = tz; this.emit = onEvent; this.agent = agent; this.ref = ref;
    this.running = false; this.timer = null; this.id = null; this.backoff = 0;
  }
  async api(path, body) {
    const r = await fetch(this.base + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || 'HTTP ' + r.status), { status: r.status });
    return j;
  }
  async init() {
    const { kp, pub } = await loadKeys(this.store);
    this.kp = kp; this.pub = pub;
    const h = await this.api('/api/node/hello', { pub, tz: this.tz, agent: this.agent, ref: this.ref || undefined });
    this.id = h.id;
    this.emit({ type: 'hello', id: h.id });
    return h.id;
  }
  // gen: each start() opens a new loop; an older loop still awaiting its round sees a different gen and quits
  start() { if (this.running) return; this.running = true; this.gen = (this.gen || 0) + 1; this.loop(this.gen); }
  stop() { this.running = false; this.gen = (this.gen || 0) + 1; clearTimeout(this.timer); this.emit({ type: 'stopped' }); }

  /** One round: measure every RPC, read the assigned pools, send one signed report. */
  async round(g) {
    const w = await this.api('/api/node/work?id=' + encodeURIComponent(this.id));
    this.emit({ type: 'work', pools: w.pools });
    const rpc = await Promise.all(w.rpcs.map(async (e) => {
      try { const { result, ms } = await call(e.url, 'eth_blockNumber', []); return { rpc: e.id, ok: true, ms, head: Number(BigInt(result)) }; }
      catch (err) { return { rpc: e.id, ok: false, ms: err.ms ?? 8000, code: err.code ?? (err.name === 'TimeoutError' ? 'timeout' : 'net') }; }
    }));
    this.emit({ type: 'rpc', rpc });
    const healthy = w.rpcs.filter((e) => rpc.find((x) => x.rpc === e.id && x.ok));
    const reads = [];
    for (const p of w.pools) {
      if (!healthy.length) break;
      const ep = healthy[Math.floor(Math.random() * healthy.length)];
      try {
        const calls = plan(p);
        const results = await Promise.all(calls.map(([m, a]) => call(ep.url, m, a).then((x) => x.result)));
        reads.push({ pool: p.key, rpc: ep.id, results });
        this.emit({ type: 'read', pool: p, rpc: ep.id });
      } catch { /* one failed pool read is skipped, never guessed */ }
    }
    if (g !== undefined && g !== this.gen) return { next: 20, out: { points: 0 } }; // stopped meanwhile: don't report
    const payload = JSON.stringify({ id: this.id, ts: Date.now(), rpc, reads });
    const out = await this.api('/api/node/report', { payload, sig: await sign(this.kp, payload) });
    this.emit({ type: 'report', ...out, rpc, reads: reads.length });
    return { next: w.nextSec ?? 20, out };
  }
  async loop(g = this.gen) {
    if (g !== this.gen) return;
    if (!this.running) return;
    let next = 20;
    try {
      if (!this.id) await this.init();
      ({ next } = await this.round(g));
      this.backoff = 0;
    } catch (e) {
      if (e.status === 404) this.id = null; // server forgot us: register again
      this.backoff = Math.min(6, this.backoff + 1);
      next = 10 * this.backoff;
      this.emit({ type: 'error', message: e.message, retryIn: next });
    }
    if (this.running && g === this.gen) this.timer = setTimeout(() => this.loop(g), next * 1000);
  }
  async linkWallet(wallet, signWith) {
    const ts = Date.now();
    const msg = linkText(new URL(this.base || location.origin, location.origin).host, this.id, wallet, ts);
    const walletSig = await signWith(msg);
    return this.api('/api/node/link', { id: this.id, wallet, ts, nodeSig: await sign(this.kp, msg), walletSig });
  }
}

/** IndexedDB key store for the browser. */
export function idbStore(name = 'lookout') {
  const open = () => new Promise((res, rej) => { const r = indexedDB.open(name, 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const tx = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction('kv', mode); const q = fn(t.objectStore('kv')); t.oncomplete = () => res(q?.result); t.onerror = () => rej(t.error); }); };
  return { get: (k) => tx('readonly', (s) => s.get(k)), set: (k, v) => tx('readwrite', (s) => s.put(v, k)) };
}
