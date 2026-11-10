import { Router } from 'express';
import { z } from 'zod';
import { HttpError, validate } from '../../lib/http.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import type { StockKind } from './core.js';
import * as s from './service.js';

const kindOf = (v: unknown): StockKind => {
  if (v === 'parts') return 'PARTS';
  if (v === 'products') return 'PRODUCTS';
  throw new HttpError(404, 'Lista no encontrada');
};
const id = (v: unknown) => Number(v);

const moveSchema = z.object({
  type: z.enum(['ENTRADA', 'SALIDA', 'AJUSTE']),
  quantity: z.number().int().min(0).max(1_000_000),
  reason: z.string().trim().max(300).nullable().optional(),
}).refine((b) => b.type === 'AJUSTE' || b.quantity > 0, { message: 'La cantidad debe ser mayor que 0', path: ['quantity'] })
  .refine((b) => b.type !== 'AJUSTE' || !!b.reason, { message: 'Indique el motivo del ajuste de inventario', path: ['reason'] });
const settingsSchema = z.object({ minimum: z.number().int().min(0).max(1_000_000).optional(), orderUnit: z.number().int().min(1).max(100_000).optional(), location: z.string().trim().max(60).nullable().optional() });
const activeSchema = z.object({ active: z.boolean() });

export const stockRouter = Router();
stockRouter.use(requireAuth);
stockRouter.get('/:kind', requirePermission('stock:read'), async (req, res) => {
  const { q, brand, active, filter, page, pageSize } = req.query as Record<string, string | undefined>;
  res.json(await s.list(kindOf(req.params.kind), { q, brand, active, filter, page: page ? Number(page) : undefined, pageSize: pageSize ? Number(pageSize) : undefined }));
});
stockRouter.get('/:kind/:id', requirePermission('stock:read'), async (req, res) => {
  res.json(await s.get(kindOf(req.params.kind), id(req.params.id)));
});
stockRouter.get('/:kind/:id/movements', requirePermission('stock:read'), async (req, res) => {
  res.json(await s.movements(kindOf(req.params.kind), id(req.params.id)));
});
stockRouter.post('/:kind/:id/movements', requirePermission('stock:write'), validate(moveSchema), async (req, res) => {
  res.status(201).json(await s.move(kindOf(req.params.kind), req.user!.id, id(req.params.id), req.body));
});
stockRouter.patch('/:kind/:id', requirePermission('stock:write'), validate(settingsSchema), async (req, res) => {
  res.json(await s.updateSettings(kindOf(req.params.kind), req.user!.id, id(req.params.id), req.body));
});
stockRouter.post('/:kind/:id/active', requirePermission('stock:write'), validate(activeSchema), async (req, res) => {
  res.json(await s.setActive(kindOf(req.params.kind), req.user!.id, id(req.params.id), req.body.active));
});
