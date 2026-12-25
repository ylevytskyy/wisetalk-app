import { renderRouter, screen } from 'expo-router/testing-library';

import Layout from '../app/_layout';
import CryptoSelfTest from '../app/crypto-selftest.native';

jest.mock('@wisetalk/client-crypto', () => ({ runCryptoSelfTest: jest.fn() }));
const { runCryptoSelfTest } = jest.requireMock('@wisetalk/client-crypto') as { runCryptoSelfTest: jest.Mock };

const passing = {
  ok: true,
  checks: [
    { name: 'parse', ok: true, detail: '101/101 parse' },
    { name: 'fixture', ok: true, detail: '8/8 cases as declared' },
  ],
  counts: { oneTime: 100, lastResort: 1, parsed: 101, fixtureCases: 8 },
  evidence: {
    format: 'wisetalk.publish-envelope/v1',
    identityPublicKey: 'a'.repeat(44),
    envelope: { deviceId: 'selftest-device', packages: ['p'.repeat(2000), 'q'.repeat(10)], lastResort: 'l'.repeat(10), signature: 's'.repeat(88) },
  },
};

const routes = { _layout: Layout, 'crypto-selftest': CryptoSelfTest };

describe('crypto-selftest route', () => {
  let log: jest.SpyInstance;
  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    runCryptoSelfTest.mockReset();
  });
  afterEach(() => log.mockRestore());
  const logged = () => log.mock.calls.map((c) => String(c[0]));

  it('shows PASS with the counts and logs one machine-readable result line', async () => {
    runCryptoSelfTest.mockResolvedValue(passing);
    renderRouter(routes, { initialUrl: '/crypto-selftest' });

    expect(await screen.findByTestId('selftest-status')).toHaveTextContent('PASS');
    expect(screen.getByTestId('selftest-summary')).toHaveTextContent('100 one-time + 1 last-resort, 101 parsed, 8 fixture cases');
    expect(logged().find((l) => l.startsWith('S8B RESULT'))).toMatch(/^S8B RESULT platform=ios ok=true oneTime=100 lastResort=1 parsed=101 fixtureCases=8 ms=\d+$/);
    expect(logged()).toContain('S8B CHECK parse ok=true 101/101 parse');
  });

  it('shows FAIL and names the failing check', async () => {
    runCryptoSelfTest.mockResolvedValue({ ...passing, ok: false, checks: [{ name: 'fixture', ok: false, detail: 'wrong verdict: valid' }] });
    renderRouter(routes, { initialUrl: '/crypto-selftest' });

    expect(await screen.findByTestId('selftest-status')).toHaveTextContent('FAIL');
    expect(screen.getByTestId('selftest-failures')).toHaveTextContent('fixture: wrong verdict: valid');
    expect(logged().find((l) => l.startsWith('S8B RESULT'))).toContain('ok=false');
  });

  it('reports a thrown error as ERROR instead of staying blank', async () => {
    runCryptoSelfTest.mockRejectedValue(new Error('module missing'));
    renderRouter(routes, { initialUrl: '/crypto-selftest' });

    expect(await screen.findByTestId('selftest-status')).toHaveTextContent('ERROR');
    expect(logged()).toContain('S8B ERROR module missing');
  });

  it('logs the public envelope in numbered chunks only when asked for evidence', async () => {
    runCryptoSelfTest.mockResolvedValue(passing);
    renderRouter(routes, { initialUrl: '/crypto-selftest' });
    await screen.findByTestId('selftest-status');
    expect(logged().some((l) => l.startsWith('S8B-EVIDENCE'))).toBe(false);

    log.mockClear();
    renderRouter(routes, { initialUrl: '/crypto-selftest?evidence=1' });
    await screen.findByTestId('selftest-status');
    const chunks = logged().filter((l) => l.startsWith('S8B-EVIDENCE '));
    expect(chunks.length).toBeGreaterThan(1);
    const total = chunks.length;
    chunks.forEach((l, i) => expect(l.startsWith(`S8B-EVIDENCE ${i + 1}/${total} `)).toBe(true));
    chunks.forEach((l) => expect(l.length).toBeLessThanOrEqual(1000));
    const json = JSON.parse(chunks.map((l) => l.split(' ')[2]).join(''));
    expect(json).toEqual(passing.evidence);
  });

  it('renders nothing and runs no self-test in a build that is not a development build', async () => {
    const globals = globalThis as { __DEV__?: boolean };
    const wasDev = globals.__DEV__;
    globals.__DEV__ = false;
    try {
      runCryptoSelfTest.mockResolvedValue(passing);
      renderRouter(routes, { initialUrl: '/crypto-selftest' });
      await screen.findByTestId('crypto-selftest', undefined, { timeout: 300 }).then(
        () => { throw new Error('self-test screen rendered outside __DEV__'); },
        () => undefined,
      );
      expect(screen.queryByTestId('crypto-selftest')).toBeNull();
      expect(runCryptoSelfTest).not.toHaveBeenCalled();
    } finally {
      globals.__DEV__ = wasDev;
    }
  });
});
