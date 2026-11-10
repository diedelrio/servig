import type { PrismaClient } from '@prisma/client';

export const ROLES = ['ADMIN', 'RECEPCION', 'TECNICO', 'CLIENTE'] as const;

// Permisos por rol. Cada fase agrega los suyos aquí; ADMIN recibe todos automáticamente.
const CUSTOMER_TOOL = ['customer:read', 'customer:create', 'customer:update', 'tool:read', 'tool:create', 'tool:update'];
// Lista de precios (RN-44), stock (RN-45) y pedidos a marcas (RN-46). Importar y editar la lista es del ADMIN; recepción mueve stock y gestiona pedidos; el técnico consulta.
const PRICELIST_ADMIN = ['pricelist:read', 'pricelist:write', 'pricelist:import'];
const STOCK_WRITE = ['stock:read', 'stock:write'];
const ORDERS = ['brandorder:read', 'brandorder:write'];
// Facturación (RN-52): recepción prepara borradores; emitir y rectificar es del ADMIN (la factura emitida es inmutable).
// Albaranes (RN-60): documento de entrega entre el resguardo y la factura; lo hace quien entrega la herramienta.
const DELIVERY_NOTES = ['deliverynote:read', 'deliverynote:write'];
const INVOICE_DRAFT = ['invoice:read', 'invoice:write'];
const PAYMENTS = ['payment:read', 'payment:write'];
// Tesorería (RN-56): el extracto del banco y la conciliación son del ADMIN.
const BANK = ['bank:read', 'bank:write'];
// Remesas SEPA (RN-57): manejan IBAN de clientes y generan el archivo de cobro, solo ADMIN.
const SEPA = ['sepa:read', 'sepa:write'];
// Compras (RN-58): facturas de proveedores y sus pagos, solo ADMIN.
const PURCHASES = ['purchase:read', 'purchase:write'];
// Exportación para la gestoría (RN-59), solo ADMIN.
const ACCOUNTING = ['accounting:read'];
// Anular un cobro ya registrado mueve dinero: solo el ADMIN (RN-55).
const INVOICE_ALL = [...INVOICE_DRAFT, 'invoice:issue', ...PAYMENTS, 'payment:void'];
const GRANTS: Record<string, string[]> = {
  ADMIN: ['user:read', 'user:create', 'user:update', ...CUSTOMER_TOOL, 'repair:read', 'repair:create', 'repair:attach', 'repair:transition', 'diagnosis:create', 'quote:read', 'quote:write', 'part:read', 'part:write', 'audit:read', 'emaillog:read', 'emaillog:retry', 'dashboard:read', 'settings:read', 'settings:update', 'repair:accounting', 'customer:export', ...PRICELIST_ADMIN, ...STOCK_WRITE, ...ORDERS, ...INVOICE_ALL, ...BANK, ...SEPA, ...PURCHASES, ...ACCOUNTING, ...DELIVERY_NOTES],
  RECEPCION: [...CUSTOMER_TOOL, 'repair:read', 'repair:create', 'repair:attach', 'repair:transition', 'quote:read', 'part:read', 'dashboard:read', 'repair:accounting', 'pricelist:read', ...STOCK_WRITE, ...ORDERS, ...INVOICE_DRAFT, ...PAYMENTS, ...DELIVERY_NOTES],
  TECNICO: ['customer:read', 'tool:read', 'repair:read', 'repair:attach', 'repair:transition', 'diagnosis:create', 'quote:read', 'quote:write', 'part:read', 'part:write', 'dashboard:read', 'pricelist:read', 'stock:read'],
  CLIENTE: [],
};

/** Idempotente: se usa en el seed y en los tests. */
export async function seedRolesAndPermissions(prisma: PrismaClient) {
  const all = [...new Set(Object.values(GRANTS).flat())];
  for (const code of all) await prisma.permission.upsert({ where: { code }, update: {}, create: { code } });
  for (const name of ROLES) {
    const role = await prisma.role.upsert({ where: { name }, update: {}, create: { name } });
    const codes = name === 'ADMIN' ? all : GRANTS[name];
    const perms = await prisma.permission.findMany({ where: { code: { in: codes } } });
    await prisma.rolePermission.createMany({
      data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })),
      skipDuplicates: true,
    });
  }
}
