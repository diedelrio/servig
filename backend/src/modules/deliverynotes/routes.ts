import { Router } from 'express';
import { validate } from '../../lib/http.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import * as s from './service.js';

export const deliveryNotesRouter = Router();
deliveryNotesRouter.use(requireAuth);

const id = (v: unknown) => Number(v);
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown) => (str(v) ? Number(v) : undefined);

deliveryNotesRouter.get('/', requirePermission('deliverynote:read'), async (req, res) => {
  res.json(await s.list({ status: str(req.query.status), customerId: num(req.query.customerId), repairId: num(req.query.repairId), q: str(req.query.q) }));
});
deliveryNotesRouter.get('/:id', requirePermission('deliverynote:read'), async (req, res) => { res.json(await s.get(id(req.params.id))); });
deliveryNotesRouter.post('/', requirePermission('deliverynote:write'), validate(s.noteSchema), async (req, res) => { res.status(201).json(await s.create(req.user!.id, req.body)); });
deliveryNotesRouter.put('/:id', requirePermission('deliverynote:write'), validate(s.updateNoteSchema), async (req, res) => { res.json(await s.update(req.user!.id, id(req.params.id), req.body)); });
deliveryNotesRouter.post('/:id/void', requirePermission('deliverynote:write'), validate(s.voidNoteSchema), async (req, res) => { await s.voidNote(req.user!.id, id(req.params.id), req.body.reason); res.status(204).end(); });
