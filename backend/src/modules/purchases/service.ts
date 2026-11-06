import { Prisma, type PaymentMethod } from '@prisma/client';
import { z } from 'zod';
import { audit } from '../../lib/audit.js';
import { HttpError } from '../../lib/http.js';
import { isValidIban, normalizeIban } from '../../lib/iban.js';
import { prisma } from '../../lib/prisma.js';
import { sniff } from '../../lib/fileType.js';
import { getNumber } from '../../lib/settings.js';
import * as storage from '../../lib/storage.js';
import { normalizeTaxId } from '../../lib/taxId.js';

const D = Prisma.Decimal;
type Db = Prisma.TransactionClient | typeof prisma;
const today = () => new Date().toISOString().slice(0, 10);
const money = (min: number) => z.number().finite().min(min).max(100_000_000).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'Máximo 2 decimales');
const opt = (max: number) => z.string().trim().max(max).optional();

export const supplierSchema = z.object({
  name: z.string().trim().min(2, 'El nombre es obligatorio').max(150),
  taxId: z.string().trim().max(20).optional(),
  email: z.union([z.literal(''), z.string().trim().toLowerCase().pipe(z.email('Email inválido'))]).optional(),
  phone: opt(40),
  iban: z.union([z.literal(''), z.string().trim().refine(isValidIban, 'IBAN no válido (revise los dígitos)')]).optional(),
  notes: opt(500),
  active: z.boolean().optional(),
});
export const purchaseSchema = z.object({
  supplierId: z.number().int().positive(),
  number: z.string().trim().min(1, 'Indique el número de la factura').max(60),
  issuedAt: z.iso.date('Fecha inválida (AAAA-MM-DD)'),
  dueDate: z.union([z.literal(''), z.iso.date('Fecha inválida (AAAA-MM-DD)')]).optional(),
  category: opt(40),
  subtotal: money(0.01),
  taxTotal: money(0),
  withholding: money(0).optional(),
  notes: opt(500),
});
export const purchasePaymentSchema = z.object({
  amount: money(0.01),
  method: z.enum(['EFECTIVO', 'TARJETA', 'SEPA', 'TRANSFERENCIA']),
  paidAt: z.iso.date('Fecha inválida (AAAA-MM-DD)').optional(),
  reference: opt(100),
});
export const voidSchema = z.object({ reason: z.string().trim().min(5, 'Explique el motivo (mínimo 5 caracteres)').max(300) });

const supplierData = (i: z.infer<typeof supplierSchema>) => ({
  name: i.name, taxId: i.taxId ? normalizeTaxId(i.taxId) : null, email: i.email || null, phone: i.phone || null, iban: i.iban ? normalizeIban(i.iban) : null, notes: i.notes || null,
});

export async function listSuppliers(q: { q?: string; active?: boolean }) {
  const t = q.q?.trim();
  return prisma.supplier.findMany({
    where: { ...(q.active === undefined ? {} : { active: q.active }), ...(t ? { OR: [{ name: { contains: t, mode: 'insensitive' } }, { taxId: { contains: t, mode: 'insensitive' } }] } : {}) },
    orderBy: { name: 'asc' }, take: 500,
  });
}
export async function createSupplier(userId: number, input: z.infer<typeof supplierSchema>) {
  const data = supplierData(input);
  try {
    const s = await prisma.supplier.create({ data });
    await audit('SUPPLIER_CREATED', 'Supplier', s.id, userId, { name: s.name });
    return s;
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002') throw new HttpError(409, 'Ya hay un proveedor con ese NIF/CIF', 'DUPLICATE_TAXID');
    throw e;
  }
}
export async function updateSupplier(userId: number, id: number, input: Partial<z.infer<typeof supplierSchema>>) {
  const cur = await prisma.supplier.findUnique({ where: { id } });
  if (!cur) throw new HttpError(404, 'Proveedor no encontrado');
  const merged = supplierData({ name: cur.name, taxId: cur.taxId ?? undefined, email: cur.email ?? undefined, phone: cur.phone ?? undefined, iban: cur.iban ?? undefined, notes: cur.notes ?? undefined, ...input });
  try {
    const s = await prisma.supplier.update({ where: { id }, data: { ...merged, ...(input.active === undefined ? {} : { active: input.active }) } });
    await audit('SUPPLIER_UPDATED', 'Supplier', id, userId, { active: s.active });
    return s;
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002') throw new HttpError(409, 'Ya hay un proveedor con ese NIF/CIF', 'DUPLICATE_TAXID');
    throw e;
  }
}

export type PurchaseStatus = 'PENDIENTE' | 'PARCIAL' | 'PAGADA' | 'ANULADA';

