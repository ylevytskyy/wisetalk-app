import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const LO = 4100;
const HI = 4119;

/** Returns one violation string per published port that is not loopback-bound inside LO-HI. */
export function checkPorts(config) {
  const out = [];
  for (const [name, svc] of Object.entries(config.services ?? {})) {
    for (const p of svc.ports ?? []) {
      const pub = String(p.published ?? '');
      const [a, b = a] = pub.split('-').map(Number);
      const label = `${name} published=${pub || '(none)'}`;
      if (p.host_ip !== '127.0.0.1') out.push(`${label}: host_ip is ${p.host_ip ?? 'unset (0.0.0.0)'}, need 127.0.0.1`);
      if (!(a >= LO && b <= HI)) out.push(`${label}: outside ${LO}-${HI}`);
    }
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const json = execFileSync('docker', ['compose', 'config', '--format', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  const violations = checkPorts(JSON.parse(json));
  if (violations.length) {
    console.error('ports-check FAIL\n' + violations.map((v) => '  ' + v).join('\n'));
    process.exit(1);
  }
  console.log('ports-check OK: all published ports are 127.0.0.1 within 4100-4119');
}
