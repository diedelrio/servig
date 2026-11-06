import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { audit } from '../../lib/audit.js';
import { HttpError } from '../../lib/http.js';
import { isValidIban, maskIban, normalizeIban } from '../../lib/iban.js';
import { prisma } from '../../lib/prisma.js';
import { getValue } from '../../lib/settings.js';
import { register, summaries, voidPayment } from '../invoices/payments.js';
import { buildPain008 } from './xml.js';

const D = Prisma.Decimal;
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };

export const mandateSchema = z.object({
  iban: z.string().trim().min(10).max(40).refine(isValidIban, 'IBAN no válido (revise los dígitos)'),
  holder: z.string().trim().min(2, 'Indique el titular de la cuenta').max(70).optional(),
  signedAt: z.iso.date('Fecha inválida (AAAA-MM-DD)'),
});
export const batchSchema = z.object({ collectionDate: z.iso.date('Fecha inválida (AAAA-MM-DD)'), invoiceIds: z.array(z.number().int().positive()).min(1, 'Elija al menos una factura').max(500) });
export const returnSchema = z.object({ reason: z.string().trim().min(3, 'Indique el motivo de la devolución').max(300) });

const mandateView = (m: { iban: string } & Record<string, unknown>) => ({ ...m, iban: undefined, ibanMasked: maskIban(m.iban) });

export async function listMandates(customerId: number) {
  const rows = await prisma.sepaMandate.findMany({ where: { customerId }, orderBy: { id: 'desc' } });
  return rows.map(mandateView);
}

/** Un cliente tiene un solo mandato activo: uno nuevo revoca el anterior (que se conserva). */
export async function createMandate(userId: number, customerId: number, input: z.infer<typeof mandateSchema>) {
  const c = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!c) throw new HttpError(404, 'Cliente no encontrado');
  if (new Date(input.signedAt) > new Date()) throw new HttpError(400, 'La fecha de firma no puede ser futura', 'FUTURE_DATE');
  const m = await prisma.$transaction(async (tx) => {
    await tx.sepaMandate.updateMany({ where: { customerId, active: true }, data: { active: false, revokedAt: new Date() } });
    const n = (await tx.sepaMandate.count({ where: { customerId } })) + 1;
    return tx.sepaMandate.create({ data: { customerId, reference: `SERVIG-C${customerId}-${n}`, holder: input.holder ?? c.name, iban: normalizeIban(input.iban), signedAt: new Date(input.signedAt), createdById: userId } });
  });
  await audit('SEPA_MANDATE_CREATED', 'Customer', customerId, userId, { mandateId: m.id, reference: m.reference, iban: maskIban(m.iban) });
  return mandateView(m);
}

export async function revokeMandate(userId: number, id: number) {
  const m = await prisma.sepaMandate.findUnique({ where: { id } });
  if (!m) throw new HttpError(404, 'Mandato no encontrado');
  if (!m.active) throw new HttpError(409, 'El mandato ya está revocado', 'ALREADY_REVOKED');
  if (await prisma.sepaBatchItem.findFirst({ where: { mandateId: id, status: 'PENDIENTE', batch: { status: 'CREADA' } } })) throw new HttpError(409, 'Hay una remesa pendiente con este mandato: anúlela primero', 'IN_OPEN_BATCH');
  await prisma.sepaMandate.update({ where: { id }, data: { active: false, revokedAt: new Date() } });
  await audit('SEPA_MANDATE_REVOKED', 'Customer', m.customerId, userId, { mandateId: id });
}

/** Facturas con saldo pendiente cuyo cliente tiene mandato activo y que no están ya en una remesa sin cerrar. */
export async function candidates() {
  const invoices = await prisma.invoice.findMany({
    where: { status: 'EMITIDA', type: { not: 'R1' }, customer: { sepaMandates: { some: { active: true } } }, sepaItems: { none: { status: 'PENDIENTE', batch: { status: 'CREADA' } } } },
    include: { customer: { select: { id: true, name: true } } }, orderBy: { id: 'asc' }, take: 500,
  });
  const sums = await summaries(prisma, invoices);
  return invoices.flatMap((i) => {
    const s = sums.get(i.id);
    return s && Number(s.due) > 0 ? [{ invoiceId: i.id, fullNumber: i.fullNumber, customer: i.customer, due: s.due, dueDate: i.dueDate, overdue: s.overdue }] : [];
  });
}

