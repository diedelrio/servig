import { Prisma, type StockMovementKind } from '@prisma/client';
import { HttpError } from '../../lib/http.js';
import { detachFromDraft } from '../brandorders/detach.js';

export type Db = Prisma.TransactionClient;
export type StockKind = 'PARTS' | 'PRODUCTS';

const T = {
  PARTS: { table: 'SparePartStock', fk: 'sparePartId' },
  PRODUCTS: { table: 'ProductStock', fk: 'productId' },
} as const;

export type StockRow = { onHand: number; reserved: number };

/**
 * Bloquea (FOR UPDATE) la fila de existencias del ítem hasta el final de la transacción, creándola si no existe.
 * Todas las operaciones que cambian stock pasan por aquí: dos presupuestos aprobados a la vez no pueden reservar la misma unidad.
 */
export async function lockStock(db: Db, kind: StockKind, itemId: number): Promise<StockRow> {
  const { table, fk } = T[kind];
  await db.$executeRawUnsafe(`INSERT INTO "${table}" ("${fk}", "updatedAt") VALUES ($1, now()) ON CONFLICT ("${fk}") DO NOTHING`, itemId);
  const rows = await db.$queryRawUnsafe<StockRow[]>(`SELECT "onHand", "reserved" FROM "${table}" WHERE "${fk}" = $1 FOR UPDATE`, itemId);
  return rows[0];
}

const setStock = (db: Db, kind: StockKind, itemId: number, onHand: number, reserved: number) =>
  db.$executeRawUnsafe(`UPDATE "${T[kind].table}" SET "onHand" = $2, "reserved" = $3, "updatedAt" = now() WHERE "${T[kind].fk}" = $1`, itemId, onHand, reserved);

export type MoveCtx = { userId?: number | null; reason?: string | null; repairId?: number | null; brandOrderId?: number | null };

/** Anota el movimiento en el libro de existencias. */
const record = (db: Db, kind: StockKind, itemId: number, mk: StockMovementKind, quantity: number, balanceAfter: number, ctx: MoveCtx) =>
  db.stockMovement.create({
    data: {
      [T[kind].fk]: itemId, kind: mk, quantity, balanceAfter,
      reason: ctx.reason?.slice(0, 300) ?? null, userId: ctx.userId ?? null, repairId: ctx.repairId ?? null, brandOrderId: ctx.brandOrderId ?? null,
    },
  });

/** Reserva hasta `qty` unidades de lo disponible. Devuelve cuántas reservó (puede ser menos o 0). */
export async function reserve(db: Db, kind: StockKind, itemId: number, qty: number) {
  const s = await lockStock(db, kind, itemId);
  const take = Math.min(Math.max(s.onHand - s.reserved, 0), qty);
  if (take > 0) await setStock(db, kind, itemId, s.onHand, s.reserved + take);
  return take;
}

export async function release(db: Db, kind: StockKind, itemId: number, qty: number) {
  const s = await lockStock(db, kind, itemId);
  await setStock(db, kind, itemId, s.onHand, Math.max(s.reserved - qty, 0));
}

/** Entrega de unidades reservadas (o libres si no había reserva): baja las existencias físicas. */
export async function consume(db: Db, kind: StockKind, itemId: number, qty: number, ctx: MoveCtx, fromReserved = true) {
  const s = await lockStock(db, kind, itemId);
  const onHand = Math.max(s.onHand - qty, 0);
  const reserved = Math.min(fromReserved ? Math.max(s.reserved - qty, 0) : s.reserved, onHand);
  await setStock(db, kind, itemId, onHand, reserved);
  await record(db, kind, itemId, 'CONSUMO', -qty, onHand, ctx);
}

