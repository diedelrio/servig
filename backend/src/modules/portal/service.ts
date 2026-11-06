import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { getBusiness } from '../../lib/settings.js';
import { HttpError } from '../../lib/http.js';
import * as storage from '../../lib/storage.js';
import { expireDueQuotes } from '../quotes/service.js';
import { decideQuote } from '../quotes/approval.js';
import { audit } from '../../lib/audit.js';
import { sendEmail } from '../../lib/email.js';
import { repairRequestedMail } from '../../lib/emailTemplates.js';
import { createTool, listTools, toolView, updateCustomer, updateTool } from '../customers/service.js';
import { listAddresses } from '../customers/addresses.js';
import { setToolInvoice } from '../customers/invoice.js';
import { getToolInvoice, invoiceMeta } from '../customers/invoice.js';
import { createAddress, getOwnAddress } from '../customers/addresses.js';
import type { AddressInput } from '../customers/schemas.js';
import { deliveryMail, deliveryView, snapshotOf, type AddressSnapshot, type DeliveryMethod } from '../../lib/delivery.js';
import { nextNumber } from '../repairs/service.js';
import { assertCustomerActive } from '../customers/lifecycle.js';
import { transitionRepair } from '../repairs/workflow.js';

/**
 * Todo el portal consulta SIEMPRE filtrando por el cliente de la sesión. Un id ajeno responde 404 (igual que uno inexistente),
 * así no se revela qué reparaciones existen. Aquí no sale nada interno: ni diagnósticos privados, ni comentarios del historial,
 * ni nombres del personal, ni costes.
 */
const ACTIVE_HIDDEN = ['ENTREGADO', 'CANCELADO'];
const PARTS_VISIBLE_FROM = ['PRESUPUESTO_APROBADO', 'PEDIDO_REPUESTOS_MARCA', 'EN_REPARACION', 'REPARADO', 'LISTO_PARA_RETIRAR', 'ENTREGADO'];

async function ownRepair(customerId: number, id: number) {
  const r = await prisma.repair.findFirst({ where: { id, customerId } });
  if (!r) throw new HttpError(404, 'Reparación no encontrada');
  return r;
}

export async function listRepairs(customerId: number) {
  await expireDueQuotes();
  const rows = await prisma.repair.findMany({
    where: { customerId },
    orderBy: { receivedAt: 'desc' },
    include: { tool: { select: { type: true, brand: true, model: true } }, quote: { include: { versions: { select: { version: true, status: true } } } } },
  });
  return rows.map((r) => {
    const cur = r.quote?.versions.find((v) => v.version === r.quote!.currentVersion);
    return {
      id: r.id, number: r.number, status: r.status, receivedAt: r.receivedAt, tool: r.tool,
      active: !ACTIVE_HIDDEN.includes(r.status),
      pendingQuote: r.status === 'PRESUPUESTO_PENDIENTE_APROBACION' && cur?.status === 'ENVIADO',
    };
  });
}

