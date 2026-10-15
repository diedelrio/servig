import { z } from 'zod';

// Importes con como máximo 2 decimales (se almacenan y calculan en decimal exacto).
const money = (max: number) =>
  z.number().finite().max(max).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'Máximo 2 decimales');

// Repuestos y productos salen de la lista de precios (RN-44): se indica cuál (sparePartId / productId) y el servidor pone la
// descripción y el precio vigentes; lo que mande el cliente en esos campos se ignora. Mano de obra y otros conceptos son libres.
const item = z.object({
  type: z.enum(['LABOR', 'PART', 'PRODUCT', 'OTHER']),
  description: z.string().trim().max(300).optional(),
  quantity: money(9_999).refine((n) => n > 0, 'La cantidad debe ser mayor que 0'),
  unitPrice: money(999_999.99).refine((n) => n >= 0, 'El precio no puede ser negativo').optional(),
  // Opcional: si falta, el servicio aplica el IVA por defecto vigente (parámetro editable), no uno fijado al arrancar.
  taxRate: money(100).refine((n) => n >= 0, 'IVA inválido').optional(),
  sparePartId: z.number().int().positive().optional(),
  productId: z.number().int().positive().optional(),
}).superRefine((i, ctx) => {
  const bad = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (i.type === 'PART') {
    if (!i.sparePartId) bad('sparePartId', 'Elige el repuesto de la lista de precios');
    if (i.productId) bad('productId', 'Un repuesto no lleva producto');
  } else if (i.type === 'PRODUCT') {
    if (!i.productId) bad('productId', 'Elige el producto de la lista de precios');
    if (i.sparePartId) bad('sparePartId', 'Un producto no lleva repuesto');
  } else {
    if (i.sparePartId || i.productId) bad('type', 'Solo repuestos y productos se enlazan con la lista de precios');
    if (!i.description) bad('description', 'Describe el concepto');
    if (i.unitPrice === undefined) bad('unitPrice', 'Indica el precio');
  }
  if ((i.type === 'PART' || i.type === 'PRODUCT') && !Number.isInteger(i.quantity)) bad('quantity', 'La cantidad debe ser un número entero');
});

export const saveQuoteSchema = z.object({
  items: z.array(item).max(100),
  notes: z.string().trim().max(1000).optional(),
});

export const withdrawSchema = z.object({ comment: z.string().trim().min(1, 'Indica el motivo').max(1000) });

export const diagnosisSchema = z.object({
  text: z.string().trim().min(1, 'Escribe el diagnóstico').max(4000),
  visibleToCustomer: z.boolean().default(false),
});
