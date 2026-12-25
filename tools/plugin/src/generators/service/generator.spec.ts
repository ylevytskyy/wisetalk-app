import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { readJson } from '@nx/devkit';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { serviceGenerator } from './generator';

describe('service generator', () => {
  it('generating svc-foo into an empty tree yields apps/svc-foo/project.json tagged type:app and scope:server', async () => {
    const tree = createTreeWithEmptyWorkspace();

    await serviceGenerator(tree, { name: 'svc-foo' });

    expect(readJson(tree, 'apps/svc-foo/project.json')).toMatchObject({ name: 'svc-foo', tags: ['type:app', 'scope:server'] });
  });

  it.each(['foo', 'svc-', 'svc-Foo', 'svc-foo_bar', 'svc-1foo', '../svc-foo'])('rejects the name %s', async (name) => {
    const tree = createTreeWithEmptyWorkspace();
    const before = tree.listChanges().length;

    await expect(serviceGenerator(tree, { name })).rejects.toThrow(/service name/i);
    expect(tree.listChanges()).toHaveLength(before);
  });

  it('refuses to overwrite an existing project directory', async () => {
    const tree = createTreeWithEmptyWorkspace();
    await serviceGenerator(tree, { name: 'svc-foo' });

    await expect(serviceGenerator(tree, { name: 'svc-foo' })).rejects.toThrow(/already exists/i);
  });

  it("gives the service its own schema with an outbox table that has every column the relay selects, traceparent included", async () => {
    const tree = createTreeWithEmptyWorkspace();

    await serviceGenerator(tree, { name: 'svc-foo' });

    const sql = tree.read('apps/svc-foo/migrations/0000_init.sql', 'utf-8') ?? '';
    const outbox = /CREATE TABLE "foo"\."outbox" \(([\s\S]*?)\n\);/.exec(sql)?.[1] ?? '';
    for (const column of ['id', 'message_id', 'topic', 'key', 'payload', 'traceparent', 'published_at']) {
      expect(outbox, `outbox.${column}`).toContain(`"${column}"`);
    }
    expect(tree.read('apps/svc-foo/src/schema.ts', 'utf-8')).toContain("export const SCHEMA = 'foo';");
  });

  it('ships OTel init and a non-empty spec that asserts the tracer is initialised', async () => {
    const tree = createTreeWithEmptyWorkspace();

    await serviceGenerator(tree, { name: 'svc-foo' });

    expect(tree.read('apps/svc-foo/src/telemetry.ts', 'utf-8')).toContain("from '@wisetalk/server-observability'");
    const spec = tree.read('apps/svc-foo/src/telemetry.spec.ts', 'utf-8') ?? '';
    expect(spec).toMatch(/\bit\(/);
    expect(spec).toMatch(/expect\(/);
    expect(spec).toContain('startTelemetry');
  });

  describe('gRPC port', () => {
    const portOf = async (options: Parameters<typeof serviceGenerator>[1]) => {
      const tree = createTreeWithEmptyWorkspace();
      await serviceGenerator(tree, options);
      const main = tree.read(`apps/${options.name}/src/main.ts`, 'utf-8') ?? '';
      return Number(/'GRPC_ADDRESS', '127\.0\.0\.1:(\d+)'/.exec(main)?.[1]);
    };

    it('defaults to a stable port in 4200-4999, clear of the 4100-4119 stack block', async () => {
      const port = await portOf({ name: 'svc-foo' });

      expect(port).toBeGreaterThanOrEqual(4200);
      expect(port).toBeLessThanOrEqual(4999);
      expect(await portOf({ name: 'svc-foo' })).toBe(port);
    });

    it('takes an explicit --grpcPort', async () => {
      expect(await portOf({ name: 'svc-foo', grpcPort: 4777 })).toBe(4777);
    });

    it.each([4100, 4110, 4119, 80, 70000, 4300.5])('rejects the port %s', async (grpcPort) => {
      const tree = createTreeWithEmptyWorkspace();

      await expect(serviceGenerator(tree, { name: 'svc-foo', grpcPort })).rejects.toThrow(/port/i);
    });
  });

  it('ships the drizzle snapshot of the initial migration so the next drizzle-kit generate diffs against it', async () => {
    const tree = createTreeWithEmptyWorkspace();

    await serviceGenerator(tree, { name: 'svc-foo' });

    const snapshot = readJson(tree, 'apps/svc-foo/migrations/meta/0000_snapshot.json');
    expect(Object.keys(snapshot.tables)).toEqual(['foo.inbox', 'foo.outbox']);
    expect(Object.keys(snapshot.tables['foo.outbox'].columns)).toContain('traceparent');
  });

  // AC-12 "fails when the generator output drifts from the svc-echo wiring": render the template as `svc-echo` and compare
  // the shared files with the real service, so a change on either side that is not mirrored turns this red.
  describe('drift from apps/svc-echo', () => {
    const root = resolve(import.meta.dirname, '../../../../..');
    const real = (file: string) => readFileSync(resolve(root, 'apps/svc-echo', file), 'utf-8');
    const rendered = async () => {
      const tree = createTreeWithEmptyWorkspace();
      await serviceGenerator(tree, { name: 'svc-echo' });
      return (file: string) => tree.read(`apps/svc-echo/${file}`, 'utf-8') ?? '';
    };

    it.each(['tsconfig.json', 'tsconfig.app.json', 'drizzle.config.ts', 'src/echo.database.ts', 'src/provision.ts'])('%s is the same as in svc-echo', async (file) => {
      expect((await rendered())(file)).toBe(real(file));
    });

    it('project.json has the same tags and the same lint, test, typecheck, build, provision and serve targets', async () => {
      const generated = JSON.parse((await rendered())('project.json'));
      const echo = JSON.parse(real('project.json'));
      expect(generated.tags).toEqual(echo.tags);
      for (const target of ['lint', 'typecheck', 'build', 'provision', 'serve']) expect(generated.targets[target], target).toEqual(echo.targets[target]);
      // svc-echo's test target also waits for edge:build (its e2e needs it); the command and cwd are shared.
      expect(generated.targets.test.options).toEqual(echo.targets.test.options);
    });

    it('outbox and inbox tables are declared as in svc-echo', async () => {
      const tables = (src: string) => src.slice(src.indexOf('/** Transactional outbox')).split('/** Projection')[0].trim();
      expect(tables((await rendered())('src/schema.ts'))).toBe(tables(real('src/schema.ts')));
    });
  });

  it('derives identifiers from a name with hyphens and digits', async () => {
    const tree = createTreeWithEmptyWorkspace();

    await serviceGenerator(tree, { name: 'svc-pay-ment-2x' });

    expect(tree.read('apps/svc-pay-ment-2x/src/schema.ts', 'utf-8')).toContain("export const SCHEMA = 'pay_ment_2x';");
    expect(tree.read('apps/svc-pay-ment-2x/src/pay-ment-2x.database.ts', 'utf-8')).toContain('export class PayMent2xDatabase');
    expect(tree.read('apps/svc-pay-ment-2x/migrations/0000_init.sql', 'utf-8')).toContain('CREATE TABLE "pay_ment_2x"."outbox"');
    expect(tree.read('apps/svc-pay-ment-2x/src/main.ts', 'utf-8')).toContain('SVC_PAY_MENT_2X_DATABASE_URL');
  });

  describe('schema names', () => {
    it.each(['svc-public', 'svc-pg-catalog', 'svc-information-schema'])('rejects %s: its schema name is reserved in Postgres', async (name) => {
      const tree = createTreeWithEmptyWorkspace();

      await expect(serviceGenerator(tree, { name })).rejects.toThrow(/reserved schema/i);
    });

    it('rejects a name whose schema is already owned by another service in apps/', async () => {
      const tree = createTreeWithEmptyWorkspace();
      tree.write('apps/svc-legacy/src/schema.ts', "export const SCHEMA = 'foo';\n");

      await expect(serviceGenerator(tree, { name: 'svc-foo' })).rejects.toThrow(/schema "foo" is already used by apps\/svc-legacy/);
    });

    it('refuses svc-echo when it exists', async () => {
      const tree = createTreeWithEmptyWorkspace();
      tree.write('apps/svc-echo/src/schema.ts', "export const SCHEMA = 'echo';\n");

      await expect(serviceGenerator(tree, { name: 'svc-echo' })).rejects.toThrow(/already exists|already used/);
    });
  });
});
