import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { corruptSignature } from '../smoke/checks.mjs';
import { selectChecks } from '../smoke/select.mjs';

test('corrupting a signature changes the decoded signature bytes', () => {
  for (let i = 0; i < 500; i++) {
    const sig = crypto.randomBytes(32).toString('base64url');
    const token = `h.p.${sig}`;
    const bad = corruptSignature(token);
    assert.equal(bad.split('.').slice(0, 2).join('.'), 'h.p');
    assert.notDeepEqual(Buffer.from(bad.split('.')[2], 'base64url'), Buffer.from(sig, 'base64url'));
  }
});

const checks = [['a', 1], ['b', 2]];

test('no filter selects every check', () => {
  assert.deepEqual(selectChecks(checks, undefined), checks);
});

test('a filter selects only the named checks', () => {
  assert.deepEqual(selectChecks(checks, 'b'), [['b', 2]]);
});

test('an unknown filter name throws naming it', () => {
  assert.throws(() => selectChecks(checks, 'a,s33'), /s33/);
});
