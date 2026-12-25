import { startCallsStack, type CallsStack } from './calls-stack';

let stack: CallsStack | undefined;

export default async function globalSetup(): Promise<() => Promise<void>> {
  stack = await startCallsStack();
  process.env['CALLS_E2E_BASE_URL'] = stack.baseUrl;
  process.env['CALLS_E2E_POSTGRES_URL'] = stack.postgresUrl;
  process.env['CALLS_E2E_VALKEY_URL'] = stack.valkeyUrl;
  process.env['CALLS_E2E_LIVEKIT_URL'] = stack.livekitUrl;
  process.env['CALLS_E2E_LIVEKIT_API_URL'] = stack.livekitApiUrl;
  process.env['CALLS_E2E_LIVEKIT_API_KEY'] = stack.livekitApiKey;
  process.env['CALLS_E2E_LIVEKIT_API_SECRET'] = stack.livekitApiSecret;
  process.env['CALLS_E2E_NOTIFICATIONS_GRPC_ADDR'] = stack.notificationsGrpcAddress;
  process.env['CALLS_E2E_INTERNAL_SIGNING_KEY'] = stack.internalSigningKeyPem;
  process.env['CALLS_E2E_INTERNAL_KID'] = stack.internalKid;
  process.env['CALLS_E2E_ARTIFACTS'] = stack.artifactsDir;
  process.env['CALLS_E2E_SERVICE_LOGS'] = JSON.stringify(stack.serviceLogPaths);
  return async () => {
    await stack?.stop();
  };
}
