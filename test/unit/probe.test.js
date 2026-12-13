import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, parse, depth, dropFrom, agree, kindOf, WETH } from '../../server/lib/probe.js';

const A = '0x' + '11'.repeat(20), Q = '0x' + '22'.repeat(20), ID = '0x' + 'ab'.repeat(32);
const w = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');

test('plan builds the right calls per kind', () => {
  const v2 = plan({ kind: 'v2', target: A, quote: Q });
  assert.equal(v2[0][1][0].data, '0x18160ddd');
  assert.equal(v2[1][1][0].to, Q);
  assert.ok(v2[1][1][0].data.endsWith('11'.repeat(20)));
  assert.equal(plan({ kind: 'v4', target: ID })[0][1][0].data, '0xfa6793d5' + 'ab'.repeat(32));
  assert.equal(plan({ kind: 'v3', target: A })[0][1][0].data, '0x1a686502');
  assert.equal(plan({ kind: 'curve', target: A, quote: WETH })[0][0], 'eth_getBalance');
  assert.equal(plan({ kind: 'curve', target: A, quote: Q })[0][0], 'eth_call');
  assert.throws(() => plan({ kind: 'v2', target: A }));
  assert.throws(() => plan({ kind: 'v4', target: A }));
  assert.throws(() => plan({ kind: 'nope', target: A }));
});

test('parse decodes words, signed ticks and balances', () => {
  assert.deepEqual(parse('v2', [w(1000), w(5)]), { lp: '1000', quote: '5' });
  const slot0 = w(123) + (BigInt(2) ** 24n - 5n).toString(16).padStart(64, '0') + w(0).slice(2) + w(0).slice(2);
  assert.deepEqual(parse('v4', [w(77), slot0]), { liq: '77', tick: -5 });
  assert.deepEqual(parse('curve', ['0x1bc16d674ec80000']), { held: '2000000000000000000' });
  assert.throws(() => parse('v2', ['nothex', w(1)]));
  assert.throws(() => parse('v2', [123, w(1)]));
});

test('depth, drop and agreement', () => {
  assert.equal(depth('v2', { lp: '10' }), 10n);
  assert.equal(depth('v4', { liq: '9' }), 9n);
  assert.equal(depth('curve', { held: '8' }), 8n);
  assert.equal(depth('v2', { lp: 'x' }), null);
  assert.equal(dropFrom(100n, 40n), 0.6);
  assert.equal(dropFrom(100n, 120n), 0);
  assert.equal(dropFrom(0n, 0n), 0);
  assert.ok(agree('v4', { liq: '1000' }, { liq: '990' }));
  assert.ok(!agree('v4', { liq: '1000' }, { liq: '900' }));
});

test('kindOf never guesses unknown designs', () => {
  assert.equal(kindOf('uniswap-v4-robinhood', ID), 'v4');
  assert.equal(kindOf('pons-v2', A), 'curve');
  assert.equal(kindOf('uniswap-v3-robinhood', A), 'v3');
  assert.equal(kindOf('uniswap-v2-robinhood', A), 'v2');
  assert.equal(kindOf('something-else', A), null);
  assert.equal(kindOf('uniswap-v2-robinhood', '0x12'), null);
});
