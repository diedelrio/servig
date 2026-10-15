import ExcelJS from 'exceljs';
import { Prisma } from '@prisma/client';
import { HttpError } from '../../lib/http.js';
import { LAYOUTS, norm, type Column, type Kind, type Layout } from './layouts.js';

/** Una fila del archivo tal como se leyó (n = número de fila en la hoja, empezando en 1; cells empieza en 0). */
export type RawRow = { n: number; cells: unknown[] };
export type Parsed = { values: Record<string, string>; key: string };
export type RowError = { row: number; message: string };

const MAX_MONEY = new Prisma.Decimal('9999999.99');

/** Lee la primera hoja de un .xlsx (en streaming: no carga todo el libro en memoria) o un .csv (separador «;», «,» o tabulador). */
export async function readRows(buffer: Buffer): Promise<RawRow[]> {
  if (buffer.length >= 4 && buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0) {
    throw new HttpError(415, 'Es un Excel antiguo (.xls): guárdelo como «Libro de Excel (.xlsx)» o como CSV y vuelva a subirlo', 'XLS_NOT_SUPPORTED');
  }
  if (buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b) return readXlsx(buffer);
  return readCsv(buffer.toString('utf8'));
}

async function readXlsx(buffer: Buffer): Promise<RawRow[]> {
  const rows: RawRow[] = [];
  try {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    wb.worksheets[0]?.eachRow({ includeEmpty: false }, (row, n) => {
      const values = (row.values as unknown[]).slice(1); // exceljs numera las celdas desde 1
      if (values.some((v) => v !== null && v !== undefined && v !== '')) rows.push({ n, cells: values });
    });
  } catch {
    throw new HttpError(400, 'No se pudo leer el archivo: no parece un Excel (.xlsx) válido', 'UNREADABLE_FILE');
  }
  return rows;
}

function readCsv(text: string): RawRow[] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = [';', '\t', ','].map((d) => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: RawRow[] = [];
  let cell = '', cells: string[] = [], quoted = false, n = 1;
  const endRow = () => {
    cells.push(cell); cell = '';
    if (cells.some((c) => c.trim() !== '')) rows.push({ n, cells });
    cells = []; n++;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) { cells.push(cell); cell = ''; }
    else if (c === '\n') endRow();
    else if (c !== '\r') cell += c;
  }
  if (cell !== '' || cells.length) endRow();
  return rows;
}

/** El contenido de una celda como texto, venga como venga (texto, número, fórmula, texto con formato…). */
export function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number') return Number.isFinite(v) ? (Number.isInteger(v) ? BigInt(v).toString() : String(v)) : '';
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.richText)) return o.richText.map((r) => cellText((r as { text?: unknown }).text)).join('').trim();
    if ('result' in o) return cellText(o.result);
    if (typeof o.text === 'string') return o.text.trim();
  }
  return '';
}

/**
 * Importe a texto con 2 decimales. Acepta número, «12,50», «1.234,56», «1,234.56» y símbolos de moneda.
 * Devuelve '' si la celda está vacía y null si no es un importe válido (negativo, texto, demasiado grande).
 */
export function parseMoney(v: unknown): string | '' | null {
  let s: string;
  if (typeof v === 'number') s = Number.isFinite(v) ? String(v) : '';
  else s = cellText(v).replace(/[€$£\s]|EUR/gi, '');
  if (s === '') return '';
  const lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (lastComma >= 0) s = s.replace(/\./g, '').replace(',', '.');
  else if ((s.match(/\./g) ?? []).length > 1) s = s.replace(/\./g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const d = new Prisma.Decimal(s).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  return d.gt(MAX_MONEY) ? null : d.toFixed(2);
}

export type HeaderMap = Map<string, number>; // campo → posición de la columna

/** Empareja los encabezados de la primera fila con el formato elegido. Falla con un mensaje claro si falta alguno obligatorio. */
export function mapHeaders(layout: Layout, headerRow: unknown[]): HeaderMap {
  const found = new Map<string, number>();
  headerRow.forEach((h, i) => { const k = norm(cellText(h)); if (k && !found.has(k)) found.set(k, i); });
  const map: HeaderMap = new Map();
  const missing: string[] = [];
  for (const col of layout.columns) {
    const idx = [col.header, ...(col.aliases ?? [])].map(norm).map((k) => found.get(k)).find((i) => i !== undefined);
    if (idx !== undefined) map.set(col.field, idx);
    else if (col.required) missing.push(col.header);
  }
  if (missing.length) {
    throw new HttpError(
      400,
      `El archivo no tiene el formato de «${layout.label}»: faltan las columnas ${missing.map((m) => `«${m}»`).join(', ')}. ` +
        `Se esperan, en la primera fila: ${layout.columns.map((c) => c.header).join(', ')}.`,
      'WRONG_LAYOUT',
    );
  }
  return map;
}

/** Valida y convierte una fila. Una celda opcional vacía queda sin definir (no borra lo que ya hay). */
export function parseRow(layout: Layout, map: HeaderMap, row: RawRow): { ok: true; value: Parsed } | { ok: false; error: RowError } {
  const values: Record<string, string> = {};
  const fail = (message: string) => ({ ok: false as const, error: { row: row.n, message } });
  for (const col of layout.columns) {
    const idx = map.get(col.field);
    if (idx === undefined) continue;
    const raw = row.cells[idx];
    if (col.type === 'money') {
      const m = parseMoney(raw);
      if (m === null) return fail(`«${col.header}»: «${cellText(raw)}» no es un importe válido`);
      if (m === '' ) { if (col.required && col.field !== layout.priceField) return fail(`«${col.header}» vacío`); continue; }
      values[col.field] = m;
    } else {
      const t = cellText(raw);
      if (t === '') { if (col.required) return fail(`«${col.header}» vacío`); continue; }
      if (col.max && t.length > col.max) return fail(`«${col.header}» supera los ${col.max} caracteres`);
      values[col.field] = t;
    }
  }
  return { ok: true, value: { values, key: values[layout.keyField] } };
}

export const layoutOf = (kind: Kind) => LAYOUTS[kind];
export type { Column };
