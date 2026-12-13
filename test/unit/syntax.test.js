// Every browser script must at least parse: one syntax error blanks the whole site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const files = [
  ...readdirSync('web/js').filter((f) => f.endsWith('.js')).map((f) => `web/js/${f}`),
  ...readdirSync('extension/src').filter((f) => f.endsWith('.js')).map((f) => `extension/src/${f}`),
];

for (const f of files) {
  test(`${f} parses`, () => {
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  });
}
