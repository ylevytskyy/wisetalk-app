import { ClosingPool, logIdleClientError, provisionServiceSchema, requireEnv } from '@wisetalk/server-kernel';
import { SCHEMA } from './schema';

// Operator step: creates role svc_media and schema media. Run with an admin URL, once per environment.
const admin = new ClosingPool({ connectionString: requireEnv(process.env, 'ADMIN_DATABASE_URL') });
admin.on('error', logIdleClientError);
try {
  await provisionServiceSchema(admin, {
    schema: SCHEMA,
    role: 'svc_media',
    password: requireEnv(process.env, 'SVC_MEDIA_DB_PASSWORD'),
  });
  console.log(`provisioned schema ${SCHEMA} and role svc_media`);
} finally {
  await admin.end();
}
