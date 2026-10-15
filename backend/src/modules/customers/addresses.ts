import { Prisma } from '@prisma/client';
import { audit } from '../../lib/audit.js';
import { HttpError } from '../../lib/http.js';
import { prisma } from '../../lib/prisma.js';
import type { AddressInput } from './schemas.js';

/** Libreta de direcciones del cliente (RN-42): varias por cliente, una predeterminada. Las usa el personal y el propio cliente en su portal. */
const order = [{ isDefault: 'desc' as const }, { id: 'asc' as const }];

/** '' → null: vaciar un campo en un formulario lo borra. */
export const cleanAddress = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === '' ? null : v])) as { [K in keyof T]: Exclude<T[K], ''> | null };

export const listAddresses = (customerId: number) => prisma.customerAddress.findMany({ where: { customerId }, orderBy: order });

async function own(customerId: number, id: number) {
  const a = await prisma.customerAddress.findFirst({ where: { id, customerId } });
  if (!a) throw new HttpError(404, 'Dirección no encontrada'); // una ajena responde igual que una inexistente
  return a;
}

export async function createAddress(userId: number | null, customerId: number, input: AddressInput & { isDefault?: boolean; isFiscal?: boolean }) {
  if (!(await prisma.customer.findUnique({ where: { id: customerId }, select: { id: true } }))) throw new HttpError(404, 'Cliente no encontrado');
  const first = (await prisma.customerAddress.count({ where: { customerId } })) === 0;
  const makeDefault = first || input.isDefault === true; // la primera siempre es la predeterminada
  const { isDefault: _d, isFiscal, ...fields } = input;
  const row = await prisma.$transaction(async (tx) => {
    if (makeDefault) await tx.customerAddress.updateMany({ where: { customerId }, data: { isDefault: false } });
    if (isFiscal) await tx.customerAddress.updateMany({ where: { customerId }, data: { isFiscal: false } }); // como mucho un domicilio fiscal
    return tx.customerAddress.create({ data: { ...cleanAddress(fields), customerId, isDefault: makeDefault, isFiscal: !!isFiscal } as Prisma.CustomerAddressUncheckedCreateInput });
  });
  await audit('CUSTOMER_ADDRESS_ADDED', 'Customer', customerId, userId, { addressId: row.id });
  return row;
}

export async function updateAddress(userId: number | null, customerId: number, id: number, input: Partial<AddressInput> & { isDefault?: boolean; isFiscal?: boolean }) {
  await own(customerId, id);
  const { isDefault, isFiscal, ...fields } = input;
  const row = await prisma.$transaction(async (tx) => {
    if (isDefault === true) await tx.customerAddress.updateMany({ where: { customerId }, data: { isDefault: false } });
    if (isFiscal === true) await tx.customerAddress.updateMany({ where: { customerId }, data: { isFiscal: false } });
    // Quitar la marca de predeterminada a la única que la tiene no tiene sentido: siempre hay una (se cambia marcando otra).
    return tx.customerAddress.update({ where: { id }, data: { ...cleanAddress(fields), ...(isDefault === true ? { isDefault: true } : {}), ...(typeof isFiscal === 'boolean' ? { isFiscal } : {}) } as Prisma.CustomerAddressUncheckedUpdateInput });
  });
  await audit('CUSTOMER_ADDRESS_UPDATED', 'Customer', customerId, userId, { addressId: id, fields: Object.keys(input) });
  return row;
}

export async function deleteAddress(userId: number | null, customerId: number, id: number) {
  const a = await own(customerId, id);
  await prisma.$transaction(async (tx) => {
    await tx.customerAddress.delete({ where: { id } });
    if (a.isDefault) {
      const next = await tx.customerAddress.findFirst({ where: { customerId }, orderBy: { id: 'asc' } });
      if (next) await tx.customerAddress.update({ where: { id: next.id }, data: { isDefault: true } });
    }
  });
  await audit('CUSTOMER_ADDRESS_DELETED', 'Customer', customerId, userId, { addressId: id });
}

/** Dirección de un cliente para usarla en un pedido (debe ser suya). */
export const getOwnAddress = own;
