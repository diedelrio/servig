import { HttpError } from './http.js';

/** Un movimiento leído del extracto. amount con signo: positivo = ingreso, negativo = cargo. */
export type ParsedTx = { bookedAt: string; amount: string; concept: string; reference: string | null };

const bad = (msg: string) => new HttpError(400, msg, 'BANK_FILE_INVALID');
const iso = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
};
/** Importe en céntimos → «123.45» (sin pasar por coma flotante). */
const fromCents = (c: bigint) => `${c < 0n ? '-' : ''}${(c < 0n ? -c : c) / 100n}.${String((c < 0n ? -c : c) % 100n).padStart(2, '0')}`;

/**
 * Cuaderno 43 (AEB, el extracto estándar de los bancos españoles). Cada línea mide 80 caracteres: 11 cabecera de cuenta,
 * 22 movimiento (fecha AAMMDD, clave 1 = cargo / 2 = ingreso, importe de 14 cifras con 2 decimales), 23 y 24 conceptos
 * complementarios, 33 final de cuenta y 88 fin de archivo.
 */
export function parseNorma43(text: string): ParsedTx[] {
  const out: ParsedTx[] = [];
  let cur: (ParsedTx & { extra: string[] }) | null = null;
  const flush = () => { if (cur) { out.push({ bookedAt: cur.bookedAt, amount: cur.amount, concept: [...cur.extra, cur.reference ?? ''].join(' ').replace(/\s+/g, ' ').trim() || 'Sin concepto', reference: cur.reference }); cur = null; } };
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.replace(/\s+$/, '');
    if (!l) continue;
    const code = l.slice(0, 2);
    if (code === '22') {
      flush();
      const d = l.slice(10, 16), key = l.slice(27, 28), cents = l.slice(28, 42);
      if (!/^\d{6}$/.test(d) || !/^\d{14}$/.test(cents) || (key !== '1' && key !== '2')) throw bad('Línea de movimiento no válida en el archivo (Norma 43)');
      const date = iso(2000 + Number(d.slice(0, 2)), Number(d.slice(2, 4)), Number(d.slice(4, 6)));
      if (!date) throw bad('Fecha no válida en el archivo (Norma 43)');
      const ref = l.slice(52, 64).trim() || l.slice(42, 52).trim() || null;
      cur = { bookedAt: date, amount: fromCents(key === '1' ? -BigInt(cents) : BigInt(cents)), concept: '', reference: ref, extra: [] };
    } else if (code === '23' && cur) {
      cur.extra.push(l.slice(4, 80).trim());
    }
  }
  flush();
  if (!out.length) throw bad('No se encontró ningún movimiento: ¿es un archivo de Norma 43?');
  return out;
}

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function parseDate(v: string) {
  const s = v.trim().replace(/\s.*$/, '');
  let m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m) return iso(Number(m[3]), Number(m[2]), Number(m[1]));
  m = s.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/);
  if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3]));
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2})$/);
  return m ? iso(2000 + Number(m[3]), Number(m[2]), Number(m[1])) : null;
}

/** «1.234,56», «1234.56», «-12,3», «(45,00)»: devuelve céntimos o null si no es un número. */
function parseAmount(v: string): bigint | null {
  let s = v.trim().replace(/[€\s]|EUR/gi, '');
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  if (!/^[\d.,]+$/.test(s)) return null;
  const lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
  const sepAt = Math.max(lastComma, lastDot);
  let intPart = s, dec = '';
  const after = sepAt >= 0 ? s.slice(sepAt + 1) : '';
  // El último separador es decimal si lo siguen 1-2 cifras, o si es una coma; «1.234» (punto y 3 cifras) son miles.
  if (sepAt >= 0 && (after.length <= 2 || (s[sepAt] === ',' && lastDot < sepAt && after.length !== 3) || (lastComma >= 0 && lastDot >= 0))) { intPart = s.slice(0, sepAt); dec = after; }
  const digits = intPart.replace(/[.,]/g, '');
  if (!/^\d*$/.test(digits) || !/^\d{0,2}$/.test(dec)) return null;
  const c = BigInt(digits || '0') * 100n + BigInt(dec.padEnd(2, '0') || '0');
  return neg ? -c : c;
}

