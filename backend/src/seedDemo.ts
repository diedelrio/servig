import 'dotenv/config';
import { deflateSync, crc32 } from 'node:zlib';
import { Prisma, type HistoryOrigin, type QuoteItemType, type QuoteStatus, type RepairStatus, type SparePartStatus } from '@prisma/client';
import { prisma } from './lib/prisma.js';
import { hashPassword } from './lib/security.js';
import { seedRolesAndPermissions } from './lib/seedRoles.js';
import { computeTotals } from './lib/money.js';
import { keyOf } from './modules/catalogs/service.js';
import { nextNumber } from './modules/repairs/service.js';
import * as storage from './lib/storage.js';

/**
 * Datos de demostración para desarrollo: personal, clientes (con y sin cuenta del portal), catálogo, herramientas (algunas con
 * factura), y reparaciones en TODOS los estados con su historial, diagnósticos, presupuestos, repuestos y adjuntos.
 *
 *   npm run seed:demo            crea los datos (si ya existen, no hace nada)
 *   npm run seed:demo -- --reset borra los datos demo anteriores y los vuelve a crear
 *
 * Todo lo demo usa emails @demo.servig.local; así se reconoce y se puede borrar sin tocar nada real. Nunca corre en producción.
 */

const DOMAIN = '@demo.servig.local';
const STAFF_PASSWORD = 'Demo12345!x';
const CLIENT_PASSWORD = 'Cliente12345!x';
const email = (slug: string) => `${slug}${DOMAIN}`;

const DAY = 86_400_000;
const ago = (days: number, hours = 0) => new Date(Date.now() - days * DAY - hours * 3_600_000);
const ahead = (days: number) => new Date(Date.now() + days * DAY);
const dateOnly = (d: Date) => new Date(d.toISOString().slice(0, 10) + 'T00:00:00Z');

// ---------- archivos de ejemplo (válidos: pasan la detección por contenido) ----------

/** PNG de color liso con franjas, para fotos y facturas de ejemplo. */
function png(w: number, h: number, color: [number, number, number]) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const stripe = (Math.floor(x / 16) + Math.floor(y / 16)) % 2 ? 0.85 : 1;
      raw.set(color.map((c) => Math.round(c * stripe)), y * (w * 3 + 1) + 1 + x * 3);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** PDF de una página con un texto (con tabla xref correcta). */
function pdf(lines: string[]) {
  const text = lines.map((l, i) => `BT /F1 12 Tf 30 ${230 - i * 18} Td (${l.replace(/[()\\]/g, '')}) Tj ET`).join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 260] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

// ---------- borrado de datos demo anteriores ----------

async function resetDemo() {
  const users = await prisma.user.findMany({ where: { email: { endsWith: DOMAIN } }, select: { id: true } });
  const uIds = users.map((u) => u.id);
  const customers = await prisma.customer.findMany({ where: { email: { endsWith: DOMAIN } }, select: { id: true } });
  const cIds = customers.map((c) => c.id);
  const repairs = await prisma.repair.findMany({ where: { OR: [{ customerId: { in: cIds } }, { receivedById: { in: uIds } }] }, select: { id: true } });
  const rIds = repairs.map((r) => r.id);
  const tools = await prisma.tool.findMany({ where: { customerId: { in: cIds } }, select: { id: true } });
  const tIds = tools.map((t) => t.id);

  const files = [
    ...(await prisma.attachment.findMany({ where: { repairId: { in: rIds } }, select: { storageKey: true } })),
    ...(await prisma.toolInvoice.findMany({ where: { toolId: { in: tIds } }, select: { storageKey: true } })),
  ];
  const quotes = await prisma.quote.findMany({ where: { repairId: { in: rIds } }, select: { id: true } });
  const versions = await prisma.quoteVersion.findMany({ where: { quoteId: { in: quotes.map((q) => q.id) } }, select: { id: true } });
  const vIds = versions.map((v) => v.id);

  await prisma.quoteApproval.deleteMany({ where: { versionId: { in: vIds } } });
  await prisma.quoteLinkToken.deleteMany({ where: { versionId: { in: vIds } } });
  await prisma.quoteItem.deleteMany({ where: { versionId: { in: vIds } } });
  await prisma.quoteVersion.deleteMany({ where: { id: { in: vIds } } });
  await prisma.quote.deleteMany({ where: { id: { in: quotes.map((q) => q.id) } } });
  await prisma.repairSparePart.deleteMany({ where: { repairId: { in: rIds } } });
  await prisma.diagnosis.deleteMany({ where: { repairId: { in: rIds } } });
  await prisma.repairStatusHistory.deleteMany({ where: { repairId: { in: rIds } } });
  await prisma.repairViewToken.deleteMany({ where: { repairId: { in: rIds } } });
  await prisma.publicRequest.deleteMany({ where: { OR: [{ email: { endsWith: DOMAIN } }, { repairId: { in: rIds } }] } });
  await prisma.attachment.deleteMany({ where: { repairId: { in: rIds } } });
  await prisma.repair.deleteMany({ where: { id: { in: rIds } } });
  await prisma.toolInvoice.deleteMany({ where: { toolId: { in: tIds } } });
  await prisma.tool.deleteMany({ where: { id: { in: tIds } } });
  await prisma.user.updateMany({ where: { customerId: { in: cIds } }, data: { customerId: null } });
  await prisma.customer.deleteMany({ where: { id: { in: cIds } } });

  const byUser = { userId: { in: uIds } };
  await prisma.emailVerificationToken.deleteMany({ where: byUser });
  await prisma.passwordResetToken.deleteMany({ where: byUser });
  await prisma.refreshToken.deleteMany({ where: byUser });
  await prisma.auditLog.deleteMany({ where: { OR: [byUser, { entity: 'Repair', entityId: { in: rIds.map(String) } }, { entity: 'Tool', entityId: { in: tIds.map(String) } }] } });
  await prisma.emailLog.deleteMany({ where: { to: { endsWith: DOMAIN } } });
  await prisma.user.deleteMany({ where: { id: { in: uIds } } });
  for (const f of files) await storage.remove(f.storageKey).catch(() => {});
  console.log(`Datos demo anteriores borrados (${customers.length} clientes, ${rIds.length} reparaciones, ${uIds.length} usuarios).`);
}

