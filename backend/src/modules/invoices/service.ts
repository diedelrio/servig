import { Prisma, type InvoiceStatus, type InvoiceType } from '@prisma/client';
import { audit } from '../../lib/audit.js';
import { HttpError } from '../../lib/http.js';
import { computeLine } from '../../lib/money.js';
import { prisma } from '../../lib/prisma.js';
import { getBusiness, getNumber, getValue } from '../../lib/settings.js';
import { isValidSpanishTaxId } from '../../lib/taxId.js';
import { expeditionDate, madridTimestamp, recordHash, verificationUrl } from '../../lib/verifactu.js';
import { listFor, summaries } from './payments.js';
import type { LineIn } from './schemas.js';

const D = Prisma.Decimal;
const include = { lines: { orderBy: { position: 'asc' as const } }, customer: { select: { id: true, name: true, taxId: true } }, repair: { select: { id: true, number: true } }, rectifies: { select: { id: true, fullNumber: true } }, deliveryNotes: { select: { id: true, number: true } }, rectifications: { select: { id: true, fullNumber: true, status: true, total: true }, orderBy: { id: 'asc' as const } } };
type Db = Prisma.TransactionClient | typeof prisma;
const fixed = (d: Prisma.Decimal) => d.toFixed(2);

/** Importes de las líneas y desglose por tipo de IVA (base y cuota de cada tipo suman exactamente el total). */
export function totalsOf(lines: LineIn[]) {
  const computed = lines.map((l) => ({ ...l, ...computeLine(l) }));
  const byRate = new Map<string, { rate: string; base: Prisma.Decimal; tax: Prisma.Decimal }>();
  let subtotal = new D(0), taxTotal = new D(0);
  for (const l of computed) {
    subtotal = subtotal.add(l.lineNet); taxTotal = taxTotal.add(l.lineTax);
    const k = String(l.taxRate), cur = byRate.get(k) ?? { rate: k, base: new D(0), tax: new D(0) };
    byRate.set(k, { rate: k, base: cur.base.add(l.lineNet), tax: cur.tax.add(l.lineTax) });
  }
  const breakdown = [...byRate.values()].sort((a, b) => Number(a.rate) - Number(b.rate)).map((r) => ({ rate: r.rate, base: fixed(r.base), tax: fixed(r.tax) }));
  return { computed, subtotal, taxTotal, total: subtotal.add(taxTotal), breakdown };
}

const lineRows = (lines: ReturnType<typeof totalsOf>['computed']) =>
  lines.map((l, i) => ({ position: i + 1, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, taxRate: l.taxRate, lineNet: l.lineNet, lineTax: l.lineTax }));

function checkSigns(type: InvoiceType, lines: LineIn[]) {
  if (type === 'R1') return;
  if (lines.some((l) => l.quantity < 0 || l.unitPrice < 0)) throw new HttpError(400, 'Una factura no admite importes ni cantidades negativos: para devolver o corregir emita una rectificativa', 'NEGATIVE_LINES');
}

async function load(id: number, db: Db = prisma) {
  const inv = await db.invoice.findUnique({ where: { id }, include });
  if (!inv) throw new HttpError(404, 'Factura no encontrada');
  return inv;
}

/** Suma de las rectificativas emitidas sobre una factura (importe negativo). */
const rectifiedSum = async (db: Db, invoiceId: number) => (await db.invoice.aggregate({ where: { rectifiesId: invoiceId, status: 'EMITIDA' }, _sum: { total: true } }))._sum.total ?? new D(0);
const isCancelled = async (db: Db, invoiceId: number, total: Prisma.Decimal) => total.add(await rectifiedSum(db, invoiceId)).isZero();
/** ¿Está la factura anulada del todo por rectificativas? (el albarán que facturaba vuelve a estar disponible). */
export const isCancelledInvoice = (invoiceId: number, total: Prisma.Decimal) => isCancelled(prisma, invoiceId, total);

