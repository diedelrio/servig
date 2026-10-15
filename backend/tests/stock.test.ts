import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';

vi.mock('../src/lib/email.js', () => ({ sendEmail: vi.fn(async () => true) }));

const { app } = await import('../src/app.js');
const { prisma } = await import('../src/lib/prisma.js');
const { hashPassword } = await import('../src/lib/security.js');
const { cleanup } = await import('./cleanup.js');
const core = await import('../src/modules/stock/core.js');

let server: Server;
let base: string;
const PW = 'ClaveSegura123';
const DOMAIN = '@stock.local';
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
  const u = await prisma.user.create({ data: { email, firstName: 'T', lastName: role, roleId: r.id, passwordHash: await hashPassword(PW), status: 'ACTIVE', emailVerifiedAt: new Date() } });
  const login = await api('/api/auth/login', { method: 'POST', body: { email, password: PW } });
  return { token: login.json.accessToken as string, id: u.id };
}

let admin: { token: string; id: number }, tech: { token: string; id: number };
let partId: number, productId: number, repairIds: number[] = [];
const mv = (kind: string, id: number, body: object, auth = admin.token) => api(`/api/stock/${kind}/${id}/movements`, { method: 'POST', auth, body });

beforeAll(async () => {
  await new Promise<void>((r) => { server = app.listen(0, () => r()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  admin = await userWith('ADMIN');
  tech = await userWith('TECNICO');
  const b = await prisma.brand.create({ data: { name: `Tstmarca ${RUN}`, nameKey: `tstmarca ${RUN.toLowerCase()}` } });
  partId = (await prisma.sparePart.create({ data: { material: `TSTST-${RUN}-P`, nameEs: 'Pieza stock', brandName: b.name, brandId: b.id, price: '10.00' } })).id;
  productId = (await prisma.product.create({ data: { code: `TSTST-${RUN}-Q`, name: 'Producto stock', brandName: b.name, brandId: b.id, price: '20.00' } })).id;
});
afterAll(async () => {
  await prisma.repairSparePart.deleteMany({ where: { sparePartId: partId } });
  await prisma.repair.deleteMany({ where: { id: { in: repairIds } } });
  await prisma.stockMovement.deleteMany({ where: { OR: [{ sparePartId: partId }, { productId }] } });
  await prisma.sparePartStock.deleteMany({ where: { sparePartId: partId } });
  await prisma.productStock.deleteMany({ where: { productId } });
  await prisma.sparePart.deleteMany({ where: { id: partId } });
  await prisma.product.deleteMany({ where: { id: productId } });
  await cleanup(prisma, DOMAIN);
  await prisma.brand.deleteMany({ where: { nameKey: `tstmarca ${RUN.toLowerCase()}` } });
  await new Promise<void>((r) => server.close(() => r()));
  await prisma.$disconnect();
});

describe('Stock: movimientos manuales', () => {
  it('entrada, salida y consulta; el libro anota cada movimiento con su saldo', async () => {
    expect((await mv('parts', partId, { type: 'ENTRADA', quantity: 10, reason: 'Albarán 1' })).json).toMatchObject({ onHand: 10, reserved: 0, available: 10 });
    expect((await mv('parts', partId, { type: 'SALIDA', quantity: 3, reason: 'Venta mostrador' })).json).toMatchObject({ onHand: 7, available: 7 });
    const m = await api(`/api/stock/parts/${partId}/movements`, { auth: tech.token });
    expect(m.json.map((x: { kind: string; quantity: number; balanceAfter: number }) => [x.kind, x.quantity, x.balanceAfter])).toEqual([['SALIDA', -3, 7], ['ENTRADA', 10, 10]]);
    expect(m.json[0].userName).toBe('T ADMIN');
  });
  it('no deja sacar más de lo que hay ni cantidades inválidas', async () => {
    expect((await mv('parts', partId, { type: 'SALIDA', quantity: 100 })).status).toBe(409);
    expect((await mv('parts', partId, { type: 'ENTRADA', quantity: 0 })).status).toBe(400);
    expect((await mv('parts', partId, { type: 'ENTRADA', quantity: 1.5 })).status).toBe(400);
    expect((await mv('parts', partId, { type: 'AJUSTE', quantity: 5 })).status).toBe(400); // pide motivo
  });
  it('solo se puede sacar lo disponible: lo reservado queda protegido', async () => {
    await prisma.$transaction((tx) => core.reserve(tx, 'PARTS', partId, 5));
    const r = await mv('parts', partId, { type: 'SALIDA', quantity: 3 });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('STOCK_RESERVED');
    expect((await mv('parts', partId, { type: 'SALIDA', quantity: 2 })).json).toMatchObject({ onHand: 5, reserved: 5, available: 0 });
    await prisma.$transaction((tx) => core.release(tx, 'PARTS', partId, 5));
  });
  it('permisos: el técnico consulta pero no mueve; la lista ofrece filtros', async () => {
    expect((await mv('parts', partId, { type: 'ENTRADA', quantity: 1 }, tech.token)).status).toBe(403);
    expect((await api(`/api/stock/parts?q=${partId ? 'Pieza stock' : ''}`, { auth: tech.token })).json.items[0]).toMatchObject({ id: partId, onHand: 5 });
    await api(`/api/stock/parts/${partId}`, { method: 'PATCH', auth: admin.token, body: { minimum: 5, location: 'Estante A' } });
    const low = await api('/api/stock/parts?filter=low', { auth: admin.token });
    expect(low.json.items.map((i: { id: number }) => i.id)).toContain(partId);
  });
});

describe('Stock: reservas', () => {
  it('dos reservas simultáneas no pueden reservar la misma unidad', async () => {
    await mv('products', productId, { type: 'ENTRADA', quantity: 3 });
    const got = await Promise.all([1, 2, 3, 4].map(() => prisma.$transaction((tx) => core.reserve(tx, 'PRODUCTS', productId, 1))));
    expect(got.reduce((a, b) => a + b, 0)).toBe(3);
    const s = await prisma.productStock.findUniqueOrThrow({ where: { productId } });
    expect(s).toMatchObject({ onHand: 3, reserved: 3 });
    await prisma.$transaction((tx) => core.release(tx, 'PRODUCTS', productId, 3));
  });
  it('la base impide dejar el stock negativo o reservar más de lo que hay', async () => {
    await expect(prisma.$executeRaw`UPDATE "ProductStock" SET "reserved" = "onHand" + 1 WHERE "productId" = ${productId}`).rejects.toThrow();
  });
});

describe('Stock: repuestos esperados, entrada e inventario', () => {
  async function waitingLine(qty: number) {
    const cust = await prisma.customer.create({ data: { name: 'Cliente stock', email: uniq('c') } });
    const tool = await prisma.tool.create({ data: { customerId: cust.id, type: 'Taladro', brand: 'X', model: 'Y' } });
    const repair = await prisma.repair.create({ data: { number: `T-${RUN}-${Math.random().toString(36).slice(2, 7)}`, customerId: cust.id, toolId: tool.id, receivedById: admin.id, status: 'PEDIDO_REPUESTOS_MARCA', declaredFault: 'x', visualState: 'ok' } });
    repairIds.push(repair.id);
    return prisma.repairSparePart.create({ data: { repairId: repair.id, sparePartId: partId, description: 'Pieza', quantity: qty, cost: '0', price: '10', status: 'SOLICITADO', createdById: admin.id } });
  }
  it('al entrar stock se cubren por orden las líneas que esperaban, completas y sin saltarse el turno', async () => {
    await mv('parts', partId, { type: 'AJUSTE', quantity: 0, reason: 'Inventario a cero' });
    const a = await waitingLine(2), b = await waitingLine(5), c = await waitingLine(1);
    const r = await mv('parts', partId, { type: 'ENTRADA', quantity: 4 });
    expect(r.json).toMatchObject({ onHand: 4, reserved: 2, available: 2 });
    const st = async (id: number) => (await prisma.repairSparePart.findUniqueOrThrow({ where: { id } }));
    expect(await st(a.id)).toMatchObject({ status: 'RECIBIDO', stockReserved: true });
    expect(await st(b.id)).toMatchObject({ status: 'SOLICITADO', stockReserved: false });
    expect(await st(c.id)).toMatchObject({ status: 'SOLICITADO', stockReserved: false }); // no se cuela delante de la 2.ª
    expect(r.json.affectedRepairs).toEqual([a.repairId]);
    // llega el resto
    const r2 = await mv('parts', partId, { type: 'ENTRADA', quantity: 4 });
    expect(r2.json).toMatchObject({ onHand: 8, reserved: 8 });
    expect(await st(c.id)).toMatchObject({ status: 'RECIBIDO' });
  });
  it('un inventario por debajo de lo reservado libera reservas (las más recientes primero) y vuelven a quedar pendientes', async () => {
    const lines = await prisma.repairSparePart.findMany({ where: { sparePartId: partId }, orderBy: { id: 'asc' } });
    const r = await mv('parts', partId, { type: 'AJUSTE', quantity: 6, reason: 'Inventario: faltan 2' });
    expect(r.json).toMatchObject({ onHand: 6, reserved: 2 + 0, available: 4 - 0 });
    const after = await prisma.repairSparePart.findMany({ where: { sparePartId: partId }, orderBy: { id: 'asc' } });
    expect(after.map((l) => l.stockReserved)).toEqual([true, false, false]);
    expect(after[2].status).toBe('SOLICITADO');
    expect(lines).toHaveLength(3);
  });
});

describe('Stock: inactivar', () => {
  it('no se inactiva con reservas ni con reparaciones esperándolo; sí cuando no hay nada', async () => {
    const r = await api(`/api/stock/parts/${partId}/active`, { method: 'POST', auth: admin.token, body: { active: false } });
    expect(r.status).toBe(409);
    expect((await api(`/api/stock/products/${productId}/active`, { method: 'POST', auth: admin.token, body: { active: false } })).json.active).toBe(false);
    expect((await mv('products', productId, { type: 'ENTRADA', quantity: 1 })).status).toBe(409); // inactivo: no recibe entradas
    expect((await api(`/api/stock/products/${productId}/active`, { method: 'POST', auth: admin.token, body: { active: true } })).json.active).toBe(true);
  });
});
