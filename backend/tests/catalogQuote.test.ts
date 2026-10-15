import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';

vi.mock('../src/lib/email.js', () => ({ sendEmail: vi.fn(async () => true) }));

const { cleanup } = await import('./cleanup.js');
const { app } = await import('../src/app.js');
const { prisma } = await import('../src/lib/prisma.js');
const { hashPassword } = await import('../src/lib/security.js');
const { invalidateSettings } = await import('../src/lib/settings.js');

let server: Server;
let base: string;
const PW = 'ClaveSegura123';
const DOMAIN = '@catq.local';
const RUN = Math.random().toString(36).slice(2, 7).toUpperCase();
const uniq = (p: string) => `test-${p}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}${DOMAIN}`;

async function api(path: string, opts: { method?: string; body?: object; auth?: string } = {}) {
  const res = await fetch(base + path, {
    method: opts.method ?? 'GET',
    headers: { 'content-type': 'application/json', ...(opts.auth ? { authorization: `Bearer ${opts.auth}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function userWith(role: string, email = uniq(role.toLowerCase())) {
  const r = await prisma.role.findUniqueOrThrow({ where: { name: role } });
  const u = await prisma.user.create({ data: { email, firstName: 'T', lastName: role, roleId: r.id, passwordHash: await hashPassword(PW), status: 'ACTIVE', emailVerifiedAt: new Date() } });
  const login = await api('/api/auth/login', { method: 'POST', body: { email, password: PW } });
  return { id: u.id, token: login.json.accessToken as string };
}
type Staff = Awaited<ReturnType<typeof userWith>>;
let rec: Staff, tec: Staff, adm: Staff;
let partA: number, partB: number, partC: number, product: number;
const repairIds: number[] = [];
const created: { parts: number[]; products: number[] } = { parts: [], products: [] };

async function makePart(suffix: string, price: string, onHand: number) {
  const b = await prisma.brand.upsert({ where: { nameKey: `tstmarca ${RUN.toLowerCase()}` }, update: {}, create: { name: `Tstmarca ${RUN}`, nameKey: `tstmarca ${RUN.toLowerCase()}` } });
  const p = await prisma.sparePart.create({ data: { material: `TSTCQ-${RUN}-${suffix}`, nameEs: `Pieza ${suffix}`, brandName: b.name, brandId: b.id, price } });
  created.parts.push(p.id);
  if (onHand) await prisma.sparePartStock.create({ data: { sparePartId: p.id, onHand } });
  return p.id;
}
const stockOf = (id: number) => prisma.sparePartStock.findUnique({ where: { sparePartId: id } });
const go = (id: number, to: string, who: Staff, comment?: string) => api(`/api/repairs/${id}/transition`, { method: 'POST', auth: who.token, body: { to, comment } });
const statusOf = async (id: number) => (await prisma.repair.findUniqueOrThrow({ where: { id } })).status;

/** Reparación en revisión de un cliente con cuenta (para aprobar por el portal). */
async function inReview() {
  const email = uniq('cli');
  const account = await userWith('CLIENTE', email);
  const c = await api('/api/customers', { method: 'POST', auth: rec.token, body: { name: 'Ana', email, phone: '600123456', address: { line1: 'Calle 1', postalCode: '46001', city: 'Valencia' } } });
  const t = await api('/api/tools', { method: 'POST', auth: rec.token, body: { customerId: c.json.id, type: 'Taladro', brand: 'Bosch', model: 'AP1' } });
  const r = await api('/api/repairs', { method: 'POST', auth: rec.token, body: { toolId: t.json.id, declaredFault: 'No gira', visualState: 'Ok' } });
  repairIds.push(r.json.id);
  await go(r.json.id, 'EN_REVISION', tec);
  return { id: r.json.id as number, client: account.token };
}
const putQuote = (id: number, items: object[]) => api(`/api/repairs/${id}/quote`, { method: 'PUT', auth: tec.token, body: { items } });
async function approved(items: object[]) {
  const r = await inReview();
  expect((await putQuote(r.id, items)).status).toBe(200);
  expect((await api(`/api/repairs/${r.id}/quote/send`, { method: 'POST', auth: tec.token })).status).toBe(200);
  const d = await api(`/api/portal/repairs/${r.id}/quote/decision`, { method: 'POST', auth: r.client, body: { decision: 'APPROVE' } });
  expect(d.status).toBe(200);
  return r;
}

beforeAll(async () => {
  await new Promise<void>((r) => { server = app.listen(0, () => r()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  [rec, tec, adm] = await Promise.all([userWith('RECEPCION'), userWith('TECNICO'), userWith('ADMIN')]);
  partA = await makePart('A', '10.00', 5);
  partB = await makePart('B', '20.00', 0);
  partC = await makePart('C', '30.00', 2);
  const b = await prisma.brand.findFirstOrThrow({ where: { nameKey: `tstmarca ${RUN.toLowerCase()}` } });
  product = (await prisma.product.create({ data: { code: `TSTCQ-${RUN}-Q`, name: 'Producto Q', brandName: b.name, brandId: b.id, price: '50.00' } })).id;
  created.products.push(product);
  await prisma.productStock.create({ data: { productId: product, onHand: 2 } });
});
afterAll(async () => {
  await prisma.repairSparePart.deleteMany({ where: { sparePartId: { in: created.parts } } });
  await cleanup(prisma, DOMAIN);
  await prisma.quoteItem.deleteMany({ where: { OR: [{ sparePartId: { in: created.parts } }, { productId: { in: created.products } }] } });
  await prisma.stockMovement.deleteMany({ where: { OR: [{ sparePartId: { in: created.parts } }, { productId: { in: created.products } }] } });
  await prisma.sparePartStock.deleteMany({ where: { sparePartId: { in: created.parts } } });
  await prisma.productStock.deleteMany({ where: { productId: { in: created.products } } });
  await prisma.sparePart.deleteMany({ where: { id: { in: created.parts } } });
  await prisma.product.deleteMany({ where: { id: { in: created.products } } });
  await prisma.brand.deleteMany({ where: { nameKey: `tstmarca ${RUN.toLowerCase()}` } });
  await prisma.settings.deleteMany({ where: { key: 'pricing.pvpIncludesTax' } });
  invalidateSettings();
  server.close();
  await prisma.$disconnect();
});

describe('Presupuesto con la lista de precios', () => {
  it('el precio y la descripción salen de la lista; lo que mande el navegador se ignora', async () => {
    const r = await inReview();
    const q = await putQuote(r.id, [{ type: 'PART', sparePartId: partA, quantity: 2, unitPrice: 0.01, description: 'trampa', taxRate: 21 }, { type: 'PRODUCT', productId: product, quantity: 1, taxRate: 21 }]);
    expect(q.status).toBe(200);
    const [a, p] = q.json.quote.versions[0].items;
    expect(a).toMatchObject({ type: 'PART', unitPrice: '10.00', sparePartId: partA, lineNet: '20.00' });
    expect(a.description).toBe(`TSTCQ-${RUN}-A · Pieza A`);
    expect(p).toMatchObject({ unitPrice: '50.00', productId: product });
    expect(a.stock).toMatchObject({ available: 5, shortage: 0, currentPrice: '10.00' });
  });
  it('un repuesto sin stock se puede presupuestar (se pedirá a la marca) y avisa de la falta', async () => {
    const r = await inReview();
    const q = await putQuote(r.id, [{ type: 'PART', sparePartId: partB, quantity: 3 }]);
    expect(q.status).toBe(200);
    expect(q.json.quote.versions[0].items[0].stock).toMatchObject({ available: 0, shortage: 3 });
  });
  it('un producto sin existencias suficientes bloquea el presupuesto', async () => {
    const r = await inReview();
    const res = await putQuote(r.id, [{ type: 'PRODUCT', productId: product, quantity: 3 }]);
    expect(res.status).toBe(409);
    expect(res.json.code).toBe('INSUFFICIENT_STOCK');
  });
  it('un repuesto exige elegirlo de la lista, y no se aceptan inactivos ni sin precio', async () => {
    const r = await inReview();
    expect((await putQuote(r.id, [{ type: 'PART', description: 'libre', quantity: 1, unitPrice: 5 }])).status).toBe(400);
    expect((await putQuote(r.id, [{ type: 'PART', sparePartId: 999999999, quantity: 1 }])).status).toBe(400);
    expect((await putQuote(r.id, [{ type: 'PART', sparePartId: partA, quantity: 1.5 }])).status).toBe(400);
    await prisma.sparePart.update({ where: { id: partC }, data: { active: false } });
    expect((await putQuote(r.id, [{ type: 'PART', sparePartId: partC, quantity: 1 }])).json.code).toBe('CATALOG_ITEM_INACTIVE');
    await prisma.sparePart.update({ where: { id: partC }, data: { active: true, price: null } });
    expect((await putQuote(r.id, [{ type: 'PART', sparePartId: partC, quantity: 1 }])).json.code).toBe('CATALOG_ITEM_NO_PRICE');
    await prisma.sparePart.update({ where: { id: partC }, data: { price: '30.00' } });
  });
  it('si el PVP de la lista incluye IVA, se descuenta de la línea y el cliente paga el PVP', async () => {
    await prisma.settings.upsert({ where: { key: 'pricing.pvpIncludesTax' }, update: { value: '1' }, create: { key: 'pricing.pvpIncludesTax', value: '1' } });
    invalidateSettings();
    const r = await inReview();
    const q = await putQuote(r.id, [{ type: 'PART', sparePartId: partC, quantity: 1, taxRate: 21 }]);
    expect(q.json.quote.versions[0]).toMatchObject({ total: '30.00', subtotal: '24.79' });
    await prisma.settings.delete({ where: { key: 'pricing.pvpIncludesTax' } });
    invalidateSettings();
  });
});

describe('Aprobación: reserva de stock y pedido de lo que falta', () => {
  it('con todo en stock reserva, queda en «presupuesto aprobado» y se puede reparar; al instalar sale del stock', async () => {
    const r = await approved([{ type: 'LABOR', description: 'Mano de obra', quantity: 1, unitPrice: 40 }, { type: 'PART', sparePartId: partA, quantity: 2 }]);
    expect(await statusOf(r.id)).toBe('PRESUPUESTO_APROBADO');
    expect(await stockOf(partA)).toMatchObject({ onHand: 5, reserved: 2 });
    const parts = await prisma.repairSparePart.findMany({ where: { repairId: r.id } });
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ status: 'RECIBIDO', stockReserved: true, quantity: 2, sparePartId: partA });
    expect(parts[0].price.toFixed(2)).toBe('10.00');
    // no se puede mover a mano salvo instalar o cancelar
    const bad = await api(`/api/spare-parts/${parts[0].id}/status`, { method: 'POST', auth: tec.token, body: { to: 'SOLICITADO' } });
    expect(bad.status).toBe(409);
    expect((await api(`/api/spare-parts/${parts[0].id}`, { method: 'PATCH', auth: tec.token, body: { quantity: 5 } })).json.code).toBe('CATALOG_PART_LOCKED');
    expect((await go(r.id, 'EN_REPARACION', tec)).status).toBe(200);
    const inst = await api(`/api/spare-parts/${parts[0].id}/status`, { method: 'POST', auth: tec.token, body: { to: 'INSTALADO' } });
    expect(inst.status).toBe(200);
    expect(await stockOf(partA)).toMatchObject({ onHand: 3, reserved: 0 });
  });
  it('si falta un repuesto, la reparación pasa sola a «pedido de repuestos» y lo disponible se reserva (línea partida)', async () => {
    const r = await approved([{ type: 'PART', sparePartId: partC, quantity: 5 }, { type: 'PART', sparePartId: partB, quantity: 1 }]);
    expect(await statusOf(r.id)).toBe('PEDIDO_REPUESTOS_MARCA');
    const hist = await prisma.repairStatusHistory.findFirstOrThrow({ where: { repairId: r.id, toStatus: 'PEDIDO_REPUESTOS_MARCA' } });
    expect(hist).toMatchObject({ origin: 'SYSTEM', userId: null });
    const parts = await prisma.repairSparePart.findMany({ where: { repairId: r.id }, orderBy: { id: 'asc' } });
    expect(parts.map((p) => [p.sparePartId, p.quantity, p.status, p.stockReserved])).toEqual([[partC, 2, 'RECIBIDO', true], [partC, 3, 'SOLICITADO', false], [partB, 1, 'SOLICITADO', false]]);
    expect(await stockOf(partC)).toMatchObject({ onHand: 2, reserved: 2 });
    // sin repuestos recibidos todavía, no se puede empezar
    expect((await go(r.id, 'EN_REPARACION', tec)).status).toBe(409);
    // llega el stock: se cubren las líneas y ya se puede empezar
    expect((await api(`/api/stock/parts/${partC}/movements`, { method: 'POST', auth: adm.token, body: { type: 'ENTRADA', quantity: 3 } })).json.affectedRepairs).toEqual([r.id]);
    expect((await api(`/api/stock/parts/${partB}/movements`, { method: 'POST', auth: adm.token, body: { type: 'ENTRADA', quantity: 1 } })).status).toBe(201);
    expect((await go(r.id, 'EN_REPARACION', tec)).status).toBe(200);
    expect(await stockOf(partB)).toMatchObject({ onHand: 1, reserved: 1 });
  });
  it('cancelar la reparación libera las reservas', async () => {
    const before = await stockOf(partA);
    const r = await approved([{ type: 'PART', sparePartId: partA, quantity: 2 }, { type: 'PRODUCT', productId: product, quantity: 2 }]);
    expect(await stockOf(partA)).toMatchObject({ reserved: before!.reserved + 2 });
    expect(await prisma.productStock.findUnique({ where: { productId: product } })).toMatchObject({ onHand: 2, reserved: 2 });
    expect((await go(r.id, 'CANCELADO', adm, 'El cliente se arrepiente')).status).toBe(200);
    expect(await stockOf(partA)).toMatchObject({ reserved: before!.reserved });
    expect(await prisma.productStock.findUnique({ where: { productId: product } })).toMatchObject({ onHand: 2, reserved: 0 });
    expect((await prisma.repairSparePart.findMany({ where: { repairId: r.id } })).every((p) => p.status === 'CANCELADO' && !p.stockReserved)).toBe(true);
  });
  it('un producto reservado sale del stock al entregar la herramienta', async () => {
    const r = await approved([{ type: 'PRODUCT', productId: product, quantity: 1 }]);
    expect(await prisma.productStock.findUnique({ where: { productId: product } })).toMatchObject({ onHand: 2, reserved: 1 });
    for (const [to, who] of [['EN_REPARACION', tec], ['REPARADO', tec], ['LISTO_PARA_RETIRAR', rec], ['ENTREGADO', rec]] as const) expect((await go(r.id, to, who)).status).toBe(200);
    expect(await prisma.productStock.findUnique({ where: { productId: product } })).toMatchObject({ onHand: 1, reserved: 0 });
  });
  it('agregar a mano un repuesto de la lista a una reparación reserva stock y deja lo que falte solicitado', async () => {
    const r = await inReview();
    const res = await api(`/api/repairs/${r.id}/spare-parts`, { method: 'POST', auth: tec.token, body: { sparePartId: partA, quantity: 10 } });
    expect(res.status).toBe(201);
    const parts = await prisma.repairSparePart.findMany({ where: { repairId: r.id }, orderBy: { id: 'asc' } });
    expect(parts.map((p) => [p.status, p.quantity])).toEqual([['RECIBIDO', 3], ['SOLICITADO', 7]]);
    expect((await api(`/api/repairs/${r.id}/spare-parts`, { method: 'POST', auth: tec.token, body: { quantity: 1 } })).status).toBe(400);
  });
});
