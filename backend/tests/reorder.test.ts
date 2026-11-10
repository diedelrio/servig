import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';

vi.mock('../src/lib/email.js', () => ({ sendEmail: vi.fn(async () => true) }));

const { cleanup } = await import('./cleanup.js');
const { app } = await import('../src/app.js');
const { prisma } = await import('../src/lib/prisma.js');
const { hashPassword } = await import('../src/lib/security.js');
const { roundUp } = await import('../src/modules/brandorders/service.js');

let server: Server;
let base: string;
const PW = 'ClaveSegura123';
const DOMAIN = '@reord.local';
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
async function userWith(role: string) {
  const email = uniq(role.toLowerCase());
  const r = await prisma.role.findUniqueOrThrow({ where: { name: role } });
  await prisma.user.create({ data: { email, firstName: 'T', lastName: role, roleId: r.id, passwordHash: await hashPassword(PW), status: 'ACTIVE', emailVerifiedAt: new Date() } });
  return (await api('/api/auth/login', { method: 'POST', body: { email, password: PW } })).json.accessToken as string;
}
let rec: string, tec: string;
let brandId: number, otherBrandId: number;
const partIds: number[] = [];
const P: Record<string, number> = {};

/** Repuesto de la marca de prueba con su stock: disponible = onHand − reserved. */
async function part(key: string, stock: { onHand: number; reserved?: number; minimum: number; orderUnit?: number }, over: object = {}) {
  const p = await prisma.sparePart.create({
    data: { material: `TSTRO-${RUN}-${key}`, nameEs: `Pieza ${key}`, brandName: `Tstreo ${RUN}`, brandId, price: '10.00', ...over, stock: { create: { onHand: stock.onHand, reserved: stock.reserved ?? 0, minimum: stock.minimum, orderUnit: stock.orderUnit ?? 1 } } },
  });
  partIds.push(p.id);
  P[key] = p.id;
  return p.id;
}
const reorder = async (qs = '') => {
  const r = (await api(`/api/brand-orders/reorder?brandId=${brandId}${qs}`, { auth: rec })).json as { items: { sparePartId: number; material: string; suggested: number; covered: boolean; onOrder: number; orders: string[] }[] }[];
  return r.flatMap((g) => g.items);
};
const byKey = (items: { sparePartId: number }[], key: string) => items.find((i) => i.sparePartId === P[key]);
const manual = (lines: object[], extra: object = {}, token = rec) => api('/api/brand-orders/manual', { method: 'POST', auth: token, body: { brandId, lines, ...extra } });

