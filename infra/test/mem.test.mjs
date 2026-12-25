import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sumMemory } from '../mem-check.mjs';

test('sums mixed MiB and GiB usage into bytes', () => {
  const { total } = sumMemory('a 512MiB / 7.65GiB\nb 1.5GiB / 7.65GiB\nc 1024KiB / 7.65GiB');
  assert.equal(total, 512 * 1024 ** 2 + 1.5 * 1024 ** 3 + 1024 ** 2);
});

test('rejects a line it cannot parse', () => {
  assert.throws(() => sumMemory('garbage'));
});

import { declaredMemory } from '../mem-check.mjs';
const MiB = 1024 ** 2;

test('declared budget uses mem_limit per service', () => {
  const { total, unbounded } = declaredMemory({ services: { a: { mem_limit: 512 * MiB }, b: { mem_limit: 256 * MiB } } });
  assert.equal(total, 768 * MiB);
  assert.deepEqual(unbounded, []);
});

test('declared budget takes redpanda --memory when it exceeds mem_limit', () => {
  const cfg = { services: { rp: { command: ['redpanda', 'start', '--memory=5G'], mem_limit: 1280 * MiB } } };
  assert.equal(declaredMemory(cfg).total, 5 * 1024 * MiB);
});

test('declared budget reads --memory in M and G units', () => {
  assert.equal(declaredMemory({ services: { rp: { command: ['--memory=1536M'] } } }).total, 1536 * MiB);
});

test('a service with no memory bound is reported', () => {
  assert.deepEqual(declaredMemory({ services: { x: {} } }).unbounded, ['x']);
});

test('declared budget accepts K/M/G with optional B or iB suffix', () => {
  const mem = (v) => declaredMemory({ services: { rp: { command: [`--memory=${v}`] } } }).total;
  assert.equal(mem('2GiB'), 2 * 1024 ** 3);
  assert.equal(mem('512MB'), 512 * MiB);
  assert.equal(mem('1024K'), MiB);
  assert.equal(mem('2048KiB'), 2 * MiB);
});
