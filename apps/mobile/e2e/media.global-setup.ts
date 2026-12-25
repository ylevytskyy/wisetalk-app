import { startMediaStack, type MediaStack } from './media-stack';

let stack: MediaStack | undefined;

export default async function globalSetup(): Promise<() => Promise<void>> {
  stack = await startMediaStack();
  process.env['MEDIA_E2E_BASE_URL'] = stack.baseUrl;
  process.env['MEDIA_E2E_POSTGRES_URL'] = stack.postgresUrl;
  process.env['MEDIA_E2E_VALKEY_URL'] = stack.valkeyUrl;
  process.env['MEDIA_E2E_S3_ENDPOINT'] = stack.s3Endpoint;
  process.env['MEDIA_E2E_S3_BUCKET'] = stack.s3Bucket;
  process.env['MEDIA_E2E_S3_ACCESS_KEY'] = stack.s3AccessKey;
  process.env['MEDIA_E2E_S3_SECRET_KEY'] = stack.s3SecretKey;
  process.env['MEDIA_E2E_ARTIFACTS'] = stack.artifactsDir;
  process.env['MEDIA_E2E_SERVICE_LOGS'] = JSON.stringify(stack.serviceLogPaths);
  return async () => {
    await stack?.stop();
  };
}
