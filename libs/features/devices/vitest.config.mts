import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    {
      name: 'resolve-client-crypto-web',
      enforce: 'pre',
      resolveId(source, importer) {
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
