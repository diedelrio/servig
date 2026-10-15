import { Prisma, type SparePartStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { audit } from '../../lib/audit.js';
import { HttpError } from '../../lib/http.js';
import { detachFromDraft } from '../brandorders/detach.js';
import { allocatePending, release } from '../stock/core.js';
import { addPartLine, consumeInstalledPart } from '../stock/repairStock.js';

/** Flujo del doc: NECESARIO → SOLICITADO → PEDIDO_A_MARCA → RECIBIDO → INSTALADO. Se cancela desde cualquier estado no final. */
const NEXT: Record<SparePartStatus, SparePartStatus[]> = {
  NECESARIO: ['SOLICITADO', 'CANCELADO'],
  SOLICITADO: ['PEDIDO_A_MARCA', 'CANCELADO'],
  PEDIDO_A_MARCA: ['RECIBIDO', 'CANCELADO'],
  RECIBIDO: ['INSTALADO', 'CANCELADO'],
  INSTALADO: [],
  CANCELADO: [],
};
/**
 * Los repuestos de la lista de precios los mueve el sistema: «solicitado → pedido a marca» al enviar el pedido, y «→ recibido» al
 * entrar el stock (RN-45/46). A mano solo se instalan (sale del stock) o se cancelan (se libera la reserva).
 */
const MANUAL_FOR_CATALOG: SparePartStatus[] = ['INSTALADO', 'CANCELADO'];
/** Repuestos que todavía no llegaron. */
export const PENDING: SparePartStatus[] = ['NECESARIO', 'SOLICITADO', 'PEDIDO_A_MARCA'];
const CLOSED_REPAIR = ['ENTREGADO', 'CANCELADO'];

type Row = Prisma.RepairSparePartGetPayload<object>;
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const view = (p: Row) => ({
  id: p.id, repairId: p.repairId, code: p.code, description: p.description, supplier: p.supplier, quantity: p.quantity,
  cost: p.cost.toFixed(2), price: p.price.toFixed(2), status: p.status, orderedAt: day(p.orderedAt), receivedAt: day(p.receivedAt),
  notes: p.notes, nextStatuses: p.sparePartId ? NEXT[p.status].filter((s) => MANUAL_FOR_CATALOG.includes(s)) : NEXT[p.status], createdAt: p.createdAt,
  sparePartId: p.sparePartId, stockReserved: p.stockReserved, brandOrderLineId: p.brandOrderLineId,
});

const nullify = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === '' ? null : v]));
const toDate = (s?: string) => new Date((s ?? new Date().toISOString().slice(0, 10)) + 'T00:00:00Z');

async function openRepair(repairId: number) {
  const r = await prisma.repair.findUnique({ where: { id: repairId }, select: { id: true, status: true } });
  if (!r) throw new HttpError(404, 'Reparación no encontrada');
  if (CLOSED_REPAIR.includes(r.status)) throw new HttpError(409, 'La reparación ya está cerrada', 'REPAIR_CLOSED');
  return r;
}

async function loadPart(id: number) {
  const p = await prisma.repairSparePart.findUnique({ where: { id } });
  if (!p) throw new HttpError(404, 'Repuesto no encontrado');
  return p;
}

export async function list(repairId: number) {
  if (!(await prisma.repair.findUnique({ where: { id: repairId }, select: { id: true } }))) throw new HttpError(404, 'Reparación no encontrada');
  const parts = await prisma.repairSparePart.findMany({ where: { repairId }, orderBy: { id: 'asc' } });
  const live = parts.filter((p) => p.status !== 'CANCELADO');
  const sum = (f: (p: Row) => Prisma.Decimal) => live.reduce((a, p) => a.add(f(p)), new Prisma.Decimal(0)).toFixed(2);
  return {
    parts: parts.map(view),
    summary: {
      pending: parts.filter((p) => PENDING.includes(p.status)).length,
      notInstalled: live.filter((p) => p.status !== 'INSTALADO').length,
      totalCost: sum((p) => p.cost.mul(p.quantity)), // excluye cancelados
      totalPrice: sum((p) => p.price.mul(p.quantity)),
    },
  };
}

