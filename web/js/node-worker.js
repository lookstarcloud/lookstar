// Web Worker wrapper: the node keeps running while the tab is open (also when it's in the background).
import { Lookout, idbStore, sign, linkText } from './lookout.js?v=c4e0a73f';

let node = null;
self.onmessage = async (e) => {
  const m = e.data || {};
  if (m.cmd === 'start') {
    if (!node) node = new Lookout({ base: '', store: idbStore(), tz: m.tz || 'UTC', ref: /^[0-9a-f]{12}$/.test(m.ref || '') ? m.ref : null, onEvent: (ev) => self.postMessage(ev) });
    node.start();
  } else if (m.cmd === 'stop') {
    node?.stop();
  } else if (m.cmd === 'linkMessage') {
    // the page asks the wallet to sign, the worker adds the node's own signature
    try {
      if (!node?.id) throw new Error('Start your node first.');
      const ts = Date.now();
      const msg = linkText(self.location.host, node.id, m.wallet, ts);
      self.postMessage({ type: 'linkMessage', msg, ts, id: node.id });
    } catch (err) { self.postMessage({ type: 'linkError', message: err.message }); }
  } else if (m.cmd === 'link') {
    try {
      const out = await node.api('/api/node/link', { id: node.id, wallet: m.wallet, ts: m.ts, nodeSig: await sign(node.kp, m.msg), walletSig: m.walletSig });
      self.postMessage({ type: 'linked', ...out });
    } catch (err) { self.postMessage({ type: 'linkError', message: err.message }); }
  }
};