type Row = Awaited<ReturnType<typeof load>>;
async function view(inv: Row) {
  const issuer = inv.issuer as { taxId?: string } | null;
  const issuedOn = inv.issuedAt ? expeditionDate(inv.issuedAt) : null;
  const rectified = inv.type === 'R1' ? null : await rectifiedSum(prisma, inv.id);
  const payment = (await summaries(prisma, [inv])).get(inv.id) ?? null;
  return {
    ...inv,
    payment, payments: payment ? await listFor(inv.id) : [],
    rectifiedTotal: rectified ? fixed(rectified) : null,
    cancelled: inv.status === 'EMITIDA' && rectified ? inv.total.add(rectified).isZero() : false,
    qrUrl: issuedOn && issuer?.taxId && inv.fullNumber ? verificationUrl({ issuerTaxId: issuer.taxId, fullNumber: inv.fullNumber, issuedOn, total: fixed(inv.total) }, process.env.NODE_ENV === 'production') : null,
  };
}

export async function list(q: { status?: string; type?: string; customerId?: number; repairId?: number; q?: string; from?: string; to?: string; payment?: string }) {
  const text = q.q?.trim();
  const rows = await prisma.invoice.findMany({
    where: {
      ...(q.status ? { status: q.status as InvoiceStatus } : {}), ...(q.type ? { type: q.type as InvoiceType } : {}),
      ...(q.customerId ? { customerId: q.customerId } : {}), ...(q.repairId ? { repairId: q.repairId } : {}),
      ...(q.from || q.to ? { issuedAt: { ...(q.from ? { gte: new Date(`${q.from}T00:00:00`) } : {}), ...(q.to ? { lte: new Date(`${q.to}T23:59:59.999`) } : {}) } } : {}),
      ...(text ? { OR: [{ fullNumber: { contains: text, mode: 'insensitive' } }, { customer: { name: { contains: text, mode: 'insensitive' } } }, { repair: { number: { contains: text, mode: 'insensitive' } } }] } : {}),
    },
    orderBy: [{ issuedAt: { sort: 'desc', nulls: 'first' } }, { id: 'desc' }], take: 300,
    select: { id: true, fullNumber: true, type: true, status: true, issuedAt: true, total: true, dueDate: true, customer: { select: { id: true, name: true } }, repair: { select: { id: true, number: true } }, rectifiesId: true },
  });
  const sums = await summaries(prisma, rows);
  const out = rows.map((r) => ({ ...r, payment: sums.get(r.id) ?? null }));
  if (!q.payment) return out;
  return out.filter((r) => (q.payment === 'VENCIDA' ? r.payment?.overdue : r.payment?.status === q.payment));
}

export const get = async (id: number) => view(await load(id));

/** Una reparación solo tiene una factura vigente: la que está en borrador o la emitida y no anulada del todo. */
async function activeInvoiceOfRepair(repairId: number, db: Db = prisma) {
  const found = await db.invoice.findMany({ where: { repairId, type: { not: 'R1' } }, select: { id: true, fullNumber: true, total: true, status: true } });
  for (const f of found) if (f.status === 'BORRADOR' || !(await isCancelled(db, f.id, f.total))) return f;
  return null;
}

type DraftInput = { customerId?: number; repairId?: number; deliveryNoteIds?: number[]; type?: 'F1' | 'F2'; lines?: LineIn[]; notes?: string; paymentMethod?: string; dueDate?: string };
const toDate = (d?: string) => (d ? new Date(`${d}T00:00:00`) : null);

/** Las líneas de los albaranes que se facturan, en el orden pedido; todos deben ser del mismo cliente. */
async function fromDeliveryNotes(input: DraftInput) {
  const ids = [...new Set(input.deliveryNoteIds ?? [])];
  const notes = await prisma.deliveryNote.findMany({ where: { id: { in: ids } }, include: { lines: { orderBy: { position: 'asc' } } } });
  if (notes.length !== ids.length) throw new HttpError(404, 'Algún albarán no existe');
  if (new Set(notes.map((n) => n.customerId)).size > 1 || (input.customerId && notes.some((n) => n.customerId !== input.customerId))) throw new HttpError(409, 'Los albaranes son de clientes distintos: facture cada cliente por separado', 'MIXED_CUSTOMERS');
  const repairIds = [...new Set(notes.map((n) => n.repairId))];
  const label = notes.map((n) => n.number).join(', ');
  return {
    ids, customerId: notes[0].customerId, repairId: repairIds.length === 1 ? repairIds[0] ?? undefined : undefined,
    lines: notes.flatMap((n) => n.lines.map((l) => ({ description: l.description, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice), taxRate: Number(l.taxRate) }))),
    notes: [input.notes, `Albarán${notes.length > 1 ? 'es' : ''}: ${label}`].filter(Boolean).join(' · '),
  };
}

