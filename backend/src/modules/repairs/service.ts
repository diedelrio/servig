import { Prisma, type RepairStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { audit } from '../../lib/audit.js';
import { getBusiness, getNumber, getValue } from '../../lib/settings.js';
import { sendEmail } from '../../lib/email.js';
import { HttpError } from '../../lib/http.js';
import { repairReceivedMail } from '../../lib/emailTemplates.js';
import { sniff } from '../../lib/fileType.js';
import * as storage from '../../lib/storage.js';
import { toolView } from '../customers/service.js';
import { assertCustomerActive } from '../customers/lifecycle.js';
import { invoiceMeta } from '../customers/invoice.js';
import { deliveryView, type DeliveryMethod } from '../../lib/delivery.js';
import { allowedFor } from './workflow.js';
import { overdueIds } from '../dashboard/service.js';
import { countPending } from '../spareparts/service.js';

/** Tope duro del cuerpo de la petición; el máximo real por archivo es el parámetro «attachments.maxMb». */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** PREFIJO-AAAA-NNNNNN (prefijo y cifras configurables). El INSERT ... ON CONFLICT DO NOTHING + UPDATE evita fallos por carrera dentro de la transacción. */
export async function nextNumber(tx: Prisma.TransactionClient) {
  const year = new Date().getFullYear();
  const prefix = await getValue('numbering.prefix');
  const key = `${prefix}-${year}`;
  await tx.counter.createMany({ data: [{ key, value: 0 }], skipDuplicates: true });
  const c = await tx.counter.update({ where: { key }, data: { value: { increment: 1 } } });
  return `${key}-${String(c.value).padStart(await getNumber('numbering.digits'), '0')}`;
}

type CreateInput = {
  toolId: number; declaredFault: string; visualState: string; accessories?: string; notes?: string
  inWarranty: boolean; requiresQuote: boolean
}

export async function createRepair(userId: number, role: string, i: CreateInput) {
  const tool = await prisma.tool.findUnique({ where: { id: i.toolId }, include: { customer: true } });
  if (!tool) throw new HttpError(404, 'Herramienta no encontrada');
  assertCustomerActive(tool.customer);

  // RN-02: omitir el presupuesto es excepcional. «En garantía» es lo que declara quien recepciona, así que no basta: la herramienta
  // debe tener registrada una garantía vigente. Sin ella solo un ADMIN puede omitirlo (queda anotado en la auditoría).
  const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
  const warrantyOnFile = !!tool.warrantyExpiresAt && tool.warrantyExpiresAt >= today;
  if (!i.requiresQuote && !warrantyOnFile && role !== 'ADMIN') {
    throw new HttpError(403, 'La herramienta no tiene una garantía vigente registrada: sin ella la reparación requiere presupuesto (un administrador puede autorizar la excepción)', 'WARRANTY_NOT_VERIFIED');
  }

  const repair = await prisma.$transaction(async (tx) => {
    const r = await tx.repair.create({
      data: {
        number: await nextNumber(tx),
        customerId: tool.customerId, // el cliente siempre es el dueño de la herramienta
        toolId: tool.id,
        declaredFault: i.declaredFault,
        visualState: i.visualState,
        accessories: i.accessories || null,
        notes: i.notes || null,
        inWarranty: i.inWarranty,
        requiresQuote: i.requiresQuote,
        receivedById: userId,
      },
    });
    await tx.repairStatusHistory.create({ data: { repairId: r.id, fromStatus: null, toStatus: 'RECIBIDO', userId, comment: 'Recepción', origin: 'STAFF' } });
    return r;
  });

  await audit('REPAIR_CREATED', 'Repair', repair.id, userId, {
    number: repair.number, toolId: tool.id, customerId: tool.customerId,
    ...(i.requiresQuote ? {} : { quoteWaived: true, warrantyOnFile }), // excepción a RN-01: queda a la vista de la auditoría
  });
  if (tool.customer.email) {
    await sendEmail({
      to: tool.customer.email, type: 'REPAIR_RECEIVED', entity: 'Repair', entityId: String(repair.id),
      ...repairReceivedMail(tool.customer.name, { number: repair.number, tool: `${tool.brand} ${tool.model}`, fault: i.declaredFault }),
    });
  }
  return repair;
}

export async function listRepairs(q: { status?: string; search?: string; customerId?: number; filter?: string; delivery?: string }) {
  const where: Prisma.RepairWhereInput = {};
  if (q.status) where.status = q.status as RepairStatus;
  // «Recogidas por hacer»: pedidos con recogida a domicilio (junto con status=SOLICITADA, que sigue a la espera de la herramienta).
  if (q.delivery && ['PICKUP', 'TRANSPORT', 'SHOP'].includes(q.delivery)) where.deliveryMethod = q.delivery as DeliveryMethod;
  if (q.customerId) where.customerId = q.customerId;
  // Enlazan con los contadores del dashboard: "atrasadas" y "pendientes de presupuesto".
  if (q.filter === 'overdue') where.id = { in: await overdueIds() };
  if (q.filter === 'pendingQuote') Object.assign(where, { status: 'EN_REVISION', requiresQuote: true });
  if (q.search) {
    const contains = { contains: q.search, mode: 'insensitive' as const };
    where.OR = [
      { number: contains },
      { accountingReceipt: contains },
      { customer: { name: contains } },
      { tool: { OR: [{ brand: contains }, { model: contains }, { serialNumber: contains }, { type: contains }] } },
    ];
  }
  const rows = await prisma.repair.findMany({
    where, orderBy: { receivedAt: 'desc' }, take: 200,
    include: { customer: { select: { id: true, name: true } }, tool: { select: { type: true, brand: true, model: true } } },
  });
  return rows;
}

export async function getRepair(id: number, role: string) {
  const r = await prisma.repair.findUnique({
    where: { id },
    include: {
      customer: { include: { addresses: { orderBy: [{ isDefault: 'desc' }, { id: 'asc' }] } } },
      tool: { include: { invoice: invoiceMeta } },
      receivedBy: { select: { firstName: true, lastName: true } },
      history: { orderBy: { createdAt: 'asc' }, include: { user: { select: { firstName: true, lastName: true } } } },
      attachments: { orderBy: { createdAt: 'asc' }, select: { id: true, filename: true, mime: true, size: true, createdAt: true, visibleToCustomer: true } },
      diagnoses: { orderBy: { createdAt: 'asc' }, include: { author: { select: { firstName: true, lastName: true } } } },
    },
  });
  if (!r) throw new HttpError(404, 'Reparación no encontrada');
  const pendingParts = await countPending(id);
  return { ...r, delivery: deliveryView(r.deliveryMethod, r.pickupAddress), tool: toolView(r.tool), business: await getBusiness(), allowedTransitions: allowedFor(r, role, { pendingParts }) };
}

const safeName = (n: string) => n.replace(/[\\/\0\r\n]/g, '_').slice(0, 150) || 'archivo';

export async function addAttachment(userId: number, repairId: number, filename: string, data: Buffer) {
  if (!(await prisma.repair.findUnique({ where: { id: repairId }, select: { id: true } }))) throw new HttpError(404, 'Reparación no encontrada');
  if (!data.length) throw new HttpError(400, 'Archivo vacío');
  const maxMb = await getNumber('attachments.maxMb');
  if (data.length > maxMb * 1024 * 1024) throw new HttpError(413, `El archivo supera el máximo de ${maxMb} MB`);
  const type = sniff(data);
  if (!type) throw new HttpError(415, 'Formato no permitido (solo JPG, PNG, WebP o PDF)');
  if ((await prisma.attachment.count({ where: { repairId } })) >= (await getNumber('attachments.maxPerRepair'))) throw new HttpError(409, 'Límite de adjuntos alcanzado');

  const storageKey = await storage.save(data, type.ext);
  const a = await prisma.attachment.create({
    data: { repairId, filename: safeName(filename), storageKey, mime: type.mime, size: data.length, uploadedById: userId },
    select: { id: true, filename: true, mime: true, size: true, createdAt: true },
  });
  await audit('ATTACHMENT_ADDED', 'Repair', repairId, userId, { attachmentId: a.id, mime: a.mime, size: a.size });
  return a;
}

export async function getAttachment(repairId: number, id: number) {
  const a = await prisma.attachment.findFirst({ where: { id, repairId } });
  if (!a) throw new HttpError(404, 'Adjunto no encontrado');
  return { meta: a, stream: await storage.read(a.storageKey) };
}

const FINAL = ['ENTREGADO', 'CANCELADO'];

/** El diagnóstico es un registro que solo crece: cada entrada queda con su autor y fecha. */
export async function addDiagnosis(userId: number, repairId: number, i: { text: string; visibleToCustomer: boolean }) {
  const r = await prisma.repair.findUnique({ where: { id: repairId }, select: { status: true } });
  if (!r) throw new HttpError(404, 'Reparación no encontrada');
  if (FINAL.includes(r.status)) throw new HttpError(409, 'La reparación ya está cerrada');
  const d = await prisma.diagnosis.create({
    data: { repairId, text: i.text, visibleToCustomer: i.visibleToCustomer, authorId: userId },
    include: { author: { select: { firstName: true, lastName: true } } },
  });
  await audit('DIAGNOSIS_ADDED', 'Repair', repairId, userId, { diagnosisId: d.id, visibleToCustomer: d.visibleToCustomer });
  return d;
}

/** El taller decide qué documentos ve el cliente en su portal (por defecto, ninguno). */
export async function setAttachmentVisibility(userId: number, repairId: number, attId: number, visible: boolean) {
  const a = await prisma.attachment.findFirst({ where: { id: attId, repairId } });
  if (!a) throw new HttpError(404, 'Adjunto no encontrado');
  const u = await prisma.attachment.update({
    where: { id: attId }, data: { visibleToCustomer: visible },
    select: { id: true, filename: true, mime: true, size: true, createdAt: true, visibleToCustomer: true },
  });
  await audit('ATTACHMENT_VISIBILITY', 'Repair', repairId, userId, { attachmentId: attId, visibleToCustomer: visible });
  return u;
}

/** Nº de resguardo del sistema contable: lo escribe el personal a mano; vacío lo quita. Cada cambio queda auditado. */
export async function setAccountingReceipt(userId: number, repairId: number, value: string | null) {
  const before = await prisma.repair.findUnique({ where: { id: repairId }, select: { accountingReceipt: true } });
  if (!before) throw new HttpError(404, 'Reparación no encontrada');
  const r = await prisma.repair.update({ where: { id: repairId }, data: { accountingReceipt: value }, select: { id: true, accountingReceipt: true } });
  if (before.accountingReceipt !== value) await audit('REPAIR_ACCOUNTING_RECEIPT_SET', 'Repair', repairId, userId, { from: before.accountingReceipt, to: value });
  return r;
}
