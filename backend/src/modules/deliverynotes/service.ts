import { Prisma, type DeliveryNoteStatus } from '@prisma/client';
import { z } from 'zod';
import { audit } from '../../lib/audit.js';
import { HttpError } from '../../lib/http.js';
import { prisma } from '../../lib/prisma.js';
import { getBusiness } from '../../lib/settings.js';
import { isCancelledInvoice, totalsOf } from '../invoices/service.js';
import { lineSchema, type LineIn } from '../invoices/schemas.js';

/**
 * Albarán: el documento de entrega entre el resguardo (cuando llega la herramienta) y la factura (cuando se cobra).
 * Recoge lo que se entrega y su valoración, lo firma el cliente al recibirla y después se factura, solo o junto con otros del mismo cliente.
 */
const include = {
  lines: { orderBy: { position: 'asc' as const } },
  customer: { select: { id: true, name: true, taxId: true, phone: true } },
  repair: { select: { id: true, number: true, status: true, tool: { select: { brand: true, model: true, serialNumber: true } } } },
  invoice: { select: { id: true, fullNumber: true, status: true, total: true } },
};

export const noteSchema = z.object({
  customerId: z.number().int().positive().optional(),
  repairId: z.number().int().positive().optional(),
  lines: z.array(lineSchema).max(100).optional(),
  notes: z.string().trim().max(1000).optional(),
}).refine((v) => v.customerId || v.repairId, { message: 'Indique el cliente o la reparación', path: ['customerId'] });
export const updateNoteSchema = z.object({ lines: z.array(lineSchema).max(100).optional(), notes: z.string().trim().max(1000).optional() });
export const voidNoteSchema = z.object({ reason: z.string().trim().min(5, 'Explique el motivo (mínimo 5 caracteres)').max(300) });

/** La herramienta ya está reparada o entregada: antes de eso no hay nada que entregar. */
const DELIVERABLE = ['REPARADO', 'LISTO_PARA_RETIRAR', 'ENTREGADO'];

const rows = (t: ReturnType<typeof totalsOf>) =>
  t.computed.map((l, i) => ({ position: i + 1, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, taxRate: l.taxRate, lineNet: l.lineNet, lineTax: l.lineTax }));

async function nextNumber(tx: Prisma.TransactionClient) {
  const key = `ALB-${new Date().getFullYear()}`;
  await tx.counter.createMany({ data: [{ key, value: 0 }], skipDuplicates: true });
  const c = await tx.counter.update({ where: { key }, data: { value: { increment: 1 } } });
  return `${key}-${String(c.value).padStart(6, '0')}`;
}

type Row = NonNullable<Awaited<ReturnType<typeof find>>>;
const find = (id: number) => prisma.deliveryNote.findUnique({ where: { id }, include });

/** Se puede facturar si no tiene factura, o si la que tenía quedó anulada del todo por rectificativas. */
async function invoiceable(n: Row) {
  if (n.status === 'ANULADO') return false;
  if (n.status === 'PENDIENTE') return true;
  return !!n.invoice && n.invoice.status === 'EMITIDA' && (await isCancelledInvoice(n.invoice.id, n.invoice.total));
}

async function view(n: Row) {
  return { ...n, canInvoice: await invoiceable(n), business: await getBusiness() };
}

export async function list(q: { status?: string; customerId?: number; repairId?: number; q?: string }) {
  const t = q.q?.trim();
  const found = await prisma.deliveryNote.findMany({
    where: {
      ...(q.status ? { status: q.status as DeliveryNoteStatus } : {}), ...(q.customerId ? { customerId: q.customerId } : {}), ...(q.repairId ? { repairId: q.repairId } : {}),
      ...(t ? { OR: [{ number: { contains: t, mode: 'insensitive' } }, { customer: { name: { contains: t, mode: 'insensitive' } } }, { repair: { number: { contains: t, mode: 'insensitive' } } }] } : {}),
    },
    orderBy: { id: 'desc' }, take: 300,
    select: { id: true, number: true, status: true, createdAt: true, total: true, customer: { select: { id: true, name: true } }, repair: { select: { id: true, number: true } }, invoice: { select: { id: true, fullNumber: true, status: true, total: true } } },
  });
  return Promise.all(found.map(async (n) => ({ ...n, canInvoice: n.status === 'PENDIENTE' || (n.status === 'FACTURADO' && !!n.invoice && n.invoice.status === 'EMITIDA' && (await isCancelledInvoice(n.invoice.id, n.invoice.total))) })));
}

export async function get(id: number) {
  const n = await find(id);
  if (!n) throw new HttpError(404, 'Albarán no encontrado');
  return view(n);
}

