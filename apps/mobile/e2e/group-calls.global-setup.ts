import { startGroupCallsStack, type GroupCallsStack } from './group-calls-stack';

let stack: GroupCallsStack | undefined;

export default async function globalSetup(): Promise<() => Promise<void>> {
  stack = await startGroupCallsStack();
  process.env['GROUP_CALLS_E2E_BASE_URL'] = stack.baseUrl;
  process.env['GROUP_CALLS_E2E_POSTGRES_URL'] = stack.postgresUrl;
  process.env['GROUP_CALLS_E2E_VALKEY_URL'] = stack.valkeyUrl;
  process.env['GROUP_CALLS_E2E_LIVEKIT_URL'] = stack.livekitUrl;
  process.env['GROUP_CALLS_E2E_LIVEKIT_API_URL'] = stack.livekitApiUrl;
  process.env['GROUP_CALLS_E2E_LIVEKIT_API_KEY'] = stack.livekitApiKey;
  process.env['GROUP_CALLS_E2E_LIVEKIT_API_SECRET'] = stack.livekitApiSecret;
  process.env['GROUP_CALLS_E2E_NOTIFICATIONS_GRPC_ADDR'] = stack.notificationsGrpcAddress;
  process.env['GROUP_CALLS_E2E_INTERNAL_SIGNING_KEY'] = stack.internalSigningKeyPem;
  process.env['GROUP_CALLS_E2E_INTERNAL_KID'] = stack.internalKid;
  process.env['GROUP_CALLS_E2E_ARTIFACTS'] = stack.artifactsDir;
  process.env['GROUP_CALLS_E2E_SERVICE_LOGS'] = JSON.stringify(stack.serviceLogPaths);
  return async () => {
    await stack?.stop();
  };
}