const COLS = {
  date: ['fecha operacion', 'f operacion', 'fecha', 'fecha contable', 'f valor', 'fecha valor', 'date', 'booking date'],
  concept: ['concepto', 'descripcion', 'detalle', 'movimiento', 'concepto ampliado', 'description', 'observaciones'],
  amount: ['importe', 'cantidad', 'amount', 'importe eur'],
  debit: ['debe', 'cargo', 'cargos', 'debit'],
  credit: ['haber', 'abono', 'abonos', 'credit', 'ingreso'],
  reference: ['referencia', 'ref', 'nº documento', 'documento', 'reference'],
};

/** CSV de la banca online: detecta el separador, las columnas por su nombre y el formato de fechas e importes. */
export function parseBankCsv(text: string): ParsedTx[] {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  const delim = (l: string) => [';', '\t', ','].map((d) => [d, l.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const split = (l: string, d: string) => {
    const cells: string[] = []; let cur = '', q = false;
    for (const ch of l) { if (ch === '"') q = !q; else if (ch === d && !q) { cells.push(cur); cur = ''; } else cur += ch; }
    return [...cells, cur].map((c) => c.trim());
  };
  // La cabecera es la primera línea que nombra una columna de fecha y otra de importe (hay bancos que anteponen datos de la cuenta).
  let h = -1, d = ';', head: string[] = [];
  for (let i = 0; i < Math.min(lines.length, 30); i++) {
    const dd = delim(lines[i]), cells = split(lines[i], dd).map(norm);
    if (cells.some((c) => COLS.date.includes(c)) && cells.some((c) => [...COLS.amount, ...COLS.debit, ...COLS.credit].includes(c))) { h = i; d = dd; head = cells; break; }
  }
  if (h < 0) throw bad('No se reconocen las columnas: el archivo necesita al menos Fecha e Importe (o Debe y Haber)');
  const at = (names: string[]) => head.findIndex((c) => names.includes(c));
  const iDate = at(COLS.date), iConcept = at(COLS.concept), iAmount = at(COLS.amount), iDebit = at(COLS.debit), iCredit = at(COLS.credit), iRef = at(COLS.reference);
  const out: ParsedTx[] = [];
  for (const [n, line] of lines.slice(h + 1).entries()) {
    const c = split(line, d);
    if (c.every((x) => !x)) continue;
    const date = parseDate(c[iDate] ?? '');
    let cents: bigint | null = null;
    if (iAmount >= 0) cents = parseAmount(c[iAmount] ?? '');
    else {
      const dr = parseAmount(c[iDebit] ?? ''), cr = parseAmount(c[iCredit] ?? '');
      cents = dr === null && cr === null ? null : (cr ?? 0n) - (dr && dr < 0n ? -dr : dr ?? 0n);
    }
    if (!date || cents === null) {
      throw bad(`Línea ${h + n + 2}: fecha o importe no válidos`);
    }
    out.push({ bookedAt: date, amount: fromCents(cents), concept: (c[iConcept] ?? '').replace(/\s+/g, ' ').trim() || 'Sin concepto', reference: (iRef >= 0 && c[iRef]) || null });
  }
  if (!out.length) throw bad('El archivo no tiene movimientos');
  return out;
}

export function parseBankFile(text: string): { format: 'N43' | 'CSV'; rows: ParsedTx[] } {
  if (/^1[12]\d{2}/.test(text.trimStart().slice(0, 4)) && /^11\d{18}/.test(text.trimStart().slice(0, 20))) return { format: 'N43', rows: parseNorma43(text) };
  return { format: 'CSV', rows: parseBankCsv(text) };
}
