import { Router } from 'express';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import * as s from './service.js';

export const accountingRouter = Router();
accountingRouter.use(requireAuth);
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

accountingRouter.get('/summary', requirePermission('accounting:read'), async (req, res) => {
  const { from, to } = s.checkPeriod(str(req.query.from), str(req.query.to));
  res.json((await s.dataset(from, to)).summary);
});
accountingRouter.get('/export', requirePermission('accounting:read'), async (req, res) => {
  const { from, to } = s.checkPeriod(str(req.query.from), str(req.query.to));
  const f = await s.exportPeriod(req.user!.id, from, to, req.query.format === 'zip' ? 'zip' : 'xlsx');
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
  res.send(f.data);
});