/** Lo pagado y lo que falta de cada factura recibida (los pagos anulados no cuentan). */
export async function summaries(db: Db, rows: { id: number; total: Prisma.Decimal; dueDate: Date | null; voidedAt: Date | null }[]) {
  const paid = await db.supplierPayment.groupBy({ by: ['purchaseInvoiceId'], where: { purchaseInvoiceId: { in: rows.map((r) => r.id) }, voidedAt: null }, _sum: { amount: true } });
  const by = new Map(paid.map((p) => [p.purchaseInvoiceId, p._sum.amount ?? new D(0)]));
  const t0 = new Date(); t0.setHours(0, 0, 0, 0);
  return new Map(rows.map((r) => {
    const p = by.get(r.id) ?? new D(0), due = r.total.sub(p);
    const status: PurchaseStatus = r.voidedAt ? 'ANULADA' : due.lte(0) ? 'PAGADA' : p.gt(0) ? 'PARCIAL' : 'PENDIENTE';
    return [r.id, { paid: p.toFixed(2), due: due.toFixed(2), status, overdue: !r.voidedAt && due.gt(0) && !!r.dueDate && r.dueDate < t0 }] as const;
  }));
}

const include = { supplier: { select: { id: true, name: true, taxId: true } } };

export async function listPurchases(q: { supplierId?: number; status?: string; q?: string; from?: string; to?: string; category?: string }) {
  const t = q.q?.trim();
  const rows = await prisma.purchaseInvoice.findMany({
    where: {
      ...(q.supplierId ? { supplierId: q.supplierId } : {}), ...(q.category ? { category: q.category } : {}),
      ...(q.from || q.to ? { issuedAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
      ...(t ? { OR: [{ number: { contains: t, mode: 'insensitive' } }, { supplier: { name: { contains: t, mode: 'insensitive' } } }] } : {}),
    },
    orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }], take: 500, include,
  });
  const sums = await summaries(prisma, rows);
  const out = rows.map((r) => ({ ...r, payment: sums.get(r.id)! }));
  if (!q.status) return out;
  return out.filter((r) => (q.status === 'VENCIDA' ? r.payment.overdue : r.payment.status === q.status));
}

export async function getPurchase(id: number) {
  const p = await prisma.purchaseInvoice.findUnique({ where: { id }, include: { ...include, payments: { orderBy: [{ paidAt: 'asc' }, { id: 'asc' }] } } });
  if (!p) throw new HttpError(404, 'Factura no encontrada');
  return { ...p, payment: (await summaries(prisma, [p])).get(p.id)! };
}

export async function createPurchase(userId: number, i: z.infer<typeof purchaseSchema>) {
  const supplier = await prisma.supplier.findUnique({ where: { id: i.supplierId } });
  if (!supplier) throw new HttpError(404, 'Proveedor no encontrado');
  if (!supplier.active) throw new HttpError(409, 'El proveedor está inactivo', 'SUPPLIER_INACTIVE');
  if (i.issuedAt > today()) throw new HttpError(400, 'La fecha de la factura no puede ser futura', 'FUTURE_DATE');
  const withholding = new D(String(i.withholding ?? 0));
  const total = new D(String(i.subtotal)).add(String(i.taxTotal)).sub(withholding);
  if (!total.gt(0)) throw new HttpError(400, 'El total a pagar debe ser mayor que 0', 'ZERO_TOTAL');
  try {
    const p = await prisma.purchaseInvoice.create({
      data: {
        supplierId: i.supplierId, number: i.number, issuedAt: new Date(i.issuedAt), dueDate: i.dueDate ? new Date(i.dueDate) : null, category: i.category || null,
        subtotal: new D(String(i.subtotal)), taxTotal: new D(String(i.taxTotal)), withholding, total, notes: i.notes || null, createdById: userId,
      },
    });
    await audit('PURCHASE_CREATED', 'PurchaseInvoice', p.id, userId, { supplierId: i.supplierId, number: i.number, total: total.toFixed(2) });
    return getPurchase(p.id);
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002') throw new HttpError(409, 'Esa factura de ese proveedor ya está registrada', 'DUPLICATE_PURCHASE');
    throw e;
  }
}

export async function voidPurchase(userId: number, id: number, reason: string) {
  const p = await getPurchase(id);
  if (p.voidedAt) throw new HttpError(409, 'La factura ya está anulada', 'ALREADY_VOIDED');
  if (Number(p.payment.paid) > 0) throw new HttpError(409, 'Tiene pagos registrados: anúlelos primero', 'HAS_PAYMENTS');
  await prisma.purchaseInvoice.update({ where: { id }, data: { voidedAt: new Date(), voidReason: reason } });
  await audit('PURCHASE_VOIDED', 'PurchaseInvoice', id, userId, { reason });
}

