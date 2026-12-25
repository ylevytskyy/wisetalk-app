import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './migrations',
  schemaFilter: ['contacts'],
  migrations: { schema: 'contacts', table: '__drizzle_migrations' },
});
