import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';

vi.mock('../src/lib/email.js', async (orig) => ({ ...(await orig<typeof import('../src/lib/email.js')>()), sendEmail: vi.fn(async () => true) }));

const { cleanup } = await import('./cleanup.js');
const { app } = await import('../src/app.js');
const { prisma } = await import('../src/lib/prisma.js');
const { hashPassword } = await import('../src/lib/security.js');
const { isValidSpanishTaxId, normalizeTaxId } = await import('../src/lib/taxId.js');

let server: Server;
let base: string;
const PW = 'ClaveSegura123';
const DOMAIN = '@prof.local';
const uniq = (p = 'p') => `test-${p}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${DOMAIN}`;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(60, 7)]);

async function api(path: string, opts: { method?: string; body?: object; auth?: string } = {}) {
  const res = await fetch(base + path, {
    method: opts.method ?? 'GET',
    headers: { 'content-type': 'application/json', ...(opts.auth ? { authorization: `Bearer ${opts.auth}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function userWith(role: string, email = uniq(role.toLowerCase()), names: [string, string] = ['Per', role]) {
  const r = await prisma.role.findUniqueOrThrow({ where: { name: role } });
  const u = await prisma.user.create({ data: { email, firstName: names[0], lastName: names[1], roleId: r.id, passwordHash: await hashPassword(PW), status: 'ACTIVE', emailVerifiedAt: new Date() } });
  const login = await api('/api/auth/login', { method: 'POST', body: { email, password: PW } });
  return { id: u.id, email, token: login.json.accessToken as string };
}
type Who = Awaited<ReturnType<typeof userWith>>;
let rec: Who, tec: Who;

/** Cliente con cuenta del portal vinculada a su ficha (por el email), una herramienta y notas internas del taller. */
async function client(name = 'Cliente Perfil') {
  const email = uniq('cli');
  const account = await userWith('CLIENTE', email, ['Ana', 'Pérez']);
  const c = await api('/api/customers', { method: 'POST', auth: rec.token, body: { name, email, phone: '600111222', notes: 'NOTA-INTERNA-DEL-TALLER' } });
  const t = await api('/api/tools', { method: 'POST', auth: rec.token, body: { customerId: c.json.id, type: 'Taladro', brand: 'Bosch', model: 'GSB', serialNumber: 'S-1', warrantyExpiresAt: '2099-01-01' } });
  return { account, customerId: c.json.id as number, toolId: t.json.id as number, email };
}
const portal = (path: string, who: { token: string }, opts: { method?: string; body?: object } = {}) => api(`/api/portal${path}`, { auth: who.token, ...opts });
const invoiceUp = (token: string, toolId: number, body: Buffer, name = 'factura.png') =>
  fetch(`${base}/api/portal/tools/${toolId}/invoice`, { method: 'POST', body: new Uint8Array(body), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream', 'x-filename': encodeURIComponent(name) } });
const ADDR = { line1: 'C/ Colón 12', postalCode: '46004', city: 'Valencia' };

beforeAll(async () => {
  await new Promise<void>((r) => {
    server = app.listen(0, () => r());
  });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  [rec, tec] = await Promise.all([userWith('RECEPCION'), userWith('TECNICO')]);
});
afterAll(async () => {
  await cleanup(prisma, DOMAIN);
  server.close();
  await prisma.$disconnect();
});

describe('NIF / NIE / CIF con su dígito de control', () => {
  it('acepta identificadores válidos, con o sin separadores y en minúscula', () => {
    for (const v of ['12345678Z', '00000000T', 'X0000000T', 'Z1234567R', 'A58818501', 'B12345674', 'P1234567D', ' 12.345.678-z ', 'b-1234567-4']) expect(isValidSpanishTaxId(v), v).toBe(true);
    expect(normalizeTaxId(' 12.345.678-z ')).toBe('12345678Z');
  });
  it('rechaza letra o dígito de control erróneo, formatos raros y vacío', () => {
    for (const v of ['12345678A', 'X0000000A', 'A58818502', 'B1234567D', 'P12345674', '1234567Z', '123456789', 'ABCDEFGHI', '', '   ', 'I1234567A']) expect(isValidSpanishTaxId(v), v).toBe(false);
  });
});

describe('mi perfil (RN-43)', () => {
  it('el cliente ve su cuenta, sus datos fiscales y un resumen; las notas internas del taller no salen', async () => {
    const a = await client();
    const r = await portal('/profile', a.account);
    expect(r.status).toBe(200);
    expect(r.json.account).toEqual({ firstName: 'Ana', lastName: 'Pérez', email: a.email });
    expect(r.json.customer).toMatchObject({ name: 'Cliente Perfil', taxId: null, phone: '600111222', email: a.email });
    expect(r.json.fiscalAddress).toBeNull();
    expect(r.json.counts).toEqual({ tools: 1, repairs: 0, openRepairs: 0, addresses: 0 });
    expect(JSON.stringify(r.json)).not.toContain('NOTA-INTERNA');
  });

  it('el personal y las peticiones sin sesión no usan estas rutas', async () => {
    expect((await portal('/profile', rec)).status).toBe(403);
    expect((await portal('/profile', tec, { method: 'PATCH', body: { name: 'X' } })).status).toBe(403);
    expect((await api('/api/portal/profile')).status).toBe(401);
  });

  it('edita nombre, apellidos, razón social, NIF/CIF (normalizado) y teléfono, y queda auditado', async () => {
    const a = await client();
    const r = await portal('/profile', a.account, { method: 'PATCH', body: { firstName: 'Ana María', lastName: 'Gómez', name: 'Talleres Gómez S.L.', taxId: 'b-1234567-4', phone: '961 000 000' } });
    expect(r.status).toBe(200);
    expect(r.json.account).toMatchObject({ firstName: 'Ana María', lastName: 'Gómez' });
    expect(r.json.customer).toMatchObject({ name: 'Talleres Gómez S.L.', taxId: 'B12345674', phone: '961 000 000' });
    const u = await prisma.user.findUniqueOrThrow({ where: { id: a.account.id } });
    expect(u).toMatchObject({ firstName: 'Ana María', lastName: 'Gómez' });
    expect(await prisma.auditLog.count({ where: { action: 'PROFILE_UPDATED', entityId: String(a.account.id) } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'CUSTOMER_UPDATED', entityId: String(a.customerId), userId: a.account.id } })).toBe(1);
  });

  it('un NIF/CIF con dígito de control erróneo se rechaza señalando el campo; vacío lo quita', async () => {
    const a = await client();
    const bad = await portal('/profile', a.account, { method: 'PATCH', body: { taxId: '12345678A' } });
    expect(bad.status).toBe(400);
    expect((bad.json.details as { field: string }[]).map((d) => d.field)).toContain('taxId');
    expect((await portal('/profile', a.account, { method: 'PATCH', body: { name: '' } })).status).toBe(400);
    await portal('/profile', a.account, { method: 'PATCH', body: { taxId: '12345678Z' } });
    expect((await portal('/profile', a.account)).json.customer.taxId).toBe('12345678Z');
    const cleared = await portal('/profile', a.account, { method: 'PATCH', body: { taxId: '' } });
    expect(cleared.json.customer.taxId).toBeNull();
  });

  it('un NIF/CIF ya usado por otra ficha responde 409 sin decir de quién', async () => {
    const a = await client('Ana');
    const b = await client('Beto');
    await portal('/profile', a.account, { method: 'PATCH', body: { taxId: '12345678Z' } });
    const dup = await portal('/profile', b.account, { method: 'PATCH', body: { taxId: '12345678Z' } });
    expect(dup.status).toBe(409);
    expect(dup.json.code).toBe('DUPLICATE_TAXID');
    expect(JSON.stringify(dup.json)).not.toMatch(/Ana|test-cli/);
    expect((await portal('/profile', b.account)).json.customer.taxId).toBeNull();
  });

  it('no puede cambiar su email ni las notas del taller aunque las envíe', async () => {
    const a = await client();
    const r = await portal('/profile', a.account, { method: 'PATCH', body: { email: 'otro@x.es', notes: 'HACKEADO', name: 'Nuevo Nombre' } });
    expect(r.status).toBe(200);
    const c = await prisma.customer.findUniqueOrThrow({ where: { id: a.customerId } });
    expect(c).toMatchObject({ email: a.email, notes: 'NOTA-INTERNA-DEL-TALLER', name: 'Nuevo Nombre' });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: a.account.id } })).email).toBe(a.email);
  });
});

describe('domicilio fiscal', () => {
  it('como mucho uno: marcar otro quita el anterior; el perfil y la ficha del taller lo reflejan', async () => {
    const a = await client();
    const one = (await portal('/addresses', a.account, { method: 'POST', body: { ...ADDR, label: 'Casa', isFiscal: true } })).json;
    expect(one.isFiscal).toBe(true);
    const two = (await portal('/addresses', a.account, { method: 'POST', body: { ...ADDR, line1: 'C/ Otra 9', label: 'Oficina' } })).json;
    expect(two.isFiscal).toBe(false);
    expect((await portal('/profile', a.account)).json.fiscalAddress).toMatchObject({ id: one.id, label: 'Casa' });

    await portal(`/addresses/${two.id}`, a.account, { method: 'PATCH', body: { isFiscal: true } });
    const book = (await portal('/addresses', a.account)).json as { id: number; isFiscal: boolean }[];
    expect(book.filter((x) => x.isFiscal).map((x) => x.id)).toEqual([two.id]);
    expect((await portal('/profile', a.account)).json.fiscalAddress).toMatchObject({ id: two.id });
    const ficha = await api(`/api/customers/${a.customerId}`, { auth: rec.token });
    expect(ficha.json.addresses.find((x: { id: number }) => x.id === two.id).isFiscal).toBe(true);

    await portal(`/addresses/${two.id}`, a.account, { method: 'PATCH', body: { isFiscal: false } });
    expect((await portal('/profile', a.account)).json.fiscalAddress).toBeNull();
  });
});

describe('mis herramientas', () => {
  it('las lista con su garantía y su factura; la garantía es solo informativa', async () => {
    const a = await client();
    const list = (await portal('/tools', a.account)).json;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: a.toolId, type: 'Taladro', brand: 'Bosch', model: 'GSB', serialNumber: 'S-1', warrantyExpiresAt: '2099-01-01', warrantyActive: true, invoice: null });
  });

  it('corrige nº de serie, fecha de compra y descripción; la fecha se puede vaciar; marca y garantía no se tocan', async () => {
    const a = await client();
    const up = await portal(`/tools/${a.toolId}`, a.account, { method: 'PATCH', body: { serialNumber: 'S-99', purchaseDate: '2026-03-01', description: 'La del taller', brand: 'Makita', warrantyExpiresAt: '2000-01-01' } });
    expect(up.status).toBe(200);
    expect(up.json).toMatchObject({ serialNumber: 'S-99', purchaseDate: '2026-03-01', description: 'La del taller', brand: 'Bosch', warrantyExpiresAt: '2099-01-01' });
    const cleared = await portal(`/tools/${a.toolId}`, a.account, { method: 'PATCH', body: { purchaseDate: '', serialNumber: '' } });
    expect(cleared.json).toMatchObject({ purchaseDate: null, serialNumber: null });
    expect((await portal(`/tools/${a.toolId}`, a.account, { method: 'PATCH', body: { purchaseDate: '01/03/2026' } })).status).toBe(400);
    expect(await prisma.auditLog.count({ where: { action: 'TOOL_UPDATED', entityId: String(a.toolId), userId: a.account.id } })).toBe(2);
  });

  it('una herramienta ajena responde 404 (igual que una inexistente) en todas las rutas', async () => {
    const a = await client('Ana');
    const b = await client('Beto');
    expect((await portal(`/tools/${b.toolId}`, a.account, { method: 'PATCH', body: { serialNumber: 'ROBO' } })).status).toBe(404);
    expect((await invoiceUp(a.account.token, b.toolId, PNG)).status).toBe(404);
    expect((await portal(`/tools/${b.toolId}/invoice`, a.account)).status).toBe(404);
    expect((await portal(`/tools/99999999`, a.account, { method: 'PATCH', body: { serialNumber: 'X' } })).status).toBe(404);
    expect((await prisma.tool.findUniqueOrThrow({ where: { id: b.toolId } })).serialNumber).toBe('S-1');
  });

  it('adjunta y descarga la factura de su herramienta; el taller la ve; solo imágenes o PDF reales', async () => {
    const a = await client();
    const up = await invoiceUp(a.account.token, a.toolId, PNG, 'Mi factura.png');
    expect(up.status).toBe(201);
    expect(await up.json()).toMatchObject({ filename: 'Mi factura.png', mime: 'image/png' });
    const dl = await fetch(`${base}/api/portal/tools/${a.toolId}/invoice`, { headers: { authorization: `Bearer ${a.account.token}` } });
    expect(dl.status).toBe(200);
    expect(dl.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await dl.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await portal('/tools', a.account)).json[0].invoice).toMatchObject({ filename: 'Mi factura.png' });
    const staff = await fetch(`${base}/api/tools/${a.toolId}/invoice`, { headers: { authorization: `Bearer ${rec.token}` } });
    expect(staff.status).toBe(200); // lo que sube el cliente lo ve el taller
    expect((await prisma.toolInvoice.findUniqueOrThrow({ where: { toolId: a.toolId } })).uploadedById).toBe(a.account.id);
    expect((await invoiceUp(a.account.token, a.toolId, Buffer.from('<script>alert(1)</script> no soy una imagen'), 'falsa.png')).status).toBe(415);
  });
});
