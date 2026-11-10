import { Prisma, type BrandOrderStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { audit } from '../../lib/audit.js';
import { sendEmail } from '../../lib/email.js';
import { brandOrderMail } from '../../lib/emailTemplates.js';
import { HttpError } from '../../lib/http.js';
import { getBusiness, getNumber } from '../../lib/settings.js';
import { keyOf } from '../catalogs/service.js';
import { adjust, allocatePending } from '../stock/core.js';
import { today } from '../stock/repairStock.js';

type Db = Prisma.TransactionClient;

const orderInclude = {
  brand: true,
  lines: { orderBy: { id: 'asc' }, include: { sparePart: { include: { stock: true } }, repairParts: { include: { repair: { select: { id: true, number: true } } } } } },
} as const satisfies Prisma.BrandOrderInclude;
type OrderRow = Prisma.BrandOrderGetPayload<{ include: typeof orderInclude }>;

const view = (o: OrderRow) => ({
  id: o.id, number: o.number, status: o.status, manual: o.manual, notes: o.notes, brandReference: o.brandReference, sendError: o.sendError,
  expectedAt: o.expectedAt ? o.expectedAt.toISOString().slice(0, 10) : null, sentAt: o.sentAt, sentTo: o.sentTo, createdAt: o.createdAt, updatedAt: o.updatedAt,
  brand: { id: o.brand.id, name: o.brand.name, orderEmail: o.brand.orderEmail },
  totalUnits: o.lines.reduce((a, l) => a + l.quantity, 0),
  receivedUnits: o.lines.reduce((a, l) => a + l.receivedQty, 0),
  lines: o.lines.map((l) => ({
    id: l.id, sparePartId: l.sparePartId, material: l.sparePart.material, ean: l.sparePart.ean, description: l.sparePart.nameEs,
    quantity: l.quantity, receivedQty: l.receivedQty, notes: l.notes, orderUnit: l.sparePart.stock?.orderUnit ?? 1,
    // Qué reparaciones esperan estas unidades (para saber a quién avisar y qué prioriza el pedido).
    repairs: l.repairParts.map((p) => ({ repairId: p.repair.id, number: p.repair.number, quantity: p.quantity, status: p.status })),
  })),
});

const load = async (id: number, db: Db | typeof prisma = prisma) => {
  const o = await db.brandOrder.findUnique({ where: { id }, include: orderInclude });
  if (!o) throw new HttpError(404, 'Pedido no encontrado');
  return o;
};

/** La marca vende en múltiplos de la unidad mínima de pedido: lo que falte se completa hasta la caja siguiente. */
export const roundUp = (qty: number, unit: number) => (unit > 1 ? Math.ceil(qty / unit) * unit : qty);
const unitError = (material: string, unit: number) => new HttpError(400, `${material}: la marca lo vende de ${unit} en ${unit} unidades`, 'ORDER_UNIT');

async function nextOrderNumber(tx: Db) {
  const key = `PM-${new Date().getFullYear()}`;
  await tx.counter.createMany({ data: [{ key, value: 0 }], skipDuplicates: true });
  const c = await tx.counter.update({ where: { key }, data: { value: { increment: 1 } } });
  return `${key}-${String(c.value).padStart(4, '0')}`;
}

export async function list(q: { status?: string; brandId?: number; q?: string }) {
  const statuses = q.status ? (q.status.split(',') as BrandOrderStatus[]) : undefined;
  const rows = await prisma.brandOrder.findMany({
    where: {
      ...(statuses ? { status: { in: statuses } } : {}), ...(q.brandId ? { brandId: q.brandId } : {}),
      ...(q.q?.trim() ? { OR: [{ number: { contains: q.q.trim(), mode: 'insensitive' } }, { brandReference: { contains: q.q.trim(), mode: 'insensitive' } }, { brand: { name: { contains: q.q.trim(), mode: 'insensitive' } } }] } : {}),
    },
    orderBy: { id: 'desc' }, take: 200, include: orderInclude,
  });
  return rows.map(view);
}

export const get = async (id: number) => view(await load(id));

/** Repuestos que esperan pedido (aún sin incluir en ningún pedido), por marca. */
export async function pending() {
  const rows = await prisma.repairSparePart.findMany({
    where: { sparePartId: { not: null }, status: 'SOLICITADO', stockReserved: false, brandOrderLineId: null, repair: { status: { notIn: ['ENTREGADO', 'CANCELADO'] } } },
    include: { sparePart: true, repair: { select: { number: true } } },
  });
  const byBrand = new Map<string, { brand: string; units: number; items: Map<number, { material: string; description: string; quantity: number; repairs: string[] }> }>();
  for (const r of rows) {
    const p = r.sparePart!;
    const b = byBrand.get(p.brandName) ?? { brand: p.brandName, units: 0, items: new Map() };
    const it = b.items.get(p.id) ?? { material: p.material, description: p.nameEs, quantity: 0, repairs: [] };
    it.quantity += r.quantity; it.repairs.push(r.repair.number); b.units += r.quantity;
    b.items.set(p.id, it); byBrand.set(p.brandName, b);
  }
  return [...byBrand.values()].map((b) => ({ brand: b.brand, units: b.units, items: [...b.items.values()] }));
}

/**
 * Agrupa los repuestos que faltan (líneas «solicitado» de reparaciones abiertas) en un pedido en borrador por marca: reutiliza el
 * borrador abierto de la marca o crea uno nuevo. Es idempotente: lo ya incluido en un pedido no se vuelve a pedir.
 */
export async function syncOrders(userId: number | null, onlyBrandId?: number) {
  const touched = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7001)`; // un solo consolidado a la vez (botón y trabajo diario)
    const rows = await tx.repairSparePart.findMany({
      where: {
        sparePartId: { not: null }, status: 'SOLICITADO', stockReserved: false, brandOrderLineId: null, repair: { status: { notIn: ['ENTREGADO', 'CANCELADO'] } },
        ...(onlyBrandId ? { sparePart: { brandId: onlyBrandId } } : {}),
      },
      include: { sparePart: { include: { stock: true } } }, orderBy: { id: 'asc' },
    });
    const byBrand = new Map<number, typeof rows>();
    for (const r of rows) {
      let brandId = r.sparePart!.brandId;
      if (!brandId) {
        const name = r.sparePart!.brandName.trim();
        brandId = (await tx.brand.upsert({ where: { nameKey: keyOf(name) }, update: {}, create: { name, nameKey: keyOf(name) } })).id;
        await tx.sparePart.update({ where: { id: r.sparePart!.id }, data: { brandId } });
      }
      byBrand.set(brandId, [...(byBrand.get(brandId) ?? []), r]);
    }
    const ids: number[] = [];
    for (const [brandId, parts] of byBrand) {
      const order = (await tx.brandOrder.findFirst({ where: { brandId, status: 'BORRADOR', manual: false }, orderBy: { id: 'desc' } })) // los pedidos manuales no se mezclan con los automáticos
        ?? (await tx.brandOrder.create({ data: { brandId, number: await nextOrderNumber(tx), createdById: userId } }));
      const perPart = new Map<number, typeof rows>();
      for (const r of parts) perPart.set(r.sparePartId!, [...(perPart.get(r.sparePartId!) ?? []), r]);
      for (const [sparePartId, rs] of perPart) {
        const qty = rs.reduce((a, r) => a + r.quantity, 0);
        const line = await tx.brandOrderLine.upsert({
          where: { orderId_sparePartId: { orderId: order.id, sparePartId } },
          update: { quantity: { increment: qty } }, create: { orderId: order.id, sparePartId, quantity: qty },
        });
        const unit = rs[0].sparePart!.stock?.orderUnit ?? 1;
        if (line.quantity % unit) await tx.brandOrderLine.update({ where: { id: line.id }, data: { quantity: roundUp(line.quantity, unit) } });
        await tx.repairSparePart.updateMany({ where: { id: { in: rs.map((r) => r.id) } }, data: { brandOrderLineId: line.id } });
      }
      ids.push(order.id);
    }
    return ids;
  });
  if (touched.length) await audit('BRAND_ORDERS_SYNCED', 'BrandOrder', touched.join(','), userId, { orders: touched });
  return { orders: await Promise.all(touched.map(async (id) => view(await load(id)))) };
}

/** Envía el pedido por correo a la marca. En un borrador lo pasa a «enviado» y sus repuestos a «pedido a marca»; un pedido ya enviado se reenvía tal cual. */
export async function send(userId: number | null, id: number) {
  const o = await load(id);
  if (o.status !== 'BORRADOR' && o.status !== 'ENVIADO') throw new HttpError(409, 'Solo se puede enviar un pedido en borrador o ya enviado (para reenviarlo)', 'ORDER_NOT_SENDABLE');
  if (!o.lines.length) throw new HttpError(409, 'El pedido no tiene líneas', 'EMPTY_ORDER');
  const to = o.brand.orderEmail?.trim();
  if (!to) {
    await prisma.brandOrder.update({ where: { id }, data: { sendError: 'La marca no tiene correo de pedidos configurado' } });
    throw new HttpError(409, `La marca ${o.brand.name} no tiene correo de pedidos: configúrelo en Pedidos a marcas › Marcas`, 'BRAND_EMAIL_MISSING');
  }
  const wasDraft = o.status === 'BORRADOR';
  // Se reclama el borrador antes de enviar: dos envíos simultáneos no duplican el correo.
  if (wasDraft) {
    const c = await prisma.brandOrder.updateMany({ where: { id, status: 'BORRADOR' }, data: { status: 'ENVIADO', sentAt: new Date(), sentTo: to, sendError: null } });
    if (c.count === 0) throw new HttpError(409, 'El pedido ya se envió', 'ALREADY_SENT');
  }
  const shop = await getBusiness();
  const ok = await sendEmail({
    to, type: 'BRAND_ORDER', entity: 'BrandOrder', entityId: String(id),
    ...brandOrderMail({ number: o.number, brand: o.brand.name, shop, notes: o.notes, lines: o.lines.map((l) => ({ material: l.sparePart.material, ean: l.sparePart.ean, description: l.sparePart.nameEs, quantity: l.quantity })) }),
  });
  if (!ok) {
    if (wasDraft) await prisma.brandOrder.updateMany({ where: { id, status: 'ENVIADO' }, data: { status: 'BORRADOR', sentAt: null, sentTo: null } });
    await prisma.brandOrder.update({ where: { id }, data: { sendError: 'No se pudo enviar el correo (se reintentará al reenviar)' } });
    throw new HttpError(502, 'No se pudo enviar el correo a la marca', 'EMAIL_FAILED');
  }
  if (wasDraft) {
    await prisma.repairSparePart.updateMany({
      where: { brandOrderLineId: { in: o.lines.map((l) => l.id) }, status: 'SOLICITADO', stockReserved: false },
      data: { status: 'PEDIDO_A_MARCA', orderedAt: today() },
    });
  } else {
    await prisma.brandOrder.update({ where: { id }, data: { sentAt: new Date(), sentTo: to, sendError: null } });
  }
  await audit(wasDraft ? 'BRAND_ORDER_SENT' : 'BRAND_ORDER_RESENT', 'BrandOrder', id, userId, { number: o.number, to, lines: o.lines.length });
  return view(await load(id));
}

const CAN_RECEIVE: BrandOrderStatus[] = ['ENVIADO', 'CONFIRMADO', 'RECIBIDO_PARCIAL'];

export async function update(userId: number, id: number, input: { brandReference?: string | null; expectedAt?: string | null; notes?: string | null; status?: 'CONFIRMADO' }) {
  const o = await load(id);
  if (o.status === 'CANCELADO' || o.status === 'RECIBIDO') throw new HttpError(409, 'El pedido está cerrado', 'ORDER_CLOSED');
  if (input.status === 'CONFIRMADO' && o.status !== 'ENVIADO') throw new HttpError(409, 'Solo se confirma un pedido enviado', 'INVALID_ORDER_STATUS');
  await prisma.brandOrder.update({
    where: { id },
    data: {
      ...(input.brandReference !== undefined ? { brandReference: input.brandReference?.trim() || null } : {}),
      ...(input.expectedAt !== undefined ? { expectedAt: input.expectedAt ? new Date(input.expectedAt + 'T00:00:00Z') : null } : {}),
      ...(input.notes !== undefined ? { notes: input.notes?.trim() || null } : {}),
      ...(input.status ? { status: input.status } : {}),
    },
  });
  await audit('BRAND_ORDER_UPDATED', 'BrandOrder', id, userId, { fields: Object.keys(input) });
  return view(await load(id));
}

const needDraft = (o: { status: BrandOrderStatus }) => {
  if (o.status !== 'BORRADOR') throw new HttpError(409, 'Solo se pueden cambiar las líneas de un pedido en borrador', 'ORDER_NOT_DRAFT');
};

export async function addLine(userId: number, id: number, a: { sparePartId: number; quantity: number }) {
  needDraft(await load(id));
  const part = await prisma.sparePart.findUnique({ where: { id: a.sparePartId }, include: { stock: true } });
  const o = await prisma.brandOrder.findUniqueOrThrow({ where: { id } });
  if (!part) throw new HttpError(404, 'Repuesto no encontrado');
  if (part.brandId !== o.brandId) throw new HttpError(409, 'El repuesto es de otra marca', 'BRAND_MISMATCH');
  if (a.quantity % (part.stock?.orderUnit ?? 1)) throw unitError(part.material, part.stock!.orderUnit);
  await prisma.brandOrderLine.upsert({ where: { orderId_sparePartId: { orderId: id, sparePartId: part.id } }, update: { quantity: { increment: a.quantity } }, create: { orderId: id, sparePartId: part.id, quantity: a.quantity } });
  await audit('BRAND_ORDER_UPDATED', 'BrandOrder', id, userId, { addLine: part.material, quantity: a.quantity });
  return view(await load(id));
}

export async function setLine(userId: number, id: number, lineId: number, quantity: number) {
  needDraft(await load(id));
  const cur = await prisma.brandOrderLine.findFirst({ where: { id: lineId, orderId: id }, include: { sparePart: { include: { stock: true } } } });
  if (!cur) throw new HttpError(404, 'Línea no encontrada');
  if (quantity % (cur.sparePart.stock?.orderUnit ?? 1)) throw unitError(cur.sparePart.material, cur.sparePart.stock!.orderUnit);
  await prisma.brandOrderLine.update({ where: { id: lineId }, data: { quantity } });
  await audit('BRAND_ORDER_UPDATED', 'BrandOrder', id, userId, { lineId, quantity });
  return view(await load(id));
}

/** Quitar una línea de un borrador: las reparaciones que la esperaban vuelven a la cola y entrarán en el siguiente consolidado. */
export async function removeLine(userId: number, id: number, lineId: number) {
  needDraft(await load(id));
  await prisma.$transaction(async (tx) => {
    const line = await tx.brandOrderLine.findFirst({ where: { id: lineId, orderId: id } });
    if (!line) throw new HttpError(404, 'Línea no encontrada');
    await tx.repairSparePart.updateMany({ where: { brandOrderLineId: lineId }, data: { brandOrderLineId: null } });
    await tx.brandOrderLine.delete({ where: { id: lineId } });
  });
  await audit('BRAND_ORDER_UPDATED', 'BrandOrder', id, userId, { removeLine: lineId });
  return view(await load(id));
}

/** Cancelar el pedido: lo que esperaba vuelve a «solicitado» y se podrá incluir en otro. */
export async function cancel(userId: number, id: number) {
  const o = await load(id);
  if (o.status === 'CANCELADO' || o.status === 'RECIBIDO') throw new HttpError(409, 'El pedido ya está cerrado', 'ORDER_CLOSED');
  await prisma.$transaction(async (tx) => {
    const c = await tx.brandOrder.updateMany({ where: { id, status: o.status }, data: { status: 'CANCELADO' } });
    if (c.count === 0) throw new HttpError(409, 'El pedido cambió de estado, recarga', 'STALE_STATE');
    await tx.repairSparePart.updateMany({ where: { brandOrderLineId: { in: o.lines.map((l) => l.id) }, status: 'PEDIDO_A_MARCA' }, data: { status: 'SOLICITADO', orderedAt: null } });
    await tx.repairSparePart.updateMany({ where: { brandOrderLineId: { in: o.lines.map((l) => l.id) } }, data: { brandOrderLineId: null } });
  });
  await audit('BRAND_ORDER_CANCELLED', 'BrandOrder', id, userId, { number: o.number });
  return view(await load(id));
}

/**
 * Entrada de mercancía del pedido (total o parcial): suma al stock, anota el movimiento y cubre por orden a las reparaciones que
 * esperaban ese repuesto. Devuelve también las reparaciones que quedaron con todos sus repuestos (listas para empezar).
 */
export async function receive(userId: number, id: number, lines: { lineId: number; quantity: number }[]) {
  const o = await load(id);
  if (!CAN_RECEIVE.includes(o.status)) throw new HttpError(409, o.status === 'BORRADOR' ? 'El pedido aún no se envió' : 'El pedido está cerrado', 'ORDER_NOT_RECEIVABLE');
  const byId = new Map(o.lines.map((l) => [l.id, l]));
  for (const r of lines) {
    const l = byId.get(r.lineId);
    if (!l) throw new HttpError(404, 'Línea no encontrada');
    if (r.quantity > l.quantity - l.receivedQty) throw new HttpError(409, `${l.sparePart.material}: se esperaban ${l.quantity - l.receivedQty} unidades como máximo`, 'OVER_RECEIPT');
  }
  const covered = await prisma.$transaction(async (tx) => {
    const repairs = new Set<number>();
    for (const r of lines.filter((x) => x.quantity > 0)) {
      const l = byId.get(r.lineId)!;
      await adjust(tx, 'PARTS', l.sparePartId, 'RECEPCION_PEDIDO', r.quantity, { userId, brandOrderId: id, reason: `Recepción del pedido ${o.number}` });
      await tx.brandOrderLine.update({ where: { id: l.id }, data: { receivedQty: { increment: r.quantity } } });
      for (const rep of await allocatePending(tx, l.sparePartId)) repairs.add(rep);
    }
    const fresh = await tx.brandOrderLine.findMany({ where: { orderId: id } });
    const all = fresh.every((l) => l.receivedQty >= l.quantity);
    const any = fresh.some((l) => l.receivedQty > 0);
    await tx.brandOrder.update({ where: { id }, data: { status: all ? 'RECIBIDO' : any ? 'RECIBIDO_PARCIAL' : o.status } });
    return [...repairs];
  });
  // Reparaciones que esperaban repuestos y ya los tienen todos.
  const ready = await prisma.repair.findMany({
    where: { id: { in: covered }, status: 'PEDIDO_REPUESTOS_MARCA', spareParts: { none: { status: { in: ['NECESARIO', 'SOLICITADO', 'PEDIDO_A_MARCA'] } } } },
    select: { id: true, number: true },
  });
  await audit('BRAND_ORDER_RECEIVED', 'BrandOrder', id, userId, { number: o.number, lines: lines.filter((l) => l.quantity > 0).length, repairsCovered: covered, readyToRepair: ready.map((r) => r.id) });
  return { order: view(await load(id)), coveredRepairs: covered, readyToRepair: ready };
}

/** Marcas con su correo de pedidos (solo las que tienen repuestos o ya recibieron pedidos, más las que se pidan). */
export async function brands() {
  const rows = await prisma.brand.findMany({ where: { OR: [{ parts: { some: {} } }, { orders: { some: {} } }, { orderEmail: { not: null } }] }, orderBy: { name: 'asc' } });
  return rows.map((b) => ({ id: b.id, name: b.name, orderEmail: b.orderEmail }));
}

export async function setBrandEmail(userId: number, brandId: number, orderEmail: string | null) {
  const b = await prisma.brand.findUnique({ where: { id: brandId } });
  if (!b) throw new HttpError(404, 'Marca no encontrada');
  await prisma.brand.update({ where: { id: brandId }, data: { orderEmail } });
  await audit('BRAND_ORDER_EMAIL', 'Brand', brandId, userId, { orderEmail });
  return { id: b.id, name: b.name, orderEmail };
}

/**
 * Trabajo diario: a partir de la hora configurada, una vez al día consolida lo pendiente y envía cada pedido en borrador a su marca.
 * Las marcas sin correo se quedan en borrador con el motivo anotado. El reparto de «una vez al día» se reclama en JobRun, así que
 * funciona igual con varias instancias o reinicios.
 */
export async function runDailyOrders(now = new Date(), onlyBrandId?: number) {
  if ((await getNumber('orders.autoSend')) !== 1) return null;
  if (now.getHours() < (await getNumber('orders.sendHour'))) return null;
  const startOfDay = new Date(now); startOfDay.setHours(0, 0, 0, 0);
  const NAME = 'brand-orders-daily';
  await prisma.jobRun.createMany({ data: [{ name: NAME, lastRunAt: new Date(0) }], skipDuplicates: true });
  const claim = await prisma.jobRun.updateMany({ where: { name: NAME, lastRunAt: { lt: startOfDay } }, data: { lastRunAt: now } });
  if (claim.count === 0) return null;
  const { orders } = await syncOrders(null, onlyBrandId);
  const drafts = await prisma.brandOrder.findMany({ where: { status: 'BORRADOR', manual: false, lines: { some: {} }, ...(onlyBrandId ? { brandId: onlyBrandId } : {}) } });
  const result = { drafted: orders.length, sent: 0, failed: 0 };
  for (const d of drafts) {
    try { await send(null, d.id); result.sent++; } catch (e) { result.failed++; console.error('Pedido a marca', d.number, e instanceof Error ? e.message : e); }
  }
  await audit('BRAND_ORDERS_DAILY', 'BrandOrder', undefined, null, result);
  return result;
}

export type ReorderCriterion = 'atOrBelow' | 'below';

/**
 * Repuestos que piden reposición: su stock disponible (existencias − reservas) está en el mínimo o por debajo de él (o solo por debajo, según
 * se elija). Descuenta lo que ya está pedido y sin recibir (en borradores y en pedidos enviados) para no pedirlo dos veces, y propone la
 * cantidad necesaria para quedar por encima del mínimo, redondeada a la unidad mínima de pedido. Solo mira repuestos con un mínimo definido.
 */
export async function reorder(q: { brandId?: number; criterion?: ReorderCriterion; q?: string; includeCovered?: boolean }) {
  const term = q.q?.trim();
  const parts = await prisma.sparePart.findMany({
    where: {
      active: true, stock: { is: { minimum: { gt: 0 } } }, ...(q.brandId ? { brandId: q.brandId } : {}),
      ...(term ? { OR: ['material', 'nameEs', 'ean', 'brandName'].map((f) => ({ [f]: { contains: term, mode: 'insensitive' } })) } : {}),
    },
    include: { stock: true }, orderBy: [{ brandName: 'asc' }, { material: 'asc' }], take: 3000,
  });
  const low = parts.filter((p) => {
    const s = p.stock!, available = s.onHand - s.reserved;
    return q.criterion === 'below' ? available < s.minimum : available <= s.minimum;
  });
  const lines = await prisma.brandOrderLine.findMany({
    where: { sparePartId: { in: low.map((p) => p.id) }, order: { status: { in: OPEN_STATUSES } } },
    select: { sparePartId: true, quantity: true, receivedQty: true, order: { select: { number: true, status: true } } },
  });
  const onOrder = new Map<number, { units: number; orders: string[] }>();
  for (const l of lines) {
    const left = Math.max(l.quantity - l.receivedQty, 0);
    if (!left) continue;
    const cur = onOrder.get(l.sparePartId) ?? { units: 0, orders: [] };
    onOrder.set(l.sparePartId, { units: cur.units + left, orders: [...cur.orders, `${l.order.number}${l.order.status === 'BORRADOR' ? ' (borrador)' : ''}`] });
  }
  const byBrand = new Map<string, { brandId: number | null; brand: string; items: object[] }>();
  for (const p of low) {
    const s = p.stock!, available = s.onHand - s.reserved, oo = onOrder.get(p.id) ?? { units: 0, orders: [] };
    const needed = Math.max(s.minimum - (available + oo.units) + 1, 0);
    const suggested = needed ? roundUp(needed, s.orderUnit) : 0;
    if (!suggested && !q.includeCovered) continue;
    const g = byBrand.get(p.brandName) ?? { brandId: p.brandId, brand: p.brandName, items: [] };
    g.items.push({ sparePartId: p.id, material: p.material, ean: p.ean, description: p.nameEs, onHand: s.onHand, reserved: s.reserved, available, minimum: s.minimum, onOrder: oo.units, orders: oo.orders, orderUnit: s.orderUnit, suggested, covered: !suggested });
    byBrand.set(p.brandName, g);
  }
  return [...byBrand.values()].map((g) => ({ ...g, units: (g.items as { suggested: number }[]).reduce((a, i) => a + i.suggested, 0) }));
}

const OPEN_STATUSES: BrandOrderStatus[] = ['BORRADOR', 'ENVIADO', 'CONFIRMADO', 'RECIBIDO_PARCIAL'];

/**
 * Pedido a mano: las líneas elegidas en «Reposición» van a un borrador manual de la marca (se reutiliza el que esté abierto). No se envía
 * solo —ni lo recoge el envío diario—: se revisa y se envía cuando se decide. Cada cantidad debe ser múltiplo de la unidad mínima de pedido.
 */
export async function createManual(userId: number, input: { brandId?: number; brandName?: string; lines: { sparePartId: number; quantity: number }[]; notes?: string }) {
  const ids = input.lines.map((l) => l.sparePartId);
  if (new Set(ids).size !== ids.length) throw new HttpError(400, 'Hay un repuesto repetido en el pedido', 'DUPLICATE_LINE');
  const orderId = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7001)`; // el mismo cerrojo que el consolidado: no se pisan
    const parts = await tx.sparePart.findMany({ where: { id: { in: ids } }, include: { stock: true } });
    if (parts.length !== ids.length) throw new HttpError(404, 'Algún repuesto no existe');
    const name = input.brandName?.trim();
    let brand = input.brandId ? await tx.brand.findUnique({ where: { id: input.brandId } }) : name ? await tx.brand.upsert({ where: { nameKey: keyOf(name) }, update: {}, create: { name, nameKey: keyOf(name) } }) : null;
    if (!brand) throw new HttpError(404, 'Marca no encontrada');
    for (const p of parts) {
      const ownBrand = p.brandId ? p.brandId === brand.id : keyOf(p.brandName) === brand.nameKey;
      if (!ownBrand) throw new HttpError(409, `${p.material}: el repuesto es de otra marca`, 'BRAND_MISMATCH');
      if (!p.active) throw new HttpError(409, `${p.material}: el repuesto está inactivo`, 'ITEM_INACTIVE');
      if (!p.brandId) await tx.sparePart.update({ where: { id: p.id }, data: { brandId: brand.id } });
    }
    const byId = new Map(parts.map((p) => [p.id, p]));
    for (const l of input.lines) {
      const unit = byId.get(l.sparePartId)!.stock?.orderUnit ?? 1;
      if (l.quantity % unit) throw unitError(byId.get(l.sparePartId)!.material, unit);
    }
    const order = (await tx.brandOrder.findFirst({ where: { brandId: brand.id, status: 'BORRADOR', manual: true }, orderBy: { id: 'desc' } }))
      ?? (await tx.brandOrder.create({ data: { brandId: brand.id, number: await nextOrderNumber(tx), manual: true, createdById: userId } }));
    for (const l of input.lines) {
      await tx.brandOrderLine.upsert({ where: { orderId_sparePartId: { orderId: order.id, sparePartId: l.sparePartId } }, update: { quantity: { increment: l.quantity } }, create: { orderId: order.id, sparePartId: l.sparePartId, quantity: l.quantity } });
    }
    if (input.notes?.trim()) await tx.brandOrder.update({ where: { id: order.id }, data: { notes: input.notes.trim() } });
    return order.id;
  });
  await audit('BRAND_ORDER_MANUAL', 'BrandOrder', orderId, userId, { lines: input.lines.length, units: input.lines.reduce((a, l) => a + l.quantity, 0) });
  return view(await load(orderId));
}
