import { Prisma, type PaymentMethod } from '@prisma/client';
import { z } from 'zod';
import { audit } from '../../lib/audit.js';
import { HttpError } from '../../lib/http.js';
import { prisma } from '../../lib/prisma.js';

const D = Prisma.Decimal;
type Db = Prisma.TransactionClient | typeof prisma;

export const METHODS = ['EFECTIVO', 'TARJETA', 'SEPA', 'TRANSFERENCIA'] as const;
export const paymentSchema = z.object({
  amount: z.number().finite().positive('El importe debe ser mayor que 0').max(10_000_000).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'Máximo 2 decimales'),
  method: z.enum(METHODS),
  paidAt: z.iso.date('Fecha inválida (AAAA-MM-DD)').optional(),
  reference: z.string().trim().max(100).optional(),
  notes: z.string().trim().max(300).optional(),
});
export const voidSchema = z.object({ reason: z.string().trim().min(5, 'Explique el motivo (mínimo 5 caracteres)').max(300) });

export type PaymentStatus = 'PENDIENTE' | 'PARCIAL' | 'COBRADA' | 'ANULADA';

/** Lo cobrado y lo que falta de cada factura: lo que vale es el total menos lo rectificado, no el total original. */
export async function summaries(db: Db, invoices: { id: number; type: string; status: string; total: Prisma.Decimal; dueDate: Date | null }[]) {
  const ids = invoices.filter((i) => i.status === 'EMITIDA' && i.type !== 'R1').map((i) => i.id);
  const [paid, rect] = await Promise.all([
    db.payment.groupBy({ by: ['invoiceId'], where: { invoiceId: { in: ids }, voidedAt: null }, _sum: { amount: true } }),
    db.invoice.groupBy({ by: ['rectifiesId'], where: { rectifiesId: { in: ids }, status: 'EMITIDA' }, _sum: { total: true } }),
  ]);
  const paidBy = new Map(paid.map((p) => [p.invoiceId, p._sum.amount ?? new D(0)]));
  const rectBy = new Map(rect.map((r) => [r.rectifiesId!, r._sum.total ?? new D(0)]));
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return new Map(invoices.map((i) => {
    if (i.status !== 'EMITIDA' || i.type === 'R1') return [i.id, null] as const;
    const net = i.total.add(rectBy.get(i.id) ?? 0), paidSum = paidBy.get(i.id) ?? new D(0), due = net.sub(paidSum);
    const status: PaymentStatus = net.isZero() ? 'ANULADA' : due.lte(0) ? 'COBRADA' : paidSum.gt(0) ? 'PARCIAL' : 'PENDIENTE';
    return [i.id, { net: net.toFixed(2), paid: paidSum.toFixed(2), due: due.toFixed(2), status, overdue: due.gt(0) && !!i.dueDate && i.dueDate < today }] as const;
  }));
}

export async function listFor(invoiceId: number) {
  return prisma.payment.findMany({ where: { invoiceId }, orderBy: [{ paidAt: 'asc' }, { id: 'asc' }], include: { createdBy: { select: { firstName: true, lastName: true } } } });
}

export async function register(userId: number, invoiceId: number, input: z.infer<typeof paymentSchema>) {
  const p = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7002, ${invoiceId}::int)`; // dos cobros a la vez de la misma factura no pueden pasarse del importe
    const inv = await tx.invoice.findUnique({ where: { id: invoiceId } });
    if (!inv) throw new HttpError(404, 'Factura no encontrada');
    if (inv.status !== 'EMITIDA') throw new HttpError(409, 'Solo se cobra una factura emitida', 'NOT_ISSUED');
    if (inv.type === 'R1') throw new HttpError(409, 'Una rectificativa no se cobra: reduce lo que debe la factura que corrige', 'CANNOT_PAY_R1');
    const s = (await summaries(tx, [inv])).get(inv.id)!;
    if (s.status === 'ANULADA') throw new HttpError(409, 'La factura está anulada', 'ALREADY_CANCELLED');
    const amount = new D(String(input.amount));
    if (amount.gt(s.due)) throw new HttpError(409, `El cobro supera lo pendiente (${s.due} €)`, 'EXCEEDS_BALANCE');
    const paidAt = input.paidAt ? new Date(`${input.paidAt}T12:00:00`) : new Date();
    if (paidAt.getTime() > Date.now() + 86_400_000) throw new HttpError(400, 'La fecha del cobro no puede ser futura', 'FUTURE_DATE');
    return tx.payment.create({ data: { invoiceId, amount, method: input.method as PaymentMethod, paidAt, reference: input.reference || null, notes: input.notes || null, createdById: userId } });
  });
  await audit('PAYMENT_REGISTERED', 'Invoice', invoiceId, userId, { paymentId: p.id, amount: p.amount.toFixed(2), method: p.method });
  return p;
}

export async function voidPayment(userId: number, paymentId: number, reason: string) {
  const p = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!p) throw new HttpError(404, 'Cobro no encontrado');
  if (p.voidedAt) throw new HttpError(409, 'El cobro ya está anulado', 'ALREADY_VOIDED');
  await prisma.$transaction([
    prisma.payment.update({ where: { id: paymentId }, data: { voidedAt: new Date(), voidReason: reason, voidedById: userId } }),
    // Si el cobro venía de un movimiento del banco, ese movimiento vuelve a quedar pendiente de conciliar.
    prisma.bankTransaction.updateMany({ where: { paymentId }, data: { status: 'PENDIENTE', paymentId: null } }),
  ]);
  await audit('PAYMENT_VOIDED', 'Invoice', p.invoiceId, userId, { paymentId, amount: p.amount.toFixed(2), reason });
}

/** Cobros de un periodo con el total por forma de pago (cierre de caja). Los anulados no cuentan. */
export async function report(q: { from?: string; to?: string; method?: string }) {
  const rows = await prisma.payment.findMany({
    where: {
      voidedAt: null, ...(q.method ? { method: q.method as PaymentMethod } : {}),
      ...(q.from || q.to ? { paidAt: { ...(q.from ? { gte: new Date(`${q.from}T00:00:00`) } : {}), ...(q.to ? { lte: new Date(`${q.to}T23:59:59.999`) } : {}) } } : {}),
    },
    orderBy: [{ paidAt: 'desc' }, { id: 'desc' }], take: 500,
    include: { invoice: { select: { id: true, fullNumber: true, customer: { select: { id: true, name: true } } } } },
  });
  const byMethod: Record<string, Prisma.Decimal> = {};
  for (const r of rows) byMethod[r.method] = (byMethod[r.method] ?? new D(0)).add(r.amount);
  const total = rows.reduce((a, r) => a.add(r.amount), new D(0));
  return { rows, totals: Object.fromEntries(Object.entries(byMethod).map(([k, v]) => [k, v.toFixed(2)])), total: total.toFixed(2) };
}
