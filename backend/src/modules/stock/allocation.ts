import { prisma } from '../../lib/prisma.js';
import { audit } from '../../lib/audit.js';
import { transitionRepair } from '../repairs/workflow.js';
import { reserve } from './core.js';
import { addPartLine } from './repairStock.js';

export type AllocationResult = {
  /** Líneas de repuesto que no se pudieron cubrir con el stock y quedaron pendientes de pedir a la marca. */
  missingParts: { material: string; quantity: number }[]
  /** Productos presupuestados de los que ya no había existencias suficientes al aprobar (se avisa; no se bloquea la aprobación). */
  missingProducts: { code: string; quantity: number }[]
  /** La reparación pasó sola a «pedido de repuestos a la marca». */
  waitingParts: boolean
}

/**
 * RN-45: al aprobar el cliente un presupuesto, se reservan las existencias de cada línea del catálogo.
 *  - Repuestos: lo que hay se reserva y se crea la línea «recibido»; lo que falta queda «solicitado» (se pedirá a la marca) y la
 *    reparación pasa sola a «pedido de repuestos a la marca». Si no falta nada, queda en «presupuesto aprobado»: ya se puede reparar.
 *  - Productos: se reservan las unidades disponibles; salen del stock al entregar.
 * Se hace una sola vez por versión (la marca stockAllocatedAt se reclama atómicamente) y nunca deshace la aprobación: si algo
 * falla se libera la marca para poder repetirlo.
 */
export async function allocateApprovedVersion(versionId: number): Promise<AllocationResult | null> {
  const claim = await prisma.quoteVersion.updateMany({ where: { id: versionId, status: 'APROBADO', stockAllocatedAt: null }, data: { stockAllocatedAt: new Date() } });
  if (claim.count === 0) return null;
  const result: AllocationResult = { missingParts: [], missingProducts: [], waitingParts: false };
  const v = await prisma.quoteVersion.findUniqueOrThrow({
    where: { id: versionId },
    include: { items: { orderBy: { position: 'asc' }, include: { sparePart: true, product: true } }, quote: true },
  }).catch(async (e) => {
    await prisma.quoteVersion.updateMany({ where: { id: versionId }, data: { stockAllocatedAt: null } });
    throw e;
  });
  try {
    const repairId = v.quote.repairId;
    const by = v.sentById ?? v.createdById;

    await prisma.$transaction(async (tx) => {
      for (const it of v.items) {
        const qty = Math.round(Number(it.quantity));
        if (it.sparePart) {
          const p = it.sparePart;
          const r = await addPartLine(tx, { repairId, part: p, quantity: qty, unitPrice: it.unitPrice, createdById: by });
          if (r.missing > 0) result.missingParts.push({ material: p.material, quantity: r.missing });
        } else if (it.product) {
          const got = await reserve(tx, 'PRODUCTS', it.product.id, qty);
          await tx.quoteItem.update({ where: { id: it.id }, data: { reservedQty: got } });
          if (got < qty) result.missingProducts.push({ code: it.product.code, quantity: qty - got });
        }
      }
    });

  } catch (e) {
    // Nada se reservó (la transacción se deshizo): se libera la marca para poder repetirlo.
    await prisma.quoteVersion.updateMany({ where: { id: versionId }, data: { stockAllocatedAt: null } });
    throw e;
  }

  const repairId = v.quote.repairId;
  if (result.missingParts.length) {
    // Las reservas ya están hechas: si el cambio de estado fallara, no se repite la asignación; el personal lo ve en la reparación.
    try {
      await transitionRepair({
        repairId, to: 'PEDIDO_REPUESTOS_MARCA', internal: true, actor: { userId: null, role: null, origin: 'SYSTEM' },
        comment: `Faltan repuestos en stock (${result.missingParts.map((m) => `${m.material} ×${m.quantity}`).join(', ')}): se pedirán a la marca`,
      });
      result.waitingParts = true;
    } catch (e) {
      console.error('No se pudo pasar la reparación a «pedido de repuestos»', e);
    }
  }
  await audit('STOCK_ALLOCATED', 'Repair', repairId, null, { version: v.version, ...result });
  return result;
}
