// Genera backend/src/data/postal-es.json (código postal → municipios) a partir del listado gratuito de GeoNames.
//
//   1) Descargar https://download.geonames.org/export/zip/ES.zip y descomprimir ES.txt
//   2) node scripts/build-postal-es.mjs ruta/a/ES.txt
//
// Origen: GeoNames (https://www.geonames.org/), licencia Creative Commons Attribution 4.0 (ver src/data/POSTAL-ES-NOTICE.md).
// La provincia NO sale de aquí: se deduce de las dos primeras cifras del código postal (lib/postalCodes.ts).
import { readFileSync, writeFileSync } from 'node:fs';

const [, , input] = process.argv;
if (!input) {
  console.error('Uso: node scripts/build-postal-es.mjs ruta/a/ES.txt');
  process.exit(1);
}

// Nombres de lugar sin municipio: GeoNames los trae con cada palabra en mayúscula («Pinar De Los Franceses»); se arreglan las partículas.
const SMALL = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'e', 'en', 'al', 'con', 'sobre', 'a']);
const fixCase = (s) => s.split(' ').map((w, i) => (i > 0 && SMALL.has(w.toLowerCase()) ? w.toLowerCase() : w)).join(' ');

// Columnas de GeoNames: país, código postal, lugar, comunidad, cód. comunidad, provincia, cód. provincia, municipio, cód. municipio, lat, lon, precisión
const out = {};
let rows = 0;
for (const line of readFileSync(input, 'utf8').split('\n')) {
  const c = line.split('\t');
  if (c.length < 8 || !/^\d{5}$/.test(c[1])) continue;
  rows++;
  // El municipio (nombre INE) es lo que va en una dirección postal; el «lugar» mezcla barrios y mayúsculas irregulares.
  const city = c[7] ? c[7].trim() : fixCase(c[2].trim());
  if (!city) continue;
  const list = (out[c[1]] ??= []);
  if (!list.includes(city)) list.push(city);
}
const sorted = Object.fromEntries(Object.keys(out).sort().map((k) => [k, out[k].sort((a, b) => a.localeCompare(b, 'es'))]));
writeFileSync(new URL('../src/data/postal-es.json', import.meta.url), JSON.stringify(sorted));
const multi = Object.values(sorted).filter((l) => l.length > 1).length;
console.log(`${rows} filas → ${Object.keys(sorted).length} códigos postales (${multi} con más de un municipio)`);
