import { audit } from '../../lib/audit.js';
import { HttpError } from '../../lib/http.js';
import { prisma } from '../../lib/prisma.js';

/** Estados en los que una reparación ya no está pendiente. */
const CLOSED = ['ENTREGADO', 'CANCELADO'] as const;

/** Un cliente inactivo no admite reparaciones nuevas (RN-50). Se usa al recibir, al pedir desde el portal y al confirmar un pedido web. */
export function assertCustomerActive(c: { active: boolean }, message = 'El cliente está inactivo: reactívelo para registrar nuevas reparaciones') {
  if (!c.active) throw new HttpError(409, message, 'CUSTOMER_INACTIVE');
}

export async function inactivateCustomer(userId: number, id: number, reason: string) {
  const why = reason.trim();
  if (why.length < 5) throw Object.assign(new HttpError(400, 'Datos inválidos', 'VALIDATION'), { details: [{ field: 'reason', message: 'Indique el motivo (al menos 5 caracteres)' }] });
  const c = await prisma.customer.findUnique({ where: { id }, select: { id: true, active: true } });
  if (!c) throw new HttpError(404, 'Cliente no encontrado');
  if (!c.active) throw new HttpError(409, 'El cliente ya está inactivo', 'ALREADY_INACTIVE');
  // Antes de inactivar se revisan los pendientes: no se puede dejar de atender a quien tiene una reparación en curso.
  const open = await prisma.repair.findMany({ where: { customerId: id, status: { notIn: [...CLOSED] } }, select: { id: true, number: true, status: true }, orderBy: { id: 'asc' } });
  if (open.length) throw Object.assign(new HttpError(409, 'El cliente tiene reparaciones sin cerrar: termínelas o cancélelas antes de inactivarlo', 'HAS_OPEN_REPAIRS'), { data: { repairs: open } });
  const row = await prisma.customer.update({ where: { id }, data: { active: false, inactiveReason: why, inactiveAt: new Date(), version: { increment: 1 } } });
  await audit('CUSTOMER_INACTIVATED', 'Customer', id, userId, { reason: why });
  return row;
}

export async function reactivateCustomer(userId: number, id: number, note?: string) {
  const c = await prisma.customer.findUnique({ where: { id }, select: { id: true, active: true } });
  if (!c) throw new HttpError(404, 'Cliente no encontrado');
  if (c.active) throw new HttpError(409, 'El cliente ya está activo', 'ALREADY_ACTIVE');
  const row = await prisma.customer.update({ where: { id }, data: { active: true, inactiveReason: null, inactiveAt: null, version: { increment: 1 } } });
  await audit('CUSTOMER_REACTIVATED', 'Customer', id, userId, note?.trim() ? { note: note.trim() } : undefined);
  return row;
}

/**
 * Copia de todos los datos de un cliente (derecho de acceso y portabilidad, RN-51). Es una exportación, no un borrado:
 * el taller debe conservar la documentación de las reparaciones y, cuando exista facturación, las facturas el plazo que marque la ley.
 */
export async function exportCustomer(userId: number, id: number) {
  const c = await prisma.customer.findUnique({
    where: { id },
    include: {
      addresses: { orderBy: { id: 'asc' } },
      contacts: { orderBy: { id: 'asc' } },
      tools: { orderBy: { id: 'asc' }, include: { invoice: { select: { filename: true, mime: true, size: true, createdAt: true } } } },
      users: { select: { email: true, status: true, createdAt: true } },
      repairs: {
        orderBy: { id: 'asc' },
        select: {
          number: true, status: true, receivedAt: true, declaredFault: true, deliveryMethod: true, notes: true, warrantyClaimed: true, accountingReceipt: true,
          quote: { select: { versions: { orderBy: { version: 'asc' }, select: { version: true, status: true, total: true, sentAt: true } } } },
        },
      },
    },
  });
  if (!c) throw new HttpError(404, 'Cliente no encontrado');
  const history = await prisma.auditLog.findMany({ where: { entity: 'Customer', entityId: String(id) }, orderBy: { id: 'asc' }, select: { action: true, createdAt: true, data: true } });
  await audit('CUSTOMER_EXPORTED', 'Customer', id, userId);
  const { users, ...customer } = c;
  return { exportedAt: new Date().toISOString(), customer, portalAccounts: users, changeHistory: history };
}
