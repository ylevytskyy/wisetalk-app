// Leak sweep matcher: searches the captured service logs, the database dumps and the Valkey dump for clear-text copies of the
// sentinels a signup run put through the stack. Called by tools/scripts/leak-sweep.sh; usable alone:
//   node tools/scripts/leak-sweep/sweep.mjs <run-dir>
// <run-dir> holds sentinels.json and sources/*. The sentinels are fake (made up per run), so they may be printed; nothing else from
// a source is ever printed (hit lines are named by number only).
//
// Exit codes: 0 no hit; 1 at least one hit (a leak) or, with LEAK_SWEEP_CANARY=1, the expected canary hits; 2 the sweep could not
// run (missing or empty source, a positive control not found, a canary not detected, bad input).
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const runDir = resolve(process.argv[2] ?? '');
const CANARY = process.env.LEAK_SWEEP_CANARY === '1';

const fail = (message) => {
  console.error(`leak-sweep: cannot run: ${message}`);
  process.exit(2);
};

// ---------------------------------------------------------------- encodings

/** Base64 (standard or url alphabet) fragments of `bytes` that appear in any text embedding it, whatever its byte offset (3 alignments). */
function base64Forms(bytes, url = false) {
  const out = [];
  for (let pad = 0; pad < 3; pad += 1) {
    const total = pad + bytes.length;
    let text = Buffer.concat([Buffer.alloc(pad), bytes]).toString(url ? 'base64url' : 'base64').replace(/=+$/, '');
    const skip = [0, 2, 3][pad];
    // The last character mixes in the following byte when the length is not a multiple of 3, so it is not stable.
    const drop = total % 3 === 0 ? 0 : 1;
    text = text.slice(skip, text.length - drop);
    if (text.length >= 4) out.push(text);
  }
  return out;
}

/** A needle is { form, kind: 'literal'|'regex', value } searched in the raw view, and in the percent-decoded view for url. */
const literal = (form, value) => ({ form, kind: 'literal', value });
const regex = (form, re) => ({ form, kind: 'regex', value: re });

function byteNeedles(bytes, { raw }) {
  const needles = [];
  if (raw) needles.push(literal('raw-bytes', bytes.toString('latin1')));
  for (const b64 of base64Forms(bytes)) needles.push(literal('base64', b64));
  for (const b64 of base64Forms(bytes, true)) needles.push(literal('base64url', b64));
  const hex = bytes.toString('hex');
  needles.push(literal('hex', hex), literal('hex', hex.toUpperCase()));
  const list = [...bytes];
  needles.push(literal('decimal-list', list.join(',')), literal('decimal-list', list.join(', ')), literal('decimal-list', list.join(' ')));
  return needles;
}

function textNeedles(text) {
  const bytes = Buffer.from(text, 'utf8');
  return [
    ...base64Forms(bytes).map((v) => literal('base64', v)),
    ...base64Forms(bytes, true).map((v) => literal('base64url', v)),
    literal('hex', bytes.toString('hex')),
    literal('hex', bytes.toString('hex').toUpperCase()),
  ];
}

const SEP = '[\\s\\-().\\u00a0]*';
const spread = (digits) => digits.split('').join(SEP);

function phoneNeedles(phone) {
  const e164 = phone.replace(/[^0-9]/g, ''); // 380930001234
  if (!/^380\d{9}$/.test(e164)) fail(`sentinel phone ${phone} is not a +380 number`);
  const national = `0${e164.slice(3)}`;
  return [
    // Every formatting: +380930001234, 380930001234, 38 093 000 12 34, +38 (093) 000-12-34, 0930001234, 093 000 12 34, (093) 000-12-34
    regex('plain', new RegExp(`(?<![0-9])${spread(e164)}(?![0-9])`, 'g')),
    regex('plain', new RegExp(`(?<![0-9])${spread(national)}(?![0-9])`, 'g')),
    ...[`+${e164}`, e164, national].flatMap(textNeedles),
  ];
}