export async function create(userId: number, input: z.infer<typeof noteSchema>) {
  let customerId = input.customerId;
  let lines: LineIn[] | undefined = input.lines;
  if (input.repairId) {
    const repair = await prisma.repair.findUnique({ where: { id: input.repairId }, include: { quote: { include: { versions: { orderBy: { version: 'desc' }, take: 1, include: { items: { orderBy: { position: 'asc' } } } } } } } });
    if (!repair) throw new HttpError(404, 'Reparación no encontrada');
    if (input.customerId && input.customerId !== repair.customerId) throw new HttpError(400, 'La reparación es de otro cliente', 'CUSTOMER_MISMATCH');
    if (!DELIVERABLE.includes(repair.status)) throw new HttpError(409, 'La herramienta aún no está reparada: el albarán se hace al entregarla', 'REPAIR_NOT_READY');
    customerId = repair.customerId;
    if (!lines) {
      // Sin líneas propias se valora con el presupuesto aprobado; sin presupuesto (garantía, revisión sin cargo) el albarán va sin valorar.
      const v = repair.quote?.versions[0];
      lines = v && v.status === 'APROBADO' ? v.items.map((i) => ({ description: i.description, quantity: Number(i.quantity), unitPrice: Number(i.unitPrice), taxRate: Number(i.taxRate) })) : [];
    }
  }
  if (!(await prisma.customer.findUnique({ where: { id: customerId! }, select: { id: true } }))) throw new HttpError(404, 'Cliente no encontrado');
  if (!input.repairId && !lines?.length) throw new HttpError(400, 'Agregue al menos una línea', 'NO_LINES');
  if (lines?.some((l) => l.quantity < 0 || l.unitPrice < 0)) throw new HttpError(400, 'Un albarán no admite cantidades ni importes negativos', 'NEGATIVE_LINES');
  const t = totalsOf(lines ?? []);
  const id = await prisma.$transaction(async (tx) => {
    if (input.repairId) {
      // Dos peticiones a la vez (doble clic) no pueden crear dos albaranes de la misma reparación.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(7006, ${input.repairId}::int)`;
      if (await tx.deliveryNote.findFirst({ where: { repairId: input.repairId, status: { not: 'ANULADO' } } })) throw new HttpError(409, 'La reparación ya tiene un albarán', 'REPAIR_ALREADY_HAS_NOTE');
    }
    const n = await tx.deliveryNote.create({
      data: { number: await nextNumber(tx), customerId: customerId!, repairId: input.repairId, notes: input.notes || null, subtotal: t.subtotal, taxTotal: t.taxTotal, total: t.total, createdById: userId, lines: { create: rows(t) } },
    });
    return n.id;
  });
  await audit('DELIVERY_NOTE_CREATED', 'DeliveryNote', id, userId, { repairId: input.repairId ?? null, customerId, total: t.total.toFixed(2) });
  return get(id);
}

export async function update(userId: number, id: number, input: z.infer<typeof updateNoteSchema>) {
  const n = await find(id);
  if (!n) throw new HttpError(404, 'Albarán no encontrado');
  if (n.status !== 'PENDIENTE') throw new HttpError(409, n.status === 'FACTURADO' ? 'El albarán ya está facturado y no se puede modificar' : 'El albarán está anulado', 'NOTE_LOCKED');
  if (input.lines?.some((l) => l.quantity < 0 || l.unitPrice < 0)) throw new HttpError(400, 'Un albarán no admite cantidades ni importes negativos', 'NEGATIVE_LINES');
  const t = input.lines ? totalsOf(input.lines) : null;
  await prisma.$transaction(async (tx) => {
    if (t) await tx.deliveryNoteLine.deleteMany({ where: { deliveryNoteId: id } });
    await tx.deliveryNote.update({
      where: { id },
      data: { ...(input.notes !== undefined ? { notes: input.notes || null } : {}), ...(t ? { subtotal: t.subtotal, taxTotal: t.taxTotal, total: t.total, lines: { create: rows(t) } } : {}) },
    });
  });
  await audit('DELIVERY_NOTE_UPDATED', 'DeliveryNote', id, userId, t ? { total: t.total.toFixed(2) } : {});
  return get(id);
}

export async function voidNote(userId: number, id: number, reason: string) {
  const r = await prisma.deliveryNote.updateMany({ where: { id, status: 'PENDIENTE' }, data: { status: 'ANULADO', voidedAt: new Date(), voidReason: reason } });
  if (!r.count) {
    if (!(await prisma.deliveryNote.findUnique({ where: { id }, select: { id: true } }))) throw new HttpError(404, 'Albarán no encontrado');
    throw new HttpError(409, 'Solo se anula un albarán pendiente de facturar', 'NOT_PENDING');
  }
  await audit('DELIVERY_NOTE_VOIDED', 'DeliveryNote', id, userId, { reason });
}