const batchInclude = { items: { orderBy: { id: 'asc' as const }, include: { invoice: { select: { id: true, fullNumber: true, customer: { select: { id: true, name: true } } } }, mandate: { select: { reference: true, iban: true, holder: true, signedAt: true } } } } };
const batchView = (b: Prisma.SepaBatchGetPayload<{ include: typeof batchInclude }>) => ({ ...b, items: b.items.map((i) => ({ ...i, mandate: { reference: i.mandate.reference, ibanMasked: maskIban(i.mandate.iban) } })) });

export const listBatches = () => prisma.sepaBatch.findMany({ orderBy: { id: 'desc' }, take: 100 });
export async function getBatch(id: number) {
  const b = await prisma.sepaBatch.findUnique({ where: { id }, include: batchInclude });
  if (!b) throw new HttpError(404, 'Remesa no encontrada');
  return batchView(b);
}

export async function createBatch(userId: number, input: z.infer<typeof batchSchema>) {
  const tomorrow = new Date(startOfToday().getTime() + 86_400_000), limit = new Date(startOfToday().getTime() + 60 * 86_400_000);
  const when = new Date(`${input.collectionDate}T00:00:00`);
  if (when < tomorrow || when > limit) throw new HttpError(400, 'La fecha de cobro debe ser desde mañana y dentro de 60 días', 'INVALID_COLLECTION_DATE');
  const ids = [...new Set(input.invoiceIds)];
  const id = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7003)`;
    const invoices = await tx.invoice.findMany({ where: { id: { in: ids } }, include: { customer: { include: { sepaMandates: { where: { active: true } } } }, sepaItems: { where: { status: 'PENDIENTE', batch: { status: 'CREADA' } } } } });
    if (invoices.length !== ids.length) throw new HttpError(404, 'Alguna factura no existe');
    const sums = await summaries(tx, invoices);
    const rows = [];
    for (const inv of invoices) {
      const s = sums.get(inv.id), mandate = inv.customer.sepaMandates[0];
      const label = inv.fullNumber ?? `#${inv.id}`;
      if (inv.status !== 'EMITIDA' || inv.type === 'R1' || !s) throw new HttpError(409, `${label}: solo se remesan facturas emitidas`, 'NOT_COLLECTABLE');
      if (!(Number(s.due) > 0)) throw new HttpError(409, `${label}: no tiene nada pendiente de cobro`, 'NOTHING_DUE');
      if (!mandate) throw new HttpError(409, `${label}: el cliente no tiene un mandato SEPA activo`, 'NO_MANDATE');
      if (inv.sepaItems.length) throw new HttpError(409, `${label}: ya está en una remesa sin cerrar`, 'IN_OPEN_BATCH');
      const used = await tx.sepaBatchItem.count({ where: { mandateId: mandate.id, batch: { status: 'CERRADA' } } });
      rows.push({ invoiceId: inv.id, mandateId: mandate.id, amount: new D(s.due), endToEndId: (inv.fullNumber ?? `F${inv.id}`).slice(0, 35), sequence: used > 0 ? 'RCUR' : 'FRST' });
    }
    const key = `REM-${when.getFullYear()}`;
    await tx.counter.createMany({ data: [{ key, value: 0 }], skipDuplicates: true });
    const c = await tx.counter.update({ where: { key }, data: { value: { increment: 1 } } });
    const total = rows.reduce((a, r) => a.add(r.amount), new D(0));
    return (await tx.sepaBatch.create({ data: { number: `${key}-${String(c.value).padStart(4, '0')}`, collectionDate: when, total, count: rows.length, createdById: userId, items: { create: rows } } })).id;
  });
  await audit('SEPA_BATCH_CREATED', 'SepaBatch', id, userId, { invoices: ids.length });
  return getBatch(id);
}