// ---------- catálogo ----------

const CATALOG: Record<string, Record<string, string[]>> = {
  Bosch: { Taladro: ['GSB 18V-55', 'GSB 13 RE'], Amoladora: ['GWS 7-125'], 'Martillo perforador': ['GBH 2-26 DRE'], Atornillador: ['GSR 12V-15'] },
  Makita: { Taladro: ['HP457D'], Amoladora: ['GA5030'], 'Sierra circular': ['5008MG'], Atornillador: ['DF333D'] },
  DeWalt: { Taladro: ['DCD791'], Amoladora: ['DWE4157'], 'Sierra circular': ['DWE575'] },
  Hilti: { 'Martillo perforador': ['TE 6-A22'], Taladro: ['SF 6H-A22'] },
  Metabo: { Amoladora: ['W 750-125'], Atornillador: ['BS 18 LT'] },
  Stihl: { Motosierra: ['MS 170', 'MS 261'] },
};

async function seedCatalog() {
  const model = new Map<string, number>(); // "Marca|Modelo" → id
  const types = new Set<string>();
  for (const [brand, byType] of Object.entries(CATALOG)) {
    const b = await prisma.brand.upsert({ where: { nameKey: keyOf(brand) }, update: {}, create: { name: brand, nameKey: keyOf(brand) } });
    for (const [type, names] of Object.entries(byType)) {
      const t = await prisma.toolType.upsert({ where: { nameKey: keyOf(type) }, update: {}, create: { name: type, nameKey: keyOf(type) } });
      types.add(type);
      for (const name of names) {
        const m = await prisma.toolModel.upsert({
          where: { brandId_toolTypeId_nameKey: { brandId: b.id, toolTypeId: t.id, nameKey: keyOf(name) } },
          update: {}, create: { name, nameKey: keyOf(name), brandId: b.id, toolTypeId: t.id },
        });
        model.set(`${brand}|${name}`, m.id);
      }
    }
  }
  return model;
}

// ---------- escenarios ----------

type Who = 'rec' | 'tec' | 'cli' | 'sys';
type Step = [to: RepairStatus, daysAgo: number, who: Who, comment?: string];
type Item = [type: QuoteItemType, description: string, quantity: number, unitPrice: number];
type Part = { description: string; supplier: string; quantity: number; cost: number; price: number; status: SparePartStatus; code?: string; orderedDaysAgo?: number; receivedDaysAgo?: number };
type Scenario = {
  customer: string; tool: string; fault: string; visual: string; accessories?: string; notes?: string
  inWarranty?: boolean; warrantyClaimed?: boolean; requiresQuote?: boolean; accountingReceipt?: string
  steps: Step[]
  diagnoses?: [text: string, visible: boolean, daysAgo: number][]
  quote?: { status: QuoteStatus; items: Item[]; sentDaysAgo?: number; validDays?: number; notes?: string; decision?: { value: 'APPROVE' | 'REJECT'; daysAgo: number; comment?: string } }
  parts?: Part[]
  photo?: { visible: boolean; name: string; color: [number, number, number] }
  web?: boolean // pedido desde la web pública: sin usuario ni cuenta
}

