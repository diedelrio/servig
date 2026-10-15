import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import ExcelJS from 'exceljs';

vi.mock('../src/lib/email.js', () => ({ sendEmail: vi.fn(async () => true) }));

const { app } = await import('../src/app.js');
const { prisma } = await import('../src/lib/prisma.js');
const { hashPassword } = await import('../src/lib/security.js');
const { cleanup } = await import('./cleanup.js');

let server: Server;
let base: string;
const PW = 'ClaveSegura123';
const DOMAIN = '@pricelist.local';
const RUN = Math.random().toString(36).slice(2, 7).toUpperCase();
const M = (n: number) => `TSTPL-${RUN}-${n}`; // materiales de este test: se borran al final
const BRAND = `Tstmarca ${RUN}`;
const uniq = (p: string) => `test-${p}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}${DOMAIN}`;

async function api(path: string, opts: { method?: string; body?: object | Buffer; auth?: string; headers?: Record<string, string> } = {}) {
  const isBuf = Buffer.isBuffer(opts.body);
  const res = await fetch(base + path, {
    method: opts.method ?? 'GET',
    headers: { 'content-type': isBuf ? 'application/octet-stream' : 'application/json', ...(opts.auth ? { authorization: `Bearer ${opts.auth}` } : {}), ...opts.headers },
    body: opts.body ? (isBuf ? (opts.body as Buffer) : JSON.stringify(opts.body)) : undefined,
  });
  const ct = res.headers.get('content-type') ?? '';
  return { status: res.status, json: ct.includes('json') ? await res.json() : null, buf: ct.includes('json') ? null : Buffer.from(await res.arrayBuffer()) };
}
async function userWith(role: string) {
  const email = uniq(role.toLowerCase());
  const r = await prisma.role.findUniqueOrThrow({ where: { name: role } });
  await prisma.user.create({ data: { email, firstName: 'T', lastName: role, roleId: r.id, passwordHash: await hashPassword(PW), status: 'ACTIVE', emailVerifiedAt: new Date() } });
  const login = await api('/api/auth/login', { method: 'POST', body: { email, password: PW } });
  return login.json.accessToken as string;
}
async function xlsx(rows: unknown[][]) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Hoja1');
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const PARTS_HEADER = ['Material', 'ES', 'PT', 'EN', 'EAN', 'Brand', 'PVP 2025', 'Bandprice 2026', 'PVP 2026'];
const imp = (token: string, kind: string, file: Buffer, q = '') =>
  api(`/api/pricelists/${kind}/import${q}`, { method: 'POST', auth: token, body: file, headers: { 'x-filename': encodeURIComponent('lista 2026.xlsx') } });

