import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './migrations',
  schemaFilter: ['groups'],
  migrations: { schema: 'groups', table: '__drizzle_migrations' },
});
