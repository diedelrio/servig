import { prisma } from '../../lib/prisma.js';
import { audit } from '../../lib/audit.js';
import type { Prisma } from '@prisma/client';
import { detachFromDraft } from '../brandorders/detach.js';
import { allocatePending, consume, release, reserve, type Db } from './core.js';

const today = () => new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');

/**
 * Libera todo lo que una reparación tenía reservado (al cancelarla): las unidades vuelven a estar disponibles y cubren,
 * por orden, a otras reparaciones que esperaban ese repuesto. Las líneas sin instalar quedan canceladas.
 */
export async function releaseRepairStock(repairId: number, userId?: number | null) {
  const touched: number[] = [];
  await prisma.$transaction(async (tx) => {
    const lines = await tx.repairSparePart.findMany({ where: { repairId, sparePartId: { not: null }, status: { notIn: ['INSTALADO', 'CANCELADO'] } } });
    const freedParts = new Set<number>();
    for (const l of lines) {
      if (l.stockReserved) { await release(tx, 'PARTS', l.sparePartId!, l.quantity); freedParts.add(l.sparePartId!); }
      await detachFromDraft(tx, l);
      await tx.repairSparePart.update({ where: { id: l.id }, data: { status: 'CANCELADO', stockReserved: false } });
    }
    for (const id of freedParts) touched.push(...(await allocatePending(tx, id)));
    const items = await tx.quoteItem.findMany({ where: { productId: { not: null }, reservedQty: { gt: 0 }, consumedAt: null, version: { quote: { repairId } } } });
    for (const it of items) {
      await release(tx, 'PRODUCTS', it.productId!, it.reservedQty);
      await tx.quoteItem.update({ where: { id: it.id }, data: { reservedQty: 0 } });
    }
  });
  await audit('STOCK_RELEASED', 'Repair', repairId, userId ?? null, { alsoCovered: touched });
  return touched;
}

/** Al entregar la herramienta, los productos vendidos salen del stock (las unidades reservadas se consumen). */
export async function consumeDeliveredProducts(repairId: number, userId?: number | null) {
  await prisma.$transaction(async (tx) => {
    const items = await tx.quoteItem.findMany({ where: { productId: { not: null }, reservedQty: { gt: 0 }, consumedAt: null, version: { quote: { repairId, currentVersion: { gt: 0 } }, status: 'APROBADO' } }, include: { product: true } });
    for (const it of items) {
      await consume(tx, 'PRODUCTS', it.productId!, it.reservedQty, { userId, repairId, reason: `Entrega de la reparación: ${it.product?.code ?? ''}` });
      await tx.quoteItem.update({ where: { id: it.id }, data: { consumedAt: new Date(), reservedQty: 0 } });
    }
  });
}

/** Repuesto instalado: sale del stock lo que estaba reservado para esa línea. */
export async function consumeInstalledPart(tx: Db, line: { id: number; repairId: number; sparePartId: number; quantity: number; stockReserved: boolean }, userId?: number | null) {
  await consume(tx, 'PARTS', line.sparePartId, line.quantity, { userId, repairId: line.repairId, reason: 'Repuesto instalado en la reparación' }, line.stockReserved);
  await tx.repairSparePart.update({ where: { id: line.id }, data: { stockReserved: false } });
}

/**
 * Agrega a una reparación un repuesto de la lista: reserva lo que haya en stock (línea «recibido») y deja lo que falte «solicitado»,
 * a la espera de pedirlo a la marca. El precio es el de la lista (o el del presupuesto aprobado, si se indica).
 */
export async function addPartLine(tx: Db, a: { repairId: number; part: { id: number; material: string; nameEs: string; brandName: string }; quantity: number; unitPrice: Prisma.Decimal.Value; createdById: number; notes?: string | null }) {
  const got = await reserve(tx, 'PARTS', a.part.id, a.quantity);
  const base = { repairId: a.repairId, sparePartId: a.part.id, code: a.part.material, description: a.part.nameEs, supplier: a.part.brandName, cost: 0, price: a.unitPrice, createdById: a.createdById, notes: a.notes ?? null };
  const rows = [];
  if (got > 0) rows.push(await tx.repairSparePart.create({ data: { ...base, quantity: got, status: 'RECIBIDO', stockReserved: true, receivedAt: today() } }));
  if (got < a.quantity) rows.push(await tx.repairSparePart.create({ data: { ...base, quantity: a.quantity - got, status: 'SOLICITADO', stockReserved: false } }));
  return { rows, reserved: got, missing: a.quantity - got };
}

export { today };