const SCENARIOS: Scenario[] = [
  { // 1. Pedido del cliente desde el portal: la herramienta aún no llegó
    customer: 'juan', tool: 'juan-bosch-gsb', fault: 'Pierde potencia y se calienta al taladrar hormigón.', visual: 'Pendiente de registrar al recibir la herramienta',
    steps: [['SOLICITADA', 1, 'cli', 'Solicitud desde el portal']],
  },
  { // 2. Pedido desde la web pública con garantía declarada y factura
    customer: 'sergio', tool: 'sergio-hilti-te6', fault: 'No percute; solo gira. Compré el martillo hace 5 meses.', visual: 'Pendiente de registrar al recibir la herramienta',
    warrantyClaimed: true, web: true,
    steps: [['SOLICITADA', 3, 'sys', 'Solicitud desde la web pública · garantía declarada por el cliente (pendiente de validar)']],
  },
  { // 3. Recién recibida
    customer: 'martinez', tool: 'martinez-dewalt-sierra', fault: 'La hoja vibra y corta torcido.', visual: 'Carcasa con golpes, protector de hoja agrietado.', accessories: 'Maletín y 1 hoja',
    steps: [['RECIBIDO', 0, 'rec', 'Recepción']],
  },
  { // 4. En revisión, con diagnóstico
    customer: 'levante', tool: 'levante-makita-ga', fault: 'Huele a quemado y se para sola.', visual: 'Rejilla de ventilación con polvo, cable pelado cerca de la clavija.', accessories: 'Cable y disco de repuesto',
    steps: [['RECIBIDO', 3, 'rec', 'Recepción'], ['EN_REVISION', 2, 'tec', 'Iniciar revisión']],
    diagnoses: [['Inducido quemado y escobillas desgastadas. Pendiente de cotizar el bobinado.', false, 2], ['Hemos abierto la herramienta: el motor necesita repararse. Le enviaremos el presupuesto.', true, 1]],
    photo: { visible: true, name: 'motor-abierto.png', color: [180, 90, 40] },
  },
  { // 5. Presupuesto enviado: el cliente puede aprobarlo o rechazarlo desde el portal
    customer: 'juan', tool: 'juan-makita-hp', fault: 'El mandril no sujeta las brocas.', visual: 'Mandril con holgura, batería con arañazos.', accessories: 'Batería y cargador',
    steps: [['RECIBIDO', 6, 'rec', 'Recepción'], ['EN_REVISION', 5, 'tec'], ['PRESUPUESTO_PENDIENTE_APROBACION', 2, 'tec', 'Presupuesto enviado']],
    diagnoses: [['Mandril desgastado; se sustituye completo.', true, 4]],
    quote: { status: 'ENVIADO', sentDaysAgo: 2, validDays: 15, items: [['PART', 'Mandril autoajustable 13 mm', 1, 28.5], ['LABOR', 'Mano de obra (sustitución y ajuste)', 1, 25]], notes: 'Incluye prueba de funcionamiento.' },
  },
  { // 6. Presupuesto aprobado
    customer: 'martinez', tool: 'martinez-bosch-gws', fault: 'Hace un ruido metálico y no alcanza las revoluciones.', visual: 'Disco gastado, protector suelto.', accessories: 'Llave de disco',
    steps: [['RECIBIDO', 7, 'rec'], ['EN_REVISION', 6, 'tec'], ['PRESUPUESTO_PENDIENTE_APROBACION', 5, 'tec'], ['PRESUPUESTO_APROBADO', 2, 'cli', 'Aprobado en el portal']],
    diagnoses: [['Rodamiento del eje dañado.', true, 6]],
    quote: { status: 'APROBADO', sentDaysAgo: 5, validDays: 15, items: [['PART', 'Juego de rodamientos', 1, 14.2], ['PART', 'Engranaje cónico', 1, 22.9], ['LABOR', 'Mano de obra', 1.5, 30]], decision: { value: 'APPROVE', daysAgo: 2 } },
  },
  { // 7. Presupuesto rechazado
    customer: 'juan', tool: 'juan-dewalt-dcd', fault: 'El motor no arranca.', visual: 'Batería hinchada, carcasa rota.', accessories: 'Sin accesorios',
    steps: [['RECIBIDO', 9, 'rec'], ['EN_REVISION', 8, 'tec'], ['PRESUPUESTO_PENDIENTE_APROBACION', 7, 'tec'], ['PRESUPUESTO_RECHAZADO', 5, 'cli', 'Rechazado en el portal']],
    diagnoses: [['Placa de control y motor dañados: reparación antieconómica.', true, 8]],
    quote: { status: 'RECHAZADO', sentDaysAgo: 7, validDays: 15, items: [['PART', 'Placa de control', 1, 64], ['PART', 'Motor', 1, 78], ['LABOR', 'Mano de obra', 2, 30]], decision: { value: 'REJECT', daysAgo: 5, comment: 'Es más caro que una nueva.' } },
  },
  { // 8. Esperando repuestos de la marca
    customer: 'levante', tool: 'levante-hilti-sf', fault: 'No da par; el selector de marchas se atasca.', visual: 'Polvo de obra en el portabrocas.', accessories: 'Batería',
    steps: [['RECIBIDO', 15, 'rec'], ['EN_REVISION', 14, 'tec'], ['PRESUPUESTO_PENDIENTE_APROBACION', 12, 'tec'], ['PRESUPUESTO_APROBADO', 11, 'cli'], ['PEDIDO_REPUESTOS_MARCA', 10, 'tec', 'Pedido a la marca']],
    quote: { status: 'APROBADO', sentDaysAgo: 12, validDays: 15, items: [['PART', 'Caja de engranajes', 1, 96], ['LABOR', 'Mano de obra', 2, 30]], decision: { value: 'APPROVE', daysAgo: 11 } },
    parts: [{ description: 'Caja de engranajes SF 6H-A22', supplier: 'Hilti', code: 'HL-2034991', quantity: 1, cost: 71.5, price: 96, status: 'PEDIDO_A_MARCA', orderedDaysAgo: 10 }],
  },
  { // 9. En reparación y ATRASADA (más días de los permitidos)
    customer: 'levante', tool: 'levante-bosch-gbh', fault: 'Pierde aceite por la cabeza.', visual: 'Cabeza con restos de grasa y arañazos.', accessories: 'Maletín',
    steps: [['RECIBIDO', 25, 'rec'], ['EN_REVISION', 24, 'tec'], ['PRESUPUESTO_PENDIENTE_APROBACION', 22, 'tec'], ['PRESUPUESTO_APROBADO', 21, 'cli'], ['EN_REPARACION', 12, 'tec', 'Repuestos recibidos']],
    quote: { status: 'APROBADO', sentDaysAgo: 22, validDays: 15, items: [['PART', 'Kit de juntas y retenes', 1, 24.8], ['LABOR', 'Mano de obra', 2.5, 30]], decision: { value: 'APPROVE', daysAgo: 21 } },
    parts: [{ description: 'Kit de juntas y retenes', supplier: 'Bosch', quantity: 1, cost: 17.6, price: 24.8, status: 'RECIBIDO', orderedDaysAgo: 20, receivedDaysAgo: 13 }],
  },
  { // 10. Garantía real: sin presupuesto
    customer: 'sergio', tool: 'sergio-makita-df', fault: 'El gatillo no responde. Comprado hace 4 meses.', visual: 'Impecable.', accessories: 'Batería, cargador y maletín',
    inWarranty: true, requiresQuote: false, accountingReceipt: 'GAR-2026-0412',
    steps: [['RECIBIDO', 6, 'rec'], ['EN_REVISION', 5, 'tec'], ['EN_REPARACION', 4, 'tec', 'Garantía confirmada con la marca']],
    diagnoses: [['Interruptor defectuoso. Cubierto por la garantía de Makita.', true, 5]],
  },
  { // 11. Reparada
    customer: 'martinez', tool: 'martinez-metabo-w', fault: 'No gira al accionar el interruptor.', visual: 'Cable con cinta aislante.', accessories: 'Cable',
    steps: [['RECIBIDO', 11, 'rec'], ['EN_REVISION', 10, 'tec'], ['PRESUPUESTO_PENDIENTE_APROBACION', 9, 'tec'], ['PRESUPUESTO_APROBADO', 8, 'cli'], ['EN_REPARACION', 7, 'tec'], ['REPARADO', 1, 'tec', 'Probada y lista']],
    quote: { status: 'APROBADO', sentDaysAgo: 9, validDays: 15, items: [['PART', 'Interruptor', 1, 12.5], ['PART', 'Cable de red', 1, 9.9], ['LABOR', 'Mano de obra', 1, 30]], decision: { value: 'APPROVE', daysAgo: 8 } },
    parts: [{ description: 'Interruptor W 750', supplier: 'Metabo', quantity: 1, cost: 8.4, price: 12.5, status: 'INSTALADO', orderedDaysAgo: 8, receivedDaysAgo: 7 }],
  },
  { // 12. Lista para retirar
    customer: 'juan', tool: 'juan-stihl-ms170', fault: 'No arranca en frío.', visual: 'Cadena sin filo, depósito sucio.', accessories: 'Funda de la espada',
    steps: [['RECIBIDO', 10, 'rec'], ['EN_REVISION', 9, 'tec'], ['PRESUPUESTO_PENDIENTE_APROBACION', 8, 'tec'], ['PRESUPUESTO_APROBADO', 7, 'cli'], ['EN_REPARACION', 6, 'tec'], ['REPARADO', 3, 'tec'], ['LISTO_PARA_RETIRAR', 2, 'rec', 'Avisado el cliente']],
    quote: { status: 'APROBADO', sentDaysAgo: 8, validDays: 15, items: [['PART', 'Carburador', 1, 38], ['OTHER', 'Afilado de cadena', 1, 8], ['LABOR', 'Mano de obra', 1, 30]], decision: { value: 'APPROVE', daysAgo: 7 } },
  },
  { // 13. Entregada (histórico)
    customer: 'juan', tool: 'juan-bosch-gsr', fault: 'La batería no carga.', visual: 'Pequeño golpe en la base.', accessories: 'Cargador',
    accountingReceipt: 'ALB-2026-0188',
    steps: [['RECIBIDO', 50, 'rec'], ['EN_REVISION', 49, 'tec'], ['PRESUPUESTO_PENDIENTE_APROBACION', 47, 'tec'], ['PRESUPUESTO_APROBADO', 46, 'cli'], ['EN_REPARACION', 45, 'tec'], ['REPARADO', 42, 'tec'], ['LISTO_PARA_RETIRAR', 41, 'rec'], ['ENTREGADO', 38, 'rec', 'Entregada y cobrada']],
    quote: { status: 'APROBADO', sentDaysAgo: 47, validDays: 15, items: [['PART', 'Pack de baterías 2 Ah', 1, 45], ['LABOR', 'Mano de obra', 0.5, 30]], decision: { value: 'APPROVE', daysAgo: 46 } },
  },
  { // 14. Cancelada
    customer: 'levante', tool: 'levante-stihl-ms261', fault: 'Consume demasiado combustible.', visual: 'Con restos de barro.', accessories: 'Sin accesorios',
    steps: [['RECIBIDO', 20, 'rec'], ['EN_REVISION', 19, 'tec'], ['CANCELADO', 17, 'rec', 'El cliente decide llevarla a otro taller']],
  },
  { // 15. Pedido web SOLICITADA sin garantía (otro cliente sin cuenta)
    customer: 'pilar', tool: 'pilar-metabo-bs', fault: 'No gira hacia atrás.', visual: 'Pendiente de registrar al recibir la herramienta',
    web: true,
    steps: [['SOLICITADA', 0, 'sys', 'Solicitud desde la web pública']],
  },
];

