import { z } from 'zod';

// Texto opcional: vacío = sin dato. Se normaliza a null al guardar.
const text = (max: number) => z.string().trim().max(max).optional();
const email = z.union([z.literal(''), z.string().trim().toLowerCase().pipe(z.email('Email inválido'))]).optional();
// DNI/NIF/CIF: sin espacios, puntos ni guiones, en mayúsculas.
const taxId = z.string().trim().max(30).transform((v) => v.replace(/[\s.-]/g, '').toUpperCase()).optional();
const date = z.union([z.literal(''), z.iso.date('Fecha inválida (AAAA-MM-DD)')]).optional();

const customerFields = {
  name: z.string().trim().min(1, 'El nombre es obligatorio').max(150),
  taxId,
  email,
  phone: text(40),
  notes: text(2000),
  // CRM (RN-49): cómo conoció el taller, etiquetas libres y consentimiento para comunicaciones comerciales (RN-51).
  source: text(80),
  tags: z.array(z.string().trim().min(1).max(30)).max(10).optional(),
  marketingConsent: z.boolean().optional(),
  marketingConsentSource: text(60),
};
// Aviso de duplicados (RN-48): con checkDuplicates el servidor responde 409 DUPLICATE_CANDIDATES si la ficha parece repetida,
// salvo que se confirme (confirmDuplicate) explicando el motivo. La pantalla del taller lo envía siempre.
const duplicateFields = { checkDuplicates: z.boolean().optional(), confirmDuplicate: z.boolean().optional(), duplicateReason: text(300) };

// Dirección (RN-42). Calle, código postal y localidad son obligatorios al crearla o completarla; el resto, opcional.
export const addressFields = {
  label: text(60),
  line1: z.string().trim().min(3, 'Indique la calle y el número').max(200),
  line2: text(120),
  postalCode: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 -]{1,8}[A-Za-z0-9]$/, 'Código postal no válido'),
  city: z.string().trim().min(2, 'Indique la localidad').max(100),
  province: text(80),
  notes: text(300),
};
export const addressSchema = z.object(addressFields);
export type AddressInput = z.infer<typeof addressSchema>;
export const addressWriteSchema = addressSchema.extend({ isDefault: z.boolean().optional(), isFiscal: z.boolean().optional() });
export const addressUpdateSchema = addressWriteSchema.partial();

// Al dar de alta un cliente se puede indicar ya su primera dirección (queda como predeterminada).
export const createCustomerSchema = z.object({ ...customerFields, ...duplicateFields, address: addressSchema.optional() });
// version = la que se cargó al abrir la ficha: si otra persona la cambió mientras tanto, el servidor responde 409 STALE_VERSION (RN-49).
export const updateCustomerSchema = z.object({ ...customerFields, ...duplicateFields, version: z.number().int().positive() }).partial();
export const inactivateSchema = z.object({ reason: z.string().trim().max(300) });
export const reactivateSchema = z.object({ note: text(300) });

const toolFields = {
  type: z.string().trim().min(1, 'El tipo es obligatorio').max(80),
  brand: z.string().trim().min(1, 'La marca es obligatoria').max(80),
  model: z.string().trim().min(1, 'El modelo es obligatorio').max(80),
  serialNumber: text(80),
  purchaseDate: date,
  warrantyExpiresAt: date,
  description: text(1000),
  notes: text(2000),
};
// Con modelId se toman marca, tipo y modelo del catálogo; sin él, se escriben a mano (los tres obligatorios).
const modelId = z.number().int().positive().optional();
export const createToolSchema = z
  .object({ customerId: z.number().int().positive(), modelId, ...toolFields, type: toolFields.type.optional(), brand: toolFields.brand.optional(), model: toolFields.model.optional() })
  .superRefine((v, ctx) => {
    if (v.modelId) return;
    for (const [f, msg] of [['type', 'El tipo es obligatorio'], ['brand', 'La marca es obligatoria'], ['model', 'El modelo es obligatorio']] as const) {
      if (!v[f]) ctx.addIssue({ code: 'custom', path: [f], message: msg });
    }
  });
// El dueño de una herramienta no se cambia.
export const updateToolSchema = z.object({ modelId, ...toolFields }).partial();