export async function getRepair(customerId: number, id: number) {
  await expireDueQuotes();
  const r = await prisma.repair.findFirst({
    where: { id, customerId },
    include: {
      customer: true,
      tool: { include: { invoice: invoiceMeta } },
      history: { orderBy: { createdAt: 'asc' }, select: { toStatus: true, createdAt: true } },
      diagnoses: { where: { visibleToCustomer: true }, orderBy: { createdAt: 'asc' }, select: { text: true, createdAt: true } },
      attachments: { where: { visibleToCustomer: true }, orderBy: { createdAt: 'asc' }, select: { id: true, filename: true, mime: true, size: true, createdAt: true } },
      spareParts: { where: { status: { not: 'CANCELADO' } }, orderBy: { id: 'asc' }, select: { description: true, quantity: true, status: true } },
      quote: { include: { versions: { include: { items: { orderBy: { position: 'asc' } }, approval: true } } } },
    },
  });
  if (!r) throw new HttpError(404, 'Reparación no encontrada');

  // Solo la versión vigente y solo si ya se envió; un borrador o una versión retirada no existen para el cliente.
  const cur = r.quote?.versions.find((v) => v.version === r.quote!.currentVersion);
  const visible = cur && ['ENVIADO', 'APROBADO', 'RECHAZADO', 'VENCIDO'].includes(cur.status) ? cur : null;
  const canDecide = !!visible && visible.status === 'ENVIADO' && r.status === 'PRESUPUESTO_PENDIENTE_APROBACION' && !!visible.validUntil && visible.validUntil > new Date();

  return {
    id: r.id, number: r.number, status: r.status, receivedAt: r.receivedAt,
    tool: { type: r.tool.type, brand: r.tool.brand, model: r.tool.model, serialNumber: r.tool.serialNumber, purchaseDate: r.tool.purchaseDate?.toISOString().slice(0, 10) ?? null, invoice: r.tool.invoice },
    declaredFault: r.declaredFault, inWarranty: r.inWarranty, warrantyClaimed: r.warrantyClaimed,
    delivery: deliveryView(r.deliveryMethod, r.pickupAddress),
    timeline: r.history.map((h) => ({ status: h.toStatus, at: h.createdAt })),
    diagnoses: r.diagnoses,
    quote: visible && {
      version: visible.version, status: visible.status, notes: visible.notes, validUntil: visible.validUntil, canDecide,
      subtotal: visible.subtotal.toFixed(2), taxTotal: visible.taxTotal.toFixed(2), total: visible.total.toFixed(2),
      items: visible.items.map((i) => ({
        type: i.type, description: i.description, quantity: i.quantity.toFixed(2), unitPrice: i.unitPrice.toFixed(2),
        taxRate: i.taxRate.toFixed(2), lineNet: i.lineNet.toFixed(2),
      })),
      decision: visible.approval ? { decision: visible.approval.decision, decidedAt: visible.approval.decidedAt } : null,
    },
    spareParts: PARTS_VISIBLE_FROM.includes(r.status) ? r.spareParts : [],
    attachments: r.attachments,
    // Datos del resguardo, sin el nombre de quien lo recibió.
    receipt: {
      business: await getBusiness(), customer: { name: r.customer.name, taxId: r.customer.taxId },
      visualState: r.visualState, accessories: r.accessories, notes: r.notes, warrantyExpiresAt: r.tool.warrantyExpiresAt?.toISOString().slice(0, 10) ?? null,
    },
  };
}

/** Factura de compra de la herramienta de una reparación propia. */
export async function getInvoice(customerId: number, repairId: number) {
  const r = await prisma.repair.findFirst({ where: { id: repairId, customerId }, select: { toolId: true } });
  if (!r) throw new HttpError(404, 'Reparación no encontrada');
  return getToolInvoice(r.toolId);
}

export async function getAttachment(customerId: number, repairId: number, attId: number) {
  await ownRepair(customerId, repairId);
  const a = await prisma.attachment.findFirst({ where: { id: attId, repairId, visibleToCustomer: true } });
  if (!a) throw new HttpError(404, 'Documento no encontrado');
  return { meta: a, stream: await storage.read(a.storageKey) };
}

/** Decisión desde el portal: mismo núcleo que el enlace, con el usuario autenticado y origen CUSTOMER_PORTAL. */
export async function decide(
  customerId: number, userId: number, repairId: number,
  decision: 'APPROVE' | 'REJECT', meta: { comment?: string; ip?: string; userAgent?: string },
) {
  const r = await prisma.repair.findFirst({ where: { id: repairId, customerId }, include: { quote: { include: { versions: true } } } });
  if (!r) throw new HttpError(404, 'Reparación no encontrada');
  const cur = r.quote?.versions.find((v) => v.version === r.quote!.currentVersion);
  if (!cur) throw new HttpError(404, 'No hay un presupuesto para responder');
  return decideQuote({ versionId: cur.id, decision, origin: 'CUSTOMER_PORTAL', userId, ...meta });
}

// ---------- Pedidos nuevos del cliente ----------

