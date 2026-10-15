import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../lib/http.js';
import { sniff } from '../../lib/fileType.js';
import { INVOICE_FORMAT_MESSAGE } from '../customers/invoice.js';
import { limit } from '../../lib/rateLimit.js';
import { listCatalogs } from '../catalogs/service.js';
import { addressSchema } from '../customers/schemas.js';
import { DELIVERY_METHODS, getShopInfo } from '../../lib/delivery.js';
import { lookupPostalCode } from '../../lib/postalCodes.js';
import * as s from './service.js';

// Sin sesión. Límites por IP; el correo de confirmación y el de consulta tienen además su propia espera por email/reparación.
export const publicRouter = Router();

const text = (max: number) => z.string().trim().max(max).optional();

// La factura viaja en el propio JSON (base64): así solo se guarda si la solicitud se acepta. Se comprueba el contenido real, no la extensión.
const invoiceSchema = z
  .object({ filename: z.string().trim().min(1).max(150), data: z.string().min(1).max(s.PUBLIC_INVOICE_MAX_BASE64) })
  .transform((v, ctx) => {
    const buffer = Buffer.from(v.data, 'base64');
    if (!buffer.length) ctx.addIssue({ code: 'custom', message: 'Archivo vacío' });
    else if (buffer.length > s.PUBLIC_INVOICE_MAX_BYTES) ctx.addIssue({ code: 'custom', message: `La factura supera el máximo de ${s.PUBLIC_INVOICE_MAX_BYTES / 1024 / 1024} MB` });
    else if (!sniff(buffer)) ctx.addIssue({ code: 'custom', message: INVOICE_FORMAT_MESSAGE });
    return { filename: v.filename, buffer };
  });

/** Fecha de compra: AAAA-MM-DD, no futura (un día de margen por la zona horaria). */
const purchaseDate = z.iso.date('Fecha inválida').refine((d) => d <= new Date(Date.now() + 86_400_000).toISOString().slice(0, 10), 'La fecha de compra no puede ser futura').refine((d) => d >= '1990-01-01', 'Fecha inválida');
const requestSchema = z
  .object({
    name: z.string().trim().min(1, 'Indique su nombre').max(150),
    email: z.string().trim().toLowerCase().pipe(z.email('Email inválido')),
    phone: z.string().trim().max(40).refine((p) => /^[+\d][\d\s().-]*$/.test(p) && p.replace(/\D/g, '').length >= 6, 'Indique un teléfono de contacto válido'),
    modelId: z.number().int().positive().optional(),
    type: z.string().trim().max(80).optional(),
    brand: z.string().trim().max(80).optional(),
    model: z.string().trim().max(80).optional(),
    serialNumber: text(80),
    declaredFault: z.string().trim().min(3, 'Describa la avería').max(2000),
    notes: text(2000),
    // Garantía que declara el cliente: con ella se piden la fecha de compra y la copia de la factura. El personal la valida con la marca.
    // Cómo llega la herramienta (RN-41): recogida a domicilio (con dirección), transporte o al taller.
    deliveryMethod: z.enum(DELIVERY_METHODS).default('SHOP'),
    pickupAddress: addressSchema.optional(),
    inWarranty: z.boolean().optional(),
    purchaseDate: purchaseDate.optional(),
    invoice: invoiceSchema.optional(),
    website: text(200),
  })
  .superRefine((v, ctx) => {
    if (v.deliveryMethod === 'PICKUP' && !v.pickupAddress) ctx.addIssue({ code: 'custom', path: ['pickupAddress'], message: 'Indique la dirección de recogida' });
    if (v.inWarranty) {
      if (!v.purchaseDate) ctx.addIssue({ code: 'custom', path: ['purchaseDate'], message: 'Indique la fecha de compra' });
      if (!v.invoice) ctx.addIssue({ code: 'custom', path: ['invoice'], message: 'Adjunte la copia de la factura' });
    }
    if (v.modelId) return;
    for (const [f, msg] of [['type', 'El tipo es obligatorio'], ['brand', 'La marca es obligatoria'], ['model', 'El modelo es obligatorio']] as const) {
      if (!v[f]) ctx.addIssue({ code: 'custom', path: [f], message: msg });
    }
  });

publicRouter.get('/catalogs', limit(60, 15), async (_req, res) => {
  const { brands, types, models } = await listCatalogs();
  res.json({ brands: brands.map(({ id, name }) => ({ id, name })), types: types.map(({ id, name }) => ({ id, name })), models: models.map(({ id, name, brandId, toolTypeId }) => ({ id, name, brandId, toolTypeId })) });
});

// Autocompletado de direcciones: del código postal a la provincia (exacta) y a los municipios que lo usan. Sin sesión: no hay datos personales.
publicRouter.get('/postal-codes/:code', limit(240, 15), (req, res) => {
  const info = lookupPostalCode(String(req.params.code));
  if (!info) return res.status(404).json({ error: 'Código postal no válido' });
  res.setHeader('Cache-Control', 'public, max-age=86400'); // los códigos postales casi no cambian
  res.json(info);
});

// Dónde y cómo traer la herramienta cuando no se pide recogida: dirección del taller y servicio de transporte.
publicRouter.get('/shop', limit(60, 15), async (_req, res) => {
  res.json(await getShopInfo());
});

publicRouter.post('/requests', limit(10, 60), validate(requestSchema), async (req, res) => {
  await s.createRequest(req.body, req.ip);
  res.status(202).json({ message: s.GENERIC_REQUEST_MESSAGE });
});

publicRouter.post('/requests/confirm', limit(30, 15), validate(z.object({ token: z.string().min(20).max(200) })), async (req, res) => {
  res.json(await s.confirmRequest(req.body.token));
});

publicRouter.post(
  '/lookup', limit(10, 15),
  validate(z.object({ receipt: z.string().trim().min(1, 'Indique el número de resguardo').max(60), email: z.string().trim().toLowerCase().pipe(z.email('Email inválido')) })),
  async (req, res) => {
    await s.requestLookup(req.body.receipt, req.body.email);
    res.status(202).json({ message: s.GENERIC_LOOKUP_MESSAGE });
  },
);

publicRouter.get('/status/:token', limit(60, 15), async (req, res) => {
  res.json(await s.statusByToken(String(req.params.token)));
});
