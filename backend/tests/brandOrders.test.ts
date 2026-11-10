import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';

const sent: { to: string; type: string; subject: string; html: string }[] = [];
let failMail = false;
vi.mock('../src/lib/email.js', () => ({
  sendEmail: vi.fn(async (m) => {
    if (failMail) return false;
    sent.push(m);
    return true;
  }),
}));

const { cleanup } = await import('./cleanup.js');
const { app } = await import('../src/app.js');
const { prisma } = await import('../src/lib/prisma.js');
const { hashPassword } = await import('../src/lib/security.js');
const { invalidateSettings } = await import('../src/lib/settings.js');
const { runDailyOrders } = await import('../src/modules/brandorders/service.js');

let server: Server;
let base: string;
const PW = 'ClaveSegura123';
const DOMAIN = '@bord.local';
const RUN = Math.random().toString(36).slice(2, 7).toUpperCase();
const BRAND_KEY = `tstmarca ${RUN.toLowerCase()}`;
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
let brandId: number, partX: number, partY: number;
const parts: number[] = [];
const repairIds: number[] = [];

const go = (id: number, to: string, who: Staff, comment?: string) => api(`/api/repairs/${id}/transition`, { method: 'POST', auth: who.token, body: { to, comment } });
const statusOf = async (id: number) => (await prisma.repair.findUniqueOrThrow({ where: { id } })).status;

async function approved(items: object[]) {
  const email = uniq('cli');
  const account = await userWith('CLIENTE', email);
  const c = await api('/api/customers', { method: 'POST', auth: rec.token, body: { name: 'Ana', email, phone: '600123456', address: { line1: 'Calle 1', postalCode: '46001', city: 'Valencia' } } });
  const t = await api('/api/tools', { method: 'POST', auth: rec.token, body: { customerId: c.json.id, type: 'Taladro', brand: 'Bosch', model: 'AP1' } });
  const r = await api('/api/repairs', { method: 'POST', auth: rec.token, body: { toolId: t.json.id, declaredFault: 'No gira', visualState: 'Ok' } });
  const id = r.json.id as number;
  repairIds.push(id);
  await go(id, 'EN_REVISION', tec);
  await api(`/api/repairs/${id}/quote`, { method: 'PUT', auth: tec.token, body: { items } });
  await api(`/api/repairs/${id}/quote/send`, { method: 'POST', auth: tec.token });
  expect((await api(`/api/portal/repairs/${id}/quote/decision`, { method: 'POST', auth: account.token, body: { decision: 'APPROVE' } })).status).toBe(200);
  return id;
}
/** Sólo los pedidos de la marca de este test: otros datos de la base de desarrollo no deben mezclarse. */
const sync = () => api('/api/brand-orders/sync', { method: 'POST', auth: rec.token, body: { brandId } });
const myOrders = () => prisma.brandOrder.findMany({ where: { brandId }, include: { lines: true }, orderBy: { id: 'asc' } });

