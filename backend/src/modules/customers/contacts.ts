import { z } from 'zod';
import { audit } from '../../lib/audit.js';
import { HttpError } from '../../lib/http.js';
import { prisma } from '../../lib/prisma.js';

/** Personas de contacto de un cliente (RN-49): varias, cada una con los fines para los que se le contacta. */
export const CONTACT_PURPOSES = ['GENERAL', 'BILLING', 'OPERATIONS', 'QUOTES'] as const;

const text = (max: number) => z.string().trim().max(max).optional();
const contactFields = {
  name: z.string().trim().min(1, 'Indique el nombre de la persona').max(150),
  role: text(80),
  email: z.union([z.literal(''), z.string().trim().toLowerCase().pipe(z.email('Email inválido'))]).optional(),
  phone: z.string().trim().max(40).refine((p) => p === '' || (/^[+\d][\d\s().-]*$/.test(p) && p.replace(/\D/g, '').length >= 6), 'Teléfono no válido').optional(),
  purposes: z.array(z.enum(CONTACT_PURPOSES)).max(CONTACT_PURPOSES.length).optional(),
  notes: text(300),
};
export const contactSchema = z.object(contactFields).refine((v) => !!v.email || !!v.phone, { path: ['email'], message: 'Indique al menos un email o un teléfono' });
export const contactUpdateSchema = z.object(contactFields).partial();

const blank = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === '' ? null : v]));
const order = [{ name: 'asc' as const }, { id: 'asc' as const }];

export const listContacts = (customerId: number) => prisma.customerContact.findMany({ where: { customerId }, orderBy: order });

async function own(customerId: number, id: number) {
  const c = await prisma.customerContact.findFirst({ where: { id, customerId } });
  if (!c) throw new HttpError(404, 'Contacto no encontrado');
  return c;
}

export async function createContact(userId: number, customerId: number, input: z.infer<typeof contactSchema>) {
  if (!(await prisma.customer.findUnique({ where: { id: customerId }, select: { id: true } }))) throw new HttpError(404, 'Cliente no encontrado');
  const row = await prisma.customerContact.create({ data: { ...blank(input), customerId, purposes: input.purposes ?? [] } as never });
  await audit('CUSTOMER_CONTACT_ADDED', 'Customer', customerId, userId, { contactId: row.id });
  return row;
}

export async function updateContact(userId: number, customerId: number, id: number, input: z.infer<typeof contactUpdateSchema>) {
  const current = await own(customerId, id);
  // Después de editar debe seguir habiendo una forma de contactarlo.
  const email = 'email' in input ? input.email || null : current.email;
  const phone = 'phone' in input ? input.phone || null : current.phone;
  if (!email && !phone) throw Object.assign(new HttpError(400, 'Datos inválidos', 'VALIDATION'), { details: [{ field: 'email', message: 'Indique al menos un email o un teléfono' }] });
  const row = await prisma.customerContact.update({ where: { id }, data: blank(input) as never });
  await audit('CUSTOMER_CONTACT_UPDATED', 'Customer', customerId, userId, { contactId: id, fields: Object.keys(input) });
  return row;
}

export async function deleteContact(userId: number, customerId: number, id: number) {
  await own(customerId, id);
  await prisma.customerContact.delete({ where: { id } });
  await audit('CUSTOMER_CONTACT_DELETED', 'Customer', customerId, userId, { contactId: id });
}