/** Herramientas del propio cliente: para elegir sobre cuál pide la reparación y para su perfil. La garantía se muestra pero no se edita (RN-02, RN-43). */
const myToolView = (t: ReturnType<typeof toolView> & { invoice?: { filename: string; mime: string; size: number; createdAt: Date } | null }) => ({
  id: t.id, type: t.type, brand: t.brand, model: t.model, serialNumber: t.serialNumber, description: t.description,
  purchaseDate: t.purchaseDate, warrantyExpiresAt: t.warrantyExpiresAt, warrantyActive: t.warrantyActive, invoice: t.invoice ?? null,
});
export async function myTools(customerId: number) {
  return (await listTools({ customerId })).map(myToolView);
}

async function ownTool(customerId: number, id: number) {
  const t = await prisma.tool.findFirst({ where: { id, customerId }, select: { id: true } });
  if (!t) throw new HttpError(404, 'Herramienta no encontrada'); // una ajena responde igual que una inexistente
}

/** El cliente corrige los datos de SU herramienta que no afectan a reglas del taller: nº de serie, fecha de compra y descripción. */
export async function updateMyTool(userId: number, customerId: number, id: number, input: { serialNumber?: string; purchaseDate?: string; description?: string }) {
  await ownTool(customerId, id);
  await updateTool(userId, id, { ...input, ...(input.purchaseDate === '' ? { purchaseDate: null } : {}) }); // '' = quitar la fecha
  return (await myTools(customerId)).find((t) => t.id === id)!;
}

/** Factura de compra de una herramienta propia (la sube o reemplaza el cliente, o la vio subir el taller). */
export async function setMyToolInvoice(userId: number, customerId: number, toolId: number, filename: string, data: Buffer) {
  await ownTool(customerId, toolId);
  return setToolInvoice(userId, toolId, filename, data);
}
export async function getMyToolInvoice(customerId: number, toolId: number) {
  await ownTool(customerId, toolId);
  return getToolInvoice(toolId);
}

// ---------- Perfil del cliente (RN-43) ----------

/** Todo lo que el cliente consulta de sí mismo: cuenta, datos fiscales, domicilio fiscal y un resumen. Las notas internas del taller no salen. */
export async function getProfile(userId: number, customerId: number) {
  const [user, customer, addresses, tools, repairs, open] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { firstName: true, lastName: true, email: true } }),
    prisma.customer.findUniqueOrThrow({ where: { id: customerId }, select: { name: true, taxId: true, phone: true, email: true, createdAt: true } }),
    listAddresses(customerId),
    prisma.tool.count({ where: { customerId } }),
    prisma.repair.count({ where: { customerId } }),
    prisma.repair.count({ where: { customerId, status: { notIn: ['ENTREGADO', 'CANCELADO'] } } }),
  ]);
  return {
    account: user,
    customer: { name: customer.name, taxId: customer.taxId, phone: customer.phone, email: customer.email, since: customer.createdAt },
    fiscalAddress: addresses.find((a) => a.isFiscal) ?? null,
    counts: { tools, repairs, openRepairs: open, addresses: addresses.length },
  };
}

/**
 * El cliente edita sus datos: nombre y apellidos de la cuenta, y de su ficha el nombre o razón social, el NIF/CIF y el teléfono.
 * El email NO (es su acceso y lo que vincula la cuenta con la ficha, RN-09) ni las notas del taller.
 */
export async function updateProfile(userId: number, customerId: number, input: { firstName?: string; lastName?: string; name?: string; taxId?: string; phone?: string }) {
  const { firstName, lastName, ...fiche } = input;
  if (firstName !== undefined || lastName !== undefined) {
    await prisma.user.update({ where: { id: userId }, data: { ...(firstName !== undefined ? { firstName } : {}), ...(lastName !== undefined ? { lastName } : {}) } });
    await audit('PROFILE_UPDATED', 'User', userId, userId, { fields: ['firstName', 'lastName'].filter((k) => k in input) });
  }
  if (Object.keys(fiche).length) {
    try {
      await updateCustomer(userId, customerId, fiche); // audita el cambio
    } catch (e) {
      // Sin confirmar a quién pertenece ese número: solo que no se puede usar.
      if (e instanceof HttpError && e.code === 'DUPLICATE_TAXID') throw new HttpError(409, 'Ese NIF/CIF ya consta en otra ficha. Si cree que es un error, contacte con el taller.', 'DUPLICATE_TAXID');
      throw e;
    }
  }
  return getProfile(userId, customerId);
}


