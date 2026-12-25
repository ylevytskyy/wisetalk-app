import { ClosingPool, logIdleClientError, provisionServiceSchema, requireEnv } from '@wisetalk/server-kernel';
import { SCHEMA } from './schema';

// Operator step: creates role svc_echo and schema echo. Run with an admin URL, once per environment.
const admin = new ClosingPool({ connectionString: requireEnv(process.env, 'ADMIN_DATABASE_URL') });
admin.on('error', logIdleClientError);
try {
  await provisionServiceSchema(admin, {
    schema: SCHEMA,
    role: 'svc_echo',
    password: requireEnv(process.env, 'SVC_ECHO_DB_PASSWORD'),
  });
  console.log(`provisioned schema ${SCHEMA} and role svc_echo`);
} finally {
  await admin.end();
}