// ---------- clientes y herramientas ----------

type CustomerSeed = { key: string; name: string; taxId: string; slug: string; phone: string; address: string; account?: { first: string; last: string; slug: string } }
const CUSTOMERS: CustomerSeed[] = [
  { key: 'juan', name: 'Juan Pérez Soler', taxId: '52345678Z', slug: 'juan.perez', phone: '600 111 222', address: 'C/ Colón 12, 46004 Valencia', account: { first: 'Juan', last: 'Pérez', slug: 'cliente.demo' } },
  { key: 'martinez', name: 'Talleres Martínez S.L.', taxId: 'B46123457', slug: 'talleres.martinez', phone: '961 234 567', address: 'Pol. Ind. Fuente del Jarro, nave 8, Paterna', account: { first: 'Rosa', last: 'Martínez', slug: 'martinez' } },
  { key: 'levante', name: 'Construcciones Levante S.L.', taxId: 'B46987654', slug: 'compras.levante', phone: '963 456 789', address: 'Av. del Puerto 120, 46023 Valencia' },
  { key: 'sergio', name: 'Sergio Navarro Ibáñez', taxId: '73456789K', slug: 'sergio.navarro', phone: '622 333 444', address: 'C/ Mayor 5, Sagunto' },
  { key: 'pilar', name: 'Pilar Domingo Alcalá', taxId: '29876543R', slug: 'pilar.domingo', phone: '655 777 888', address: 'C/ San Vicente 88, Valencia' },
];

