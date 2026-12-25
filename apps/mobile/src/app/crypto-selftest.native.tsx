// Dev-only route (iOS and Android): runs the client-crypto self-test against the native module
// on the device and shows and logs the verdict. Slice S8b evidence; slice S11 decides its fate.
//   open: wisetalk://crypto-selftest            result lines prefixed `S8B RESULT`, `S8B CHECK`
//         wisetalk://crypto-selftest?evidence=1 also the public envelope as `S8B-EVIDENCE i/n <json>`
// The evidence is public data only (identity public key, KeyPackages, signature); the secret key
// is never in the report and never logged.
import { runCryptoSelfTest, type CryptoImpl, type SelfTestReport } from '@wisetalk/client-crypto';
import * as crypto from '@wisetalk/client-crypto';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

const CHUNK = 800; // os_log truncates a message near 1 KB, logcat near 4 KB

type State = { phase: 'running' } | { phase: 'done'; report: SelfTestReport; ms: number } | { phase: 'error'; message: string };

function logReport(report: SelfTestReport, ms: number, evidence: boolean) {
  const { counts } = report;
  for (const c of report.checks) console.log(`S8B CHECK ${c.name} ok=${c.ok} ${c.detail}`);
  console.log(
    `S8B RESULT platform=${Platform.OS} ok=${report.ok} oneTime=${counts.oneTime} lastResort=${counts.lastResort} parsed=${counts.parsed} fixtureCases=${counts.fixtureCases} ms=${ms}`,
  );
  if (!evidence) return;
  const json = JSON.stringify(report.evidence);
  const total = Math.ceil(json.length / CHUNK);
  for (let i = 0; i < total; i++) console.log(`S8B-EVIDENCE ${i + 1}/${total} ${json.slice(i * CHUNK, (i + 1) * CHUNK)}`);
}

export default function CryptoSelfTest() {
  const { evidence } = useLocalSearchParams<{ evidence?: string }>();
  const [state, setState] = useState<State>({ phase: 'running' });

  useEffect(() => {
    if (!__DEV__) return;
    let cancelled = false;
    const started = Date.now();
    runCryptoSelfTest(crypto as CryptoImpl).then(
      (report) => {
        const ms = Date.now() - started;
        logReport(report, ms, evidence === '1');
        if (!cancelled) setState({ phase: 'done', report, ms });
      },
      (e: unknown) => {
        const message = e instanceof Error ? e.message : String(e);
        console.log(`S8B ERROR ${message}`);
        if (!cancelled) setState({ phase: 'error', message });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [evidence]);

  if (!__DEV__) return null;

  const status = state.phase === 'running' ? 'RUNNING' : state.phase === 'error' ? 'ERROR' : state.report.ok ? 'PASS' : 'FAIL';
  const failures = state.phase === 'done' ? state.report.checks.filter((c) => !c.ok) : [];
  return (
    <View style={styles.container} testID="crypto-selftest">
      <Text style={styles.title}>Crypto self-test ({Platform.OS})</Text>
      <Text style={styles.status} testID="selftest-status">
        {status}
      </Text>
      {state.phase === 'done' ? (
        <Text style={styles.line} testID="selftest-summary">
          {`${state.report.counts.oneTime} one-time + ${state.report.counts.lastResort} last-resort, ${state.report.counts.parsed} parsed, ${state.report.counts.fixtureCases} fixture cases`}
        </Text>
      ) : null}
      {state.phase === 'done' ? (
        <Text style={styles.line} testID="selftest-time">{`${state.ms} ms`}</Text>
      ) : null}
      {failures.length > 0 ? (
        <Text style={styles.line} testID="selftest-failures">
          {failures.map((c) => `${c.name}: ${c.detail}`).join('\n')}
        </Text>
      ) : null}
      {state.phase === 'error' ? <Text style={styles.line}>{state.message}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: theme.spacing.md, backgroundColor: theme.colors.background },
  title: { ...theme.typography.label, color: theme.colors.textPrimary },
  status: { ...theme.typography.title, color: theme.colors.textPrimary },
  line: { ...theme.typography.label, color: theme.colors.textPrimary, textAlign: 'center' },
}));
