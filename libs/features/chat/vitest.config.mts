import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    {
      name: 'resolve-client-crypto-web',
      enforce: 'pre',
      resolveId(source, importer) {
        // Mirror Metro's web platform resolution only from the barrel (`index.ts`), avoiding
        // a self-import cycle inside `crypto.web.ts` which imports shared types/errors from `./crypto`.
        if (source === './crypto' && importer?.endsWith('libs/client/crypto/src/index.ts')) {
          return importer.replace(/index\.ts$/, 'crypto.web.ts');
        }
        return null;
      },
    },
  ],
  resolve: { tsconfigPaths: true },
  test: { include: ['src/**/*.spec.ts'] },
});
