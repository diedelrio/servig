import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { audit } from '../../lib/audit.js';
import { HttpError } from '../../lib/http.js';
import { adjust, allocatePending, lockStock, shrinkReservations, type StockKind } from './core.js';

const label = (k: StockKind) => (k === 'PARTS' ? 'SparePart' : 'Product');
const searchFields = (k: StockKind) => (k === 'PARTS' ? ['material', 'nameEs', 'namePt', 'nameEn', 'ean', 'brandName'] : ['code', 'name', 'ean', 'brandName', 'category']);

type Item = Record<string, unknown> & { id: number; stock: { onHand: number; reserved: number; minimum: number; orderUnit?: number; location: string | null } | null };
const model = (k: StockKind) =>
  (k === 'PARTS' ? prisma.sparePart : prisma.product) as unknown as {
    findMany(a: object): Promise<Item[]>
    findUnique(a: object): Promise<Item | null>
    count(a: object): Promise<number>
    update(a: object): Promise<Item>
  };

const view = (r: Item) => {
  const s = r.stock;
  const onHand = s?.onHand ?? 0, reserved = s?.reserved ?? 0, minimum = s?.minimum ?? 0;
  const { stock: _s, ...rest } = r;
  void _s;
  const out: Record<string, unknown> = { ...rest };
  for (const f of ['price', 'pricePrev', 'bandPrice', 'cost']) if (f in out) out[f] = out[f] == null ? null : new Prisma.Decimal(out[f] as Prisma.Decimal.Value).toFixed(2);
  return { ...out, onHand, reserved, available: onHand - reserved, minimum, orderUnit: s?.orderUnit ?? 1, location: s?.location ?? null, low: minimum > 0 && onHand - reserved <= minimum };
};

export async function list(kind: StockKind, q: { q?: string; brand?: string; active?: string; filter?: string; page?: number; pageSize?: number }) {
  const pageSize = Math.min(Math.max(q.pageSize ?? 50, 1), 200);
  const page = Math.max(q.page ?? 1, 1);
  const where: Record<string, unknown> = {};
  const and: object[] = [];
  const term = q.q?.trim();
  if (term) and.push({ OR: searchFields(kind).map((f) => ({ [f]: { contains: term, mode: 'insensitive' } })) });
  if (q.brand?.trim()) where.brandName = { equals: q.brand.trim(), mode: 'insensitive' };
  if (q.active === 'true') where.active = true;
  if (q.active === 'false') where.active = false;
  const table = kind === 'PARTS' ? 'SparePartStock' : 'ProductStock', fk = kind === 'PARTS' ? 'sparePartId' : 'productId';
  const cond = { low: '"minimum" > 0 AND "onHand" - "reserved" <= "minimum"', inStock: '"onHand" > 0', reserved: '"reserved" > 0' }[q.filter ?? ''];
  if (cond) {
    const ids = await prisma.$queryRawUnsafe<{ id: number }[]>(`SELECT "${fk}" AS id FROM "${table}" WHERE ${cond}`);
    and.push({ id: { in: ids.map((r) => r.id) } });
  }
  if (and.length) where.AND = and;
  const m = model(kind);
  const [total, rows] = await Promise.all([
    m.count({ where }),
    m.findMany({ where, orderBy: { [kind === 'PARTS' ? 'material' : 'code']: 'asc' }, skip: (page - 1) * pageSize, take: pageSize, include: { stock: true } }),
  ]);
  return { total, page, pageSize, items: rows.map(view) };
}

async function item(kind: StockKind, id: number) {
  const r = await model(kind).findUnique({ where: { id }, include: { stock: true } });
  if (!r) throw new HttpError(404, 'No encontrado');
  return r;
}

export async function get(kind: StockKind, id: number) {
  return view(await item(kind, id));
}

export type MoveInput = { type: 'ENTRADA' | 'SALIDA' | 'AJUSTE'; quantity: number; reason?: string | null };

/**
 * Movimiento manual de existencias:
 *  - ENTRADA: llega mercancía (+quantity). Si es un repuesto, cubre por orden las reparaciones que lo esperaban.
 *  - SALIDA: sale mercancía (−quantity); solo de lo disponible (no de lo reservado).
 *  - AJUSTE: inventario; `quantity` es lo contado y pasa a ser las existencias. Si queda por debajo de lo reservado, se liberan reservas.
 */