export async function createDraft(userId: number, rawInput: DraftInput) {
  let input = rawInput;
  let noteIds: number[] = [];
  if (!input.deliveryNoteIds?.length && input.repairId && !input.lines) {
    // Se factura lo que se entregó: si la reparación ya tiene albarán pendiente, esa es la base de la factura.
    const note = await prisma.deliveryNote.findFirst({ where: { repairId: input.repairId, status: 'PENDIENTE' }, select: { id: true } });
    if (note) input = { ...input, deliveryNoteIds: [note.id] };
  }
  if (input.deliveryNoteIds?.length) {
    const n = await fromDeliveryNotes(input);
    noteIds = n.ids;
    input = { ...input, customerId: n.customerId, repairId: n.repairId, lines: input.lines ?? n.lines, notes: n.notes };
    if (!input.lines?.length) throw new HttpError(409, 'El albarán no está valorado: indique las líneas a facturar', 'NOTE_WITHOUT_LINES');
  }
  let customerId = input.customerId;
  let lines = input.lines;
  if (input.repairId) {
    const repair = await prisma.repair.findUnique({ where: { id: input.repairId }, include: { quote: { include: { versions: { orderBy: { version: 'desc' }, take: 1, include: { items: { orderBy: { position: 'asc' } } } } } } } });
    if (!repair) throw new HttpError(404, 'Reparación no encontrada');
    if (input.customerId && input.customerId !== repair.customerId) throw new HttpError(400, 'La reparación es de otro cliente', 'CUSTOMER_MISMATCH');
    customerId = repair.customerId;
    const other = await activeInvoiceOfRepair(repair.id);
    if (other) throw new HttpError(409, `La reparación ya tiene factura${other.fullNumber ? ` (${other.fullNumber})` : ' en borrador'}: para corregirla emita una rectificativa`, 'REPAIR_ALREADY_INVOICED');
    if (!lines) {
      const v = repair.quote?.versions[0];
      if (!v || v.status !== 'APROBADO') throw new HttpError(409, 'La reparación no tiene un presupuesto aprobado: indique las líneas a facturar', 'NO_APPROVED_QUOTE');
      lines = v.items.map((i) => ({ description: i.description, quantity: Number(i.quantity), unitPrice: Number(i.unitPrice), taxRate: Number(i.taxRate) }));
    }
  }
  if (!lines?.length) throw new HttpError(400, 'Agregue al menos una línea', 'NO_LINES');
  const customer = await prisma.customer.findUnique({ where: { id: customerId! }, select: { id: true, taxId: true } });
  if (!customer) throw new HttpError(404, 'Cliente no encontrado');
  const type = input.type ?? (customer.taxId ? 'F1' : 'F2');
  checkSigns(type, lines);
  const t = totalsOf(lines);
  const inv = await prisma.$transaction(async (tx) => {
    if (input.repairId) {
      // Dos peticiones a la vez no pueden dejar dos facturas vigentes de la misma reparación.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(7007, ${input.repairId}::int)`;
      const other = await activeInvoiceOfRepair(input.repairId, tx);
      if (other) throw new HttpError(409, `La reparación ya tiene factura${other.fullNumber ? ` (${other.fullNumber})` : ' en borrador'}: para corregirla emita una rectificativa`, 'REPAIR_ALREADY_INVOICED');
    }
    if (noteIds.length) {
      // Un albarán solo va a una factura a la vez: se comprueba y se enlaza bajo bloqueo para que dos borradores simultáneos no lo repitan.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(7005)`;
      const notes = await tx.deliveryNote.findMany({ where: { id: { in: noteIds } }, include: { invoice: { select: { id: true, status: true, total: true } } } });
      for (const n of notes) {
        if (n.status === 'ANULADO') throw new HttpError(409, `${n.number}: el albarán está anulado`, 'NOTE_VOIDED');
        if (n.status === 'FACTURADO' && !(n.invoice && n.invoice.status === 'EMITIDA' && (await isCancelled(tx, n.invoice.id, n.invoice.total)))) throw new HttpError(409, `${n.number}: el albarán ya está facturado`, 'NOTE_ALREADY_INVOICED');
      }
    }
    const created = await tx.invoice.create({
    data: {
      type, customerId: customer.id, repairId: input.repairId, createdById: userId, notes: input.notes || null, paymentMethod: input.paymentMethod || null, dueDate: toDate(input.dueDate),
      subtotal: t.subtotal, taxTotal: t.taxTotal, total: t.total, taxBreakdown: t.breakdown, lines: { create: lineRows(t.computed) },
    },
    include,
    });
    if (noteIds.length) await tx.deliveryNote.updateMany({ where: { id: { in: noteIds } }, data: { status: 'FACTURADO', invoiceId: created.id } });
    return created;
  });
  await audit('INVOICE_DRAFT_CREATED', 'Invoice', inv.id, userId, { customerId: customer.id, repairId: input.repairId ?? null, total: fixed(t.total), ...(noteIds.length ? { deliveryNoteIds: noteIds } : {}) });
  return view(noteIds.length ? await load(inv.id) : inv); // con albaranes, se relee para que traiga el enlace recién hecho
}