type ToolSeed = { key: string; customer: string; brand: string; model: string; type: string; serial: string; purchasedDaysAgo: number; warrantyMonths?: number; invoice?: 'pdf' | 'png' }
const TOOLS: ToolSeed[] = [
  { key: 'juan-bosch-gsb', customer: 'juan', brand: 'Bosch', type: 'Taladro', model: 'GSB 18V-55', serial: 'BSH-4471-0921', purchasedDaysAgo: 300, warrantyMonths: 36, invoice: 'pdf' },
  { key: 'juan-makita-hp', customer: 'juan', brand: 'Makita', type: 'Taladro', model: 'HP457D', serial: 'MK-HP-88213', purchasedDaysAgo: 700, warrantyMonths: 24 },
  { key: 'juan-dewalt-dcd', customer: 'juan', brand: 'DeWalt', type: 'Taladro', model: 'DCD791', serial: 'DW-791-30455', purchasedDaysAgo: 1200 },
  { key: 'juan-stihl-ms170', customer: 'juan', brand: 'Stihl', type: 'Motosierra', model: 'MS 170', serial: 'STL-170-77120', purchasedDaysAgo: 520, warrantyMonths: 24, invoice: 'png' },
  { key: 'juan-bosch-gsr', customer: 'juan', brand: 'Bosch', type: 'Atornillador', model: 'GSR 12V-15', serial: 'BSH-1215-5530', purchasedDaysAgo: 900 },
  { key: 'martinez-dewalt-sierra', customer: 'martinez', brand: 'DeWalt', type: 'Sierra circular', model: 'DWE575', serial: 'DW-575-90112', purchasedDaysAgo: 400, warrantyMonths: 36 },
  { key: 'martinez-bosch-gws', customer: 'martinez', brand: 'Bosch', type: 'Amoladora', model: 'GWS 7-125', serial: 'BSH-7125-2201', purchasedDaysAgo: 650 },
  { key: 'martinez-metabo-w', customer: 'martinez', brand: 'Metabo', type: 'Amoladora', model: 'W 750-125', serial: 'MTB-750-6610', purchasedDaysAgo: 800, invoice: 'pdf' },
  { key: 'levante-makita-ga', customer: 'levante', brand: 'Makita', type: 'Amoladora', model: 'GA5030', serial: 'MK-GA-10442', purchasedDaysAgo: 450, warrantyMonths: 24 },
  { key: 'levante-hilti-sf', customer: 'levante', brand: 'Hilti', type: 'Taladro', model: 'SF 6H-A22', serial: 'HLT-SF-33019', purchasedDaysAgo: 200, warrantyMonths: 36, invoice: 'pdf' },
  { key: 'levante-bosch-gbh', customer: 'levante', brand: 'Bosch', type: 'Martillo perforador', model: 'GBH 2-26 DRE', serial: 'BSH-226-1140', purchasedDaysAgo: 1000 },
  { key: 'levante-stihl-ms261', customer: 'levante', brand: 'Stihl', type: 'Motosierra', model: 'MS 261', serial: 'STL-261-40876', purchasedDaysAgo: 600 },
  { key: 'sergio-hilti-te6', customer: 'sergio', brand: 'Hilti', type: 'Martillo perforador', model: 'TE 6-A22', serial: 'HLT-TE6-91200', purchasedDaysAgo: 150, warrantyMonths: 36, invoice: 'pdf' },
  { key: 'sergio-makita-df', customer: 'sergio', brand: 'Makita', type: 'Atornillador', model: 'DF333D', serial: 'MK-DF-55120', purchasedDaysAgo: 120, warrantyMonths: 24, invoice: 'png' },
  { key: 'pilar-metabo-bs', customer: 'pilar', brand: 'Metabo', type: 'Atornillador', model: 'BS 18 LT', serial: 'MTB-BS-20987', purchasedDaysAgo: 330 },
];

