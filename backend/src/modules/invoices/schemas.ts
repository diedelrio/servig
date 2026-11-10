import { z } from 'zod';

const money = (max: number) => z.number().finite().min(-max).max(max).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'Máximo 2 decimales');

export const lineSchema = z.object({
  description: z.string().trim().min(1, 'La descripción es obligatoria').max(300),
  quantity: money(100000).refine((n) => n !== 0, 'La cantidad no puede ser 0'),
  unitPrice: money(10_000_000),
  taxRate: z.number().min(0).max(100),
});
export type LineIn = z.infer<typeof lineSchema>;

const PAYMENT = ['EFECTIVO', 'TARJETA', 'SEPA', 'TRANSFERENCIA'] as const;
const date = z.union([z.literal(''), z.iso.date('Fecha inválida (AAAA-MM-DD)')]).optional();
const common = {
  notes: z.string().trim().max(1000).optional(),
  paymentMethod: z.union([z.literal(''), z.enum(PAYMENT)]).optional(),
  dueDate: date,
};

export const createInvoiceSchema = z.object({
  customerId: z.number().int().positive().optional(),
  repairId: z.number().int().positive().optional(),
  deliveryNoteIds: z.array(z.number().int().positive()).min(1).max(50).optional(),
  type: z.enum(['F1', 'F2']).optional(),
  lines: z.array(lineSchema).max(100).optional(),
  ...common,
}).refine((v) => v.customerId || v.repairId || v.deliveryNoteIds, { message: 'Indique el cliente o la reparación', path: ['customerId'] });

export const updateInvoiceSchema = z.object({ type: z.enum(['F1', 'F2']).optional(), lines: z.array(lineSchema).min(1, 'Agregue al menos una línea').max(100).optional(), ...common });

export const rectifySchema = z.object({
  reason: z.string().trim().min(5, 'Explique el motivo (mínimo 5 caracteres)').max(300),
  /** Líneas de la diferencia (cantidades negativas para devolver). Sin ellas se anula la factura entera. */
  lines: z.array(lineSchema).min(1).max(100).optional(),
});
