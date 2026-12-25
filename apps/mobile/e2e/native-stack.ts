import { startStack } from './signup-stack';

// Local helper for native signup runs (iOS simulator, Android emulator): the services without the web export, edge on 3105, which is
// where the native app looks for it (src/config/endpoints.ts; the Android emulator reaches the host's loopback as 10.0.2.2).
// Usage from apps/mobile: pnpm exec tsx e2e/native-stack.ts   (needs Docker and the `build` output of edge, svc-identity, svc-keys)
// Prints `NATIVE-STACK READY <edge url> <admin db url> <valkey url>` and runs until SIGINT/SIGTERM. The admin URL and the dev
// sink are test-environment values; the stack's logs go to .workspace/logs/signup-e2e/.
async function main(): Promise<void> {
  const stack = await startStack({ edgePort: 3105, web: false });
  console.log(`NATIVE-STACK READY ${stack.baseUrl} ${stack.adminDatabaseUrl} ${stack.valkeyUrl}`);
  const stop = () => void stack.stop().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  setInterval(() => undefined, 1 << 30);
}

void main();
