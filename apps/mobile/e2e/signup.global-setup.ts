import { startStack, type Stack } from './signup-stack';

let stack: Stack | undefined;

// Starts the stack once for the run; the spec reads where it is from the environment (workers inherit it).
export default async function globalSetup(): Promise<() => Promise<void>> {
  stack = await startStack();
  process.env['SIGNUP_E2E_BASE_URL'] = stack.baseUrl;
  process.env['SIGNUP_E2E_ADMIN_DB_URL'] = stack.adminDatabaseUrl;
  process.env['SIGNUP_E2E_VALKEY_URL'] = stack.valkeyUrl;
  return async () => {
    await stack?.stop();
  };
}
