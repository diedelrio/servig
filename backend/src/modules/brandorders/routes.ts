import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../lib/http.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import * as s from './service.js';

const id = (v: unknown) => Number(v);

const qty = z.number().int().min(1).max(100_000);
const updateSchema = z.object({
  brandReference: z.string().trim().max(80).nullable().optional(),
  expectedAt: z.iso.date('Fecha inválida (AAAA-MM-DD)').nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  status: z.literal('CONFIRMADO').optional(),
});
const addLineSchema = z.object({ sparePartId: z.number().int().positive(), quantity: qty });
const lineSchema = z.object({ quantity: qty });
const manualSchema = z.object({
  brandId: z.number().int().positive().optional(), brandName: z.string().trim().min(1).max(80).optional(),
  lines: z.array(z.object({ sparePartId: z.number().int().positive(), quantity: qty })).min(1, 'Elija al menos un repuesto').max(500),
  notes: z.string().trim().max(1000).optional(),
}).refine((v) => v.brandId || v.brandName, { message: 'Indique la marca', path: ['brandId'] });
const receiveSchema = z.object({ lines: z.array(z.object({ lineId: z.number().int().positive(), quantity: z.number().int().min(0).max(100_000) })).min(1).max(200) });
// Varios correos separados por coma o punto y coma.
const email = z.string().trim().email();
const brandEmailSchema = z.object({
  orderEmail: z.string().trim().max(254).nullable().transform((v, ctx) => {
    if (!v) return null;
    const list = v.split(/[;,]/).map((x) => x.trim()).filter(Boolean);
    if (!list.length || list.some((x) => !email.safeParse(x).success)) { ctx.addIssue({ code: 'custom', message: 'Correo no válido' }); return z.NEVER; }
    return list.join(', ');
  }),
});

export const brandOrdersRouter = Router();
brandOrdersRouter.use(requireAuth);

brandOrdersRouter.get('/', requirePermission('brandorder:read'), async (req, res) => {
  const { status, brandId, q } = req.query as Record<string, string | undefined>;
  res.json(await s.list({ status, brandId: brandId ? Number(brandId) : undefined, q }));
});
brandOrdersRouter.get('/pending', requirePermission('brandorder:read'), async (_req, res) => {
  res.json(await s.pending());
});
brandOrdersRouter.get('/reorder', requirePermission('brandorder:read'), async (req, res) => {
  const { brandId, criterion, q, includeCovered } = req.query as Record<string, string | undefined>;
  res.json(await s.reorder({ brandId: brandId ? Number(brandId) : undefined, criterion: criterion === 'below' ? 'below' : 'atOrBelow', q, includeCovered: includeCovered === 'true' }));
});
brandOrdersRouter.post('/manual', requirePermission('brandorder:write'), validate(manualSchema), async (req, res) => {
  res.status(201).json(await s.createManual(req.user!.id, req.body));
});
brandOrdersRouter.get('/brands', requirePermission('brandorder:read'), async (_req, res) => {
  res.json(await s.brands());
});
brandOrdersRouter.put('/brands/:id/email', requirePermission('settings:update'), validate(brandEmailSchema), async (req, res) => {
  res.json(await s.setBrandEmail(req.user!.id, id(req.params.id), req.body.orderEmail));
});
// Consolidar ahora lo que falta (el trabajo diario hace lo mismo y además envía).
brandOrdersRouter.post('/sync', requirePermission('brandorder:write'), validate(z.object({ brandId: z.number().int().positive().optional() })), async (req, res) => {
  res.json(await s.syncOrders(req.user!.id, req.body.brandId));
});
brandOrdersRouter.get('/:id', requirePermission('brandorder:read'), async (req, res) => {
  res.json(await s.get(id(req.params.id)));
});
brandOrdersRouter.patch('/:id', requirePermission('brandorder:write'), validate(updateSchema), async (req, res) => {
  res.json(await s.update(req.user!.id, id(req.params.id), req.body));
});
brandOrdersRouter.post('/:id/send', requirePermission('brandorder:write'), async (req, res) => {
  res.json(await s.send(req.user!.id, id(req.params.id)));
});
brandOrdersRouter.post('/:id/cancel', requirePermission('brandorder:write'), async (req, res) => {
  res.json(await s.cancel(req.user!.id, id(req.params.id)));
});
brandOrdersRouter.post('/:id/receive', requirePermission('brandorder:write'), validate(receiveSchema), async (req, res) => {
  res.json(await s.receive(req.user!.id, id(req.params.id), req.body.lines));
});
brandOrdersRouter.post('/:id/lines', requirePermission('brandorder:write'), validate(addLineSchema), async (req, res) => {
  res.status(201).json(await s.addLine(req.user!.id, id(req.params.id), req.body));
});
brandOrdersRouter.patch('/:id/lines/:lineId', requirePermission('brandorder:write'), validate(lineSchema), async (req, res) => {
  res.json(await s.setLine(req.user!.id, id(req.params.id), id(req.params.lineId), req.body.quantity));
});
brandOrdersRouter.delete('/:id/lines/:lineId', requirePermission('brandorder:write'), async (req, res) => {
  res.json(await s.removeLine(req.user!.id, id(req.params.id), id(req.params.lineId)));
});
