import express, { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { validate } from '../../lib/http.js';
import { limit } from '../../lib/rateLimit.js';
import { requireAuth, requireCustomer } from '../../middleware/auth.js';
import { sendAttachment } from '../../lib/download.js';
import { addressSchema, addressUpdateSchema, addressWriteSchema, createToolSchema } from '../customers/schemas.js';
import { createAddress, deleteAddress, listAddresses, updateAddress } from '../customers/addresses.js';
import { DELIVERY_METHODS, getShopInfo } from '../../lib/delivery.js';
import { isValidSpanishTaxId, normalizeTaxId } from '../../lib/taxId.js';
import { HttpError } from '../../lib/http.js';
import { listCatalogs } from '../catalogs/service.js';
import * as s from './service.js';

export const portalRouter = Router();
portalRouter.use(requireAuth, requireCustomer);

const id = (v: unknown) => Number(v);

portalRouter.get('/repairs', async (req, res) => {
  res.json(await s.listRepairs(req.customerId!));
});

portalRouter.get('/repairs/:id', async (req, res) => {
  res.json(await s.getRepair(req.customerId!, id(req.params.id)));
});

portalRouter.get('/repairs/:id/invoice', async (req, res) => {
  const { meta, stream } = await s.getInvoice(req.customerId!, id(req.params.id));
  sendAttachment(res, meta, stream);
});

portalRouter.get('/repairs/:id/attachments/:attId', async (req, res) => {
  const { meta, stream } = await s.getAttachment(req.customerId!, id(req.params.id), id(req.params.attId));
  sendAttachment(res, meta, stream);
});

const decisionSchema = z.object({ decision: z.enum(['APPROVE', 'REJECT']), comment: z.string().trim().max(1000).optional() });

portalRouter.post('/repairs/:id/quote/decision', limit(30, 15), validate(decisionSchema), async (req, res) => {
  const r = await s.decide(req.customerId!, req.user!.id, id(req.params.id), req.body.decision, {
    comment: req.body.comment, ip: req.ip, userAgent: req.get('user-agent'),
  });
  res.json({ message: req.body.decision === 'APPROVE' ? 'Presupuesto aprobado' : 'Presupuesto rechazado', ...r });
});

// ---------- Pedidos nuevos ----------

portalRouter.get('/tools', async (req, res) => res.json(await s.myTools(req.customerId!)));

// ---------- Mi perfil (RN-43) ----------

portalRouter.get('/profile', async (req, res) => res.json(await s.getProfile(req.user!.id, req.customerId!)));

// Editables: nombre de la cuenta y, de su ficha, nombre o razón social, NIF/CIF (con su dígito de control; vacío = quitarlo) y teléfono.
// El email y las notas del taller no se tocan desde aquí.
const profileSchema = z.object({
  firstName: z.string().trim().min(1, 'Indique su nombre').max(80).optional(),
  lastName: z.string().trim().min(1, 'Indique sus apellidos').max(80).optional(),
  name: z.string().trim().min(1, 'Indique el nombre o la razón social').max(150).optional(),
  taxId: z.string().trim().max(30).transform(normalizeTaxId).refine((v) => v === '' || isValidSpanishTaxId(v), 'NIF/CIF no válido: revise las cifras y la letra o dígito final').optional(),
  phone: z.string().trim().max(40).optional(),
});
portalRouter.patch('/profile', limit(30, 15), validate(profileSchema), async (req, res) => {
  res.json(await s.updateProfile(req.user!.id, req.customerId!, req.body));
});

// Sus herramientas: puede corregir nº de serie, fecha de compra y descripción, y adjuntar la factura. Marca, tipo, modelo y garantía los fija el taller.
const myToolSchema = z.object({
  serialNumber: z.string().trim().max(80).optional(),
  purchaseDate: z.union([z.literal(''), z.iso.date('Fecha inválida (AAAA-MM-DD)')]).optional(),
  description: z.string().trim().max(1000).optional(),
});
portalRouter.patch('/tools/:id', limit(30, 15), validate(myToolSchema), async (req, res) => {
  res.json(await s.updateMyTool(req.user!.id, req.customerId!, id(req.params.id), req.body));
});
const rawFile = express.raw({ type: () => true, limit: 50 * 1024 * 1024 });
portalRouter.post('/tools/:id/invoice', limit(10, 15), rawFile, async (req, res) => {
  if (!Buffer.isBuffer(req.body)) throw new HttpError(400, 'Falta el archivo');
  const raw = typeof req.headers['x-filename'] === 'string' ? req.headers['x-filename'] : 'factura';
  let name = raw;
  try { name = decodeURIComponent(raw); } catch { /* un % suelto: se usa el texto tal cual */ }
  res.status(201).json(await s.setMyToolInvoice(req.user!.id, req.customerId!, id(req.params.id), name, req.body));
});
portalRouter.get('/tools/:id/invoice', async (req, res) => {
  const { meta, stream } = await s.getMyToolInvoice(req.customerId!, id(req.params.id));
  sendAttachment(res, meta, stream);
});
portalRouter.get('/catalogs', async (_req, res) => res.json(await listCatalogs()));

// El dueño de la herramienta es siempre el cliente de la sesión, nunca el que diga el cuerpo.
const ownerFromSession: RequestHandler = (req, _res, next) => {
  req.body = { ...req.body, customerId: req.customerId };
  next();
};
portalRouter.post('/tools', limit(30, 15), ownerFromSession, validate(createToolSchema), async (req, res) => {
  const { customerId: _owner, ...input } = req.body;
  res.status(201).json(await s.addMyTool(req.user!.id, req.customerId!, input));
});

// Libreta de direcciones propia (RN-42): siempre la del cliente de la sesión.
portalRouter.get('/addresses', async (req, res) => res.json(await listAddresses(req.customerId!)));
portalRouter.post('/addresses', limit(30, 15), validate(addressWriteSchema), async (req, res) => {
  res.status(201).json(await createAddress(req.user!.id, req.customerId!, req.body));
});
portalRouter.patch('/addresses/:id', limit(30, 15), validate(addressUpdateSchema), async (req, res) => {
  res.json(await updateAddress(req.user!.id, req.customerId!, id(req.params.id), req.body));
});
portalRouter.delete('/addresses/:id', limit(30, 15), async (req, res) => {
  await deleteAddress(req.user!.id, req.customerId!, id(req.params.id));
  res.status(204).end();
});
// Dirección del taller y servicio de transporte, para quien no pide recogida.
portalRouter.get('/shop', async (_req, res) => res.json(await getShopInfo()));

// Cómo llega la herramienta (RN-41): PICKUP exige una dirección guardada (addressId) o una nueva (address, que queda en su libreta).
const requestSchema = z
  .object({
    toolId: z.number().int().positive(),
    declaredFault: z.string().trim().min(3, 'Describa la avería').max(2000),
    notes: z.string().trim().max(2000).optional(),
    deliveryMethod: z.enum(DELIVERY_METHODS).default('SHOP'),
    addressId: z.number().int().positive().optional(),
    address: addressSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.deliveryMethod === 'PICKUP' && !v.addressId && !v.address) ctx.addIssue({ code: 'custom', path: ['addressId'], message: 'Elija o indique la dirección de recogida' });
  });
portalRouter.post('/repairs', limit(30, 15), validate(requestSchema), async (req, res) => {
  res.status(201).json(await s.requestRepair(req.user!.id, req.customerId!, req.body));
});
portalRouter.post('/repairs/:id/cancel', limit(30, 15), async (req, res) => {
  res.json(await s.cancelRequest(req.user!.id, req.customerId!, id(req.params.id)));
});
