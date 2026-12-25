import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const UNIT = { B: 1, KIB: 1024, MIB: 1024 ** 2, GIB: 1024 ** 3, KB: 1e3, MB: 1e6, GB: 1e9 };
export const LIMIT_BYTES = 4 * 1024 ** 3;

/** Parses `docker stats --format '{{.Name}} {{.MemUsage}}'` lines; returns {rows,total}. */
export function sumMemory(text) {
  const rows = [];
  for (const line of text.trim().split('\n').filter(Boolean)) {
    const m = line.match(/^(\S+)\s+([\d.]+)\s*([A-Za-z]+)\s*\//);
    if (!m) throw new Error(`unparseable docker stats line: ${line}`);
    const mult = UNIT[m[3].toUpperCase()];
    if (!mult) throw new Error(`unknown unit ${m[3]}`);
    rows.push({ name: m[1], bytes: Number(m[2]) * mult });
  }
  return { rows, total: rows.reduce((a, r) => a + r.bytes, 0) };
}

/**
 * Declared budget per service: max(mem_limit, redpanda-style --memory arg).
 * Catches a config that would allow more than the budget even if RSS is low right now.
 */
export function declaredMemory(config) {
  const rows = [];
  const unbounded = [];
  for (const [name, svc] of Object.entries(config.services ?? {})) {
    const limit = Number(svc.mem_limit ?? 0);
    const arg = (svc.command ?? []).map(String).join(' ').match(/--memory[= ](\d+(?:\.\d+)?)([KMG])(?:i?B)?\b/i);
    const flag = arg ? Number(arg[1]) * { K: 1024, M: 1024 ** 2, G: 1024 ** 3 }[arg[2].toUpperCase()] : 0;
    const bytes = Math.max(limit, flag);
    if (!bytes) unbounded.push(name);
    rows.push({ name, bytes });
  }
  return { rows, total: rows.reduce((a, r) => a + r.bytes, 0), unbounded };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cfg = JSON.parse(execFileSync('docker', ['compose', 'config', '--format', 'json'], { encoding: 'utf8' }));
  const decl = declaredMemory(cfg);
  const g = (b) => (b / 1024 ** 3).toFixed(2);
  console.log(`declared total ${g(decl.total)} GiB (limit 4.00 GiB)`);
  if (decl.unbounded.length) { console.error(`mem-check FAIL: no memory bound for ${decl.unbounded.join(', ')}`); process.exit(1); }
  if (decl.total > LIMIT_BYTES) { console.error('mem-check FAIL: declared budget over 4 GiB'); process.exit(1); }
  const ids = execFileSync('docker', ['compose', 'ps', '-q'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  if (!ids.length) { console.error('mem-check FAIL: no running containers'); process.exit(1); }
  const text = execFileSync('docker', ['stats', '--no-stream', '--format', '{{.Name}} {{.MemUsage}}', ...ids], { encoding: 'utf8' });
  const { rows, total } = sumMemory(text);
  const gib = (b) => (b / 1024 ** 3).toFixed(2);
  for (const r of rows) console.log(`${r.name} ${gib(r.bytes)} GiB`);
  console.log(`total ${gib(total)} GiB (limit 4.00 GiB)`);
  if (total > LIMIT_BYTES) { console.error('mem-check FAIL: over budget'); process.exit(1); }
  console.log('mem-check OK');
}
