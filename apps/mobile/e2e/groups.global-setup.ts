import { startGroupsStack, type GroupsStack } from './groups-stack';

let stack: GroupsStack | undefined;

export default async function globalSetup(): Promise<() => Promise<void>> {
  stack = await startGroupsStack();
  process.env['GROUPS_E2E_BASE_URL'] = stack.baseUrl;
  process.env['GROUPS_E2E_POSTGRES_URL'] = stack.postgresUrl;
  process.env['GROUPS_E2E_VALKEY_URL'] = stack.valkeyUrl;
  process.env['GROUPS_E2E_S3_ENDPOINT'] = stack.s3Endpoint;
  process.env['GROUPS_E2E_ARTIFACTS'] = stack.artifactsDir;
  process.env['GROUPS_E2E_SERVICE_LOGS'] = JSON.stringify(stack.serviceLogPaths);
  return async () => {
    await stack?.stop();
  };
}