// ---------- carga ----------

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('seed:demo no se ejecuta en producción');
  const reset = process.argv.includes('--reset');
  console.log(`Base de datos: ${(process.env.DATABASE_URL ?? '').replace(/\/\/[^@]*@/, '//***@')}`);

  await seedRolesAndPermissions(prisma);
  if (reset) await resetDemo();
  else if (await prisma.user.findUnique({ where: { email: email('recepcion') } })) {
    console.log('Los datos demo ya existen. Usa `npm run seed:demo -- --reset` para recrearlos.');
    return;
  }

  const roles = Object.fromEntries((await prisma.role.findMany()).map((r) => [r.name, r.id]));
  const staffHash = await hashPassword(STAFF_PASSWORD);
  const clientHash = await hashPassword(CLIENT_PASSWORD);
  const mkUser = (slug: string, first: string, last: string, role: string, hash: string, customerId?: number) =>
    prisma.user.create({ data: { email: email(slug), firstName: first, lastName: last, roleId: roles[role], passwordHash: hash, status: 'ACTIVE', emailVerifiedAt: new Date(), customerId } });

  const rec = await mkUser('recepcion', 'Laura', 'Gómez', 'RECEPCION', staffHash);
  const tec = await mkUser('tecnico', 'Carlos', 'Ruiz', 'TECNICO', staffHash);
  await mkUser('tecnico2', 'Marta', 'Soler', 'TECNICO', staffHash);
  await mkUser('admin', 'Andrés', 'Vidal', 'ADMIN', staffHash);

  const catalog = await seedCatalog();

  const customers = new Map<string, { id: number; accountId?: number }>();
  for (const c of CUSTOMERS) {
    const row = await prisma.customer.create({ data: { name: c.name, taxId: c.taxId, email: email(c.slug), phone: c.phone, address: c.address } });
    const account = c.account ? await mkUser(c.account.slug, c.account.first, c.account.last, 'CLIENTE', clientHash, row.id) : undefined;
    customers.set(c.key, { id: row.id, accountId: account?.id });
  }

  const tools = new Map<string, { id: number; customerId: number }>();
  let invoices = 0;
  for (const t of TOOLS) {
    const customerId = customers.get(t.customer)!.id;
    const purchase = ago(t.purchasedDaysAgo);
    const warrantyEnd = t.warrantyMonths ? new Date(Date.UTC(purchase.getUTCFullYear(), purchase.getUTCMonth() + t.warrantyMonths, purchase.getUTCDate())) : null;
    const row = await prisma.tool.create({
      data: { customerId, type: t.type, brand: t.brand, model: t.model, serialNumber: t.serial, modelId: catalog.get(`${t.brand}|${t.model}`) ?? null, purchaseDate: dateOnly(purchase), warrantyExpiresAt: warrantyEnd },
    });
    tools.set(t.key, { id: row.id, customerId });
    if (t.invoice) {
      const data = t.invoice === 'pdf'
        ? pdf([`FACTURA ${String(1000 + invoices * 37)}`, `Cliente: ${CUSTOMERS.find((c) => c.key === t.customer)!.name}`, `${t.brand} ${t.model} · N/S ${t.serial}`, `Fecha: ${dateOnly(purchase).toISOString().slice(0, 10)}`, 'Documento de ejemplo (demo)'])
        : png(320, 220, [235, 235, 225]);
      const key = await storage.save(data, t.invoice);
      await prisma.toolInvoice.create({ data: { toolId: row.id, filename: `factura-${t.brand.toLowerCase()}-${t.model.replace(/\s+/g, '')}.${t.invoice}`, storageKey: key, mime: t.invoice === 'pdf' ? 'application/pdf' : 'image/png', size: data.length, uploadedById: rec.id } });
      invoices++;
    }
  }

  let repairs = 0;
  for (const s of SCENARIOS) {
    const cust = customers.get(s.customer)!;
    const tool = tools.get(s.tool)!;
    const staffId = (who: Who) => (who === 'rec' ? rec.id : who === 'tec' ? tec.id : who === 'cli' ? cust.accountId ?? null : null);
    const origin = (who: Who): HistoryOrigin => (who === 'cli' ? 'CUSTOMER_PORTAL' : who === 'sys' ? 'SYSTEM' : 'STAFF');
    const first = s.steps[0];
    const requested = first[0] === 'SOLICITADA';

    const repair = await prisma.$transaction(async (tx) => {
      const r = await tx.repair.create({
        data: {
          number: await nextNumber(tx), customerId: cust.id, toolId: tool.id, receivedAt: ago(first[1]), declaredFault: s.fault, visualState: s.visual,
          accessories: s.accessories ?? null, notes: s.notes ?? null, inWarranty: !!s.inWarranty, warrantyClaimed: !!s.warrantyClaimed,
          requiresQuote: s.requiresQuote ?? true, accountingReceipt: s.accountingReceipt ?? null, status: s.steps.at(-1)![0],
          receivedById: requested ? (s.web ? null : cust.accountId ?? null) : rec.id,
        },
      });
      let from: RepairStatus | null = null;
      for (const [to, d, who, comment] of s.steps) {
        await tx.repairStatusHistory.create({ data: { repairId: r.id, fromStatus: from, toStatus: to, userId: staffId(who), comment: comment ?? null, origin: origin(who), createdAt: ago(d) } });
        from = to;
      }
      return r;
    });
    repairs++;

    for (const [text, visible, d] of s.diagnoses ?? []) {
      await prisma.diagnosis.create({ data: { repairId: repair.id, text, visibleToCustomer: visible, authorId: tec.id, createdAt: ago(d) } });
    }

    if (s.quote) {
      const q = s.quote;
      const totals = computeTotals(q.items.map(([, , quantity, unitPrice]) => ({ quantity, unitPrice, taxRate: 21 })));
      const sentAt = q.sentDaysAgo !== undefined ? ago(q.sentDaysAgo) : null;
      const quote = await prisma.quote.create({ data: { repairId: repair.id, currentVersion: 1, createdAt: ago((q.sentDaysAgo ?? 1) + 1) } });
      const version = await prisma.quoteVersion.create({
        data: {
          quoteId: quote.id, version: 1, status: q.status, notes: q.notes ?? null, subtotal: totals.subtotal, taxTotal: totals.taxTotal, total: totals.total,
          sentAt, validUntil: sentAt ? new Date(sentAt.getTime() + (q.validDays ?? 15) * DAY) : null, sentById: sentAt ? tec.id : null, createdById: tec.id, createdAt: ago((q.sentDaysAgo ?? 1) + 1),
          items: { create: q.items.map(([type, description, quantity, unitPrice], i) => ({ position: i + 1, type, description, quantity, unitPrice, taxRate: 21, lineNet: totals.lines[i].lineNet, lineTax: totals.lines[i].lineTax })) },
        },
      });
      if (q.decision) {
        await prisma.quoteApproval.create({
          data: { versionId: version.id, decision: q.decision.value === 'APPROVE' ? 'APROBADO' : 'RECHAZADO', decidedAt: ago(q.decision.daysAgo), origin: 'CUSTOMER_PORTAL', ip: '127.0.0.1', userAgent: 'demo', userId: cust.accountId ?? null, comment: q.decision.comment ?? null },
        });
      }
    }

    for (const p of s.parts ?? []) {
      await prisma.repairSparePart.create({
        data: {
          repairId: repair.id, code: p.code ?? null, description: p.description, supplier: p.supplier, quantity: p.quantity, cost: p.cost, price: p.price, status: p.status,
          orderedAt: p.orderedDaysAgo !== undefined ? dateOnly(ago(p.orderedDaysAgo)) : null, receivedAt: p.receivedDaysAgo !== undefined ? dateOnly(ago(p.receivedDaysAgo)) : null, createdById: tec.id,
        },
      });
    }

    if (s.photo) {
      const data = png(320, 220, s.photo.color);
      await prisma.attachment.create({ data: { repairId: repair.id, filename: s.photo.name, storageKey: await storage.save(data, 'png'), mime: 'image/png', size: data.length, uploadedById: tec.id, visibleToCustomer: s.photo.visible } });
    }
    await prisma.auditLog.create({ data: { action: requested ? 'REPAIR_REQUESTED' : 'REPAIR_CREATED', entity: 'Repair', entityId: String(repair.id), userId: requested ? null : rec.id, data: { number: repair.number, demo: true } } });
  }

  console.log(`
Datos demo creados: 4 usuarios de personal, ${CUSTOMERS.length} clientes (2 con cuenta del portal), ${TOOLS.length} herramientas (${invoices} con factura), ${repairs} reparaciones en todos los estados.

  Personal (contraseña ${STAFF_PASSWORD})
    ${email('admin').padEnd(32)} ADMIN
    ${email('recepcion').padEnd(32)} RECEPCION
    ${email('tecnico').padEnd(32)} TECNICO   (también ${email('tecnico2')})

  Clientes del portal (contraseña ${CLIENT_PASSWORD})
    ${email('cliente.demo').padEnd(32)} Juan Pérez Soler: tiene un presupuesto por aprobar, una reparación para retirar, un pedido solicitado...
    ${email('martinez').padEnd(32)} Talleres Martínez S.L.

  Otros clientes (sin cuenta): ${CUSTOMERS.filter((c) => !c.account).map((c) => c.name).join(', ')}
`);
}

main()
  .catch((e) => {
    console.error(e.message ?? e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
