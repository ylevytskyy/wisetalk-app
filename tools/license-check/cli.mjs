#!/usr/bin/env node
// Usage: node tools/license-check/cli.mjs [--start <dir>] [--all]
// Default scope is production dependencies (specs/m1-skeleton/plan.md AC-3); --all adds dev deps.
import { init } from 'license-checker-rseidelsohn';
import { ALLOWLIST, evaluate } from './src/check.mjs';

const args = process.argv.slice(2);
const startAt = args.indexOf('--start');
const start = startAt >= 0 ? args[startAt + 1] : process.cwd();
const all = args.includes('--all');

const scan = (production) =>
  new Promise((resolve, reject) =>
    init({ start, production, excludePrivatePackages: true }, (err, pkgs) =>
      err ? reject(err) : resolve(pkgs),
    ),
  );

try {
  const scanned = await scan(!all);
  const total = Object.keys(await scan(false)).length;
  const count = Object.keys(scanned).length;
  console.log(`license-check: scanned ${count} ${all ? 'package(s) incl. dev' : 'production package(s)'} under ${start}`);
  if (!all) console.log(`license-check: excluded ${total - count} dev-only package(s); run with --all to include them`);
  const violations = evaluate(scanned, ALLOWLIST);
  if (violations.length > 0) {
    for (const v of violations) console.error(`license-check: DISALLOWED ${v.name}: ${v.licenses.join(' | ') || '(none)'}`);
    process.exit(1);
  }
  console.log('license-check: OK');
} catch (error) {
  console.error(`license-check: could not run: ${error?.message ?? error}`);
  process.exit(2);
}