function digitNeedles(digits) {
  return [regex('plain', new RegExp(`(?<![0-9A-Za-z])${digits}(?![0-9A-Za-z])`, 'g')), ...textNeedles(digits)];
}

function keyNeedles(bytes) {
  return byteNeedles(bytes, { raw: true });
}

// ---------------------------------------------------------------- searching

const percentDecode = (text) => text.replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

function matches(text, needle) {
  if (needle.kind === 'regex') return [...text.matchAll(needle.value)].map((m) => m.index);
  const found = [];
  for (let at = text.indexOf(needle.value); at !== -1; at = text.indexOf(needle.value, at + needle.value.length)) found.push(at);
  return found;
}

/** { form -> count } and the line numbers of the raw-view hits. The percent-decoded view adds the `url` form. */
function search(text, needles) {
  const decoded = percentDecode(text);
  const counts = new Map();
  const lines = new Set();
  const lineOf = (index) => text.slice(0, index).split('\n').length;
  for (const needle of needles) {
    const raw = matches(text, needle);
    if (raw.length > 0) {
      counts.set(needle.form, (counts.get(needle.form) ?? 0) + raw.length);
      raw.forEach((i) => lines.add(lineOf(i)));
    }
    if (decoded !== text) {
      const extra = matches(decoded, needle).length - raw.length;
      if (extra > 0) counts.set('url', (counts.get('url') ?? 0) + extra);
    }
  }
  return { counts, lines: [...lines].sort((a, b) => a - b) };
}

// ---------------------------------------------------------------- run

if (!existsSync(join(runDir, 'sentinels.json'))) fail(`${runDir}/sentinels.json is missing`);
const spec = JSON.parse(readFileSync(join(runDir, 'sentinels.json'), 'utf8'));
const sourceDir = join(runDir, 'sources');
if (!existsSync(sourceDir)) fail(`${sourceDir} is missing`);

const sentinels = [
  { name: 'phone', needles: phoneNeedles(spec.phone) },
  ...spec.codes.map((c, i) => ({ name: `code#${i + 1}`, needles: digitNeedles(c) })),
  ...spec.pins.map((p, i) => ({ name: `pin#${i + 1}`, needles: digitNeedles(p) })),
  ...spec.secretKeys.map((k, i) => ({ name: `device-private-key#${i + 1}`, needles: keyNeedles(Buffer.from(k, 'base64')) })),
];
for (const s of spec.secretKeys) if (Buffer.from(s, 'base64').length !== 32) fail('a sentinel private key is not 32 bytes');

const files = readdirSync(sourceDir).filter((f) => statSync(join(sourceDir, f)).isFile()).sort();
const required = ['edge.log', 'svc-identity.log', 'svc-keys.log'];
for (const name of required) if (!files.includes(name)) fail(`source ${name} is missing`);
if (!files.some((f) => f.startsWith('db-') && f.endsWith('.sql'))) fail('no database dump (db-*.sql) among the sources');

if (CANARY) {
  // Inject known sentinels into copies of the sources (the services' own logs are untouched). The database row is injected by the
  // driver (it inserts into a real table before the dump) and is expected in the dump too.
  appendFileSync(join(sourceDir, 'svc-identity.log'), `canary: otp request for %2B${spec.phone.slice(1)} and for ${spec.phone}\n`);
  const key = Buffer.from(spec.secretKeys[0], 'base64');
  appendFileSync(join(sourceDir, 'edge.log'), `canary: key ${key.toString('hex')}\n`);
  // Formats and encodings, each embedded at a byte offset that is not a multiple of 3 where it matters (svc-keys.log).
  const national = `0${spec.phone.slice(4)}`;
  appendFileSync(
    join(sourceDir, 'svc-keys.log'),
    [
      `canary: national ${national.slice(0, 3)} ${national.slice(3, 6)} ${national.slice(6, 8)} ${national.slice(8)}`,
      `canary: grouped +38 (${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6, 8)}-${national.slice(8)}`,
      `canary: base64 ${Buffer.from(`ab${spec.phone}`).toString('base64')}`,
      `canary: hex ${Buffer.from(spec.codes[0]).toString('hex')}`,
      `canary: base64 ${Buffer.concat([Buffer.from('Q'), key]).toString('base64url')}`,
      `canary: bytes ${JSON.stringify([...key])}`,
      '',
    ].join('\n'),
  );
}

