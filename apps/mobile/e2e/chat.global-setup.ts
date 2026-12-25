import { startChatStack, type ChatStack } from './chat-stack';

let stack: ChatStack | undefined;

export default async function globalSetup(): Promise<() => Promise<void>> {
  stack = await startChatStack();
  process.env['CHAT_E2E_BASE_URL'] = stack.baseUrl;
  process.env['CHAT_E2E_ADMIN_DB_URL'] = stack.adminDatabaseUrl;
  process.env['CHAT_E2E_VALKEY_URL'] = stack.valkeyUrl;
  process.env['CHAT_E2E_ARTIFACTS'] = stack.artifactsDir;
  return async () => {
    await stack?.stop();
  };
}
