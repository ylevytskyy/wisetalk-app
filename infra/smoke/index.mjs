import { checks, retry } from './checks.mjs';
import { selectChecks } from './select.mjs';

let selected;
try {
  selected = selectChecks(checks, process.env.SMOKE_ONLY);
} catch (e) {
  console.error(`FAIL ${e.message}`);
  process.exit(1);
}
for (const [name, fn] of selected) {
  try {
    // Services may still be warming up after `up`; retry briefly, then fail on the last error.
    await retry(fn, { tries: Number(process.env.SMOKE_TRIES ?? 8), delay: 2000 });
    console.log(`ok   ${name}`);
  } catch (e) {
    console.error(`FAIL ${name}: ${e?.message ?? e}`);
    process.exit(1);
  }
}
console.log('smoke OK');
process.exit(0);
