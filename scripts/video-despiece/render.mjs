import { chromium } from 'playwright-core';
import fs from 'node:fs';
const dir = new URL('./', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const timing = JSON.parse(fs.readFileSync(dir + 'timing.json', 'utf8'));
const FPS = 30, N = Math.ceil(timing.total * FPS), WORKERS = 4;
fs.rmSync(dir + 'frames', { recursive: true, force: true }); fs.mkdirSync(dir + 'frames', { recursive: true });
const b = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
let done = 0;
async function worker(w) {
  const page = await (await b.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  await page.goto('file:///' + dir.split('\\').join('/') + 'video.html');
  await page.waitForFunction(() => [...document.images].every((i) => i.complete));
  for (let f = w; f < N; f += WORKERS) {
    await page.evaluate((t) => window.renderAt(t), f / FPS);
    await page.screenshot({ path: dir + `frames/f${String(f).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 92 });
    if (++done % 300 === 0) console.log(`frames ${done}/${N}`);
  }
}
await Promise.all(Array.from({ length: WORKERS }, (_, w) => worker(w)));
console.log('FRAMES LISTOS', N);
await b.close();