/** El cliente da de alta una herramienta suya (con el catálogo o con texto libre). Siempre queda a su nombre. */
export async function addMyTool(userId: number, customerId: number, input: Record<string, unknown>) {
  const t = await createTool(userId, { ...input, customerId });
  return { id: t.id, type: t.type, brand: t.brand, model: t.model, serialNumber: t.serialNumber };
}

/**
 * Pedido de reparación hecho por el propio cliente. Entra como SOLICITADA (la herramienta aún no está en el taller) y siempre
 * requiere presupuesto: omitirlo (RN-02) solo lo decide el personal al recibirla. El taller la pasa a «Recibido» al recibir el equipo.
 */
export async function requestRepair(
  userId: number, customerId: number,
  i: { toolId: number; declaredFault: string; notes?: string; deliveryMethod?: DeliveryMethod; addressId?: number; address?: AddressInput },
) {
  const tool = await prisma.tool.findFirst({ where: { id: i.toolId, customerId }, include: { customer: true } });
  if (!tool) throw new HttpError(404, 'Herramienta no encontrada'); // una ajena responde igual que una inexistente
  assertCustomerActive(tool.customer, 'Su cuenta de cliente está inactiva. Contacte con el taller para pedir una reparación.');

  // Cómo llega la herramienta (RN-41). En una recogida se congela una COPIA de la dirección: una guardada del cliente o una nueva
  // (que además queda en su libreta). Una dirección ajena responde 404, igual que una inexistente.
  const method = i.deliveryMethod ?? 'SHOP';
  let pickup: AddressSnapshot | null = null;
  if (method === 'PICKUP') {
    if (i.addressId) pickup = snapshotOf(await getOwnAddress(customerId, i.addressId));
    else if (i.address) pickup = snapshotOf(await createAddress(userId, customerId, i.address));
    else throw new HttpError(400, 'Indique la dirección de recogida');
  }
  const repair = await prisma.$transaction(async (tx) => {
    const r = await tx.repair.create({
      data: {
        number: await nextNumber(tx), customerId, toolId: tool.id, declaredFault: i.declaredFault,
        visualState: 'Pendiente de registrar al recibir la herramienta', notes: i.notes || null,
        status: 'SOLICITADA', inWarranty: false, requiresQuote: true, receivedById: userId,
        deliveryMethod: method, ...(pickup ? { pickupAddress: pickup as Prisma.InputJsonObject } : {}),
      },
    });
    const how = method === 'PICKUP' ? ' · recogida a domicilio' : method === 'TRANSPORT' ? ' · la envía por transporte' : '';
    await tx.repairStatusHistory.create({ data: { repairId: r.id, fromStatus: null, toStatus: 'SOLICITADA', userId, comment: `Solicitud del cliente${how}`, origin: 'CUSTOMER_PORTAL' } });
    return r;
  });
  await audit('REPAIR_REQUESTED', 'Repair', repair.id, userId, { number: repair.number, toolId: tool.id, customerId, delivery: method });
  if (tool.customer.email) {
    await sendEmail({
      to: tool.customer.email, type: 'REPAIR_REQUESTED', entity: 'Repair', entityId: String(repair.id),
      ...repairRequestedMail(tool.customer.name, { number: repair.number, tool: `${tool.brand} ${tool.model}`, fault: i.declaredFault, delivery: await deliveryMail(method, pickup) }),
    });
  }
  return { id: repair.id, number: repair.number, status: repair.status, deliveryMethod: method };
}

/** El cliente puede retirar su solicitud mientras el taller no haya recibido la herramienta. */
export async function cancelRequest(userId: number, customerId: number, id: number) {
  await ownRepair(customerId, id);
  await transitionRepair({ repairId: id, to: 'CANCELADO', actor: { userId, role: null, origin: 'CUSTOMER_PORTAL' }, comment: 'Cancelada por el cliente' });
  return { id, status: 'CANCELADO' };
}
