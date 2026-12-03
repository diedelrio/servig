import fs from 'node:fs';
const dir = new URL('./', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const t = fs.readFileSync(dir + 'timing.json', 'utf8'), m = fs.readFileSync(dir + 'shots/meta.json', 'utf8');
fs.writeFileSync(dir + 'data.js', `window.TIMING=${t};\nwindow.META=${m};\n`);
console.log('data.js listo');
