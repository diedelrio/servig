import { Router } from 'express';
import { validate } from '../../lib/http.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import * as s from './service.js';

export const bankRouter = Router();
bankRouter.use(requireAuth);

const id = (v: unknown) => Number(v);
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

bankRouter.get('/imports', requirePermission('bank:read'), async (_req, res) => { res.json(await s.listImports()); });
bankRouter.post('/imports', requirePermission('bank:write'), validate(s.importSchema), async (req, res) => { res.status(201).json(await s.importFile(req.user!.id, req.body.filename, req.body.content)); });
bankRouter.post('/auto-reconcile', requirePermission('bank:write'), async (req, res) => { res.json(await s.autoReconcile(req.user!.id, str(req.query.importId) ? id(req.query.importId) : undefined)); });
bankRouter.get('/transactions', requirePermission('bank:read'), async (req, res) => {
  res.json(await s.listTransactions({ status: str(req.query.status), importId: str(req.query.importId) ? id(req.query.importId) : undefined, q: str(req.query.q), from: str(req.query.from), to: str(req.query.to) }));
});
bankRouter.get('/transactions/:id/suggestions', requirePermission('bank:read'), async (req, res) => { res.json(await s.suggestions(id(req.params.id))); });
bankRouter.post('/transactions/:id/reconcile', requirePermission('bank:write'), validate(s.reconcileSchema), async (req, res) => { res.json(await s.reconcile(req.user!.id, id(req.params.id), req.body.invoiceId, req.body.method)); });
bankRouter.get('/transactions/:id/purchase-suggestions', requirePermission('bank:read'), async (req, res) => { res.json(await s.purchaseSuggestions(id(req.params.id))); });
bankRouter.post('/transactions/:id/reconcile-purchase', requirePermission('bank:write'), validate(s.reconcilePurchaseSchema), async (req, res) => { res.json(await s.reconcilePurchase(req.user!.id, id(req.params.id), req.body.purchaseId, req.body.method)); });
bankRouter.post('/transactions/:id/unreconcile', requirePermission('bank:write'), async (req, res) => { await s.unreconcile(req.user!.id, id(req.params.id)); res.status(204).end(); });
bankRouter.post('/transactions/:id/ignore', requirePermission('bank:write'), validate(s.ignoreSchema), async (req, res) => { await s.ignore(req.user!.id, id(req.params.id), req.body.reason); res.status(204).end(); });
bankRouter.post('/transactions/:id/unignore', requirePermission('bank:write'), async (req, res) => { await s.unignore(req.user!.id, id(req.params.id)); res.status(204).end(); });
