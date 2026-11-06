import { createHash } from 'node:crypto';
import { Prisma, type BankTxStatus } from '@prisma/client';
import { z } from 'zod';
import { audit } from '../../lib/audit.js';
import { parseBankFile } from '../../lib/bankFormats.js';
import { HttpError } from '../../lib/http.js';
import { prisma } from '../../lib/prisma.js';
import { register, summaries, voidPayment } from '../invoices/payments.js';
import { openPurchases, registerPayment, voidSupplierPayment } from '../purchases/service.js';

const D = Prisma.Decimal;

export const importSchema = z.object({ filename: z.string().trim().min(1).max(200), content: z.string().min(10).max(5_000_000) });
export const reconcileSchema = z.object({ invoiceId: z.number().int().positive(), method: z.enum(['TRANSFERENCIA', 'SEPA', 'TARJETA']).optional() });
export const reconcilePurchaseSchema = z.object({ purchaseId: z.number().int().positive(), method: z.enum(['TRANSFERENCIA', 'SEPA', 'TARJETA', 'EFECTIVO']).optional() });
export const ignoreSchema = z.object({ reason: z.string().trim().min(3, 'Indique el motivo').max(300) });

/** Importa un extracto: no repite el mismo archivo ni los movimientos que ya estaban de un extracto anterior que se solape. */
export async function importFile(userId: number, filename: string, content: string) {
  const fileHash = createHash('sha256').update(content).digest('hex');
  if (await prisma.bankImport.findUnique({ where: { fileHash } })) throw new HttpError(409, 'Este archivo ya se importó', 'ALREADY_IMPORTED');
  const { format, rows } = parseBankFile(content);
  // La clave incluye cuántas veces se repite el mismo (fecha, importe, concepto) dentro del archivo: dos cargos idénticos el mismo día no se confunden.
  const seen = new Map<string, number>();
  const data = rows.map((r) => {
    const base = `${r.bookedAt}|${r.amount}|${r.concept.toLowerCase()}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { bookedAt: new Date(r.bookedAt), amount: new D(r.amount), concept: r.concept.slice(0, 500), reference: r.reference?.slice(0, 100) ?? null, dedupeKey: createHash('sha1').update(`${base}|${n}`).digest('hex') };
  });
  const imp = await prisma.$transaction(async (tx) => {
    const created = await tx.bankImport.create({ data: { filename, format, fileHash, total: data.length, added: 0, userId } });
    const r = await tx.bankTransaction.createMany({ data: data.map((d) => ({ ...d, importId: created.id })), skipDuplicates: true });
    return tx.bankImport.update({ where: { id: created.id }, data: { added: r.count } });
  });
  await audit('BANK_IMPORTED', 'BankImport', imp.id, userId, { filename, format, total: imp.total, added: imp.added });
  return { ...imp, duplicates: imp.total - imp.added };
}

export const listImports = () => prisma.bankImport.findMany({ orderBy: { id: 'desc' }, take: 50, include: { user: { select: { firstName: true, lastName: true } } } });

export async function listTransactions(q: { status?: string; importId?: number; q?: string; from?: string; to?: string }) {
  const text = q.q?.trim();
  return prisma.bankTransaction.findMany({
    where: {
      ...(q.status ? { status: q.status as BankTxStatus } : {}), ...(q.importId ? { importId: q.importId } : {}),
      ...(q.from || q.to ? { bookedAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
      ...(text ? { OR: [{ concept: { contains: text, mode: 'insensitive' } }, { reference: { contains: text, mode: 'insensitive' } }] } : {}),
    },
    orderBy: [{ bookedAt: 'desc' }, { id: 'desc' }], take: 500,
    include: {
      payment: { select: { id: true, invoice: { select: { id: true, fullNumber: true, customer: { select: { name: true } } } } } },
      supplierPayment: { select: { id: true, purchaseInvoice: { select: { id: true, number: true, supplier: { select: { name: true } } } } } },
    },
  });
}

const squash = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const words = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4);

/** Facturas que podría estar pagando un ingreso: por el número citado en el concepto, el importe y el nombre del cliente. */
export async function suggestions(txId: number) {
  const tx = await prisma.bankTransaction.findUnique({ where: { id: txId } });
  if (!tx) throw new HttpError(404, 'Movimiento no encontrado');
  if (tx.amount.lte(0)) return { transaction: tx, candidates: [] };
  const invoices = await prisma.invoice.findMany({ where: { status: 'EMITIDA', type: { not: 'R1' } }, include: { customer: { select: { name: true } } }, orderBy: { id: 'desc' }, take: 1000 });
  const sums = await summaries(prisma, invoices);
  const concept = squash(tx.concept), cwords = new Set(words(tx.concept));
  const out = [];
  for (const inv of invoices) {
    const s = sums.get(inv.id);
    if (!s || s.status === 'COBRADA' || s.status === 'ANULADA' || tx.amount.gt(s.due)) continue;
    const byNumber = !!inv.fullNumber && concept.includes(squash(inv.fullNumber));
    const sameAmount = tx.amount.eq(s.due);
    const byName = words(inv.customer.name).some((w) => cwords.has(w));
    const score = (byNumber ? 4 : 0) + (sameAmount ? 2 : 0) + (byName ? 1 : 0);
    if (score === 0 || (!byNumber && !byName && !sameAmount)) continue;
    out.push({ invoiceId: inv.id, fullNumber: inv.fullNumber, customer: inv.customer.name, due: s.due, score, byNumber, sameAmount, byName });
  }
  return { transaction: tx, candidates: out.sort((a, b) => b.score - a.score || b.invoiceId - a.invoiceId).slice(0, 5) };
}

/** Convierte un ingreso en el cobro de una factura y deja ambos enlazados. */
export async function reconcile(userId: number, txId: number, invoiceId: number, method: 'TRANSFERENCIA' | 'SEPA' | 'TARJETA' = 'TRANSFERENCIA') {
  const tx = await prisma.bankTransaction.findUnique({ where: { id: txId } });
  if (!tx) throw new HttpError(404, 'Movimiento no encontrado');
  if (tx.status !== 'PENDIENTE') throw new HttpError(409, 'El movimiento ya está tratado', 'NOT_PENDING');
  if (tx.amount.lte(0)) throw new HttpError(409, 'Solo un ingreso puede conciliarse con una factura', 'NOT_A_CREDIT');
  const payment = await register(userId, invoiceId, { amount: Number(tx.amount.toFixed(2)), method, paidAt: tx.bookedAt.toISOString().slice(0, 10), reference: `Banco: ${tx.concept}`.slice(0, 100) });
  const claimed = await prisma.bankTransaction.updateMany({ where: { id: txId, status: 'PENDIENTE' }, data: { status: 'CONCILIADO', paymentId: payment.id } });
  if (!claimed.count) { // otra persona lo trató a la vez: se deshace el cobro recién creado
    await voidPayment(userId, payment.id, 'Conciliación duplicada');
    throw new HttpError(409, 'El movimiento ya está tratado', 'NOT_PENDING');
  }
  await audit('BANK_RECONCILED', 'BankTransaction', txId, userId, { invoiceId, paymentId: payment.id, amount: tx.amount.toFixed(2) });
  return prisma.bankTransaction.findUniqueOrThrow({ where: { id: txId } });
}

/** Facturas de proveedor que podría estar pagando un cargo: por el número citado, el importe y el nombre del proveedor. */
export async function purchaseSuggestions(txId: number) {
  const tx = await prisma.bankTransaction.findUnique({ where: { id: txId } });
  if (!tx) throw new HttpError(404, 'Movimiento no encontrado');
  if (tx.amount.gte(0)) return { transaction: tx, candidates: [] };
  const amount = tx.amount.abs(), concept = squash(tx.concept), cwords = new Set(words(tx.concept));
  const out = [];
  for (const p of await openPurchases()) {
    if (amount.gt(p.payment.due)) continue;
    const byNumber = squash(p.number).length >= 3 && concept.includes(squash(p.number));
    const sameAmount = amount.eq(p.payment.due);
    const byName = words(p.supplier.name).some((w) => cwords.has(w));
    const score = (byNumber ? 4 : 0) + (sameAmount ? 2 : 0) + (byName ? 1 : 0);
    if (!byNumber && !byName && !sameAmount) continue;
    out.push({ purchaseId: p.id, number: p.number, supplier: p.supplier.name, due: p.payment.due, score, byNumber, sameAmount, byName });
  }
  return { transaction: tx, candidates: out.sort((a, b) => b.score - a.score || b.purchaseId - a.purchaseId).slice(0, 5) };
}

/** Convierte un cargo del banco en el pago de una factura de proveedor y deja ambos enlazados. */
export async function reconcilePurchase(userId: number, txId: number, purchaseId: number, method: 'TRANSFERENCIA' | 'SEPA' | 'TARJETA' | 'EFECTIVO' = 'TRANSFERENCIA') {
  const tx = await prisma.bankTransaction.findUnique({ where: { id: txId } });
  if (!tx) throw new HttpError(404, 'Movimiento no encontrado');
  if (tx.status !== 'PENDIENTE') throw new HttpError(409, 'El movimiento ya está tratado', 'NOT_PENDING');
  if (tx.amount.gte(0)) throw new HttpError(409, 'Solo un cargo puede conciliarse con una factura de proveedor', 'NOT_A_DEBIT');
  const pay = await registerPayment(userId, purchaseId, { amount: Number(tx.amount.abs().toFixed(2)), method, paidAt: tx.bookedAt.toISOString().slice(0, 10), reference: `Banco: ${tx.concept}`.slice(0, 100) });
  const claimed = await prisma.bankTransaction.updateMany({ where: { id: txId, status: 'PENDIENTE' }, data: { status: 'CONCILIADO', supplierPaymentId: pay.id } });
  if (!claimed.count) {
    await voidSupplierPayment(userId, pay.id, 'Conciliación duplicada');
    throw new HttpError(409, 'El movimiento ya está tratado', 'NOT_PENDING');
  }
  await audit('BANK_RECONCILED_PURCHASE', 'BankTransaction', txId, userId, { purchaseId, supplierPaymentId: pay.id, amount: tx.amount.abs().toFixed(2) });
  return prisma.bankTransaction.findUniqueOrThrow({ where: { id: txId } });
}

/** Deshace la conciliación: anula el cobro o el pago (que devuelve el movimiento a pendiente). */
export async function unreconcile(userId: number, txId: number) {
  const tx = await prisma.bankTransaction.findUnique({ where: { id: txId } });
  if (!tx) throw new HttpError(404, 'Movimiento no encontrado');
  if (tx.status === 'CONCILIADO' && tx.supplierPaymentId) {
    await voidSupplierPayment(userId, tx.supplierPaymentId, 'Conciliación bancaria deshecha');
    await audit('BANK_UNRECONCILED', 'BankTransaction', txId, userId, {});
    return;
  }
  if (tx.status !== 'CONCILIADO' || !tx.paymentId) throw new HttpError(409, 'El movimiento no está conciliado', 'NOT_RECONCILED');
  await voidPayment(userId, tx.paymentId, 'Conciliación bancaria deshecha');
  await audit('BANK_UNRECONCILED', 'BankTransaction', txId, userId, {});
}

export async function ignore(userId: number, txId: number, reason: string) {
  const r = await prisma.bankTransaction.updateMany({ where: { id: txId, status: 'PENDIENTE' }, data: { status: 'IGNORADO', ignoreReason: reason } });
  if (!r.count) throw new HttpError(409, 'Solo se ignora un movimiento pendiente', 'NOT_PENDING');
  await audit('BANK_IGNORED', 'BankTransaction', txId, userId, { reason });
}
export async function unignore(userId: number, txId: number) {
  const r = await prisma.bankTransaction.updateMany({ where: { id: txId, status: 'IGNORADO' }, data: { status: 'PENDIENTE', ignoreReason: null } });
  if (!r.count) throw new HttpError(409, 'El movimiento no está ignorado', 'NOT_IGNORED');
  await audit('BANK_UNIGNORED', 'BankTransaction', txId, userId, {});
}

/** Concilia solo lo inequívoco: el concepto cita el número de la factura y el importe coincide con lo pendiente, y hay una única candidata. */
export async function autoReconcile(userId: number, importId?: number) {
  const pending = await prisma.bankTransaction.findMany({ where: { status: 'PENDIENTE', amount: { gt: 0 }, ...(importId ? { importId } : {}) }, orderBy: { id: 'asc' } });
  let done = 0;
  for (const tx of pending) {
    const { candidates } = await suggestions(tx.id);
    const sure = candidates.filter((c) => c.byNumber && c.sameAmount);
    if (sure.length !== 1) continue;
    try { await reconcile(userId, tx.id, sure[0].invoiceId); done++; } catch { /* otro cobro se adelantó: queda para revisión manual */ }
  }
  return { reviewed: pending.length, reconciled: done };
}
