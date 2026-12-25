import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './migrations',
  schemaFilter: ['keys'],
  migrations: { schema: 'keys', table: '__drizzle_migrations' },
});