/** El archivo que se entrega al banco. Se puede volver a descargar mientras la remesa no esté anulada. */
export async function batchXml(id: number) {
  const b = await prisma.sepaBatch.findUnique({ where: { id }, include: batchInclude });
  if (!b) throw new HttpError(404, 'Remesa no encontrada');
  if (b.status === 'ANULADA') throw new HttpError(409, 'La remesa está anulada', 'BATCH_CANCELLED');
  const [name, creditorId, iban] = await Promise.all([getValue('invoice.issuerName'), getValue('sepa.creditorId'), getValue('sepa.iban')]);
  if (!name || !creditorId || !isValidIban(iban)) throw new HttpError(409, 'Complete el nombre del emisor, el identificador de acreedor y el IBAN en Configuración → Parámetros → Facturación', 'SEPA_SETTINGS_INCOMPLETE');
  const xml = buildPain008({
    messageId: b.number, createdAt: b.createdAt, collectionDate: ymd(b.collectionDate), creditorName: name, creditorId, creditorIban: normalizeIban(iban),
    items: b.items.map((i) => ({
      endToEndId: i.endToEndId, amount: i.amount.toFixed(2), mandateRef: i.mandate.reference, signedOn: ymd(i.mandate.signedAt), debtorName: i.mandate.holder, debtorIban: i.mandate.iban, concept: `Factura ${i.invoice.fullNumber}`, sequence: i.sequence,
    })),
  });
  return { filename: `${b.number}.xml`, xml };
}

export async function cancelBatch(userId: number, id: number) {
  const r = await prisma.sepaBatch.updateMany({ where: { id, status: 'CREADA' }, data: { status: 'ANULADA' } });
  if (!r.count) throw new HttpError(409, 'Solo se anula una remesa que no se ha cerrado', 'NOT_OPEN');
  await audit('SEPA_BATCH_CANCELLED', 'SepaBatch', id, userId, {});
}

/** El banco ya cargó los recibos: se registra el cobro SEPA de cada factura y se cierra la remesa. */
export async function collect(userId: number, id: number) {
  const b = await prisma.sepaBatch.findUnique({ where: { id }, include: { items: true } });
  if (!b) throw new HttpError(404, 'Remesa no encontrada');
  if (b.status !== 'CREADA') throw new HttpError(409, 'La remesa ya está cerrada o anulada', 'NOT_OPEN');
  if (b.collectionDate > startOfToday()) throw new HttpError(409, 'Aún no ha llegado la fecha de cobro de la remesa', 'TOO_EARLY');
  let collected = 0, failed = 0;
  for (const it of b.items.filter((i) => i.status === 'PENDIENTE')) {
    try {
      const p = await register(userId, it.invoiceId, { amount: Number(it.amount.toFixed(2)), method: 'SEPA', paidAt: ymd(b.collectionDate), reference: b.number });
      await prisma.sepaBatchItem.update({ where: { id: it.id }, data: { status: 'COBRADO', paymentId: p.id } });
      collected++;
    } catch (e) {
      // La factura se cobró por otra vía mientras tanto: se anota en el recibo y se sigue con los demás.
      await prisma.sepaBatchItem.update({ where: { id: it.id }, data: { status: 'DEVUELTO', returnReason: `No se pudo registrar el cobro: ${(e as Error).message}`.slice(0, 300) } });
      failed++;
    }
  }
  await prisma.sepaBatch.update({ where: { id }, data: { status: 'CERRADA', closedAt: new Date() } });
  await audit('SEPA_BATCH_COLLECTED', 'SepaBatch', id, userId, { collected, failed });
  return { collected, failed, batch: await getBatch(id) };
}

/** El cliente (o su banco) devolvió el recibo: se anula el cobro y la factura vuelve a quedar pendiente. */
export async function returnItem(userId: number, itemId: number, reason: string) {
  const it = await prisma.sepaBatchItem.findUnique({ where: { id: itemId } });
  if (!it) throw new HttpError(404, 'Recibo no encontrado');
  if (it.status !== 'COBRADO' || !it.paymentId) throw new HttpError(409, 'Solo se devuelve un recibo ya cobrado', 'NOT_COLLECTED');
  await voidPayment(userId, it.paymentId, `Devolución SEPA: ${reason}`.slice(0, 300));
  await prisma.sepaBatchItem.update({ where: { id: itemId }, data: { status: 'DEVUELTO', returnReason: reason } });
  await audit('SEPA_ITEM_RETURNED', 'SepaBatchItem', itemId, userId, { invoiceId: it.invoiceId, reason });
}
