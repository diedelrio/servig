import type { Prisma } from '@prisma/client';

type Db = Prisma.TransactionClient;

/**
 * Una línea de reparación que esperaba un pedido a la marca ya no lo necesita (se canceló, o el stock la cubrió por otro lado):
 * si el pedido sigue en borrador se le quita esa cantidad (y la línea o el pedido, si quedan vacíos). Si ya se envió, el pedido
 * se mantiene tal cual: la marca lo tiene y lo que llegue de más pasa al stock.
 */
export async function detachFromDraft(db: Db, row: { id: number; quantity: number; brandOrderLineId: number | null }) {
  if (!row.brandOrderLineId) return;
  const line = await db.brandOrderLine.findUnique({ where: { id: row.brandOrderLineId }, include: { order: true } });
  if (line && line.order.status === 'BORRADOR') {
    const left = line.quantity - row.quantity;
    if (left > 0) await db.brandOrderLine.update({ where: { id: line.id }, data: { quantity: left } });
    else {
      await db.repairSparePart.updateMany({ where: { brandOrderLineId: line.id }, data: { brandOrderLineId: null } });
      await db.brandOrderLine.delete({ where: { id: line.id } });
      if ((await db.brandOrderLine.count({ where: { orderId: line.orderId } })) === 0) await db.brandOrder.delete({ where: { id: line.orderId } });
    }
    await db.repairSparePart.update({ where: { id: row.id }, data: { brandOrderLineId: null } });
  }
}