const requireDraft = (inv: { status: InvoiceStatus }) => {
  if (inv.status !== 'BORRADOR') throw new HttpError(409, 'La factura ya está emitida y no se puede modificar: emita una rectificativa', 'INVOICE_LOCKED');
};

export async function updateDraft(userId: number, id: number, input: Omit<DraftInput, 'customerId' | 'repairId'>) {
  const inv = await load(id);
  requireDraft(inv);
  const type = inv.type === 'R1' ? 'R1' : input.type ?? inv.type;
  if (input.lines) checkSigns(type, input.lines);
  const t = input.lines ? totalsOf(input.lines) : null;
  await prisma.$transaction(async (tx) => {
    if (t) await tx.invoiceLine.deleteMany({ where: { invoiceId: id } });
    await tx.invoice.update({
      where: { id },
      data: {
        type, ...(input.notes !== undefined ? { notes: input.notes || null } : {}), ...(input.paymentMethod !== undefined ? { paymentMethod: input.paymentMethod || null } : {}),
        ...(input.dueDate !== undefined ? { dueDate: toDate(input.dueDate) } : {}),
        ...(t ? { subtotal: t.subtotal, taxTotal: t.taxTotal, total: t.total, taxBreakdown: t.breakdown, lines: { create: lineRows(t.computed) } } : {}),
      },
    });
  });
  await audit('INVOICE_DRAFT_UPDATED', 'Invoice', id, userId, t ? { total: fixed(t.total) } : {});
  return get(id);
}

export async function deleteDraft(userId: number, id: number) {
  const inv = await load(id);
  requireDraft(inv);
  await prisma.$transaction([
    prisma.deliveryNote.updateMany({ where: { invoiceId: id }, data: { invoiceId: null, status: 'PENDIENTE' } }), // los albaranes que iba a facturar quedan libres
    prisma.invoice.delete({ where: { id } }), // las líneas caen en cascada
  ]);
  await audit('INVOICE_DRAFT_DELETED', 'Invoice', id, userId, { total: fixed(inv.total) });
}

