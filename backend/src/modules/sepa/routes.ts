import { Router } from 'express';
import { validate } from '../../lib/http.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import * as s from './service.js';

export const sepaRouter = Router();
sepaRouter.use(requireAuth);
const id = (v: unknown) => Number(v);

sepaRouter.get('/customers/:id/mandates', requirePermission('sepa:read'), async (req, res) => { res.json(await s.listMandates(id(req.params.id))); });
sepaRouter.post('/customers/:id/mandates', requirePermission('sepa:write'), validate(s.mandateSchema), async (req, res) => { res.status(201).json(await s.createMandate(req.user!.id, id(req.params.id), req.body)); });
sepaRouter.post('/mandates/:id/revoke', requirePermission('sepa:write'), async (req, res) => { await s.revokeMandate(req.user!.id, id(req.params.id)); res.status(204).end(); });
sepaRouter.get('/candidates', requirePermission('sepa:read'), async (_req, res) => { res.json(await s.candidates()); });
sepaRouter.get('/batches', requirePermission('sepa:read'), async (_req, res) => { res.json(await s.listBatches()); });
sepaRouter.post('/batches', requirePermission('sepa:write'), validate(s.batchSchema), async (req, res) => { res.status(201).json(await s.createBatch(req.user!.id, req.body)); });
sepaRouter.get('/batches/:id', requirePermission('sepa:read'), async (req, res) => { res.json(await s.getBatch(id(req.params.id))); });
sepaRouter.get('/batches/:id/xml', requirePermission('sepa:write'), async (req, res) => {
  const f = await s.batchXml(id(req.params.id));
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
  res.send(f.xml);
});
sepaRouter.post('/batches/:id/cancel', requirePermission('sepa:write'), async (req, res) => { await s.cancelBatch(req.user!.id, id(req.params.id)); res.status(204).end(); });
sepaRouter.post('/batches/:id/collect', requirePermission('sepa:write'), async (req, res) => { res.json(await s.collect(req.user!.id, id(req.params.id))); });
sepaRouter.post('/items/:id/return', requirePermission('sepa:write'), validate(s.returnSchema), async (req, res) => { await s.returnItem(req.user!.id, id(req.params.id), req.body.reason); res.status(204).end(); });
