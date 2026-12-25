import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './migrations',
  schemaFilter: ['messaging'],
  migrations: { schema: 'messaging', table: '__drizzle_migrations' },
});
