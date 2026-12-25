import { ClosingPool, logIdleClientError, provisionServiceSchema, requireEnv } from '@wisetalk/server-kernel';
import { SCHEMA } from './schema';

// Operator step: creates role svc_groups and schema groups. Run with an admin URL, once per environment.
const admin = new ClosingPool({ connectionString: requireEnv(process.env, 'ADMIN_DATABASE_URL') });
admin.on('error', logIdleClientError);
try {
  await provisionServiceSchema(admin, {
    schema: SCHEMA,
    role: 'svc_groups',
    password: requireEnv(process.env, 'SVC_GROUPS_DB_PASSWORD'),
  });
  console.log(`provisioned schema ${SCHEMA} and role svc_groups`);
} finally {
  await admin.end();
}
