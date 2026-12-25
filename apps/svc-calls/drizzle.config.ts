import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './migrations',
  schemaFilter: ['calls'],
  migrations: { schema: 'calls', table: '__drizzle_migrations' },
});