export async function registerPayment(userId: number, purchaseId: number, i: z.infer<typeof purchasePaymentSchema>) {
  const pay = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7004, ${purchaseId}::int)`;
    const p = await tx.purchaseInvoice.findUnique({ where: { id: purchaseId } });
    if (!p) throw new HttpError(404, 'Factura no encontrada');
    if (p.voidedAt) throw new HttpError(409, 'La factura está anulada', 'ALREADY_VOIDED');
    const s = (await summaries(tx, [p])).get(p.id)!;
    const amount = new D(String(i.amount));
    if (amount.gt(s.due)) throw new HttpError(409, `El pago supera lo pendiente (${s.due} €)`, 'EXCEEDS_BALANCE');
    const paidAt = i.paidAt ?? today();
    if (paidAt > today()) throw new HttpError(400, 'La fecha del pago no puede ser futura', 'FUTURE_DATE');
    return tx.supplierPayment.create({ data: { purchaseInvoiceId: purchaseId, amount, method: i.method as PaymentMethod, paidAt: new Date(paidAt), reference: i.reference || null, createdById: userId } });
  });
  await audit('SUPPLIER_PAYMENT_REGISTERED', 'PurchaseInvoice', purchaseId, userId, { paymentId: pay.id, amount: pay.amount.toFixed(2), method: pay.method });
  return pay;
}

export async function voidSupplierPayment(userId: number, paymentId: number, reason: string) {
  const p = await prisma.supplierPayment.findUnique({ where: { id: paymentId } });
  if (!p) throw new HttpError(404, 'Pago no encontrado');
  if (p.voidedAt) throw new HttpError(409, 'El pago ya está anulado', 'ALREADY_VOIDED');
  await prisma.$transaction([
    prisma.supplierPayment.update({ where: { id: paymentId }, data: { voidedAt: new Date(), voidReason: reason } }),
    // Si venía de un cargo del banco, ese cargo vuelve a quedar pendiente de conciliar.
    prisma.bankTransaction.updateMany({ where: { supplierPaymentId: paymentId }, data: { status: 'PENDIENTE', supplierPaymentId: null } }),
  ]);
  await audit('SUPPLIER_PAYMENT_VOIDED', 'PurchaseInvoice', p.purchaseInvoiceId, userId, { paymentId, amount: p.amount.toFixed(2), reason });
}

/** Facturas recibidas con algo pendiente (para conciliar cargos del banco y para el control de vencimientos). */
export async function openPurchases() {
  const rows = await prisma.purchaseInvoice.findMany({ where: { voidedAt: null }, include, orderBy: { id: 'desc' }, take: 1000 });
  const sums = await summaries(prisma, rows);
  return rows.flatMap((r) => { const s = sums.get(r.id)!; return Number(s.due) > 0 ? [{ ...r, payment: s }] : []; });
}

const safeName = (n: string) => n.replace(/[\/\0\r\n]/g, '_').slice(0, 150) || 'factura';

/** Guarda (o sustituye) la copia de la factura recibida: el tipo real se comprueba por contenido, no por lo que declare el navegador. */
export async function setDocument(userId: number, id: number, filename: string, data: Buffer) {
  const p = await prisma.purchaseInvoice.findUnique({ where: { id } });
  if (!p) throw new HttpError(404, 'Factura no encontrada');
  if (!data.length) throw new HttpError(400, 'Archivo vacío');
  const maxMb = await getNumber('attachments.maxMb');
  if (data.length > maxMb * 1024 * 1024) throw new HttpError(413, `El archivo supera el máximo de ${maxMb} MB`);
  const type = sniff(data);
  if (!type) throw new HttpError(415, 'Formato no permitido (solo JPG, PNG, WebP o PDF)');
  const key = await storage.save(data, type.ext);
  await prisma.purchaseInvoice.update({ where: { id }, data: { docKey: key, docName: safeName(filename), docMime: type.mime, docSize: data.length } });
  if (p.docKey) await storage.remove(p.docKey);
  await audit('PURCHASE_DOCUMENT_SET', 'PurchaseInvoice', id, userId, { mime: type.mime, size: data.length });
  return { docName: safeName(filename), docMime: type.mime, docSize: data.length };
}

export async function getDocument(id: number) {
  const p = await prisma.purchaseInvoice.findUnique({ where: { id } });
  if (!p?.docKey) throw new HttpError(404, 'Esta factura no tiene archivo adjunto');
  return { meta: { mime: p.docMime!, size: p.docSize!, filename: p.docName! }, stream: await storage.read(p.docKey) };
}

export async function removeDocument(userId: number, id: number) {
  const p = await prisma.purchaseInvoice.findUnique({ where: { id } });
  if (!p?.docKey) throw new HttpError(404, 'Esta factura no tiene archivo adjunto');
  await prisma.purchaseInvoice.update({ where: { id }, data: { docKey: null, docName: null, docMime: null, docSize: null } });
  await storage.remove(p.docKey);
  await audit('PURCHASE_DOCUMENT_REMOVED', 'PurchaseInvoice', id, userId, {});
}
