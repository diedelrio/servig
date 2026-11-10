import { Prisma } from '@prisma/client';
import ExcelJS from 'exceljs';
import { prisma } from '../../lib/prisma.js';
import { audit } from '../../lib/audit.js';
import { HttpError } from '../../lib/http.js';
import { keyOf } from '../catalogs/service.js';
import { LAYOUTS, type Kind } from './layouts.js';

type Item = Record<string, unknown> & { id: number; stock?: { onHand: number; reserved: number; minimum: number; orderUnit?: number; location: string | null } | null };

const model = (kind: Kind) =>
  (kind === 'PARTS' ? prisma.sparePart : prisma.product) as unknown as {
    findMany(a: object): Promise<Item[]>
    findUnique(a: object): Promise<Item | null>
    count(a: object): Promise<number>
    create(a: object): Promise<Item>
    update(a: object): Promise<Item>
  };

const textFields = (kind: Kind) => (kind === 'PARTS' ? ['material', 'nameEs', 'namePt', 'nameEn', 'ean', 'brandName'] : ['code', 'name', 'ean', 'brandName', 'category']);

/** El ítem tal como lo ve la pantalla: importes como texto y existencias con el disponible ya calculado. */
function present(kind: Kind, r: Item) {
  const money = ['price', 'pricePrev', 'bandPrice', 'cost'];
  const out: Record<string, unknown> = { ...r };
  for (const f of money) if (f in out) out[f] = out[f] == null ? null : new Prisma.Decimal(out[f] as Prisma.Decimal.Value).toFixed(2);
  const s = r.stock;
  out.stock = { onHand: s?.onHand ?? 0, reserved: s?.reserved ?? 0, available: (s?.onHand ?? 0) - (s?.reserved ?? 0), minimum: s?.minimum ?? 0, orderUnit: s?.orderUnit ?? 1, location: s?.location ?? null };
  void kind;
  return out;
}

export async function list(kind: Kind, q: { q?: string; brand?: string; active?: string; page?: number; pageSize?: number }) {
  const pageSize = Math.min(Math.max(q.pageSize ?? 50, 1), 200);
  const page = Math.max(q.page ?? 1, 1);
  const where: Record<string, unknown> = {};
  const term = q.q?.trim();
  if (term) where.OR = [...textFields(kind).filter((f) => f !== 'brandName' || true).map((f) => ({ [f]: { contains: term, mode: 'insensitive' } }))];
  if (q.brand?.trim()) where.brandName = { equals: q.brand.trim(), mode: 'insensitive' };
  if (q.active === 'true') where.active = true;
  if (q.active === 'false') where.active = false;
  const m = model(kind);
  const [total, rows] = await Promise.all([
    m.count({ where }),
    m.findMany({ where, orderBy: { [kind === 'PARTS' ? 'material' : 'code']: 'asc' }, skip: (page - 1) * pageSize, take: pageSize, include: { stock: true } }),
  ]);
  return { total, page, pageSize, items: rows.map((r) => present(kind, r)) };
}

export async function get(kind: Kind, id: number) {
  const r = await model(kind).findUnique({ where: { id }, include: { stock: true } });
  if (!r) throw new HttpError(404, 'No encontrado');
  return present(kind, r);
}

/** Marcas que aparecen en la lista (para el filtro). */
export async function brandsOf(kind: Kind) {
  const rows = await model(kind).findMany({ select: { brandName: true }, distinct: ['brandName'], orderBy: { brandName: 'asc' } });
  return rows.map((r) => r.brandName as string);
}

async function resolveBrand(brandName: string) {
  const name = brandName.trim().replace(/\s+/g, ' ');
  const nameKey = keyOf(name);
  const b = await prisma.brand.upsert({ where: { nameKey }, update: {}, create: { name, nameKey } });
  return { brandId: b.id, brandName: b.name };
}

export type ItemInput = Record<string, string | boolean | null | undefined>;

export async function create(kind: Kind, userId: number, input: ItemInput) {
  const keyField = LAYOUTS[kind].keyField;
  const key = String(input[keyField] ?? '').trim();
  const m = model(kind);
  if (await m.findUnique({ where: { [keyField]: key } })) throw new HttpError(409, `Ya existe «${key}» en la lista`, 'DUPLICATE');
  const data = await cleanData(kind, input);
  const row = await m.create({ data: { ...data, [keyField]: key }, include: { stock: true } });
  await audit('PRICELIST_ITEM_CREATE', kind === 'PARTS' ? 'SparePart' : 'Product', row.id, userId, { key });
  return present(kind, row);
}

export async function update(kind: Kind, userId: number, id: number, input: ItemInput) {
  const m = model(kind);
  const cur = await m.findUnique({ where: { id } });
  if (!cur) throw new HttpError(404, 'No encontrado');
  const data = await cleanData(kind, input);
  if (typeof input.active === 'boolean') data.active = input.active;
  const row = await m.update({ where: { id }, data, include: { stock: true } });
  await audit(input.active !== undefined && Object.keys(input).length === 1 ? (input.active ? 'PRICELIST_ITEM_ACTIVATE' : 'PRICELIST_ITEM_DEACTIVATE') : 'PRICELIST_ITEM_UPDATE', kind === 'PARTS' ? 'SparePart' : 'Product', id, userId, { fields: Object.keys(input) });
  return present(kind, row);
}

async function cleanData(kind: Kind, input: ItemInput): Promise<Record<string, unknown>> {
  const keyField = LAYOUTS[kind].keyField;
  const data: Record<string, unknown> = {};
  for (const f of textFields(kind)) {
    if (f === keyField || f === 'brandName' || !(f in input)) continue;
    const v = input[f];
    data[f] = typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
  }
  for (const f of kind === 'PARTS' ? ['price', 'pricePrev', 'bandPrice'] : ['price', 'cost']) {
    if (!(f in input)) continue;
    const v = input[f];
    data[f] = v == null || v === '' ? null : new Prisma.Decimal(String(v)).toDecimalPlaces(2);
  }
  if (typeof input.brandName === 'string' && input.brandName.trim()) Object.assign(data, await resolveBrand(input.brandName));
  return data;
}

export async function imports(kind: Kind) {
  return prisma.priceListImport.findMany({ where: { kind }, orderBy: { id: 'desc' }, take: 50 });
}

/** Plantilla vacía con los encabezados del formato, para completarla y subirla. */
export async function template(kind: Kind) {
  const layout = LAYOUTS[kind];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(layout.label);
  ws.addRow(layout.columns.map((c) => c.header)).font = { bold: true };
  ws.columns.forEach((c, i) => { c.width = Math.max(14, layout.columns[i].header.length + 4); });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