beforeAll(async () => {
  await new Promise<void>((r) => { server = app.listen(0, () => r()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  [rec, tec, adm] = await Promise.all([userWith('RECEPCION'), userWith('TECNICO'), userWith('ADMIN')]);
  const b = await prisma.brand.create({ data: { name: `Tstmarca ${RUN}`, nameKey: BRAND_KEY } });
  brandId = b.id;
  for (const [k, price] of [['X', '10.00'], ['Y', '20.00']] as const) {
    const p = await prisma.sparePart.create({ data: { material: `TSTBO-${RUN}-${k}`, nameEs: `Pieza ${k}`, ean: `84000${k}`, brandName: b.name, brandId: b.id, price } });
    parts.push(p.id);
  }
  [partX, partY] = parts;
});
afterAll(async () => {
  await prisma.repairSparePart.deleteMany({ where: { sparePartId: { in: parts } } });
  await cleanup(prisma, DOMAIN);
  await prisma.quoteItem.deleteMany({ where: { sparePartId: { in: parts } } });
  await prisma.brandOrder.deleteMany({ where: { brandId } });
  await prisma.stockMovement.deleteMany({ where: { sparePartId: { in: parts } } });
  await prisma.sparePartStock.deleteMany({ where: { sparePartId: { in: parts } } });
  await prisma.sparePart.deleteMany({ where: { id: { in: parts } } });
  await prisma.brand.deleteMany({ where: { id: brandId } });
  await prisma.settings.deleteMany({ where: { key: { in: ['orders.autoSend', 'orders.sendHour'] } } });
  invalidateSettings();
  server.close();
  await prisma.$disconnect();
});

describe('Pedidos a marcas', () => {
  let r1: number, r2: number, orderId: number;

  it('lo que falta de varias reparaciones se consolida en UN pedido en borrador por marca', async () => {
    r1 = await approved([{ type: 'PART', sparePartId: partX, quantity: 2 }, { type: 'PART', sparePartId: partY, quantity: 1 }]);
    r2 = await approved([{ type: 'PART', sparePartId: partX, quantity: 3 }]);
    expect(await statusOf(r1)).toBe('PEDIDO_REPUESTOS_MARCA');
    expect(await statusOf(r2)).toBe('PEDIDO_REPUESTOS_MARCA');
    const pend = await api('/api/brand-orders/pending', { auth: rec.token });
    expect(pend.json.find((b: { brand: string }) => b.brand === `Tstmarca ${RUN}`)).toMatchObject({ units: 6 });
    const res = await sync();
    expect(res.status).toBe(200);
    const orders = await myOrders();
    expect(orders).toHaveLength(1);
    orderId = orders[0].id;
    expect(orders[0].status).toBe('BORRADOR');
    expect(orders[0].number).toMatch(/^PM-\d{4}-\d{4,}$/);
    const x = orders[0].lines.find((l) => l.sparePartId === partX)!;
    expect(x.quantity).toBe(5);
    expect(orders[0].lines.find((l) => l.sparePartId === partY)!.quantity).toBe(1);
    // idempotente: no vuelve a pedir lo ya incluido
    await sync();
    expect((await myOrders())[0].lines.find((l) => l.sparePartId === partX)!.quantity).toBe(5);
  });

  it('no se envía sin correo de la marca; con correo, sale el email y los repuestos pasan a «pedido a marca»', async () => {
    const noMail = await api(`/api/brand-orders/${orderId}/send`, { method: 'POST', auth: rec.token });
    expect(noMail.status).toBe(409);
    expect(noMail.json.code).toBe('BRAND_EMAIL_MISSING');
    expect((await api(`/api/brand-orders/brands/${brandId}/email`, { method: 'PUT', auth: rec.token, body: { orderEmail: 'pedidos@marca.test' } })).status).toBe(403); // solo ADMIN
    expect((await api(`/api/brand-orders/brands/${brandId}/email`, { method: 'PUT', auth: adm.token, body: { orderEmail: 'no-es-un-correo' } })).status).toBe(400);
    expect((await api(`/api/brand-orders/brands/${brandId}/email`, { method: 'PUT', auth: adm.token, body: { orderEmail: 'pedidos@marca.test; otro@marca.test' } })).json.orderEmail).toBe('pedidos@marca.test, otro@marca.test');

    failMail = true;
    expect((await api(`/api/brand-orders/${orderId}/send`, { method: 'POST', auth: rec.token })).status).toBe(502);
    failMail = false;
    expect((await prisma.brandOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('BORRADOR'); // el fallo no lo da por enviado

    const ok = await api(`/api/brand-orders/${orderId}/send`, { method: 'POST', auth: rec.token });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ status: 'ENVIADO', sentTo: 'pedidos@marca.test, otro@marca.test' });
    const mail = sent.find((m) => m.type === 'BRAND_ORDER')!;
    expect(mail.html).toContain(`TSTBO-${RUN}-X`);
    expect(mail.html).not.toContain('Ana'); // sin datos de clientes
    const rows = await prisma.repairSparePart.findMany({ where: { sparePartId: { in: parts } } });
    expect(rows.every((p) => p.status === 'PEDIDO_A_MARCA' && p.orderedAt)).toBe(true);
    expect((await api(`/api/brand-orders/${orderId}/send`, { method: 'POST', auth: rec.token })).status).toBe(200); // reenvío
    expect(sent.filter((m) => m.type === 'BRAND_ORDER')).toHaveLength(2);
  });

  it('seguimiento: referencia de la marca, fecha prevista y confirmación', async () => {
    const u = await api(`/api/brand-orders/${orderId}`, { method: 'PATCH', auth: rec.token, body: { brandReference: 'SO-998', expectedAt: '2026-11-03', status: 'CONFIRMADO', notes: 'Urgente' } });
    expect(u.json).toMatchObject({ status: 'CONFIRMADO', brandReference: 'SO-998', expectedAt: '2026-11-03', notes: 'Urgente' });
  });

  it('recepción parcial: entra al stock, cubre por orden a las reparaciones y deja el pedido en «recibido parcial»', async () => {
    const o = (await api(`/api/brand-orders/${orderId}`, { auth: rec.token })).json;
    const lx = o.lines.find((l: { sparePartId: number }) => l.sparePartId === partX), ly = o.lines.find((l: { sparePartId: number }) => l.sparePartId === partY);
    expect((await api(`/api/brand-orders/${orderId}/receive`, { method: 'POST', auth: rec.token, body: { lines: [{ lineId: lx.id, quantity: 9 }] } })).status).toBe(409); // más de lo pedido
    const r = await api(`/api/brand-orders/${orderId}/receive`, { method: 'POST', auth: rec.token, body: { lines: [{ lineId: lx.id, quantity: 2 }, { lineId: ly.id, quantity: 1 }] } });
    expect(r.status).toBe(200);
    expect(r.json.order.status).toBe('RECIBIDO_PARCIAL');
    expect(r.json.coveredRepairs).toEqual([r1]); // X×2 (la 1.ª) y Y×1 cubren completa a r1; r2 espera 3
    expect(r.json.readyToRepair.map((x: { id: number }) => x.id)).toEqual([r1]);
    expect(await prisma.sparePartStock.findUnique({ where: { sparePartId: partX } })).toMatchObject({ onHand: 2, reserved: 2 });
    expect((await go(r1, 'EN_REPARACION', tec)).status).toBe(200);
    expect((await go(r2, 'EN_REPARACION', tec)).status).toBe(409);
  });

  it('recepción del resto: pedido «recibido» y la 2.ª reparación ya puede empezar', async () => {
    const o = (await api(`/api/brand-orders/${orderId}`, { auth: rec.token })).json;
    const lx = o.lines.find((l: { sparePartId: number }) => l.sparePartId === partX);
    const r = await api(`/api/brand-orders/${orderId}/receive`, { method: 'POST', auth: rec.token, body: { lines: [{ lineId: lx.id, quantity: 3 }] } });
    expect(r.json.order).toMatchObject({ status: 'RECIBIDO', totalUnits: 6, receivedUnits: 6 });
    expect(r.json.readyToRepair.map((x: { id: number }) => x.id)).toEqual([r2]);
    expect((await go(r2, 'EN_REPARACION', tec)).status).toBe(200);
    expect((await api(`/api/brand-orders/${orderId}/receive`, { method: 'POST', auth: rec.token, body: { lines: [{ lineId: lx.id, quantity: 1 }] } })).status).toBe(409); // cerrado
  });

  it('cancelar una reparación quita su cantidad del borrador; cancelar un pedido enviado devuelve sus líneas a la cola', async () => {
    const r3 = await approved([{ type: 'PART', sparePartId: partY, quantity: 4 }]);
    await sync();
    const draft = (await myOrders()).find((o) => o.status === 'BORRADOR')!;
    expect(draft.lines[0].quantity).toBe(4);
    const r4 = await approved([{ type: 'PART', sparePartId: partY, quantity: 2 }]);
    await sync();
    expect((await myOrders()).find((o) => o.id === draft.id)!.lines[0].quantity).toBe(6);
    expect((await go(r4, 'CANCELADO', adm, 'No lo quiere')).status).toBe(200);
    expect((await myOrders()).find((o) => o.id === draft.id)!.lines[0].quantity).toBe(4);
    expect((await go(r3, 'CANCELADO', adm, 'Tampoco')).status).toBe(200);
    expect((await myOrders()).find((o) => o.id === draft.id)).toBeUndefined(); // borrador vacío: desaparece

    const r5 = await approved([{ type: 'PART', sparePartId: partY, quantity: 1 }]);
    await sync();
    const d2 = (await myOrders()).find((o) => o.status === 'BORRADOR')!;
    expect((await api(`/api/brand-orders/${d2.id}/send`, { method: 'POST', auth: rec.token })).status).toBe(200);
    expect((await prisma.repairSparePart.findFirstOrThrow({ where: { repairId: r5, sparePartId: partY } })).status).toBe('PEDIDO_A_MARCA');
    expect((await api(`/api/brand-orders/${d2.id}/cancel`, { method: 'POST', auth: rec.token })).json.status).toBe('CANCELADO');
    expect(await prisma.repairSparePart.findFirstOrThrow({ where: { repairId: r5, sparePartId: partY } })).toMatchObject({ status: 'SOLICITADO', brandOrderLineId: null });
  });

  it('el trabajo diario consolida y envía una sola vez al día, y respeta el parámetro y la hora', async () => {
    const set = async (k: string, v: string) => { await prisma.settings.upsert({ where: { key: k }, update: { value: v }, create: { key: k, value: v } }); invalidateSettings(); };
    await prisma.jobRun.deleteMany({ where: { name: 'brand-orders-daily' } });
    await set('orders.autoSend', '0');
    expect(await runDailyOrders()).toBeNull(); // desactivado
    await set('orders.autoSend', '1');
    await set('orders.sendHour', '23');
    expect(await runDailyOrders(new Date(2030, 0, 1, 8, 0))).toBeNull(); // aún no es la hora
    const before = sent.filter((m) => m.type === 'BRAND_ORDER').length;
    const first = await runDailyOrders(new Date(2030, 0, 1, 23, 30), brandId);
    expect(first).not.toBeNull();
    expect(sent.filter((m) => m.type === 'BRAND_ORDER').length).toBeGreaterThan(before - 1);
    expect(await runDailyOrders(new Date(2030, 0, 1, 23, 40), brandId)).toBeNull(); // ya corrió hoy
    expect(await prisma.repairSparePart.count({ where: { sparePartId: { in: parts }, status: 'SOLICITADO', brandOrderLineId: null, repair: { status: { notIn: ['CANCELADO', 'ENTREGADO'] } } } })).toBe(0);
    await prisma.jobRun.deleteMany({ where: { name: 'brand-orders-daily' } });
  });

  it('el pedido manual no se mezcla con el automático ni lo envía el trabajo diario; la unidad de pedido redondea lo consolidado', async () => {
    const set = async (k: string, v: string) => { await prisma.settings.upsert({ where: { key: k }, update: { value: v }, create: { key: k, value: v } }); invalidateSettings(); };
    const m = await api('/api/brand-orders/manual', { method: 'POST', auth: rec.token, body: { brandId, lines: [{ sparePartId: partX, quantity: 2 }] } });
    expect(m.status).toBe(201);
    expect(m.json.manual).toBe(true);

    // Una reparación nueva que necesita el repuesto Y, con cajas de 5: se consolida en OTRO borrador (automático) y se redondea a la caja.
    await prisma.sparePartStock.upsert({ where: { sparePartId: partY }, update: { orderUnit: 5 }, create: { sparePartId: partY, orderUnit: 5 } });
    const r6 = await approved([{ type: 'PART', sparePartId: partY, quantity: 1 }]);
    expect(r6).toBeGreaterThan(0);
    expect((await sync()).status).toBe(200);
    const drafts = (await myOrders()).filter((o) => o.status === 'BORRADOR');
    const auto = drafts.find((o) => o.id !== m.json.id)!;
    expect(drafts).toHaveLength(2);
    expect(auto.lines.find((l) => l.sparePartId === partY)?.quantity).toBe(5);
    expect((await prisma.brandOrderLine.findMany({ where: { orderId: m.json.id } })).map((l) => l.sparePartId)).toEqual([partX]); // el manual sigue intacto

    await prisma.jobRun.deleteMany({ where: { name: 'brand-orders-daily' } });
    await set('orders.autoSend', '1');
    await set('orders.sendHour', '0');
    const before = sent.filter((x) => x.type === 'BRAND_ORDER').length;
    await runDailyOrders(new Date(2031, 0, 1, 23, 30), brandId);
    expect(await prisma.brandOrder.findUniqueOrThrow({ where: { id: m.json.id } })).toMatchObject({ status: 'BORRADOR', sentAt: null }); // el manual espera la decisión de enviarlo
    expect(await prisma.brandOrder.findUniqueOrThrow({ where: { id: auto.id } })).toMatchObject({ status: 'ENVIADO' }); // el automático sí sale
    expect(sent.filter((x) => x.type === 'BRAND_ORDER').length).toBe(before + 1);
    await prisma.jobRun.deleteMany({ where: { name: 'brand-orders-daily' } });
    await prisma.sparePartStock.update({ where: { sparePartId: partY }, data: { orderUnit: 1 } });
  });

  it('permisos: el técnico no gestiona pedidos', async () => {
    expect((await api('/api/brand-orders', { auth: tec.token })).status).toBe(403);
    expect((await api('/api/brand-orders/sync', { method: 'POST', auth: tec.token })).status).toBe(403);
    expect((await api('/api/brand-orders', { auth: rec.token })).status).toBe(200);
  });
});
