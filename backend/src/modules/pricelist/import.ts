import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { audit } from '../../lib/audit.js';
import { HttpError } from '../../lib/http.js';
import { getNumber } from '../../lib/settings.js';
import { keyOf } from '../catalogs/service.js';
import { DATA_FIELDS, LAYOUTS, type Kind } from './layouts.js';
import { mapHeaders, parseRow, readRows, type RowError } from './parse.js';

type Row = Record<string, string | null>;
type Db = Prisma.TransactionClient;

const TABLE: Record<Kind, 'SparePart' | 'Product'> = { PARTS: 'SparePart', PRODUCTS: 'Product' };
const MAX_ROWS = 100_000;
const MAX_REPORTED_ERRORS = 200;
const CHUNK = 1000;

export type ImportSummary = {
  kind: Kind
  filename: string
  rowsRead: number
  created: number
  updated: number
  unchanged: number
  skipped: number
  deactivated: number
  errors: RowError[]
  errorCount: number
  /** Primeras altas y cambios, para que quien importa vea qué va a pasar (solo en la simulación). */
  preview: { created: Row[]; updated: { before: Row; after: Row }[] }
  dryRun: boolean
  importId?: number
}

const delegate = (db: Db | typeof prisma, kind: Kind) =>
  (kind === 'PARTS' ? db.sparePart : db.product) as unknown as {
    findMany(a?: object): Promise<Record<string, unknown>[]>
    createMany(a: object): Promise<unknown>
    updateMany(a: object): Promise<{ count: number }>
  };

/** Valores de una fila existente en forma comparable con lo que trae el archivo (importes con 2 decimales, vacío = null). */
function snapshot(kind: Kind, r: Record<string, unknown>): Row {
  const out: Row = {};
  for (const f of DATA_FIELDS[kind].text) out[f] = (r[f] as string | null) ?? null;
  for (const f of DATA_FIELDS[kind].money) out[f] = r[f] == null ? null : new Prisma.Decimal(r[f] as Prisma.Decimal.Value).toFixed(2);
  return out;
}

const sameRow = (kind: Kind, a: Row, b: Row) => [...DATA_FIELDS[kind].text, ...DATA_FIELDS[kind].money].every((f) => (a[f] ?? null) === (b[f] ?? null));

/**
 * Importa (o simula importar) un archivo de lista de precios. En una importación real, dentro de UNA transacción:
 *   1. guarda copia de la lista vigente completa (PriceListBackupRow),
 *   2. da de alta las filas nuevas y actualiza las que cambian (las idénticas no se tocan),
 *   3. opcionalmente da de baja lo que ya no viene en el archivo.
 * Si algo falla, no queda nada a medias: ni copia ni cambios.
 * Una celda opcional vacía no borra el dato que ya había; una fila con error se omite y se informa, el resto sigue.
 */
