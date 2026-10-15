import express, { Router } from 'express';
import { sendAttachment } from '../../lib/download.js';
import { getToolInvoice, setToolInvoice } from './invoice.js';
import { createAddress, deleteAddress, listAddresses, updateAddress } from './addresses.js';
import { HttpError, validate } from '../../lib/http.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import * as s from './service.js';
import { addressUpdateSchema, addressWriteSchema, createCustomerSchema, createToolSchema, updateCustomerSchema, updateToolSchema } from './schemas.js';

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const id = (v: unknown) => Number(v);

export const customersRouter = Router();
customersRouter.use(requireAuth);

customersRouter.get('/', requirePermission('customer:read'), async (req, res) => {
  res.json(await s.listCustomers(str(req.query.search)));
});
customersRouter.get('/:id', requirePermission('customer:read'), async (req, res) => {
  res.json(await s.getCustomer(id(req.params.id)));
});
customersRouter.post('/', requirePermission('customer:create'), validate(createCustomerSchema), async (req, res) => {
  res.status(201).json(await s.createCustomer(req.user!.id, req.body));
});
customersRouter.patch('/:id', requirePermission('customer:update'), validate(updateCustomerSchema), async (req, res) => {
  res.json(await s.updateCustomer(req.user!.id, id(req.params.id), req.body));
});

// Libreta de direcciones del cliente (RN-42).
customersRouter.get('/:id/addresses', requirePermission('customer:read'), async (req, res) => {
  res.json(await listAddresses(id(req.params.id)));
});
customersRouter.post('/:id/addresses', requirePermission('customer:update'), validate(addressWriteSchema), async (req, res) => {
  res.status(201).json(await createAddress(req.user!.id, id(req.params.id), req.body));
});
customersRouter.patch('/:id/addresses/:addrId', requirePermission('customer:update'), validate(addressUpdateSchema), async (req, res) => {
  res.json(await updateAddress(req.user!.id, id(req.params.id), id(req.params.addrId), req.body));
});
customersRouter.delete('/:id/addresses/:addrId', requirePermission('customer:update'), async (req, res) => {
  await deleteAddress(req.user!.id, id(req.params.id), id(req.params.addrId));
  res.status(204).end();
});

export const toolsRouter = Router();
toolsRouter.use(requireAuth);

toolsRouter.get('/', requirePermission('tool:read'), async (req, res) => {
  const customerId = req.query.customerId ? id(req.query.customerId) : undefined;
  res.json(await s.listTools({ customerId, search: str(req.query.search) }));
});
toolsRouter.get('/:id', requirePermission('tool:read'), async (req, res) => {
  res.json(await s.getTool(id(req.params.id)));
});
// La factura viaja como cuerpo binario crudo (igual que los adjuntos de las reparaciones); el nombre original, en x-filename.
const rawFile = express.raw({ type: () => true, limit: 50 * 1024 * 1024 });
toolsRouter.post('/:id/invoice', requirePermission('tool:update'), rawFile, async (req, res) => {
  if (!Buffer.isBuffer(req.body)) throw new HttpError(400, 'Falta el archivo');
  const raw = typeof req.headers['x-filename'] === 'string' ? req.headers['x-filename'] : 'factura';
  let name = raw;
  try {
    name = decodeURIComponent(raw);
  } catch {
    /* un % suelto no es una codificación válida: se usa el texto tal cual */
  }
  res.status(201).json(await setToolInvoice(req.user!.id, id(req.params.id), name, req.body));
});
toolsRouter.get('/:id/invoice', requirePermission('tool:read'), async (req, res) => {
  const { meta, stream } = await getToolInvoice(id(req.params.id));
  sendAttachment(res, meta, stream);
});
toolsRouter.post('/', requirePermission('tool:create'), validate(createToolSchema), async (req, res) => {
  res.status(201).json(await s.createTool(req.user!.id, req.body));
});
toolsRouter.patch('/:id', requirePermission('tool:update'), validate(updateToolSchema), async (req, res) => {
  res.json(await s.updateTool(req.user!.id, id(req.params.id), req.body));
});