let admin: string, tech: string, recep: string;
beforeAll(async () => {
  await new Promise<void>((r) => { server = app.listen(0, () => r()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  [admin, tech, recep] = [await userWith('ADMIN'), await userWith('TECNICO'), await userWith('RECEPCION')];
});
afterAll(async () => {
  await prisma.sparePart.deleteMany({ where: { material: { startsWith: `TSTPL-${RUN}` } } });
  await prisma.product.deleteMany({ where: { code: { startsWith: `TSTPL-${RUN}` } } });
  await cleanup(prisma, DOMAIN);
  await prisma.brand.deleteMany({ where: { nameKey: `tstmarca ${RUN.toLowerCase()}` } });
  await new Promise<void>((r) => server.close(() => r()));
  await prisma.$disconnect();
});

describe('Lista de precios: importación de repuestos', () => {
  it('toma el precio de «PVP 2026», crea la marca y guarda PVP 2025 / Bandprice', async () => {
    const file = await xlsx([PARTS_HEADER, [M(1), 'Carbones', 'Carvões', 'Brushes', '8400000000011', BRAND, 10, 11.5, '12,50'], [M(2), 'Interruptor', null, null, null, BRAND, 5, 5, 6]]);
    const r = await imp(admin, 'parts', file);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ rowsRead: 2, created: 2, updated: 0, unchanged: 0, skipped: 0, dryRun: false });
    const p = await prisma.sparePart.findUniqueOrThrow({ where: { material: M(1) }, include: { brand: true } });
    expect(p.price?.toFixed(2)).toBe('12.50');
    expect(p.pricePrev?.toFixed(2)).toBe('10.00');
    expect(p.bandPrice?.toFixed(2)).toBe('11.50');
    expect(p).toMatchObject({ nameEs: 'Carbones', namePt: 'Carvões', nameEn: 'Brushes', ean: '8400000000011', active: true });
    expect(p.brand?.name).toBe(BRAND);
  });

  it('antes de importar guarda copia de la lista vigente; actualiza lo que cambia, inserta lo nuevo y no toca lo igual', async () => {
    const before = await prisma.sparePart.count();
    const file = await xlsx([PARTS_HEADER, [M(1), 'Carbones', 'Carvões', 'Brushes', '8400000000011', BRAND, 10, 11.5, 13], [M(2), 'Interruptor', null, null, null, BRAND, 5, 5, 6], [M(3), 'Rodamiento', null, null, null, BRAND, null, null, 3.2]]);
    const r = await imp(admin, 'parts', file);
    expect(r.json).toMatchObject({ created: 1, updated: 1, unchanged: 1 });
    expect((await prisma.sparePart.findUniqueOrThrow({ where: { material: M(1) } })).price?.toFixed(2)).toBe('13.00');
    const run = await prisma.priceListImport.findUniqueOrThrow({ where: { id: r.json.importId }, include: { backup: true } });

    expect(run.backup).toHaveLength(run.backupRows);
    expect(run.backupRows).toBeGreaterThanOrEqual(before);
    const old = run.backup.find((b) => b.key === M(1))!;
    expect(Number((old.data as { price: string }).price)).toBe(12.5); // la copia conserva el precio anterior
    expect(run.filename).toBe('lista 2026.xlsx');
  });

  it('una celda opcional vacía no borra el dato que ya había', async () => {
    const file = await xlsx([PARTS_HEADER, [M(1), 'Carbones', null, null, null, BRAND, null, null, 13]]);
    const r = await imp(admin, 'parts', file);
    expect(r.json).toMatchObject({ unchanged: 1, updated: 0 });
    expect((await prisma.sparePart.findUniqueOrThrow({ where: { material: M(1) } })).namePt).toBe('Carvões');
  });

  it('la simulación informa sin cambiar nada ni guardar copia', async () => {
    const imports = await prisma.priceListImport.count({ where: { kind: 'PARTS' } });
    const file = await xlsx([PARTS_HEADER, [M(1), 'Carbones', null, null, null, BRAND, null, null, 99], [M(4), 'Nuevo', null, null, null, BRAND, null, null, 1]]);
    const r = await imp(admin, 'parts', file, '?dryRun=1');
    expect(r.json).toMatchObject({ dryRun: true, created: 1, updated: 1 });
    expect(r.json.preview.updated[0].before.price).toBe('13.00');
    expect(r.json.preview.updated[0].after.price).toBe('99.00');
    expect((await prisma.sparePart.findUniqueOrThrow({ where: { material: M(1) } })).price?.toFixed(2)).toBe('13.00');
    expect(await prisma.sparePart.count({ where: { material: M(4) } })).toBe(0);
    expect(await prisma.priceListImport.count({ where: { kind: 'PARTS' } })).toBe(imports);
  });

  it('filas con error se omiten y se informan; las buenas se importan', async () => {
    const file = await xlsx([PARTS_HEADER, [M(5), 'Bien', null, null, null, BRAND, null, null, '1.234,56'], [M(6), 'Precio malo', null, null, null, BRAND, null, null, 'abc'], [M(7), '', null, null, null, BRAND, null, null, 2], [M(5), 'Bien repetido', null, null, null, BRAND, null, null, 7]]);
    const r = await imp(admin, 'parts', file);
    expect(r.json.created).toBe(1);
    expect(r.json.skipped).toBe(3);
    expect(r.json.errors.map((e: { message: string }) => e.message).join('|')).toMatch(/PVP 2026.*no es un importe válido/);
    const p = await prisma.sparePart.findUniqueOrThrow({ where: { material: M(5) } });
    expect(p.price?.toFixed(2)).toBe('7.00'); // la última fila repetida gana
    expect(await prisma.sparePart.count({ where: { material: M(6) } })).toBe(0);
  });

  it('acepta CSV con «;» y decimales con coma', async () => {
    const csv = `Material;ES;PT;EN;EAN;Brand;PVP 2025;Bandprice 2026;PVP 2026\r\n${M(8)};"Pieza; con punto y coma";;;;${BRAND};1,5;;2,75\r\n`;
    const r = await imp(admin, 'parts', Buffer.from('﻿' + csv));
    expect(r.json.created).toBe(1);
    const p = await prisma.sparePart.findUniqueOrThrow({ where: { material: M(8) } });
    expect(p.nameEs).toBe('Pieza; con punto y coma');
    expect(p.price?.toFixed(2)).toBe('2.75');
  });

  it('un archivo con otro formato se rechaza diciendo qué columnas faltan, y no cambia nada', async () => {
    const mine = { where: { material: { startsWith: `TSTPL-${RUN}` } } };
    const count = await prisma.sparePart.count(mine);
    const r = await imp(admin, 'parts', await xlsx([['Código', 'Descripción', 'PVP'], ['a', 'b', 1]]));
    expect(r.status).toBe(400);
    expect(r.json.code).toBe('WRONG_LAYOUT');
    expect(r.json.error).toMatch(/«Material»/);
    expect(await prisma.sparePart.count(mine)).toBe(count);
  });

  it('un archivo que no es Excel ni CSV legible se rechaza', async () => {
    const r = await imp(admin, 'parts', Buffer.from('PK\u0003\u0004basura'));
    expect(r.status).toBe(400);
    expect((await imp(admin, 'parts', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2]))).json.code).toBe('XLS_NOT_SUPPORTED');
  });

  it('«dar de baja lo que no viene» se informa en la simulación', async () => {
    const r = await imp(admin, 'parts', await xlsx([PARTS_HEADER, [M(1), 'Carbones', null, null, null, BRAND, null, null, 13]]), '?dryRun=1&deactivateMissing=1');
    expect(r.json.deactivated).toBe(await prisma.sparePart.count({ where: { active: true, material: { not: M(1) } } }));
  });
});

