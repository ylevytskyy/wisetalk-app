import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// AC-6: "edge has no DB connection configured". Structural check over edge's own source.
describe('edge has no database access', () => {
  const dir = new URL('.', import.meta.url).pathname;
  const sources = readdirSync(dir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
    .map((f) => ({ f, text: readFileSync(join(dir, f), 'utf8') }));

  it('imports no database driver, ORM or Testcontainers helper', () => {
    for (const { f, text } of sources) {
      expect(text, f).not.toMatch(/from\s+['"](pg|drizzle-orm[^'"]*|@testcontainers\/[^'"]*|@wisetalk\/server-testing)['"]/);
    }
  });

  it('reads no DATABASE_* environment variable', () => {
    for (const { f, text } of sources) expect(text, f).not.toMatch(/DATABASE|POSTGRES|PGHOST/i);
  });

  it('has sources to check', () => {
    expect(sources.map((s) => s.f)).toContain('echo.controller.ts');
  });
});
