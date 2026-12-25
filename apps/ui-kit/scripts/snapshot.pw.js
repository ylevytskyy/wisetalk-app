// One light and one dark screenshot per story of the built Storybook, compared with the committed baselines.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { test, expect } = require('@playwright/test');

const { storyIds } = require('./snapshot-lib');

const webDir = process.env.SNAPSHOT_STORYBOOK_DIR ?? path.resolve(__dirname, '../../../dist/apps/ui-kit/web');
const ids = storyIds(JSON.parse(fs.readFileSync(path.join(webDir, 'index.json'), 'utf8')));
const THEMES = ['light', 'dark'];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.png': 'image/png' };

let server;
let baseUrl;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const file = path.join(webDir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(webDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(fs.readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(() => new Promise((resolve) => server.close(resolve)));

async function render(page, id, theme) {
  await page.goto(`${baseUrl}/iframe.html?id=${id}&viewMode=story&globals=theme:${theme}`);
  await page.waitForSelector('#storybook-root > *');
  await expect(page.locator('body.sb-show-errordisplay')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

test.describe('stories', () => {
  test('the built Storybook lists at least one story', () => {
    expect(ids.length).toBeGreaterThan(0);
  });

  for (const id of ids) {
    for (const theme of THEMES) {
      test(`compare ${id} [${theme}]`, async ({ page }) => {
        await render(page, id, theme);
        await expect(page).toHaveScreenshot(`${id}-${theme}.png`);
      });
    }
    test(`light and dark differ ${id}`, async ({ page }) => {
      await render(page, id, 'light');
      const light = await page.screenshot();
      await render(page, id, 'dark');
      const dark = await page.screenshot();
      expect(light.equals(dark), 'light and dark screenshots are identical').toBe(false);
    });
  }
});
