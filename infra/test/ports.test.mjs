import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPorts } from '../ports-check.mjs';

const cfg = (ports) => ({ services: { svc: { ports } } });

test('accepts a loopback port inside 4100-4119', () => {
  assert.deepEqual(checkPorts(cfg([{ host_ip: '127.0.0.1', published: '4101', target: 5432 }])), []);
});

test('rejects a published port with no host_ip (binds 0.0.0.0)', () => {
  const v = checkPorts(cfg([{ published: '4101', target: 5432 }]));
  assert.equal(v.length, 1);
  assert.match(v[0], /svc.*4101.*host_ip/);
});

test('rejects a non-loopback host_ip', () => {
  assert.equal(checkPorts(cfg([{ host_ip: '0.0.0.0', published: '4101', target: 1 }])).length, 1);
});

test('rejects a port outside 4100-4119', () => {
  assert.equal(checkPorts(cfg([{ host_ip: '127.0.0.1', published: '4120', target: 1 }])).length, 1);
  assert.equal(checkPorts(cfg([{ host_ip: '127.0.0.1', published: '5432', target: 1 }])).length, 1);
});

test('accepts the boundaries 4100 and 4119', () => {
  assert.deepEqual(
    checkPorts(cfg([{ host_ip: '127.0.0.1', published: '4100', target: 1 }, { host_ip: '127.0.0.1', published: '4119', target: 2 }])),
    [],
  );
});

test('rejects a published range that leaves the block', () => {
  assert.equal(checkPorts(cfg([{ host_ip: '127.0.0.1', published: '4118-4121', target: 1 }])).length, 1);
});

test('ignores services with no ports', () => {
  assert.deepEqual(checkPorts({ services: { a: {} } }), []);
});