/** Rectificativa por diferencias (R1): borrador con las líneas a restar (negativas). Sin líneas, anula la factura entera. */
export async function createRectification(userId: number, id: number, input: { reason: string; lines?: LineIn[] }) {
  const orig = await load(id);
  if (orig.status !== 'EMITIDA') throw new HttpError(409, 'Solo se rectifica una factura emitida; un borrador se edita o se elimina', 'NOT_ISSUED');
  if (orig.type === 'R1') throw new HttpError(409, 'No se rectifica una rectificativa', 'CANNOT_RECTIFY_R1');
  if (await prisma.invoice.findFirst({ where: { rectifiesId: id, status: 'BORRADOR' } })) throw new HttpError(409, 'Ya hay una rectificativa en borrador para esta factura', 'RECTIFICATION_PENDING');
  if (await isCancelled(prisma, id, orig.total)) throw new HttpError(409, 'La factura ya está anulada por rectificativas', 'ALREADY_CANCELLED');
  // Sin líneas propias se anula lo que queda por rectificar (la factura entera si no tiene otras rectificativas).
  const lines = input.lines ?? orig.lines.map((l) => ({ description: l.description, quantity: -Number(l.quantity), unitPrice: Number(l.unitPrice), taxRate: Number(l.taxRate) }));
  if (!input.lines && !(await rectifiedSum(prisma, id)).isZero()) throw new HttpError(409, 'La factura ya tiene rectificativas: indique las líneas que faltan por corregir', 'LINES_REQUIRED');
  const t = totalsOf(lines);
  const inv = await prisma.invoice.create({
    data: {
      type: 'R1', customerId: orig.customerId, repairId: orig.repairId, rectifiesId: id, rectifyReason: input.reason, createdById: userId,
      subtotal: t.subtotal, taxTotal: t.taxTotal, total: t.total, taxBreakdown: t.breakdown, lines: { create: lineRows(t.computed) },
    },
    include,
  });
  await audit('INVOICE_RECTIFICATION_CREATED', 'Invoice', inv.id, userId, { rectifies: orig.fullNumber, reason: input.reason, total: fixed(t.total) });
  return view(inv);
}

async function fiscalAddress(tx: Db, customerId: number) {
  const a = (await tx.customerAddress.findMany({ where: { customerId }, orderBy: [{ isFiscal: 'desc' }, { isDefault: 'desc' }, { id: 'asc' }] }))[0];
  return a ? { line1: a.line1, line2: a.line2, postalCode: a.postalCode, city: a.city, province: a.province } : null;
}

export async function issuerData() {
  const [name, taxId, fiscal, biz] = await Promise.all([getValue('invoice.issuerName'), getValue('invoice.issuerTaxId'), getValue('invoice.issuerAddress'), getBusiness()]);
  return { name, taxId, address: fiscal || biz.address, phone: biz.phone || null, website: biz.website || null };
}

/** Asigna el siguiente correlativo de la serie; el UPDATE bloquea la fila, así dos emisiones a la vez no repiten ni dejan huecos. */
async function nextNumber(tx: Prisma.TransactionClient, code: string, year: number) {
  await tx.invoiceSeries.createMany({ data: [{ code, year, lastNumber: 0 }], skipDuplicates: true });
  const s = await tx.invoiceSeries.findUniqueOrThrow({ where: { code } });
  const updated = s.year === year
    ? await tx.invoiceSeries.update({ where: { code }, data: { lastNumber: { increment: 1 } } })
    : await tx.invoiceSeries.update({ where: { code }, data: { year, lastNumber: 1 } });
  return { seriesId: updated.id, number: updated.lastNumber };
}

