// Standard gRPC health check: node tools/scripts/grpc-health.mjs <host:port> [timeoutSeconds=30]
// Retries until the service answers; prints SERVING and exits 0, else exits 1.
import * as grpc from '@grpc/grpc-js';
import healthCheck from 'grpc-health-check';

const [address, timeout = '30'] = process.argv.slice(2);
if (!address) {
  console.error('usage: grpc-health.mjs <host:port> [timeoutSeconds]');
  process.exit(2);
}

const Health = grpc.makeGenericClientConstructor(healthCheck.service, 'Health');
const client = new Health(address, grpc.credentials.createInsecure());
const deadline = Date.now() + Number(timeout) * 1000;
let last = 'no answer';
while (Date.now() < deadline) {
  const status = await new Promise((resolve) => {
    client.check({ service: '' }, { deadline: Date.now() + 2000 }, (err, res) => resolve(err ? `error ${err.code}` : res.status));
  });
  last = String(status);
  if (last === 'SERVING') {
    console.log('SERVING');
    client.close();
    process.exit(0);
  }
  await new Promise((r) => setTimeout(r, 500));
}
console.error(`not SERVING after ${timeout}s (last: ${last})`);
client.close();
process.exit(1);
