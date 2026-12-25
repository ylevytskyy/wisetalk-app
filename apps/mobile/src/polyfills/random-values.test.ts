import { installRandomValues } from './random-values';

describe('installRandomValues', () => {
  it('gives a runtime with no crypto.getRandomValues one that fills the array from the native source', () => {
    const host: { crypto?: { getRandomValues?: unknown } } = {};
    const source = jest.fn((array: Uint8Array) => array.fill(7));

    installRandomValues(host, source);

    const out = (host.crypto!.getRandomValues as (a: Uint8Array) => Uint8Array)(new Uint8Array(4));
    expect(Array.from(out)).toEqual([7, 7, 7, 7]);
    expect(source).toHaveBeenCalledTimes(1);
  });

  it('adds it to an existing crypto object without dropping what is there', () => {
    const subtle = {};
    const host: { crypto?: { subtle?: unknown; getRandomValues?: unknown } } = { crypto: { subtle } };

    installRandomValues(host, (a) => a);

    expect(host.crypto!.subtle).toBe(subtle);
    expect(typeof host.crypto!.getRandomValues).toBe('function');
  });

  it('leaves a getRandomValues that is already there alone (web, Node)', () => {
    const existing = jest.fn();
    const host = { crypto: { getRandomValues: existing } };

    installRandomValues(host, (a) => a);

    expect(host.crypto.getRandomValues).toBe(existing);
  });
});