export async function move(kind: StockKind, userId: number, id: number, input: MoveInput) {
  const cur = await item(kind, id);
  if (!cur.active && input.type === 'ENTRADA') throw new HttpError(409, 'El ítem está inactivo: reactívelo antes de ingresar existencias', 'ITEM_INACTIVE');
  const touched = await prisma.$transaction(async (tx) => {
    const ctx = { userId, reason: input.reason };
    let repairs: number[] = [];
    if (input.type === 'AJUSTE') {
      const s = await lockStock(tx, kind, id);
      if (s.reserved > input.quantity) repairs = repairs.concat(await shrinkReservations(tx, kind, id, input.quantity));
      await adjust(tx, kind, id, 'AJUSTE', input.quantity - s.onHand, ctx);
    } else {
      await adjust(tx, kind, id, input.type, input.type === 'ENTRADA' ? input.quantity : -input.quantity, ctx);
    }
    if (kind === 'PARTS' && input.type !== 'SALIDA') repairs = repairs.concat(await allocatePending(tx, id));
    return [...new Set(repairs)];
  });
  await audit('STOCK_' + input.type, label(kind), id, userId, { quantity: input.quantity, reason: input.reason ?? null, repairs: touched });
  return { ...view(await item(kind, id)), affectedRepairs: touched };
}

export async function updateSettings(kind: StockKind, userId: number, id: number, input: { minimum?: number; orderUnit?: number; location?: string | null }) {
  await item(kind, id);
  if (input.orderUnit !== undefined && kind !== 'PARTS') throw new HttpError(400, 'La unidad de pedido solo se define en los repuestos', 'ORDER_UNIT_PARTS_ONLY');
  await prisma.$transaction(async (tx) => {
    await lockStock(tx, kind, id);
    const data = { ...(input.minimum !== undefined ? { minimum: input.minimum } : {}), ...(input.orderUnit !== undefined ? { orderUnit: input.orderUnit } : {}), ...(input.location !== undefined ? { location: input.location?.trim() || null } : {}) };
    if (kind === 'PARTS') await tx.sparePartStock.update({ where: { sparePartId: id }, data });
    else await tx.productStock.update({ where: { productId: id }, data });
  });
  await audit('STOCK_SETTINGS', label(kind), id, userId, input);
  return view(await item(kind, id));
}

/** Inactivar un ítem que ya no se vende. Con unidades reservadas no se puede: hay reparaciones que las esperan. */
export async function setActive(kind: StockKind, userId: number, id: number, active: boolean) {
  const cur = view(await item(kind, id));
  if (!active && (cur.reserved as number) > 0) throw new HttpError(409, `Tiene ${cur.reserved} unidades reservadas para reparaciones aprobadas: no se puede inactivar`, 'STOCK_RESERVED');
  if (!active && kind === 'PARTS') {
    const waiting = await prisma.repairSparePart.count({ where: { sparePartId: id, stockReserved: false, status: { in: ['SOLICITADO', 'PEDIDO_A_MARCA'] }, repair: { status: { notIn: ['ENTREGADO', 'CANCELADO'] } } } });
    if (waiting) throw new HttpError(409, 'Hay reparaciones esperando este repuesto: no se puede inactivar', 'PART_WAITING');
  }
  await model(kind).update({ where: { id }, data: { active } });
  await audit(active ? 'PRICELIST_ITEM_ACTIVATE' : 'PRICELIST_ITEM_DEACTIVATE', label(kind), id, userId, { source: 'stock' });
  return view(await item(kind, id));
}

export async function movements(kind: StockKind, id: number, limit = 100) {
  await item(kind, id);
  const rows = await prisma.stockMovement.findMany({ where: kind === 'PARTS' ? { sparePartId: id } : { productId: id }, orderBy: { id: 'desc' }, take: Math.min(limit, 500) });
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.userId).filter((v): v is number => v !== null))] } }, select: { id: true, firstName: true, lastName: true } });
  const name = new Map(users.map((u) => [u.id, `${u.firstName} ${u.lastName}`]));
  return rows.map((r) => ({ ...r, userName: r.userId ? name.get(r.userId) ?? null : null }));
}