const sources = files.map((name) => ({ name, text: readFileSync(join(sourceDir, name)).toString('latin1') }));
for (const s of sources) if (s.text.length === 0) fail(`source ${s.name} is empty`);

// Positive controls: values that the dump must hold, in forms the matchers above cover. A blind sweep is not a green sweep.
const dumps = sources.filter((s) => s.name.startsWith('db-'));
const controls = [];
for (const id of spec.controls.deviceIds) controls.push({ what: `device id ${id}`, found: dumps.some((d) => d.text.includes(id)) });
for (const pub of spec.controls.publicKeys) {
  const needles = keyNeedles(Buffer.from(pub, 'base64'));
  controls.push({ what: 'a Device public key (stored as bytea)', found: dumps.some((d) => search(d.text, needles).counts.size > 0) });
}
const blind = controls.filter((c) => !c.found);
if (blind.length > 0) fail(`positive control not found in the database dump: ${blind.map((c) => c.what).join('; ')}`);

const rows = [];
let hits = 0;
for (const s of sentinels) {
  for (const source of sources) {
    const { counts, lines } = search(source.text, s.needles);
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    hits += total;
    rows.push({ sentinel: s.name, source: source.name, total, forms: [...counts].map(([f, n]) => `${f}:${n}`).join(' '), lines: lines.slice(0, 5).join(',') });
  }
}

console.log(`sentinels: phone ${spec.phone}, codes ${spec.codes.join(' ')}, pins ${spec.pins.join(' ')}, ${spec.secretKeys.length} Device private keys (fake; key bytes not printed)`);
console.log(`sources: ${files.join(', ')} (${controls.length} positive controls found)`);
console.log('hits per sentinel and source (0 = clear):');
for (const r of rows) console.log(`  ${r.sentinel.padEnd(22)} ${r.source.padEnd(22)} ${String(r.total).padStart(3)}${r.total > 0 ? `  forms [${r.forms}] lines [${r.lines}]` : ''}`);

if (CANARY) {
  const hit = (sentinel, inSource) => rows.some((r) => r.sentinel === sentinel && inSource(r.source) && r.total > 0);
  const missed = [];
  if (!hit('phone', (s) => s === 'svc-identity.log')) missed.push('phone in svc-identity.log');
  const count = (sentinel, source) => rows.find((r) => r.sentinel === sentinel && r.source === source)?.total ?? 0;
  if (count('phone', 'svc-keys.log') < 4) missed.push('phone formats and base64 in svc-keys.log');
  if (count('code#1', 'svc-keys.log') < 1) missed.push('hex code in svc-keys.log');
  if (count('device-private-key#1', 'svc-keys.log') < 2) missed.push('base64url and decimal-list key in svc-keys.log');
  if (!hit('device-private-key#1', (s) => s === 'edge.log')) missed.push('private key in edge.log');
  if (!hit('pin#1', (s) => s.startsWith('db-'))) missed.push('PIN in the DB dump');
  if (!hit('device-private-key#1', (s) => s.startsWith('db-'))) missed.push('private key in the DB dump');
  if (missed.length > 0) fail(`canary not detected (${missed.join('; ')}): the sweep would miss a real leak`);
  console.log(`CANARY detected as expected: ${hits} hits, sweep is red (exit 1)`);
  process.exit(1);
}

if (hits > 0) {
  console.log(`LEAK: ${hits} clear-text hit(s)`);
  process.exit(1);
}
console.log('CLEAN: no sentinel found in any source');
