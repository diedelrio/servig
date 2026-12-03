import { chromium } from 'playwright-core';
import fs from 'node:fs';
const dir = new URL('./', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
fs.mkdirSync(dir + 'snaps', { recursive: true });
const times = process.argv.slice(2).map(Number);
const b = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await (await b.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
await page.goto('file:///' + dir.replace(/\\/g, '/') + 'video.html');
await page.waitForFunction(() => document.getElementById('i00').complete && document.getElementById('iP').complete && document.getElementById('iS').complete);
for (const t of times) {
  await page.evaluate((t) => window.renderAt(t), t);
  await page.screenshot({ path: dir + `snaps/t${String(Math.round(t * 10)).padStart(4, '0')}.png` });
}
console.log('errores:', errs);
await b.close();