beforeAll(async () => {
  await new Promise<void>((r) => { server = app.listen(0, () => r()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  [rec, tec] = await Promise.all([userWith('RECEPCION'), userWith('TECNICO')]);
  brandId = (await prisma.brand.create({ data: { name: `Tstreo ${RUN}`, nameKey: `tstreo ${RUN.toLowerCase()}` } })).id;
  otherBrandId = (await prisma.brand.create({ data: { name: `Tstotra ${RUN}`, nameKey: `tstotra ${RUN.toLowerCase()}` } })).id;
  await part('A', { onHand: 2, minimum: 5 }); // disponible 2 < 5
  await part('B', { onHand: 5, minimum: 5 }); // disponible 5 = mínimo
  await part('C', { onHand: 8, minimum: 5 }); // por encima: no entra
  await part('D', { onHand: 0, minimum: 0 }); // sin mínimo definido: no entra
  await part('E', { onHand: 0, minimum: 4 }, { active: false }); // inactivo: no entra
  await part('F', { onHand: 0, minimum: 3, orderUnit: 10 }); // se vende en cajas de 10
  await part('G', { onHand: 6, reserved: 3, minimum: 4 }); // disponible 3 (las reservas no cuentan) ≤ 4
});
afterAll(async () => {
  await prisma.brandOrder.deleteMany({ where: { brandId: { in: [brandId, otherBrandId] } } }); // sus líneas caen en cascada
  await prisma.stockMovement.deleteMany({ where: { sparePartId: { in: partIds } } });
  await prisma.sparePartStock.deleteMany({ where: { sparePartId: { in: partIds } } });
  await prisma.sparePart.deleteMany({ where: { id: { in: partIds } } });
  await prisma.brand.deleteMany({ where: { OR: [{ id: { in: [brandId, otherBrandId] } }, { name: { startsWith: `Tstnueva ${RUN}` } }] } });
  await cleanup(prisma, DOMAIN);
  server.close();
  await prisma.$disconnect();
});

describe('reposición manual: qué hay que pedir', () => {
  it('redondea a la unidad mínima de pedido', () => {
    expect(roundUp(4, 1)).toBe(4);
    expect(roundUp(4, 10)).toBe(10);
    expect(roundUp(10, 10)).toBe(10);
    expect(roundUp(11, 10)).toBe(20);
  });
  it('propone los repuestos en el mínimo o por debajo, con lo necesario para quedar por encima', async () => {
    const items = await reorder();
    expect(items.map((i) => i.material).sort()).toEqual([`TSTRO-${RUN}-A`, `TSTRO-${RUN}-B`, `TSTRO-${RUN}-F`, `TSTRO-${RUN}-G`]);
    expect(byKey(items, 'A')).toMatchObject({ available: 2, minimum: 5, suggested: 4 }); // 5 − 2 + 1
    expect(byKey(items, 'B')).toMatchObject({ available: 5, suggested: 1 });
    expect(byKey(items, 'G')).toMatchObject({ available: 3, reserved: 3, suggested: 2 }); // 4 − 3 + 1
    expect(byKey(items, 'F')).toMatchObject({ available: 0, orderUnit: 10, suggested: 10 }); // necesita 4: una caja de 10
  });
  it('«solo por debajo» deja fuera al que está justo en el mínimo', async () => {
    const items = await reorder('&criterion=below');
    expect(byKey(items, 'B')).toBeUndefined();
    expect(byKey(items, 'A')).toBeDefined();
    expect(byKey(items, 'G')).toBeDefined();
  });
  it('filtra por texto y por marca', async () => {
    expect((await reorder('&q=-A')).map((i) => i.material)).toEqual([`TSTRO-${RUN}-A`]);
    const other = (await api(`/api/brand-orders/reorder?brandId=${otherBrandId}`, { auth: rec })).json;
    expect(other).toEqual([]);
  });
  it('el técnico no accede', async () => {
    expect((await api('/api/brand-orders/reorder', { auth: tec })).status).toBe(403);
    expect((await manual([{ sparePartId: P.A, quantity: 4 }], {}, tec)).status).toBe(403);
  });
});

describe('unidad mínima de pedido en el stock', () => {
  it('se define con el mínimo y se valida', async () => {
    const r = await api(`/api/stock/parts/${P.C}`, { method: 'PATCH', auth: rec, body: { minimum: 5, orderUnit: 6 } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ minimum: 5, orderUnit: 6 });
    expect((await api(`/api/stock/parts/${P.C}`, { method: 'PATCH', auth: rec, body: { orderUnit: 0 } })).status).toBe(400);
    expect((await api(`/api/stock/parts/${P.C}`, { method: 'PATCH', auth: rec, body: { orderUnit: 1.5 } })).status).toBe(400);
    await api(`/api/stock/parts/${P.C}`, { method: 'PATCH', auth: rec, body: { orderUnit: 1 } });
  });
});

describe('crear el pedido a mano', () => {
  let orderId: number;
  it('exige cantidades en múltiplos de la unidad de pedido', async () => {
    const bad = await manual([{ sparePartId: P.F, quantity: 5 }]);
    expect(bad.status).toBe(400);
    expect(bad.json.code).toBe('ORDER_UNIT');
    expect(bad.json.error ?? bad.json.message).toContain('de 10 en 10');
    expect(await prisma.brandOrder.count({ where: { brandId } })).toBe(0); // no se creó nada
  });
  it('crea un borrador manual con las líneas elegidas, y no se envía solo', async () => {
    const r = await manual([{ sparePartId: P.A, quantity: 4 }, { sparePartId: P.F, quantity: 10 }], { notes: 'Urgente' });
    expect(r.status).toBe(201);
    orderId = r.json.id;
    expect(r.json).toMatchObject({ status: 'BORRADOR', manual: true, notes: 'Urgente', totalUnits: 14 });
    expect(r.json.number).toMatch(/^PM-\d{4}-\d{4}$/);
    expect(r.json.lines.find((l: { sparePartId: number }) => l.sparePartId === P.F)).toMatchObject({ quantity: 10, orderUnit: 10 });
  });
  it('lo ya pedido se descuenta de la reposición (también el borrador) y se puede ver con «incluir cubiertos»', async () => {
    const items = await reorder();
    expect(byKey(items, 'A')).toBeUndefined(); // 2 + 4 pedidos = 6 > 5
    expect(byKey(items, 'F')).toBeUndefined(); // 0 + 10 > 3
    expect(byKey(items, 'B')).toBeDefined();
    const all = await reorder('&includeCovered=true');
    expect(byKey(all, 'A')).toMatchObject({ covered: true, suggested: 0, onOrder: 4 });
    expect(byKey(all, 'A')!.orders[0]).toMatch(/\(borrador\)/);
  });
  it('un segundo pedido manual de la marca suma al mismo borrador', async () => {
    const r = await manual([{ sparePartId: P.B, quantity: 1 }, { sparePartId: P.A, quantity: 2 }]);
    expect(r.json.id).toBe(orderId);
    expect(r.json.lines).toHaveLength(3);
    expect(r.json.lines.find((l: { sparePartId: number }) => l.sparePartId === P.A).quantity).toBe(6);
  });
  it('las líneas del borrador también respetan la unidad', async () => {
    const line = (await api(`/api/brand-orders/${orderId}`, { auth: rec })).json.lines.find((l: { sparePartId: number }) => l.sparePartId === P.F);
    expect((await api(`/api/brand-orders/${orderId}/lines/${line.id}`, { method: 'PATCH', auth: rec, body: { quantity: 15 } })).json.code).toBe('ORDER_UNIT');
    expect((await api(`/api/brand-orders/${orderId}/lines/${line.id}`, { method: 'PATCH', auth: rec, body: { quantity: 20 } })).status).toBe(200);
    expect((await api(`/api/brand-orders/${orderId}/lines`, { method: 'POST', auth: rec, body: { sparePartId: P.F, quantity: 3 } })).json.code).toBe('ORDER_UNIT');
  });
  it('rechaza repuestos de otra marca, inactivos, repetidos o inexistentes', async () => {
    const foreign = await prisma.sparePart.create({ data: { material: `TSTRO-${RUN}-X`, nameEs: 'Ajena', brandName: `Tstotra ${RUN}`, brandId: otherBrandId, price: '1.00' } });
    partIds.push(foreign.id);
    expect((await manual([{ sparePartId: foreign.id, quantity: 1 }])).json.code).toBe('BRAND_MISMATCH');
    expect((await manual([{ sparePartId: P.E, quantity: 1 }])).json.code).toBe('ITEM_INACTIVE');
    expect((await manual([{ sparePartId: P.A, quantity: 1 }, { sparePartId: P.A, quantity: 1 }])).json.code).toBe('DUPLICATE_LINE');
    expect((await manual([{ sparePartId: 999999999, quantity: 1 }])).status).toBe(404);
    expect((await manual([])).status).toBe(400);
    expect((await manual([{ sparePartId: P.A, quantity: 0 }])).status).toBe(400);
  });
  it('un repuesto sin marca asignada crea la marca por su nombre', async () => {
    const name = `Tstnueva ${RUN}`;
    const orphan = await prisma.sparePart.create({ data: { material: `TSTRO-${RUN}-O`, nameEs: 'Sin marca', brandName: name, price: '1.00' } });
    partIds.push(orphan.id);
    const r = await api('/api/brand-orders/manual', { method: 'POST', auth: rec, body: { brandName: name, lines: [{ sparePartId: orphan.id, quantity: 2 }] } });
    expect(r.status).toBe(201);
    expect(r.json.brand.name).toBe(name);
    expect((await prisma.sparePart.findUniqueOrThrow({ where: { id: orphan.id } })).brandId).toBe(r.json.brand.id);
    await prisma.brandOrder.deleteMany({ where: { brandId: r.json.brand.id } });
  });
});