describe('Lista de precios: productos', () => {
  const HEADER = ['Código', 'Descripción', 'Marca', 'Categoría', 'EAN', 'Coste', 'PVP'];
  it('importa con su propio formato y toma el precio de «PVP»', async () => {
    const r = await imp(admin, 'products', await xlsx([HEADER, [M(1), 'Maletín', BRAND, 'Accesorios', null, 8, '19,90']]));
    expect(r.json.created).toBe(1);
    const p = await prisma.product.findUniqueOrThrow({ where: { code: M(1) } });
    expect(p.price?.toFixed(2)).toBe('19.90');
    expect(p.cost?.toFixed(2)).toBe('8.00');
    expect(p.category).toBe('Accesorios');
  });
  it('el formato de repuestos no vale para productos', async () => {
    const r = await imp(admin, 'products', await xlsx([PARTS_HEADER, [M(2), 'x', null, null, null, BRAND, null, null, 1]]));
    expect(r.json.code).toBe('WRONG_LAYOUT');
  });
});

describe('Lista de precios: consulta, edición y permisos', () => {
  it('busca por texto, filtra por marca y pagina', async () => {
    const r = await api(`/api/pricelists/parts?q=${encodeURIComponent('carbones')}&brand=${encodeURIComponent(BRAND)}`, { auth: tech });
    expect(r.status).toBe(200);
    expect(r.json.items.map((i: { material: string }) => i.material)).toContain(M(1));
    expect(r.json.items[0]).toMatchObject({ price: '13.00', stock: { onHand: 0, available: 0 } });
    expect((await api(`/api/pricelists/parts?brand=${encodeURIComponent(BRAND)}&pageSize=2&page=2`, { auth: tech })).json.items).toHaveLength(2);
    expect((await api('/api/pricelists/parts/brands', { auth: tech })).json).toContain(BRAND);
  });
  it('alta y edición manual; la clave no se cambia; inactivar y reactivar', async () => {
    const c = await api('/api/pricelists/parts', { method: 'POST', auth: admin, body: { material: M(20), nameEs: 'Manual', brandName: BRAND, price: '4,5' } });
    expect(c.status).toBe(201);
    expect(c.json.price).toBe('4.50');
    expect((await api('/api/pricelists/parts', { method: 'POST', auth: admin, body: { material: M(20), nameEs: 'Otra', brandName: BRAND } })).status).toBe(409);
    const u = await api(`/api/pricelists/parts/${c.json.id}`, { method: 'PATCH', auth: admin, body: { price: 5, nameEn: 'Manual EN', material: 'OTRO' } });
    expect(u.json).toMatchObject({ price: '5.00', nameEn: 'Manual EN', material: M(20) });
    expect((await api(`/api/pricelists/parts/${c.json.id}`, { method: 'PATCH', auth: admin, body: { active: false } })).json.active).toBe(false);
    expect((await api(`/api/pricelists/parts?active=false&q=${M(20)}`, { auth: admin })).json.total).toBe(1);
    expect((await api(`/api/pricelists/parts/${c.json.id}`, { method: 'PATCH', auth: admin, body: { price: 'x' } })).status).toBe(400);
  });
  it('el historial de importaciones y la plantilla están disponibles', async () => {
    const h = await api('/api/pricelists/parts/imports', { auth: recep });
    expect(h.status).toBe(200);
    expect(h.json[0]).toMatchObject({ kind: 'PARTS' });
    const t = await api('/api/pricelists/parts/template', { auth: admin });
    expect(t.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(t.buf! as never);
    expect((wb.worksheets[0].getRow(1).values as unknown[]).slice(1)).toEqual(PARTS_HEADER);
  });
  it('permisos: el técnico y recepción consultan pero no importan ni editan; sin sesión no entra nadie', async () => {
    const file = await xlsx([PARTS_HEADER]);
    for (const t of [tech, recep]) {
      expect((await imp(t, 'parts', file)).status).toBe(403);
      expect((await api('/api/pricelists/parts', { method: 'POST', auth: t, body: { material: M(30), nameEs: 'x', brandName: BRAND } })).status).toBe(403);
      expect((await api('/api/pricelists/parts/template', { auth: t })).status).toBe(403);
    }
    expect((await api('/api/pricelists/parts')).status).toBe(401);
    expect((await api('/api/pricelists/otra', { auth: admin })).status).toBe(404);
  });
});