export async function issue(userId: number, id: number) {
  const issuer = await issuerData();
  if (!issuer.name || !isValidSpanishTaxId(issuer.taxId)) throw new HttpError(409, 'Complete el nombre y un NIF válido del emisor en Configuración → Parámetros → Facturación', 'ISSUER_INCOMPLETE');
  const limit = await getNumber('invoice.simplifiedLimit');
  const dueDays = await getNumber('invoice.dueDays');
  const seriesCode = await getValue('invoice.series'), rectCode = await getValue('invoice.rectSeries');

  const out = await prisma.$transaction(async (tx) => {
    // Un único hilo a la vez por la cadena de registros: la huella depende del registro anterior.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7001)`;
    const inv = await load(id, tx);
    requireDraft(inv);
    if (!inv.lines.length) throw new HttpError(400, 'La factura no tiene líneas', 'NO_LINES');
    const customer = await tx.customer.findUniqueOrThrow({ where: { id: inv.customerId } });
    let recipient: object | null = null;
    if (inv.type === 'R1') {
      const orig = await load(inv.rectifiesId!, tx);
      const after = orig.total.add(await rectifiedSum(tx, orig.id)).add(inv.total);
      if (inv.total.isZero()) throw new HttpError(409, 'La rectificativa no tiene importe', 'ZERO_TOTAL');
      if (after.isNegative()) throw new HttpError(409, 'La rectificativa supera el importe de la factura que corrige', 'RECTIFICATION_EXCEEDS');
      recipient = orig.recipient as object | null;
    } else {
      if (!inv.total.gt(0)) throw new HttpError(409, 'El total de la factura debe ser mayor que 0', 'ZERO_TOTAL');
      if (inv.type === 'F2') {
        if (inv.total.gt(limit)) throw new HttpError(409, `Una factura simplificada no puede superar ${limit} €: use una factura completa con los datos del cliente`, 'SIMPLIFIED_LIMIT');
      } else {
        const addr = await fiscalAddress(tx, customer.id);
        if (!customer.taxId || !addr?.postalCode || !addr.city) throw new HttpError(409, 'Para una factura completa el cliente necesita DNI/NIF/CIF y una dirección con código postal y localidad', 'CUSTOMER_FISCAL_DATA_MISSING');
        recipient = { name: customer.name, taxId: customer.taxId, address: addr };
      }
    }

    const now = new Date();
    const issuedOn = expeditionDate(now);
    const year = Number(issuedOn.slice(-4));
    const code = inv.type === 'R1' ? rectCode : seriesCode;
    const { seriesId, number } = await nextNumber(tx, code, year);
    const fullNumber = `${code}-${year}-${String(number).padStart(6, '0')}`;
    const last = await tx.invoice.findFirst({ where: { status: 'EMITIDA' }, orderBy: [{ recordAt: 'desc' }, { id: 'desc' }], select: { recordHash: true } });
    const hash = recordHash({ issuerTaxId: issuer.taxId, fullNumber, issuedOn, type: inv.type, taxTotal: fixed(inv.taxTotal), total: fixed(inv.total), previousHash: last?.recordHash ?? null, recordTimestamp: madridTimestamp(now) });
    const dueDate = inv.dueDate ?? (dueDays > 0 ? new Date(now.getTime() + dueDays * 86_400_000) : null);
    await tx.invoice.update({
      where: { id },
      data: { status: 'EMITIDA', seriesId, number, fullNumber, issuedAt: now, issuedById: userId, issuer, recipient: recipient ?? undefined, dueDate, previousHash: last?.recordHash ?? null, recordHash: hash, recordAt: now },
    });
    return { fullNumber, total: fixed(inv.total) };
  }, { timeout: 15_000 });
  await audit('INVOICE_ISSUED', 'Invoice', id, userId, out);
  return get(id);
}

/** Recalcula la cadena de huellas de todas las facturas emitidas y señala dónde se rompe, si se rompe. */
export async function verifyChain() {
  const rows = await prisma.invoice.findMany({ where: { status: 'EMITIDA' }, orderBy: [{ recordAt: 'asc' }, { id: 'asc' }] });
  const problems: { id: number; fullNumber: string | null; problem: string }[] = [];
  let prev: string | null = null;
  for (const r of rows) {
    const issuerTaxId = (r.issuer as { taxId?: string } | null)?.taxId ?? '';
    const expected = recordHash({ issuerTaxId, fullNumber: r.fullNumber!, issuedOn: expeditionDate(r.issuedAt!), type: r.type, taxTotal: fixed(r.taxTotal), total: fixed(r.total), previousHash: r.previousHash, recordTimestamp: madridTimestamp(r.recordAt!) });
    if (r.previousHash !== prev) problems.push({ id: r.id, fullNumber: r.fullNumber, problem: 'No enlaza con el registro anterior' });
    if (expected !== r.recordHash) problems.push({ id: r.id, fullNumber: r.fullNumber, problem: 'La huella no coincide con los datos de la factura' });
    prev = r.recordHash;
  }
  return { checked: rows.length, ok: problems.length === 0, problems };
}
