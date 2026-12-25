import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, resolve } from 'node:path';

import { expect, test, type Locator } from '@playwright/test';
import { themes } from '@wisetalk/ui-tokens';

// Serves the static web export (client routes such as /theme answer index.html) that `nx build mobile` writes; the test never builds it.
const DIST = resolve(__dirname, '../../../dist/apps/mobile');
const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

let server: Server;
let baseUrl: string;

test.beforeAll(async () => {
  expect(existsSync(join(DIST, 'index.html')), `run "pnpm nx build mobile" first: no ${DIST}/index.html`).toBe(true);
  server = createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    const file = normalize(join(DIST, pathname === '/' || extname(pathname) === '' ? 'index.html' : pathname));
    if (!file.startsWith(DIST) || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  await new Promise((done) => server.close(done));
});

// '#rrggbb' -> 'rgb(r, g, b)', the form getComputedStyle returns.
function rgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

const computed = (el: Locator, prop: string) => el.evaluate((node, p) => getComputedStyle(node).getPropertyValue(p), prop);

test('the themed title takes the light then the dark token color when the theme flips', async ({ page }) => {
  const problems: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(`console.error: ${msg.text()}`);
  });
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));

  await page.goto(`${baseUrl}/theme`);
  const title = page.getByTestId('themed-title');
  await expect(title).toBeVisible();

  const lightColor = await computed(title, 'color');
  expect(lightColor).toBe(rgb(themes.light.colors.textPrimary));
  expect(await computed(page.getByTestId('themed-root'), 'background-color')).toBe(rgb(themes.light.colors.background));

  await page.getByTestId('theme-toggle').click();

  await expect.poll(() => computed(title, 'color')).toBe(rgb(themes.dark.colors.textPrimary));
  expect(await computed(page.getByTestId('themed-root'), 'background-color')).toBe(rgb(themes.dark.colors.background));
  expect(await computed(title, 'color')).not.toBe(lightColor);

  expect(problems.filter((p) => /unistyles/i.test(p))).toEqual([]);
  expect(problems).toEqual([]);
});

test('the root layout fills the window, so every screen gets its full height', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto(`${baseUrl}/theme`);
  await expect(page.getByTestId('themed-title')).toBeVisible();

  const box = await page.getByTestId('safe-area-root').boundingBox();

  expect(box?.height).toBe(800);
});