export async function create(userId: number, repairId: number, input: Record<string, unknown>) {
  await openRepair(repairId);
  if (input.sparePartId) {
    const part = await prisma.sparePart.findUnique({ where: { id: Number(input.sparePartId) } });
    if (!part) throw new HttpError(404, 'El repuesto no existe en la lista de precios');
    if (!part.active) throw new HttpError(409, 'El repuesto está inactivo', 'CATALOG_ITEM_INACTIVE');
    if (!part.price) throw new HttpError(409, 'El repuesto no tiene precio en la lista', 'CATALOG_ITEM_NO_PRICE');
    const r = await prisma.$transaction((tx) => addPartLine(tx, { repairId, part, quantity: Number(input.quantity), unitPrice: part.price!, createdById: userId, notes: (input.notes as string | undefined) || null }));
    await audit('SPARE_PART_ADDED', 'Repair', repairId, userId, { partId: r.rows[0].id, material: part.material, quantity: input.quantity, missing: r.missing });
    return view(r.rows[r.rows.length - 1]);
  }
  const p = await prisma.repairSparePart.create({ data: { ...(nullify(input) as Prisma.RepairSparePartUncheckedCreateInput), repairId, createdById: userId } });
  await audit('SPARE_PART_ADDED', 'Repair', repairId, userId, { partId: p.id, description: p.description, quantity: p.quantity });
  return view(p);
}

export async function update(userId: number, id: number, input: Record<string, unknown>) {
  const p = await loadPart(id);
  await openRepair(p.repairId);
  if (p.status === 'INSTALADO' || p.status === 'CANCELADO') throw new HttpError(409, 'El repuesto ya está cerrado y no se puede modificar', 'PART_CLOSED');
  if (p.sparePartId && Object.keys(input).some((k) => k !== 'notes')) throw new HttpError(409, 'Un repuesto de la lista de precios solo admite cambiar las notas: para otra cantidad, cancélelo y agregue uno nuevo', 'CATALOG_PART_LOCKED');
  const u = await prisma.repairSparePart.update({ where: { id }, data: nullify(input) as Prisma.RepairSparePartUpdateInput });
  await audit('SPARE_PART_UPDATED', 'Repair', p.repairId, userId, { partId: id, fields: Object.keys(input) });
  return view(u);
}

export async function changeStatus(userId: number, id: number, to: SparePartStatus, date?: string) {
  const p = await loadPart(id);
  await openRepair(p.repairId);
  if (!NEXT[p.status].includes(to)) {
    throw new HttpError(409, `No se puede pasar de ${p.status} a ${to}`, 'INVALID_PART_TRANSITION');
  }
  if (p.sparePartId && !MANUAL_FOR_CATALOG.includes(to)) {
    throw new HttpError(409, 'Este repuesto de la lista de precios cambia solo: al enviar el pedido a la marca y al ingresar el stock', 'SYSTEM_MANAGED_PART');
  }
  if (p.sparePartId && to === 'INSTALADO' && !p.stockReserved) throw new HttpError(409, 'Aún no hay existencias reservadas para instalar este repuesto', 'PART_NOT_IN_STOCK');
  if (p.sparePartId) {
    await prisma.$transaction(async (tx) => {
      const r = await tx.repairSparePart.updateMany({ where: { id, status: p.status }, data: { status: to } });
      if (r.count === 0) throw new HttpError(409, 'El repuesto cambió de estado, recarga', 'STALE_STATE');
      if (to === 'CANCELADO') await detachFromDraft(tx, p);
      if (to === 'INSTALADO') await consumeInstalledPart(tx, { id, repairId: p.repairId, sparePartId: p.sparePartId!, quantity: p.quantity, stockReserved: p.stockReserved }, userId);
      else if (p.stockReserved) {
        await release(tx, 'PARTS', p.sparePartId!, p.quantity);
        await tx.repairSparePart.update({ where: { id }, data: { stockReserved: false } });
        await allocatePending(tx, p.sparePartId!); // lo liberado cubre a quien esperaba
      }
    });
    await audit('SPARE_PART_STATUS', 'Repair', p.repairId, userId, { partId: id, from: p.status, to });
    return view(await loadPart(id));
  }
  const data: Prisma.RepairSparePartUpdateInput = { status: to };
  if (to === 'PEDIDO_A_MARCA') data.orderedAt = toDate(date);
  if (to === 'RECIBIDO') data.receivedAt = toDate(date);
  // Condicionado al estado leído: dos cambios simultáneos no se pisan.
  const r = await prisma.repairSparePart.updateMany({ where: { id, status: p.status }, data: data as Prisma.RepairSparePartUpdateManyMutationInput });
  if (r.count === 0) throw new HttpError(409, 'El repuesto cambió de estado, recarga', 'STALE_STATE');
  await audit('SPARE_PART_STATUS', 'Repair', p.repairId, userId, { partId: id, from: p.status, to });
  return view(await loadPart(id));
}

/** Usado por el workflow de la reparación. */
export const countPending = (repairId: number) => prisma.repairSparePart.count({ where: { repairId, status: { in: PENDING } } });