export async function importPriceList(opts: { kind: Kind; buffer: Buffer; filename: string; userId: number; dryRun: boolean; deactivateMissing: boolean }): Promise<ImportSummary> {
  const { kind, buffer, filename, userId, dryRun, deactivateMissing } = opts;
  const layout = LAYOUTS[kind];
  const raw = await readRows(buffer);
  if (raw.length === 0) throw new HttpError(400, 'El archivo está vacío', 'EMPTY_FILE');
  if (raw.length - 1 > MAX_ROWS) throw new HttpError(400, `El archivo tiene más de ${MAX_ROWS} filas`, 'TOO_MANY_ROWS');
  const map = mapHeaders(layout, raw[0].cells);

  const errors: RowError[] = [];
  let errorCount = 0;
  const addError = (e: RowError) => { errorCount++; if (errors.length < MAX_REPORTED_ERRORS) errors.push(e); };
  // Si una clave se repite en el archivo, vale la última fila (la anterior se informa como omitida).
  const incoming = new Map<string, { values: Record<string, string>; row: number }>();
  let skipped = 0;
  for (const r of raw.slice(1)) {
    const p = parseRow(layout, map, r);
    if (!p.ok) { addError(p.error); skipped++; continue; }
    const key = p.value.key;
    if (incoming.has(key)) { addError({ row: incoming.get(key)!.row, message: `«${key}» está repetido más abajo: se toma la última fila` }); skipped++; }
    incoming.set(key, { values: p.value.values, row: r.n });
  }
  if (incoming.size === 0) {
    throw Object.assign(new HttpError(400, 'No hay ninguna fila válida para importar', 'NO_VALID_ROWS'), { details: errors.slice(0, 20).map((e) => ({ field: `fila ${e.row}`, message: e.message })) });
  }

  const run = async (db: Db): Promise<ImportSummary> => {
    const table = delegate(db, kind);
    const existingRows = await table.findMany();
    const existing = new Map(existingRows.map((r) => [r[layout.keyField] as string, r]));

    // Marcas: las que no existan en el catálogo de marcas se crean (solo en la importación real).
    const brandNames = new Map<string, string>(); // nameKey → nombre
    for (const { values } of incoming.values()) if (values.brandName) brandNames.set(keyOf(values.brandName), values.brandName);
    const brands = await db.brand.findMany({ where: { nameKey: { in: [...brandNames.keys()] } } });
    const brandId = new Map(brands.map((b) => [b.nameKey, b.id]));
    if (!dryRun) {
      for (const [k, name] of brandNames) {
        if (!brandId.has(k)) brandId.set(k, (await db.brand.create({ data: { name, nameKey: k } })).id);
      }
    }

    const toCreate: Row[] = [];
    const toUpdate: { id: number; after: Row; before: Row }[] = [];
    let unchanged = 0;
    for (const [key, { values }] of incoming) {
      const cur = existing.get(key);
      if (!cur) { toCreate.push({ ...values }); continue; }
      const before = snapshot(kind, cur);
      const after: Row = { ...before };
      for (const [f, v] of Object.entries(values)) after[f] = v;
      if (sameRow(kind, before, after)) unchanged++;
      else toUpdate.push({ id: cur.id as number, before, after });
    }
    const missing = deactivateMissing ? existingRows.filter((r) => r.active && !incoming.has(r[layout.keyField] as string)) : [];

    const summary: ImportSummary = {
      kind, filename, rowsRead: raw.length - 1, created: toCreate.length, updated: toUpdate.length, unchanged, skipped, deactivated: missing.length,
      errors, errorCount, dryRun,
      preview: { created: toCreate.slice(0, 20), updated: toUpdate.slice(0, 20).map(({ before, after }) => ({ before, after })) },
    };
    if (dryRun) return summary;

    // 1. Copia de seguridad de la lista vigente, antes de tocar nada.
    const imp = await db.priceListImport.create({ data: { kind, filename: filename.slice(0, 200), userId, rowsRead: summary.rowsRead, created: summary.created, updated: summary.updated, unchanged, skipped, deactivated: summary.deactivated, errors: errors.slice(0, 50) as unknown as Prisma.InputJsonValue, backupRows: existingRows.length } });
    await db.$executeRaw`INSERT INTO "PriceListBackupRow" ("importId", "key", "data") SELECT ${imp.id}, t.${Prisma.raw(`"${layout.keyField}"`)}, to_jsonb(t) FROM ${Prisma.raw(`"${TABLE[kind]}"`)} t`;

    // 2. Altas y cambios.
    const bid = (r: Row) => (r.brandName ? brandId.get(keyOf(r.brandName)) ?? null : null);
    for (let i = 0; i < toCreate.length; i += CHUNK) {
      await table.createMany({ data: toCreate.slice(i, i + CHUNK).map((r) => ({ ...r, brandId: bid(r) })) });
    }
    const fields = [...DATA_FIELDS[kind].text, ...DATA_FIELDS[kind].money];
    for (let i = 0; i < toUpdate.length; i += CHUNK) {
      const part = toUpdate.slice(i, i + CHUNK);
      const arr = (f: string) => part.map((u) => u.after[f] ?? null);
      const sets = [...fields, 'brandId'].map((f) => `"${f}" = v."${f}"`).join(', ');
      const cols = [...fields.map((f, n) => `unnest($${n + 2}::text[])${DATA_FIELDS[kind].money.includes(f) ? '::numeric' : ''} AS "${f}"`), `unnest($${fields.length + 2}::text[])::int AS "brandId"`].join(', ');
      await db.$executeRawUnsafe(
        `UPDATE "${TABLE[kind]}" t SET ${sets}, "updatedAt" = now() FROM (SELECT unnest($1::text[])::int AS id, ${cols}) v WHERE t.id = v.id`,
        part.map((u) => String(u.id)), ...fields.map(arr), part.map((u) => { const b = bid(u.after); return b === null ? null : String(b); }),
      );
    }
    // 3. Bajas de lo que ya no viene en el archivo.
    if (missing.length) await table.updateMany({ where: { id: { in: missing.map((r) => r.id as number) } }, data: { active: false } });

    // Retención: solo se conservan las copias de las últimas N importaciones de esta lista.
    const keep = await getNumber('pricelist.backupsToKeep');
    const old = await db.priceListImport.findMany({ where: { kind, backupPurgedAt: null }, orderBy: { id: 'desc' }, skip: keep, select: { id: true } });
    if (old.length) {
      await db.priceListBackupRow.deleteMany({ where: { importId: { in: old.map((o) => o.id) } } });
      await db.priceListImport.updateMany({ where: { id: { in: old.map((o) => o.id) } }, data: { backupPurgedAt: new Date() } });
    }
    return { ...summary, importId: imp.id };
  };

  if (dryRun) return run(prisma);
  const result = await prisma.$transaction(run, { timeout: 300_000, maxWait: 10_000 });
  await audit('PRICELIST_IMPORT', 'PriceListImport', result.importId, userId, { kind, filename, created: result.created, updated: result.updated, unchanged: result.unchanged, skipped: result.skipped, deactivated: result.deactivated });
  return result;
}
