import express, { Router } from 'express';
import { z } from 'zod';
import { HttpError, validate } from '../../lib/http.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { importPriceList } from './import.js';
import { KIND_BY_SLUG, type Kind } from './layouts.js';
import * as s from './service.js';

const kindOf = (v: unknown): Kind => {
  const k = KIND_BY_SLUG[String(v)];
  if (!k) throw new HttpError(404, 'Lista no encontrada');
  return k;
};
const id = (v: unknown) => Number(v);

const money = z.union([z.string(), z.number()]).nullable().optional().transform((v) => (v == null || v === '' ? null : String(v)))
  .refine((v) => v === null || /^\d{1,7}([.,]\d{1,2})?$/.test(v), 'Importe no válido').transform((v) => (v === null ? null : v.replace(',', '.')));
const text = (max: number) => z.string().trim().max(max).nullable().optional();

const partBody = z.object({
  material: z.string().trim().min(1).max(60), nameEs: z.string().trim().min(1).max(300), namePt: text(300), nameEn: text(300), ean: text(20),
  brandName: z.string().trim().min(1).max(80), pricePrev: money, bandPrice: money, price: money, active: z.boolean().optional(),
});
const productBody = z.object({
  code: z.string().trim().min(1).max(60), name: z.string().trim().min(1).max(300), ean: text(20), brandName: z.string().trim().min(1).max(80),
  category: text(80), cost: money, price: money, active: z.boolean().optional(),
});
const bodyFor = (kind: Kind, _partial: boolean) => (kind === 'PARTS' ? partBody : productBody);
// La clave (material / código) no se cambia una vez creada: es lo que identifica la fila en las importaciones.
const validateBody = (partial: boolean) => (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const kind = kindOf(req.params.kind);
  const schema = !partial ? bodyFor(kind, false) : kind === 'PARTS' ? partBody.omit({ material: true }).partial() : productBody.omit({ code: true }).partial();
  return validate(schema)(req, res, next);
};

const rawFile = express.raw({ type: () => true, limit: 30 * 1024 * 1024 });

export const priceListRouter = Router();
priceListRouter.use(requireAuth);

priceListRouter.get('/:kind', requirePermission('pricelist:read'), async (req, res) => {
  const { q, brand, active, page, pageSize } = req.query as Record<string, string | undefined>;
  res.json(await s.list(kindOf(req.params.kind), { q, brand, active, page: page ? Number(page) : undefined, pageSize: pageSize ? Number(pageSize) : undefined }));
});
priceListRouter.get('/:kind/brands', requirePermission('pricelist:read'), async (req, res) => {
  res.json(await s.brandsOf(kindOf(req.params.kind)));
});
priceListRouter.get('/:kind/imports', requirePermission('pricelist:read'), async (req, res) => {
  res.json(await s.imports(kindOf(req.params.kind)));
});
priceListRouter.get('/:kind/template', requirePermission('pricelist:import'), async (req, res) => {
  const kind = kindOf(req.params.kind);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="plantilla-${req.params.kind}.xlsx"`);
  res.send(await s.template(kind));
});
// Importar: cuerpo = el archivo tal cual (.xlsx o .csv); el nombre viaja en x-filename. ?dryRun=1 simula sin tocar nada.
priceListRouter.post('/:kind/import', requirePermission('pricelist:import'), rawFile, async (req, res) => {
  const kind = kindOf(req.params.kind);
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'Falta el archivo', 'NO_FILE');
  const filename = decodeURIComponent(String(req.header('x-filename') ?? 'lista.xlsx'));
  const dryRun = req.query.dryRun === '1' || req.query.dryRun === 'true';
  const deactivateMissing = req.query.deactivateMissing === '1' || req.query.deactivateMissing === 'true';
  res.json(await importPriceList({ kind, buffer: req.body, filename, userId: req.user!.id, dryRun, deactivateMissing }));
});
priceListRouter.get('/:kind/:id', requirePermission('pricelist:read'), async (req, res) => {
  res.json(await s.get(kindOf(req.params.kind), id(req.params.id)));
});
priceListRouter.post('/:kind', requirePermission('pricelist:write'), validateBody(false), async (req, res) => {
  res.status(201).json(await s.create(kindOf(req.params.kind), req.user!.id, req.body));
});
priceListRouter.patch('/:kind/:id', requirePermission('pricelist:write'), validateBody(true), async (req, res) => {
  res.json(await s.update(kindOf(req.params.kind), req.user!.id, id(req.params.id), req.body));
});