/** Cambia las existencias físicas y lo anota. `delta` negativo = salida. No deja el stock por debajo de lo reservado. */
export async function adjust(db: Db, kind: StockKind, itemId: number, mk: StockMovementKind, delta: number, ctx: MoveCtx) {
  const s = await lockStock(db, kind, itemId);
  const onHand = s.onHand + delta;
  if (onHand < 0) throw new HttpError(409, 'No hay existencias suficientes', 'INSUFFICIENT_STOCK');
  if (delta < 0 && onHand < s.reserved && mk !== 'AJUSTE') {
    throw new HttpError(409, `Solo hay ${s.onHand - s.reserved} unidades disponibles: el resto está reservado para reparaciones aprobadas`, 'STOCK_RESERVED');
  }
  await setStock(db, kind, itemId, onHand, Math.min(s.reserved, onHand));
  await record(db, kind, itemId, mk, delta, onHand, ctx);
  return { onHand, reservedBefore: s.reserved, reserved: Math.min(s.reserved, onHand) };
}

/**
 * Antes de bajar las existencias a `targetOnHand` (inventario) por debajo de lo reservado, libera reservas, las más recientes primero,
 * hasta que cuadre. Repuestos: la línea vuelve a «solicitado» y se pedirá a la marca. Devuelve las reparaciones afectadas.
 */
export async function shrinkReservations(db: Db, kind: StockKind, itemId: number, targetOnHand?: number): Promise<number[]> {
  const s = await lockStock(db, kind, itemId);
  let excess = s.reserved - (targetOnHand ?? s.onHand);
  let released = 0;
  if (excess <= 0) return [];
  const affected = new Set<number>();
  if (kind === 'PARTS') {
    const rows = await db.repairSparePart.findMany({ where: { sparePartId: itemId, stockReserved: true, status: 'RECIBIDO' }, orderBy: { id: 'desc' } });
    for (const r of rows) {
      if (excess <= 0) break;
      await db.repairSparePart.update({ where: { id: r.id }, data: { stockReserved: false, status: 'SOLICITADO', receivedAt: null, brandOrderLineId: null } });
      excess -= r.quantity;
      released += r.quantity;
      affected.add(r.repairId);
    }
  } else {
    const items = await db.quoteItem.findMany({ where: { productId: itemId, reservedQty: { gt: 0 }, consumedAt: null }, orderBy: { id: 'desc' }, include: { version: { include: { quote: true } } } });
    for (const it of items) {
      if (excess <= 0) break;
      const cut = Math.min(excess, it.reservedQty);
      await db.quoteItem.update({ where: { id: it.id }, data: { reservedQty: it.reservedQty - cut } });
      excess -= cut;
      released += cut;
      affected.add(it.version.quote.repairId);
    }
  }
  await setStock(db, kind, itemId, s.onHand, Math.min(Math.max(s.reserved - released, 0), s.onHand));
  return [...affected];
}

/**
 * Cuando entra stock de un repuesto: cubre por orden de antigüedad (FIFO) las líneas de reparaciones que lo esperaban.
 * Solo cubre líneas completas, y se detiene en la primera que no cabe (así una línea grande no se salta para siempre).
 * Devuelve las reparaciones cuyas líneas se cubrieron.
 */
export async function allocatePending(db: Db, partId: number): Promise<number[]> {
  const waiting = await db.repairSparePart.findMany({
    where: { sparePartId: partId, stockReserved: false, status: { in: ['NECESARIO', 'SOLICITADO', 'PEDIDO_A_MARCA'] }, repair: { status: { notIn: ['ENTREGADO', 'CANCELADO'] } } },
    orderBy: { id: 'asc' },
  });
  const done = new Set<number>();
  for (const w of waiting) {
    const got = await reserve(db, 'PARTS', partId, w.quantity);
    if (got < w.quantity) {
      if (got > 0) await release(db, 'PARTS', partId, got);
      break;
    }
    await detachFromDraft(db, w); // si esperaba un pedido en borrador, ya no hace falta pedirlo
    await db.repairSparePart.update({ where: { id: w.id }, data: { stockReserved: true, status: 'RECIBIDO', receivedAt: new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z') } });
    done.add(w.repairId);
  }
  return [...done];
}
