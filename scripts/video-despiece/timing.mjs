import fs from 'node:fs';
const dir = new URL('./', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const script = JSON.parse(fs.readFileSync(dir + 'script.json', 'utf8'));
const RATE = 22050, BYTES = 2;

function readWav(path) {
  const b = fs.readFileSync(path);
  let p = 12, data = null, rate = RATE;
  while (p < b.length - 8) {
    const id = b.toString('ascii', p, p + 4), size = b.readUInt32LE(p + 4);
    if (id === 'fmt ') rate = b.readUInt32LE(p + 12);
    if (id === 'data') { data = b.subarray(p + 8, p + 8 + Math.min(size, b.length - p - 8)); break; }
    p += 8 + size + (size % 2);
  }
  if (rate !== RATE) throw new Error('frecuencia inesperada ' + rate);
  return data;
}
const silence = (sec) => Buffer.alloc(Math.round(sec * RATE) * BYTES);

const GAP = 0.3, LEAD = 0.9, TAIL = 0.6, HOLD_END = 4.5, FIRST = 0.8;
const chunks = [];
let t = 0;
const push = (buf) => { chunks.push(buf); t += buf.length / BYTES / RATE; };
const timing = { scenes: [] };
push(silence(FIRST));
script.scenes.forEach((sc, i) => {
  const scene = { id: sc.id, title: sc.title, start: t, phrases: [] };
  push(silence(LEAD));
  sc.phrases.forEach((ph, j) => {
    const wav = readWav(dir + `audio/s${i}p${j}.wav`);
    const start = t;
    push(wav);
    scene.phrases.push({ text: ph.sub, start, end: t });
    if (j < sc.phrases.length - 1) push(silence(GAP));
  });
  push(silence(i === script.scenes.length - 1 ? HOLD_END : TAIL));
  scene.end = t;
  timing.scenes.push(scene);
});
timing.total = t;
const pcm = Buffer.concat(chunks);
const header = Buffer.alloc(44);
header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8); header.write('fmt ', 12);
header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(RATE, 24);
header.writeUInt32LE(RATE * BYTES, 28); header.writeUInt16LE(BYTES, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
fs.writeFileSync(dir + 'narration.wav', Buffer.concat([header, pcm]));
fs.writeFileSync(dir + 'timing.json', JSON.stringify(timing, null, 1));
console.log('duración total', timing.total.toFixed(1), 's');
timing.scenes.forEach((s) => console.log(s.id.padEnd(9), s.start.toFixed(1), '→', s.end.toFixed(1), s.phrases.map((p) => (p.end - p.start).toFixed(1)).join(' ')));
