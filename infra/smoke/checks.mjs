import net from 'node:net';
import crypto from 'node:crypto';
import pg from 'pg';
import kafkajs from 'kafkajs';
import { S3Client, CreateBucketCommand, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const need = (k) => {
  const v = process.env[k];
  if (!v) throw new Error(`env ${k} is not set (run with --env-file=.env)`);
  return v;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64u = (b) => Buffer.from(b).toString('base64url');

export async function retry(fn, { tries = 30, delay = 2000 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      await sleep(delay);
    }
  }
  throw last;
}

async function postgres() {
  const c = new pg.Client({ host: '127.0.0.1', port: 4101, user: 'wisetalk', password: need('POSTGRES_PASSWORD'), database: 'wisetalk', connectionTimeoutMillis: 3000 });
  await c.connect();
  try {
    const r = await c.query('select 1 as one');
    if (r.rows[0].one !== 1) throw new Error('select 1 returned ' + JSON.stringify(r.rows));
  } finally {
    await c.end();
  }
}

function resp(cmd, password) {
  return new Promise((resolve, reject) => {
    const s = net.connect(4102, '127.0.0.1');
    const enc = (a) => `*${a.length}\r\n` + a.map((x) => `$${Buffer.byteLength(x)}\r\n${x}\r\n`).join('');
    let buf = '';
    s.setTimeout(3000, () => { s.destroy(); reject(new Error('valkey timeout')); });
    s.on('error', reject);
    s.on('data', (d) => {
      buf += d;
      if ((buf.match(/\r\n/g) ?? []).length >= 2) { s.end(); resolve(buf); }
    });
    s.write(enc(['AUTH', password]) + enc(cmd));
  });
}
async function valkey() {
  const out = await resp(['PING'], need('VALKEY_PASSWORD'));
  if (!out.includes('+PONG')) throw new Error('expected +PONG, got ' + JSON.stringify(out));
}

async function redpanda() {
  const kafka = new kafkajs.Kafka({ clientId: 'smoke', brokers: ['127.0.0.1:4103'], logLevel: kafkajs.logLevel.NOTHING, connectionTimeout: 4000 });
  const topic = `smoke-${crypto.randomUUID()}`;
  const payload = `payload-${crypto.randomUUID()}`;
  const admin = kafka.admin();
  const producer = kafka.producer();
  const consumer = kafka.consumer({ groupId: `g-${topic}` });
  try {
    await admin.connect();
    await admin.createTopics({ topics: [{ topic, numPartitions: 1, replicationFactor: 1 }], waitForLeaders: true });
    await consumer.connect();
    await consumer.subscribe({ topic, fromBeginning: true });
    const got = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('consume timeout')), 20000);
      consumer.run({ eachMessage: async ({ message }) => { clearTimeout(t); resolve(message.value.toString()); } }).catch(reject);
    });
    await producer.connect();
    await producer.send({ topic, messages: [{ value: payload }] });
    const value = await got;
    if (value !== payload) throw new Error(`consumed ${value}, produced ${payload}`);
  } finally {
    await producer.disconnect().catch(() => {});
    await consumer.disconnect().catch(() => {});
    await admin.deleteTopics({ topics: [topic] }).catch(() => {});
    await admin.disconnect().catch(() => {});
  }
}

async function s3() {
  const client = new S3Client({
    region: 'us-east-1',
    endpoint: 'http://127.0.0.1:4104',
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: need('S3_ACCESS_KEY'), secretAccessKey: need('S3_SECRET_KEY') },
    requestHandler: { requestTimeout: 5000, connectionTimeout: 3000 },
  });
  const Bucket = 'smoke';
  const Key = 'probe.bin';
  const body = crypto.randomBytes(1024);
  await client.send(new CreateBucketCommand({ Bucket })).catch((e) => { if (e.name !== 'BucketAlreadyOwnedByYou' && e.name !== 'BucketAlreadyExists') throw e; });
  const putUrl = await getSignedUrl(client, new PutObjectCommand({ Bucket, Key }), { expiresIn: 60 });
  const put = await fetch(putUrl, { method: 'PUT', body, signal: AbortSignal.timeout(5000) });
  if (!put.ok) throw new Error(`presigned PUT -> HTTP ${put.status} ${(await put.text()).slice(0, 300)}`);
  const getUrl = await getSignedUrl(client, new GetObjectCommand({ Bucket, Key }), { expiresIn: 60 });
  const got = await fetch(getUrl, { signal: AbortSignal.timeout(5000) });
  if (!got.ok) throw new Error(`presigned GET -> HTTP ${got.status} ${(await got.text()).slice(0, 300)}`);
  const bytes = Buffer.from(await got.arrayBuffer());
  if (!bytes.equals(body)) throw new Error('presigned GET returned different bytes');
}

/** Changes a middle char of the JWT signature; the last base64url char can hold unused padding bits, so it is avoided. */
export function corruptSignature(token) {
  const i = token.lastIndexOf('.') + 1;
  const at = i + Math.floor((token.length - i) / 2);
  return token.slice(0, at) + (token[at] === 'A' ? 'B' : 'A') + token.slice(at + 1);
}

function livekitToken() {
  const key = need('LIVEKIT_API_KEY');
  const secret = need('LIVEKIT_API_SECRET');
  const now = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const p = b64u(JSON.stringify({ iss: key, sub: key, nbf: now, exp: now + 60, video: { roomList: true } }));
  const sig = crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${sig}`;
}
async function livekit() {
  const call = (token) => fetch('http://127.0.0.1:4105/twirp/livekit.RoomService/ListRooms', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: '{}',
    signal: AbortSignal.timeout(5000),
  });
  const r = await call(livekitToken());
  if (!r.ok) throw new Error(`ListRooms with dev-key token -> HTTP ${r.status}`);
  const j = await r.json();
  if (!Array.isArray(j.rooms ?? [])) throw new Error('ListRooms: no rooms array');
  const bad = await call(corruptSignature(livekitToken()));
  if (bad.ok) throw new Error('ListRooms accepted a token with a corrupted signature');
}

async function otlp() {
  const traceId = crypto.randomBytes(16).toString('hex');
  const spanId = crypto.randomBytes(8).toString('hex');
  const nowNs = BigInt(Date.now()) * 1000000n;
  const body = {
    resourceSpans: [{
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'smoke' } }] },
      scopeSpans: [{ scope: { name: 'smoke' }, spans: [{ traceId, spanId, name: 'smoke-span', kind: 1, startTimeUnixNano: String(nowNs), endTimeUnixNano: String(nowNs + 1000000n) }] }],
    }],
  };
  const r = await fetch('http://127.0.0.1:4106/v1/traces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`OTLP /v1/traces -> HTTP ${r.status}`);
  const auth = 'Basic ' + Buffer.from(`admin:${need('GRAFANA_ADMIN_PASSWORD')}`).toString('base64');
  await retry(async () => {
    const t = await fetch(`http://127.0.0.1:4107/api/datasources/proxy/uid/tempo/api/traces/${traceId}`, { headers: { authorization: auth }, signal: AbortSignal.timeout(5000) });
    if (!t.ok) throw new Error(`Tempo trace ${traceId} -> HTTP ${t.status}`);
    if (!(await t.text()).includes('smoke-span')) throw new Error('Tempo trace lacks smoke-span');
  }, { tries: 20, delay: 2000 });
}

// Order matters: first failure aborts. Names are what a failure prints.
export const checks = [
  ['postgres', postgres],
  ['valkey', valkey],
  ['redpanda', redpanda],
  ['s3', s3],
  ['livekit', livekit],
  ['otlp', otlp],
];
