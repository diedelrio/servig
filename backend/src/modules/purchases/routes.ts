import express, { Router } from 'express';
import { sendAttachment } from '../../lib/download.js';
import { HttpError, validate } from '../../lib/http.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import * as s from './service.js';

export const purchasesRouter = Router();
purchasesRouter.use(requireAuth);

const id = (v: unknown) => Number(v);
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown) => (str(v) ? Number(v) : undefined);

purchasesRouter.get('/suppliers', requirePermission('purchase:read'), async (req, res) => { res.json(await s.listSuppliers({ q: str(req.query.q), active: str(req.query.active) ? req.query.active === 'true' : undefined })); });
purchasesRouter.post('/suppliers', requirePermission('purchase:write'), validate(s.supplierSchema), async (req, res) => { res.status(201).json(await s.createSupplier(req.user!.id, req.body)); });
purchasesRouter.patch('/suppliers/:id', requirePermission('purchase:write'), validate(s.supplierSchema.partial()), async (req, res) => { res.json(await s.updateSupplier(req.user!.id, id(req.params.id), req.body)); });

purchasesRouter.get('/invoices', requirePermission('purchase:read'), async (req, res) => {
  res.json(await s.listPurchases({ supplierId: num(req.query.supplierId), status: str(req.query.status), q: str(req.query.q), from: str(req.query.from), to: str(req.query.to), category: str(req.query.category) }));
});
purchasesRouter.post('/invoices', requirePermission('purchase:write'), validate(s.purchaseSchema), async (req, res) => { res.status(201).json(await s.createPurchase(req.user!.id, req.body)); });
purchasesRouter.get('/invoices/:id', requirePermission('purchase:read'), async (req, res) => { res.json(await s.getPurchase(id(req.params.id))); });
// El archivo viaja como cuerpo binario crudo; el nombre original, en la cabecera x-filename.
const rawFile = express.raw({ type: () => true, limit: 50 * 1024 * 1024 });
purchasesRouter.put('/invoices/:id/document', requirePermission('purchase:write'), rawFile, async (req, res) => {
  if (!Buffer.isBuffer(req.body)) throw new HttpError(400, 'Falta el archivo');
  const raw = str(req.headers['x-filename']) ?? 'factura';
  let name = raw;
  try { name = decodeURIComponent(raw); } catch { /* un % suelto: se usa tal cual */ }
  res.json(await s.setDocument(req.user!.id, id(req.params.id), name, req.body));
});
purchasesRouter.get('/invoices/:id/document', requirePermission('purchase:read'), async (req, res) => { const { meta, stream } = await s.getDocument(id(req.params.id)); sendAttachment(res, meta, stream); });
purchasesRouter.delete('/invoices/:id/document', requirePermission('purchase:write'), async (req, res) => { await s.removeDocument(req.user!.id, id(req.params.id)); res.status(204).end(); });
purchasesRouter.post('/invoices/:id/void', requirePermission('purchase:write'), validate(s.voidSchema), async (req, res) => { await s.voidPurchase(req.user!.id, id(req.params.id), req.body.reason); res.status(204).end(); });
purchasesRouter.post('/invoices/:id/payments', requirePermission('purchase:write'), validate(s.purchasePaymentSchema), async (req, res) => { res.status(201).json(await s.registerPayment(req.user!.id, id(req.params.id), req.body)); });
purchasesRouter.post('/payments/:id/void', requirePermission('purchase:write'), validate(s.voidSchema), async (req, res) => { await s.voidSupplierPayment(req.user!.id, id(req.params.id), req.body.reason); res.status(204).end(); });
