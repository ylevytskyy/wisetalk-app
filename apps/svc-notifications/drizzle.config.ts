import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './migrations',
  schemaFilter: ['notifications'],
  migrations: { schema: 'notifications', table: '__drizzle_migrations' },
});
