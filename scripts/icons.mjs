// Renders public/logo.svg to the PNG sizes Chrome needs (manifest icons can't be SVG). Run: npm run icons
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const pub = resolve(import.meta.dirname, '../public');
const svg = readFileSync(`${pub}/logo.svg`, 'base64');
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
for (const size of [16, 32, 48, 128]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>*{margin:0}</style><img src="data:image/svg+xml;base64,${svg}" width="${size}" height="${size}">`);
  await page.locator('img').screenshot({ path: `${pub}/icons/icon${size}.png`, omitBackground: true });
}
await browser.close();
console.log('icons written');
