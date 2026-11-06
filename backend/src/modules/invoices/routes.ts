import { Router } from 'express';
import { validate } from '../../lib/http.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import * as s from './service.js';
import { createInvoiceSchema, rectifySchema, updateInvoiceSchema } from './schemas.js';

export const invoicesRouter = Router();
invoicesRouter.use(requireAuth);

const id = (v: unknown) => Number(v);
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown) => (str(v) ? Number(v) : undefined);

invoicesRouter.get('/', requirePermission('invoice:read'), async (req, res) => {
  res.json(await s.list({ status: str(req.query.status), type: str(req.query.type), customerId: num(req.query.customerId), repairId: num(req.query.repairId), q: str(req.query.q), from: str(req.query.from), to: str(req.query.to) }));
});
invoicesRouter.get('/issuer', requirePermission('invoice:read'), async (_req, res) => { res.json(await s.issuerData()); });
invoicesRouter.get('/verify', requirePermission('invoice:issue'), async (_req, res) => { res.json(await s.verifyChain()); });
invoicesRouter.get('/:id', requirePermission('invoice:read'), async (req, res) => { res.json(await s.get(id(req.params.id))); });
invoicesRouter.post('/', requirePermission('invoice:write'), validate(createInvoiceSchema), async (req, res) => { res.status(201).json(await s.createDraft(req.user!.id, req.body)); });
invoicesRouter.put('/:id', requirePermission('invoice:write'), validate(updateInvoiceSchema), async (req, res) => { res.json(await s.updateDraft(req.user!.id, id(req.params.id), req.body)); });
invoicesRouter.delete('/:id', requirePermission('invoice:write'), async (req, res) => { await s.deleteDraft(req.user!.id, id(req.params.id)); res.status(204).end(); });
invoicesRouter.post('/:id/issue', requirePermission('invoice:issue'), async (req, res) => { res.json(await s.issue(req.user!.id, id(req.params.id))); });
invoicesRouter.post('/:id/rectify', requirePermission('invoice:issue'), validate(rectifySchema), async (req, res) => { res.status(201).json(await s.createRectification(req.user!.id, id(req.params.id), req.body)); });
