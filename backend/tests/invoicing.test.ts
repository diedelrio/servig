import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';

vi.mock('../src/lib/email.js', async (orig) => ({ ...(await orig<typeof import('../src/lib/email.js')>()), sendEmail: vi.fn(async () => true) }));

const { cleanup } = await import('./cleanup.js');
const { app } = await import('../src/app.js');
const { prisma } = await import('../src/lib/prisma.js');
const { hashPassword } = await import('../src/lib/security.js');
const { invalidateSettings } = await import('../src/lib/settings.js');
const { recordHash, madridTimestamp, expeditionDate } = await import('../src/lib/verifactu.js');
const { totalsOf } = await import('../src/modules/invoices/service.js');
const bank = await import('../src/lib/bankFormats.js');
const ibanLib = await import('../src/lib/iban.js');
const zipLib = await import('../src/lib/zip.js');
const { default: ExcelJS } = await import('exceljs');
const { buildPain008 } = await import('../src/modules/sepa/xml.js');

let server: Server;
let base: string;
const PW = 'ClaveSegura123';
const DOMAIN = '@inv2.local';
const rnd = () => Math.random().toString(36).slice(2, 8);
const uniq = (p = 'c') => `test-${p}-${Date.now()}-${rnd()}${DOMAIN}`;
const LETTERS = 'TRWAGMYFPDXBNJZSQVHLCKE';
/** DNI válido y único por prueba. */
const dni = () => { const n = Math.floor(10_000_000 + Math.random() * 89_999_999); return `${n}${LETTERS[n % 23]}`; };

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
let rec: string, tec: string, adm: string;

const KEYS = ['invoice.issuerName', 'invoice.issuerTaxId', 'invoice.series', 'invoice.rectSeries', 'sepa.creditorId', 'sepa.iban'];
let saved: { key: string; value: string }[] = [];
const LINE = { description: 'Mano de obra', quantity: 1.5, unitPrice: 40, taxRate: 21 };
const PART = { description: 'Escobillas', quantity: 2, unitPrice: 12.35, taxRate: 21 };

/** Cliente con datos fiscales completos (NIF y dirección con código postal) para poder emitir una factura completa. */
async function customer(withFiscal = true) {
  const c = await api('/api/customers', { method: 'POST', auth: rec, body: { name: `Cliente ${rnd()}`, email: uniq('cu'), ...(withFiscal ? { taxId: dni() } : {}) } });
  if (withFiscal) await api(`/api/customers/${c.json.id}/addresses`, { method: 'POST', auth: rec, body: { line1: 'Calle Mayor 1', postalCode: '46001', city: 'Valencia', isFiscal: true } });
  return c.json.id as number;
}
const draft = (customerId: number, lines: object[] = [LINE, PART], extra: object = {}, token = rec) =>
  api('/api/invoices', { method: 'POST', auth: token, body: { customerId, lines, ...extra } });
const issue = (id: number, token = adm) => api(`/api/invoices/${id}/issue`, { method: 'POST', auth: token });
const issued = async (c?: number, lines?: object[]) => (await issue((await draft(c ?? (await customer()), lines)).json.id)).json;

beforeAll(async () => {
  await new Promise<void>((r) => { server = app.listen(0, () => r()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  [rec, tec, adm] = await Promise.all([userWith('RECEPCION'), userWith('TECNICO'), userWith('ADMIN')]);
  saved = await prisma.settings.findMany({ where: { key: { in: KEYS } }, select: { key: true, value: true } });
  const set = (key: string, value: string) => prisma.settings.upsert({ where: { key }, update: { value }, create: { key, value } });
  await Promise.all([set('invoice.issuerName', 'Taller de Prueba'), set('invoice.issuerTaxId', '12345678Z'), set('invoice.series', 'TST'), set('invoice.rectSeries', 'TSTR')]);
  invalidateSettings();
});
afterAll(async () => {
  await cleanup(prisma, DOMAIN);
  if (!(await prisma.deliveryNote.count())) await prisma.counter.deleteMany({ where: { key: { startsWith: 'ALB-' } } }); // no deja gastados números de albarán en una base sin albaranes
  await prisma.invoiceSeries.deleteMany({ where: { code: { in: ['TST', 'TSTR'] }, invoices: { none: {} } } }); // series propias de las pruebas: no gastan números de la serie real
  await prisma.settings.deleteMany({ where: { key: { in: KEYS } } });
  if (saved.length) await prisma.settings.createMany({ data: saved });
  invalidateSettings();
  await new Promise((r) => server.close(r));
});

describe('importes', () => {
  it('suma las líneas ya redondeadas y desglosa por tipo de IVA', () => {
    const t = totalsOf([{ description: 'a', quantity: 3, unitPrice: 0.335, taxRate: 21 }, { description: 'b', quantity: 1, unitPrice: 10, taxRate: 10 }, { description: 'c', quantity: 1, unitPrice: 5, taxRate: 21 }]);
    expect(t.subtotal.toFixed(2)).toBe('16.01');
    expect(t.total.sub(t.subtotal).toFixed(2)).toBe(t.taxTotal.toFixed(2));
    expect(t.breakdown.map((b) => b.rate)).toEqual(['10', '21']);
    expect(t.breakdown.reduce((a, b) => a + Number(b.base), 0).toFixed(2)).toBe('16.01');
  });
});

describe('huella del registro de facturación', () => {
  const f = { issuerTaxId: '12345678Z', fullNumber: 'F-2026-000001', issuedOn: '06-11-2026', type: 'F1', taxTotal: '21.00', total: '121.00', previousHash: null, recordTimestamp: '2026-11-06T10:00:00+01:00' };
  it('es SHA-256 en mayúsculas y cambia con cualquier dato', () => {
    const h = recordHash(f);
    expect(h).toMatch(/^[0-9A-F]{64}$/);
    expect(recordHash({ ...f, total: '121.01' })).not.toBe(h);
    expect(recordHash({ ...f, previousHash: h })).not.toBe(h);
  });
  it('da la hora de Madrid con su huso, en verano y en invierno', () => {
    expect(madridTimestamp(new Date('2026-07-01T10:00:00Z'))).toBe('2026-07-01T12:00:00+02:00');
    expect(madridTimestamp(new Date('2026-12-01T10:00:00Z'))).toBe('2026-12-01T11:00:00+01:00');
    expect(expeditionDate(new Date('2026-12-31T23:30:00Z'))).toBe('01-01-2027'); // ya es 1 de enero en Madrid
  });
});

describe('borradores', () => {
  it('crea un borrador sin número y calcula los totales', async () => {
    const r = await draft(await customer());
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ status: 'BORRADOR', type: 'F1', fullNumber: null, subtotal: '84.7', taxTotal: '17.79', total: '102.49' });
    expect(r.json.lines).toHaveLength(2);
  });
  it('propone factura simplificada si el cliente no tiene NIF', async () => {
    expect((await draft(await customer(false))).json.type).toBe('F2');
  });
  it('se edita y se elimina mientras es borrador', async () => {
    const r = await draft(await customer());
    const up = await api(`/api/invoices/${r.json.id}`, { method: 'PUT', auth: rec, body: { lines: [{ description: 'Una sola', quantity: 1, unitPrice: 100, taxRate: 21 }], notes: 'Nota' } });
    expect(up.json).toMatchObject({ total: '121', notes: 'Nota' });
    expect(up.json.lines).toHaveLength(1);
    expect((await api(`/api/invoices/${r.json.id}`, { method: 'DELETE', auth: rec })).status).toBe(204);
    expect((await api(`/api/invoices/${r.json.id}`, { auth: rec })).status).toBe(404);
  });
  it('rechaza importes negativos fuera de una rectificativa y líneas vacías', async () => {
    const c = await customer();
    expect((await draft(c, [{ ...LINE, quantity: -1 }])).json.code).toBe('NEGATIVE_LINES');
    expect((await draft(c, [])).json.code).toBe('NO_LINES');
  });
  it('pide cliente o reparación', async () => {
    expect((await api('/api/invoices', { method: 'POST', auth: rec, body: { lines: [LINE] } })).status).toBe(400);
  });
});

describe('emisión', () => {
  it('asigna un número correlativo SERIE-AAAA-NNNNNN, guarda los datos fiscales y encadena la huella', async () => {
    const a = await issued();
    const b = await issued();
    const year = new Date().getFullYear();
    expect(a.fullNumber).toMatch(new RegExp(`^TST-${year}-\\d{6}$`));
    expect(Number(b.fullNumber.slice(-6))).toBe(Number(a.fullNumber.slice(-6)) + 1);
    expect(a).toMatchObject({ status: 'EMITIDA', issuer: { name: 'Taller de Prueba', taxId: '12345678Z' } });
    expect(a.recipient.taxId).toMatch(/^\d{8}[A-Z]$/);
    expect(a.recordHash).toMatch(/^[0-9A-F]{64}$/);
    expect(b.previousHash).toBeTruthy();
    expect(a.qrUrl).toContain('ValidarQR');
  });
  it('dos emisiones a la vez no repiten número ni dejan huecos', async () => {
    const ids = await Promise.all(Array.from({ length: 5 }, async () => (await draft(await customer())).json.id as number));
    const out = await Promise.all(ids.map((id) => issue(id)));
    expect(out.every((o) => o.status === 200)).toBe(true);
    const nums = out.map((o) => Number(o.json.fullNumber.slice(-6))).sort((x, y) => x - y);
    expect(new Set(nums).size).toBe(5);
    expect(nums.at(-1)! - nums[0]).toBe(4); // consecutivos aunque otras pruebas emitan a la vez, solo entre las propias no puede haber huecos si nadie intercala
  });
  it('una factura emitida no se edita, no se borra y la base de datos tampoco lo permite', async () => {
    const inv = await issued();
    expect((await api(`/api/invoices/${inv.id}`, { method: 'PUT', auth: rec, body: { notes: 'x' } })).json.code).toBe('INVOICE_LOCKED');
    expect((await api(`/api/invoices/${inv.id}`, { method: 'DELETE', auth: rec })).json.code).toBe('INVOICE_LOCKED');
    await expect(prisma.invoice.update({ where: { id: inv.id }, data: { total: 1 } })).rejects.toThrow(/emitida/);
    await expect(prisma.invoice.delete({ where: { id: inv.id } })).rejects.toThrow(/emitida/);
    await expect(prisma.invoiceLine.deleteMany({ where: { invoiceId: inv.id } })).rejects.toThrow(/emitida/);
    expect((await api(`/api/invoices/${inv.id}/issue`, { method: 'POST', auth: adm })).json.code).toBe('INVOICE_LOCKED');
  });
  it('la factura completa exige NIF y dirección del cliente; la simplificada tiene tope', async () => {
    const noTax = await customer(false);
    const r1 = await draft(noTax, [LINE], { type: 'F1' });
    expect((await issue(r1.json.id)).json.code).toBe('CUSTOMER_FISCAL_DATA_MISSING');
    const big = await draft(noTax, [{ description: 'Grande', quantity: 1, unitPrice: 500, taxRate: 21 }]);
    expect(big.json.type).toBe('F2');
    expect((await issue(big.json.id)).json.code).toBe('SIMPLIFIED_LIMIT');
    const small = await draft(noTax, [{ description: 'Pequeña', quantity: 1, unitPrice: 50, taxRate: 21 }]);
    const ok = await issue(small.json.id);
    expect(ok.status).toBe(200);
    expect(ok.json.recipient).toBeNull();
  });
  it('rechaza un total de 0', async () => {
    const r = await draft(await customer(), [{ description: 'Gratis', quantity: 1, unitPrice: 0, taxRate: 21 }]);
    expect((await issue(r.json.id)).json.code).toBe('ZERO_TOTAL');
  });
  it('sin datos del emisor no se emite', async () => {
    const r = await draft(await customer());
    await prisma.settings.update({ where: { key: 'invoice.issuerTaxId' }, data: { value: '' } });
    invalidateSettings();
    try {
      expect((await issue(r.json.id)).json.code).toBe('ISSUER_INCOMPLETE');
    } finally {
      await prisma.settings.update({ where: { key: 'invoice.issuerTaxId' }, data: { value: '12345678Z' } });
      invalidateSettings();
    }
  });
  it('solo el ADMIN emite; recepción y técnico solo recepción prepara y el técnico no accede', async () => {
    const r = await draft(await customer());
    expect((await issue(r.json.id, rec)).status).toBe(403);
    expect((await issue(r.json.id, tec)).status).toBe(403);
    expect((await draft(await customer(), [LINE], {}, tec)).status).toBe(403);
    expect((await api('/api/invoices', { auth: tec })).status).toBe(403); // el técnico no ve la facturación
    expect((await api('/api/invoices', { auth: rec })).status).toBe(200);
    expect((await api('/api/invoices', {})).status).toBe(401);
  });
});

describe('rectificativas', () => {
  it('anula la factura entera con una rectificativa de importes negativos y serie propia', async () => {
    const inv = await issued();
    const r = await api(`/api/invoices/${inv.id}/rectify`, { method: 'POST', auth: adm, body: { reason: 'Factura emitida por error' } });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ type: 'R1', status: 'BORRADOR', total: '-102.49', rectifiesId: inv.id });
    const out = (await issue(r.json.id)).json;
    expect(out.fullNumber).toMatch(/^TSTR-\d{4}-\d{6}$/);
    expect(out.recipient).toEqual(inv.recipient);
    const after = (await api(`/api/invoices/${inv.id}`, { auth: rec })).json;
    expect(after).toMatchObject({ cancelled: true, rectifiedTotal: '-102.49' });
    expect((await api(`/api/invoices/${inv.id}/rectify`, { method: 'POST', auth: adm, body: { reason: 'Otra vez más' } })).json.code).toBe('ALREADY_CANCELLED');
  });
  it('corrige una parte con líneas de diferencia y no deja pasar de lo facturado', async () => {
    const inv = await issued(undefined, [{ description: 'Pieza', quantity: 2, unitPrice: 50, taxRate: 21 }]);
    const body = (q: number) => ({ reason: 'Devuelve piezas', lines: [{ description: 'Pieza', quantity: q, unitPrice: 50, taxRate: 21 }] });
    const part = await api(`/api/invoices/${inv.id}/rectify`, { method: 'POST', auth: adm, body: body(-1) });
    expect((await issue(part.json.id)).json.total).toBe('-60.5');
    const after = (await api(`/api/invoices/${inv.id}`, { auth: rec })).json;
    expect(after).toMatchObject({ cancelled: false, rectifiedTotal: '-60.50' });
    expect((await api(`/api/invoices/${inv.id}/rectify`, { method: 'POST', auth: adm, body: { reason: 'Anular lo que queda' } })).json.code).toBe('LINES_REQUIRED');
    const over = await api(`/api/invoices/${inv.id}/rectify`, { method: 'POST', auth: adm, body: body(-2) });
    expect((await issue(over.json.id)).json.code).toBe('RECTIFICATION_EXCEEDS');
  });
  it('no se rectifica un borrador ni una rectificativa, y solo el ADMIN', async () => {
    const d = await draft(await customer());
    expect((await api(`/api/invoices/${d.json.id}/rectify`, { method: 'POST', auth: adm, body: { reason: 'Motivo válido' } })).json.code).toBe('NOT_ISSUED');
    const inv = await issued();
    expect((await api(`/api/invoices/${inv.id}/rectify`, { method: 'POST', auth: rec, body: { reason: 'Motivo válido' } })).status).toBe(403);
    const r = await api(`/api/invoices/${inv.id}/rectify`, { method: 'POST', auth: adm, body: { reason: 'Motivo válido' } });
    expect((await api(`/api/invoices/${inv.id}/rectify`, { method: 'POST', auth: adm, body: { reason: 'Motivo válido' } })).json.code).toBe('RECTIFICATION_PENDING');
    const r1 = (await issue(r.json.id)).json;
    expect((await api(`/api/invoices/${r1.id}/rectify`, { method: 'POST', auth: adm, body: { reason: 'Motivo válido' } })).json.code).toBe('CANNOT_RECTIFY_R1');
    expect((await api(`/api/invoices/${inv.id}/rectify`, { method: 'POST', auth: adm, body: { reason: 'x' } })).status).toBe(400);
  });
});

describe('desde una reparación', () => {
  async function approvedRepair() {
    const cid = await customer();
    const t = await api('/api/tools', { method: 'POST', auth: rec, body: { customerId: cid, type: 'Taladro', brand: 'Bosch', model: 'F1' } });
    const r = await api('/api/repairs', { method: 'POST', auth: rec, body: { toolId: t.json.id, declaredFault: 'Falla', visualState: 'Ok' } });
    await api(`/api/repairs/${r.json.id}/transition`, { method: 'POST', auth: tec, body: { to: 'EN_REVISION' } });
    await api(`/api/repairs/${r.json.id}/quote`, { method: 'PUT', auth: tec, body: { items: [{ type: 'LABOR', description: 'Mano de obra', quantity: 1, unitPrice: 40, taxRate: 21 }] } });
    return { id: r.json.id as number, cid };
  }
  it('toma las líneas del presupuesto aprobado y no admite una segunda factura vigente', async () => {
    const { id, cid } = await approvedRepair();
    expect((await api('/api/invoices', { method: 'POST', auth: rec, body: { repairId: id } })).json.code).toBe('NO_APPROVED_QUOTE');
    await prisma.quoteVersion.updateMany({ where: { quote: { repairId: id } }, data: { status: 'APROBADO' } });
    const d = await api('/api/invoices', { method: 'POST', auth: rec, body: { repairId: id } });
    expect(d.status).toBe(201);
    expect(d.json).toMatchObject({ customerId: cid, repairId: id, total: '48.4' });
    expect(d.json.lines[0].description).toBe('Mano de obra');
    expect((await api('/api/invoices', { method: 'POST', auth: rec, body: { repairId: id } })).json.code).toBe('REPAIR_ALREADY_INVOICED');
    const inv = (await issue(d.json.id)).json;
    expect((await api('/api/invoices', { method: 'POST', auth: rec, body: { repairId: id } })).json.code).toBe('REPAIR_ALREADY_INVOICED');
    // Tras anularla del todo con una rectificativa se puede facturar de nuevo.
    const r = await api(`/api/invoices/${inv.id}/rectify`, { method: 'POST', auth: adm, body: { reason: 'Se factura de nuevo' } });
    await issue(r.json.id);
    expect((await api('/api/invoices', { method: 'POST', auth: rec, body: { repairId: id } })).status).toBe(201);
    expect((await api(`/api/invoices?repairId=${id}`, { auth: rec })).json).toHaveLength(3);
  });
});

describe('consulta y control de la cadena', () => {
  it('filtra por estado, cliente y texto', async () => {
    const c = await customer();
    const inv = await issued(c);
    await draft(c);
    const emitted = (await api(`/api/invoices?customerId=${c}&status=EMITIDA`, { auth: rec })).json;
    expect(emitted.map((i: { id: number }) => i.id)).toEqual([inv.id]);
    expect((await api(`/api/invoices?q=${inv.fullNumber}`, { auth: rec })).json.some((i: { id: number }) => i.id === inv.id)).toBe(true);
    expect((await api(`/api/invoices?customerId=${c}`, { auth: rec })).json).toHaveLength(2);
  });
  it('detecta una factura alterada saltándose las protecciones', async () => {
    const inv = await issued();
    const clean = (await api('/api/invoices/verify', { auth: adm })).json;
    expect(clean.problems.filter((p: { id: number; problem: string }) => p.id === inv.id && p.problem.startsWith('La huella'))).toEqual([]);
    await prisma.$transaction([
      prisma.$executeRaw`SELECT set_config('servig.purge', 'on', true)`,
      prisma.invoice.update({ where: { id: inv.id }, data: { total: 1 } }),
    ]);
    const bad = (await api('/api/invoices/verify', { auth: adm })).json;
    expect(bad.ok).toBe(false);
    expect(bad.problems.some((p: { id: number; problem: string }) => p.id === inv.id && p.problem.startsWith('La huella'))).toBe(true);
    expect((await api('/api/invoices/verify', { auth: rec })).status).toBe(403);
  });
  it('registra la emisión en la auditoría', async () => {
    const inv = await issued();
    const log = await prisma.auditLog.findFirst({ where: { action: 'INVOICE_ISSUED', entity: 'Invoice', entityId: String(inv.id) } });
    expect(log?.data).toMatchObject({ fullNumber: inv.fullNumber });
    await prisma.auditLog.deleteMany({ where: { entity: 'Invoice', entityId: String(inv.id) } });
  });
});

describe('cobros', () => {
  const pay = (id: number, body: object, token = rec) => api(`/api/invoices/${id}/payments`, { method: 'POST', auth: token, body });
  const total = async (id: number) => (await api(`/api/invoices/${id}`, { auth: rec })).json;

  it('registra cobros parciales y pasa de pendiente a parcial y a cobrada', async () => {
    const inv = await issued(undefined, [{ description: 'Pieza', quantity: 1, unitPrice: 100, taxRate: 21 }]); // 121 €
    expect(inv.payment).toMatchObject({ status: 'PENDIENTE', paid: '0.00', due: '121.00' });
    expect((await pay(inv.id, { amount: 50, method: 'EFECTIVO' })).status).toBe(201);
    expect((await total(inv.id)).payment).toMatchObject({ status: 'PARCIAL', paid: '50.00', due: '71.00' });
    expect((await pay(inv.id, { amount: 71, method: 'TARJETA', reference: 'TPV 123' })).status).toBe(201);
    const after = await total(inv.id);
    expect(after.payment).toMatchObject({ status: 'COBRADA', due: '0.00' });
    expect(after.payments).toHaveLength(2);
    expect((await pay(inv.id, { amount: 1, method: 'EFECTIVO' })).json.code).toBe('EXCEEDS_BALANCE');
  });
  it('no deja cobrar más de lo pendiente aunque lleguen a la vez', async () => {
    const inv = await issued(undefined, [{ description: 'Pieza', quantity: 1, unitPrice: 100, taxRate: 21 }]);
    const r = await Promise.all([1, 2, 3].map(() => pay(inv.id, { amount: 60, method: 'EFECTIVO' })));
    expect(r.filter((x) => x.status === 201)).toHaveLength(2); // 60 + 60 = 120 ≤ 121; el tercero ya no cabe
    expect(r.filter((x) => x.json?.code === 'EXCEEDS_BALANCE')).toHaveLength(1);
  });
  it('valida importe, fecha y estado de la factura', async () => {
    const d = await draft(await customer());
    expect((await pay(d.json.id, { amount: 10, method: 'EFECTIVO' })).json.code).toBe('NOT_ISSUED');
    const inv = await issued();
    expect((await pay(inv.id, { amount: 0, method: 'EFECTIVO' })).status).toBe(400);
    expect((await pay(inv.id, { amount: 1.234, method: 'EFECTIVO' })).status).toBe(400);
    expect((await pay(inv.id, { amount: 1, method: 'BIZUM' })).status).toBe(400);
    expect((await pay(inv.id, { amount: 1, method: 'EFECTIVO', paidAt: '2099-01-01' })).json.code).toBe('FUTURE_DATE');
    expect((await pay(inv.id, { amount: 1, method: 'EFECTIVO' }, tec)).status).toBe(403);
  });
  it('lo que se debe descuenta las rectificativas, y una anulada no se cobra ni se rectifica', async () => {
    const inv = await issued(undefined, [{ description: 'Pieza', quantity: 2, unitPrice: 50, taxRate: 21 }]); // 121 €
    await pay(inv.id, { amount: 60.5, method: 'SEPA' });
    const r = await api(`/api/invoices/${inv.id}/rectify`, { method: 'POST', auth: adm, body: { reason: 'Devuelve una pieza', lines: [{ description: 'Pieza', quantity: -1, unitPrice: 50, taxRate: 21 }] } });
    await issue(r.json.id);
    expect((await total(inv.id)).payment).toMatchObject({ net: '60.50', status: 'COBRADA', due: '0.00' }); // ya cobró lo que corresponde
    const inv2 = await issued();
    const full = await api(`/api/invoices/${inv2.id}/rectify`, { method: 'POST', auth: adm, body: { reason: 'Anulada por error' } });
    await issue(full.json.id);
    expect((await total(inv2.id)).payment.status).toBe('ANULADA');
    expect((await pay(inv2.id, { amount: 1, method: 'EFECTIVO' })).json.code).toBe('ALREADY_CANCELLED');
    expect((await pay(full.json.id, { amount: 1, method: 'EFECTIVO' })).json.code).toBe('CANNOT_PAY_R1');
  });
  it('un cobro erróneo se anula con motivo, no se borra, y vuelve a quedar pendiente', async () => {
    const inv = await issued();
    const p = (await pay(inv.id, { amount: Number(inv.total), method: 'EFECTIVO' })).json;
    const v = (m: string) => api(`/api/invoices/payments/${p.id}/void`, { method: 'POST', auth: adm, body: { reason: m } });
    expect((await api(`/api/invoices/payments/${p.id}/void`, { method: 'POST', auth: rec, body: { reason: 'Recepción no puede anular' } })).status).toBe(403);
    expect((await v('x')).status).toBe(400);
    expect((await v('Importe mal tecleado')).status).toBe(204);
    expect((await v('Otra vez más')).status === 409).toBe(true);
    const after = await total(inv.id);
    expect(after.payment.status).toBe('PENDIENTE');
    expect(after.payments).toHaveLength(1);
    expect(after.payments[0]).toMatchObject({ voidReason: 'Importe mal tecleado' });
  });
  it('filtra las facturas por estado de cobro y resume los cobros por forma de pago', async () => {
    const c = await customer();
    const a = await issued(c, [{ description: 'A', quantity: 1, unitPrice: 100, taxRate: 21 }]);
    const b = await issued(c, [{ description: 'B', quantity: 1, unitPrice: 100, taxRate: 21 }]);
    await pay(a.id, { amount: 121, method: 'TARJETA', paidAt: '2026-03-10' });
    await pay(b.id, { amount: 21, method: 'EFECTIVO', paidAt: '2026-03-10' });
    const ids = async (s: string) => (await api(`/api/invoices?customerId=${c}&payment=${s}`, { auth: rec })).json.map((i: { id: number }) => i.id);
    expect(await ids('COBRADA')).toEqual([a.id]);
    expect(await ids('PARCIAL')).toEqual([b.id]);
    const rep = (await api(`/api/invoices/payments?from=2026-03-10&to=2026-03-10&method=TARJETA`, { auth: rec })).json;
    expect(rep.rows.some((r: { invoice: { id: number } }) => r.invoice.id === a.id)).toBe(true);
    expect(Number(rep.totals.TARJETA)).toBeGreaterThanOrEqual(121);
    expect((await api('/api/invoices/payments', { auth: tec })).status).toBe(403);
  });
  it('marca como vencida la factura impagada pasado su vencimiento', async () => {
    const d = await draft(await customer(), [LINE], { dueDate: '2020-01-01' });
    const inv = (await issue(d.json.id)).json;
    expect(inv.payment.overdue).toBe(true);
    expect((await api(`/api/invoices?customerId=${inv.customerId}&payment=VENCIDA`, { auth: rec })).json).toHaveLength(1);
  });
});

describe('extracto del banco (RN-56)', () => {
  const { parseNorma43, parseBankCsv, parseBankFile } = bank;
  const total = async (id: number) => (await api(`/api/invoices/${id}`, { auth: rec })).json;
  const n43 = (rows: { ymd: string; key: 1 | 2; cents: number; ref?: string; concept: string }[]) => [
    `11${'2100'}${'0001'}${'0200012345'}${'260101'}${'260131'}`.padEnd(80, ' '),
    ...rows.flatMap((r) => [
      `22    0001${r.ymd}${r.ymd}01001${r.key}${String(r.cents).padStart(14, '0')}${'0000000001'}${(r.ref ?? '').padEnd(12, ' ')}`.padEnd(80, ' '),
      `2301${r.concept}`.padEnd(80, ' '),
    ]),
    `33${'2100'}${'0001'}${'0200012345'}`.padEnd(80, ' '), '88' + '9'.repeat(18),
  ].join('\n');
  const importFile = (content: string, filename = 'extracto.csv', token = adm) => api('/api/bank/imports', { method: 'POST', auth: token, body: { filename, content } });
  const uniqueNote = () => `Ref${rnd()}`;

  it('lee la Norma 43: fechas, signo, importes y conceptos', () => {
    const rows = parseNorma43(n43([{ ymd: '260310', key: 2, cents: 12100, ref: 'ABC', concept: 'TRANSFERENCIA DE JUAN PEREZ FACT F-2026-000012' }, { ymd: '260311', key: 1, cents: 4550, concept: 'RECIBO LUZ' }]));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ bookedAt: '2026-03-10', amount: '121.00', reference: 'ABC' });
    expect(rows[0].concept).toContain('F-2026-000012');
    expect(rows[1]).toMatchObject({ bookedAt: '2026-03-11', amount: '-45.50' });
    expect(parseBankFile(n43([{ ymd: '260310', key: 2, cents: 100, concept: 'X' }])).format).toBe('N43');
    expect(() => parseNorma43('hola')).toThrow(/Norma 43/);
  });
  it('lee CSV de distintos bancos: separador, fechas, importes y columnas Debe/Haber', () => {
    const a = parseBankCsv('Fecha;Concepto;Importe\n10/03/2026;Transferencia Juan;1.234,56\n11/03/2026;Recibo luz;-45,5\n');
    expect(a.map((r) => [r.bookedAt, r.amount])).toEqual([['2026-03-10', '1234.56'], ['2026-03-11', '-45.50']]);
    const b = parseBankCsv('"Fecha operación","Descripción","Debe","Haber"\n"2026-03-10","Pago cliente","","300.00"\n"2026-03-12","Comisión","2,10",""\n');
    expect(b.map((r) => r.amount)).toEqual(['300.00', '-2.10']);
    const c = parseBankCsv('Cuenta ES00 0000;;\nFecha,Concepto,Importe\n05/04/26,Ingreso,"1,000.50"\n');
    expect(c[0]).toMatchObject({ bookedAt: '2026-04-05', amount: '1000.50' });
    expect(() => parseBankCsv('a;b\n1;2')).toThrow(/columnas/);
    expect(() => parseBankCsv('Fecha;Importe\nayer;mucho')).toThrow(/Línea 2/);
  });
  it('importa un extracto sin repetirlo ni duplicar movimientos de uno que se solape', async () => {
    const note = uniqueNote();
    const f1 = `Fecha;Concepto;Importe\n10/03/2026;Pago ${note};100,00\n11/03/2026;Cargo ${note};-20,00\n`;
    const r = await importFile(f1);
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ total: 2, added: 2, duplicates: 0, format: 'CSV' });
    expect((await importFile(f1)).json.code).toBe('ALREADY_IMPORTED');
    const r2 = await importFile(`${f1}12/03/2026;Otro ${note};5,00\n`);
    expect(r2.json).toMatchObject({ total: 3, added: 1, duplicates: 2 });
    expect((await api(`/api/bank/transactions?q=${note}`, { auth: adm })).json).toHaveLength(3);
    expect((await importFile('Fecha;Importe\nx;y', 'malo.csv')).json.code).toBe('BANK_FILE_INVALID');
    expect((await importFile(f1, 'x.csv', rec)).status).toBe(403);
  });
  it('dos cargos idénticos el mismo día no se confunden con duplicados', async () => {
    const note = uniqueNote();
    const r = await importFile(`Fecha;Concepto;Importe\n10/03/2026;Café ${note};-2,00\n10/03/2026;Café ${note};-2,00\n`);
    expect(r.json).toMatchObject({ total: 2, added: 2 });
  });
  it('sugiere la factura por número, importe y nombre, y la concilia creando el cobro', async () => {
    const inv = await issued(undefined, [{ description: 'Pieza', quantity: 1, unitPrice: 100, taxRate: 21 }]); // 121
    const note = uniqueNote();
    const imp = (await importFile(`Fecha;Concepto;Importe\n10/03/2026;TRANSF ${inv.fullNumber} ${note};121,00\n10/03/2026;Ingreso sin datos ${note};7,00\n`)).json;
    const txs = (await api(`/api/bank/transactions?importId=${imp.id}`, { auth: adm })).json;
    const tx = txs.find((t: { amount: string }) => Number(t.amount) === 121);
    const s = (await api(`/api/bank/transactions/${tx.id}/suggestions`, { auth: adm })).json;
    expect(s.candidates[0]).toMatchObject({ invoiceId: inv.id, byNumber: true, sameAmount: true });
    const none = txs.find((t: { amount: string }) => Number(t.amount) === 7);
    expect((await api(`/api/bank/transactions/${none.id}/suggestions`, { auth: adm })).json.candidates.some((c: { invoiceId: number }) => c.invoiceId === inv.id)).toBe(false);

    const rc = await api(`/api/bank/transactions/${tx.id}/reconcile`, { method: 'POST', auth: adm, body: { invoiceId: inv.id } });
    expect(rc.status).toBe(200);
    expect(rc.json).toMatchObject({ status: 'CONCILIADO' });
    const after = await total(inv.id);
    expect(after.payment.status).toBe('COBRADA');
    expect(after.payments[0]).toMatchObject({ method: 'TRANSFERENCIA' });
    expect(Number(after.payments[0].amount)).toBe(121);
    expect((await api(`/api/bank/transactions/${tx.id}/reconcile`, { method: 'POST', auth: adm, body: { invoiceId: inv.id } })).json.code).toBe('NOT_PENDING');

    expect((await api(`/api/bank/transactions/${tx.id}/unreconcile`, { method: 'POST', auth: adm })).status).toBe(204);
    expect((await total(inv.id)).payment.status).toBe('PENDIENTE');
    expect((await api(`/api/bank/transactions?importId=${imp.id}&status=PENDIENTE`, { auth: adm })).json).toHaveLength(2);
  });
  it('anular el cobro desde la factura devuelve el movimiento a pendiente', async () => {
    const inv = await issued(undefined, [{ description: 'Pieza', quantity: 1, unitPrice: 10, taxRate: 21 }]); // 12,10
    const imp = (await importFile(`Fecha;Concepto;Importe\n10/03/2026;Pago ${inv.fullNumber} ${uniqueNote()};12,10\n`)).json;
    const tx = (await api(`/api/bank/transactions?importId=${imp.id}`, { auth: adm })).json[0];
    await api(`/api/bank/transactions/${tx.id}/reconcile`, { method: 'POST', auth: adm, body: { invoiceId: inv.id } });
    const p = (await total(inv.id)).payments[0];
    await api(`/api/invoices/payments/${p.id}/void`, { method: 'POST', auth: adm, body: { reason: 'Se concilió con la factura equivocada' } });
    expect((await api(`/api/bank/transactions?importId=${imp.id}`, { auth: adm })).json[0]).toMatchObject({ status: 'PENDIENTE', paymentId: null });
  });
  it('no concilia cargos, importes mayores que lo pendiente ni facturas ya cobradas', async () => {
    const inv = await issued(undefined, [{ description: 'Pieza', quantity: 1, unitPrice: 10, taxRate: 21 }]); // 12,10
    const imp = (await importFile(`Fecha;Concepto;Importe\n10/03/2026;Cargo ${uniqueNote()};-12,10\n10/03/2026;Demasiado ${uniqueNote()};50,00\n`)).json;
    const [a, b] = (await api(`/api/bank/transactions?importId=${imp.id}`, { auth: adm })).json.sort((x: { amount: string }, y: { amount: string }) => Number(x.amount) - Number(y.amount));
    expect((await api(`/api/bank/transactions/${a.id}/reconcile`, { method: 'POST', auth: adm, body: { invoiceId: inv.id } })).json.code).toBe('NOT_A_CREDIT');
    expect((await api(`/api/bank/transactions/${b.id}/reconcile`, { method: 'POST', auth: adm, body: { invoiceId: inv.id } })).json.code).toBe('EXCEEDS_BALANCE');
    expect((await api(`/api/bank/transactions/${a.id}/suggestions`, { auth: adm })).json.candidates).toEqual([]);
  });
  it('concilia sola solo lo inequívoco: número de factura e importe exacto', async () => {
    const sure = await issued(undefined, [{ description: 'Pieza', quantity: 1, unitPrice: 100, taxRate: 21 }]);
    const other = await issued(undefined, [{ description: 'Pieza', quantity: 1, unitPrice: 100, taxRate: 21 }]);
    const note = uniqueNote();
    const imp = (await importFile(`Fecha;Concepto;Importe\n10/03/2026;Pago ${sure.fullNumber} ${note};121,00\n10/03/2026;Pago sin número ${note};121,00\n10/03/2026;Parcial ${other.fullNumber} ${note};50,00\n`)).json;
    const r = await api(`/api/bank/auto-reconcile?importId=${imp.id}`, { method: 'POST', auth: adm });
    expect(r.json).toEqual({ reviewed: 3, reconciled: 1 });
    expect((await total(sure.id)).payment.status).toBe('COBRADA');
    expect((await total(other.id)).payment.status).toBe('PENDIENTE');
  });
  it('permite ignorar un movimiento con motivo y recuperarlo', async () => {
    const imp = (await importFile(`Fecha;Concepto;Importe\n10/03/2026;Comisión ${uniqueNote()};-3,00\n`)).json;
    const tx = (await api(`/api/bank/transactions?importId=${imp.id}`, { auth: adm })).json[0];
    expect((await api(`/api/bank/transactions/${tx.id}/ignore`, { method: 'POST', auth: adm, body: { reason: '' } })).status).toBe(400);
    expect((await api(`/api/bank/transactions/${tx.id}/ignore`, { method: 'POST', auth: adm, body: { reason: 'Comisión bancaria' } })).status).toBe(204);
    expect((await api(`/api/bank/transactions/${tx.id}/ignore`, { method: 'POST', auth: adm, body: { reason: 'Otra vez' } })).json.code).toBe('NOT_PENDING');
    expect((await api(`/api/bank/transactions/${tx.id}/unignore`, { method: 'POST', auth: adm })).status).toBe(204);
  });
});

describe('remesas SEPA (RN-57)', () => {
  const { isValidIban } = ibanLib;
  const GOOD = 'ES91 2100 0418 4502 0005 1332';
  const GOOD2 = 'ES79 2100 0813 6101 2345 6789';
  const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const mandate = (cid: number, body: object = {}, token = adm) => api(`/api/sepa/customers/${cid}/mandates`, { method: 'POST', auth: token, body: { iban: GOOD, signedAt: '2026-01-10', ...body } });
  const batch = (invoiceIds: number[], collectionDate = inDays(3), token = adm) => api('/api/sepa/batches', { method: 'POST', auth: token, body: { collectionDate, invoiceIds } });
  const invOf = async (cid: number, price = 100) => (await issue((await draft(cid, [{ description: 'Pieza', quantity: 1, unitPrice: price, taxRate: 21 }])).json.id)).json;
  const total = async (id: number) => (await api(`/api/invoices/${id}`, { auth: rec })).json;
  const setCreditor = async (id: string, iban: string) => {
    await Promise.all([['sepa.creditorId', id], ['sepa.iban', iban]].map(([key, value]) => prisma.settings.upsert({ where: { key }, update: { value }, create: { key, value } })));
    invalidateSettings();
  };
  beforeAll(() => setCreditor('ES12ZZZ12345678Z', 'ES76 7777 7777 7777 7777 7777'.replace('ES76 7777 7777 7777 7777 7777', GOOD2)));

  it('valida el IBAN por estructura y dígitos de control', () => {
    expect(isValidIban(GOOD)).toBe(true);
    expect(isValidIban(GOOD.toLowerCase())).toBe(true);
    expect(isValidIban('ES91 2100 0418 4502 0005 1333')).toBe(false);
    expect(isValidIban('ES91 2100 0418 4502 0005')).toBe(false);
    expect(isValidIban('hola')).toBe(false);
  });
  it('genera un pain.008 con un bloque por secuencia, importes cuadrados y texto limpio', () => {
    const base = { mandateRef: 'M1', signedOn: '2026-01-10', debtorIban: 'ES9121000418450200051332', concept: 'Factura F-1' };
    const xml = buildPain008({
      messageId: 'REM-2026-0001', createdAt: new Date('2026-03-01T10:00:00Z'), collectionDate: '2026-03-05', creditorName: 'Taller Ñandú & Hijos', creditorId: 'ES12ZZZ12345678Z', creditorIban: 'ES7921000813610123456789',
      items: [{ ...base, endToEndId: 'F-1', amount: '100.10', debtorName: 'José Núñez <SL>', sequence: 'FRST' }, { ...base, endToEndId: 'F-2', amount: '0.20', debtorName: 'Ana', sequence: 'RCUR' }],
    });
    expect(xml).toContain('<MsgId>REM-2026-0001</MsgId>');
    expect(xml).toContain('<NbOfTxs>2</NbOfTxs><CtrlSum>100.30</CtrlSum>');
    expect(xml.match(/<SeqTp>/g)).toHaveLength(2);
    expect(xml).toContain('<SeqTp>FRST</SeqTp>');
    expect(xml).toContain('Taller Nandu  Hijos'.replace('  ', ' ')); // & no es carácter SEPA: se quita
    expect(xml).toContain('Jose Nunez');
    expect(xml).not.toMatch(/[ñÑáéíóú<]{1}[^>]*<\/Nm>/);
    expect(xml).toContain('<InstdAmt Ccy="EUR">100.10</InstdAmt>');
  });
  it('registra el mandato sin devolver el IBAN, revoca el anterior y es solo del ADMIN', async () => {
    const c = await customer();
    expect((await mandate(c, { iban: 'ES00 1234' })).status).toBe(400);
    const m1 = await mandate(c);
    expect(m1.status).toBe(201);
    expect(m1.json.iban).toBeUndefined();
    expect(m1.json.ibanMasked).toMatch(/^ES91 •••• •••• 1332$/);
    const m2 = await mandate(c, { iban: GOOD2 });
    const list = (await api(`/api/sepa/customers/${c}/mandates`, { auth: adm })).json;
    expect(list.map((m: { active: boolean }) => m.active)).toEqual([true, false]);
    expect(m2.json.reference).not.toBe(m1.json.reference);
    expect((await mandate(c, {}, rec)).status).toBe(403);
    expect((await api(`/api/sepa/customers/${c}/mandates`, { auth: rec })).status).toBe(403);
    expect((await mandate(c, { signedAt: '2099-01-01' })).json.code).toBe('FUTURE_DATE');
  });
  it('crea la remesa, genera el archivo, cobra a su fecha y vuelve a remesar con RCUR', async () => {
    const c = await customer();
    await mandate(c);
    const inv = await invOf(c); // 121
    expect((await api('/api/sepa/candidates', { auth: adm })).json.some((x: { invoiceId: number }) => x.invoiceId === inv.id)).toBe(true);
    expect((await batch([inv.id], inDays(0))).json.code).toBe('INVALID_COLLECTION_DATE');

    const b = await batch([inv.id]);
    expect(b.status).toBe(201);
    expect(b.json).toMatchObject({ status: 'CREADA', count: 1 });
    expect(b.json.number).toMatch(/^REM-\d{4}-\d{4}$/);
    expect(b.json.items[0]).toMatchObject({ sequence: 'FRST', status: 'PENDIENTE', endToEndId: inv.fullNumber });
    expect(Number(b.json.total)).toBe(121);
    expect((await api('/api/sepa/candidates', { auth: adm })).json.some((x: { invoiceId: number }) => x.invoiceId === inv.id)).toBe(false);
    expect((await batch([inv.id])).json.code).toBe('IN_OPEN_BATCH');

    const res = await fetch(`${base}/api/sepa/batches/${b.json.id}/xml`, { headers: { authorization: `Bearer ${adm}` } });
    const xml = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain(`${b.json.number}.xml`);
    expect(xml).toContain('<IBAN>ES9121000418450200051332</IBAN>');
    expect(xml).toContain('<InstdAmt Ccy="EUR">121.00</InstdAmt>');
    expect(xml).toContain('<SeqTp>FRST</SeqTp>');

    expect((await api(`/api/sepa/batches/${b.json.id}/collect`, { method: 'POST', auth: adm })).json.code).toBe('TOO_EARLY');
    await prisma.sepaBatch.update({ where: { id: b.json.id }, data: { collectionDate: new Date(inDays(-1)) } });
    const done = await api(`/api/sepa/batches/${b.json.id}/collect`, { method: 'POST', auth: adm });
    expect(done.json).toMatchObject({ collected: 1, failed: 0 });
    expect(done.json.batch.status).toBe('CERRADA');
    const after = await total(inv.id);
    expect(after.payment.status).toBe('COBRADA');
    expect(after.payments[0]).toMatchObject({ method: 'SEPA', reference: b.json.number });

    // Devolución del recibo: el cobro se anula y la factura vuelve a estar pendiente; el siguiente cargo del mandato ya es RCUR.
    const itemId = done.json.batch.items[0].id;
    expect((await api(`/api/sepa/items/${itemId}/return`, { method: 'POST', auth: adm, body: { reason: '' } })).status).toBe(400);
    expect((await api(`/api/sepa/items/${itemId}/return`, { method: 'POST', auth: adm, body: { reason: 'AC04 cuenta cancelada' } })).status).toBe(204);
    expect((await total(inv.id)).payment.status).toBe('PENDIENTE');
    expect((await api(`/api/sepa/items/${itemId}/return`, { method: 'POST', auth: adm, body: { reason: 'otra vez' } })).json.code).toBe('NOT_COLLECTED');
    const again = await batch([inv.id]);
    expect(again.json.items[0].sequence).toBe('RCUR');
  });
  it('exige mandato activo y algo pendiente, y una remesa anulada libera sus facturas', async () => {
    const c = await customer();
    const inv = await invOf(c);
    expect((await batch([inv.id])).json.code).toBe('NO_MANDATE');
    await mandate(c);
    const b = (await batch([inv.id])).json;
    expect((await api(`/api/sepa/batches/${b.id}/cancel`, { method: 'POST', auth: adm })).status).toBe(204);
    expect((await api(`/api/sepa/batches/${b.id}/cancel`, { method: 'POST', auth: adm })).json.code).toBe('NOT_OPEN');
    expect((await api(`/api/sepa/batches/${b.id}/xml`, { auth: adm })).json.code).toBe('BATCH_CANCELLED');
    const ok = await batch([inv.id]);
    expect(ok.status).toBe(201);
    await api(`/api/invoices/${inv.id}/payments`, { method: 'POST', auth: adm, body: { amount: 121, method: 'EFECTIVO' } });
    await api(`/api/sepa/batches/${ok.json.id}/cancel`, { method: 'POST', auth: adm });
    expect((await batch([inv.id])).json.code).toBe('NOTHING_DUE');
  });
  it('si la factura se cobró por otra vía, el recibo queda anotado y la remesa se cierra', async () => {
    const c = await customer();
    await mandate(c);
    const inv = await invOf(c);
    const b = (await batch([inv.id])).json;
    await api(`/api/invoices/${inv.id}/payments`, { method: 'POST', auth: adm, body: { amount: 121, method: 'EFECTIVO' } });
    await prisma.sepaBatch.update({ where: { id: b.id }, data: { collectionDate: new Date(inDays(-1)) } });
    const done = await api(`/api/sepa/batches/${b.id}/collect`, { method: 'POST', auth: adm });
    expect(done.json).toMatchObject({ collected: 0, failed: 1 });
    expect(done.json.batch.items[0].returnReason).toContain('No se pudo registrar');
  });
  it('sin identificador de acreedor o IBAN no se genera el archivo', async () => {
    const c = await customer();
    await mandate(c);
    const b = (await batch([(await invOf(c)).id])).json;
    await prisma.settings.update({ where: { key: 'sepa.creditorId' }, data: { value: '' } });
    invalidateSettings();
    try {
      expect((await api(`/api/sepa/batches/${b.id}/xml`, { auth: adm })).json.code).toBe('SEPA_SETTINGS_INCOMPLETE');
    } finally { await setCreditor('ES12ZZZ12345678Z', GOOD2); }
  });
});

describe('compras y pagos a proveedores (RN-58)', () => {
  const supplier = async (over: object = {}) => (await api('/api/purchases/suppliers', { method: 'POST', auth: adm, body: { name: `Suministros ${rnd()} Valencia`, email: uniq('prov'), ...over } })).json;
  const purchase = (supplierId: number, body: object = {}, token = adm) =>
    api('/api/purchases/invoices', { method: 'POST', auth: token, body: { supplierId, number: `A-${rnd()}`, issuedAt: '2026-03-01', subtotal: 100, taxTotal: 21, ...body } });
  const pay = (id: number, body: object, token = adm) => api(`/api/purchases/invoices/${id}/payments`, { method: 'POST', auth: token, body: { method: 'TRANSFERENCIA', ...body } });
  const get = async (id: number) => (await api(`/api/purchases/invoices/${id}`, { auth: adm })).json;
  const imp = async (csv: string) => (await api('/api/bank/imports', { method: 'POST', auth: adm, body: { filename: 'e.csv', content: csv } })).json;
  const txOf = async (importId: number) => (await api(`/api/bank/transactions?importId=${importId}`, { auth: adm })).json[0];

  it('gestiona proveedores: NIF único, IBAN validado, inactivar y solo ADMIN', async () => {
    const taxId = `B${Math.floor(1e7 + Math.random() * 8e7)}`;
    const s = await supplier({ taxId: ` ${taxId.toLowerCase()} `, iban: 'ES91 2100 0418 4502 0005 1332' });
    expect(s).toMatchObject({ taxId, iban: 'ES9121000418450200051332', active: true });
    expect((await api('/api/purchases/suppliers', { method: 'POST', auth: adm, body: { name: 'Otro', taxId } })).json.code).toBe('DUPLICATE_TAXID');
    expect((await api('/api/purchases/suppliers', { method: 'POST', auth: adm, body: { name: 'Mal IBAN', iban: 'ES00 1234' } })).status).toBe(400);
    expect((await api(`/api/purchases/suppliers/${s.id}`, { method: 'PATCH', auth: adm, body: { phone: '600111222', active: false } })).json).toMatchObject({ phone: '600111222', active: false, name: s.name });
    expect((await purchase(s.id)).json.code).toBe('SUPPLIER_INACTIVE');
    expect((await api('/api/purchases/suppliers', { auth: rec })).status).toBe(403);
    expect((await api(`/api/purchases/suppliers?q=${s.name.split(' ')[1]}`, { auth: adm })).json.some((x: { id: number }) => x.id === s.id)).toBe(true);
  });
  it('registra una factura recibida: total = base + IVA − retención, sin repetirla', async () => {
    const s = await supplier();
    const r = await purchase(s.id, { number: 'F-77', subtotal: 1000, taxTotal: 210, withholding: 150 });
    expect(r.status).toBe(201);
    expect(Number(r.json.total)).toBe(1060);
    expect(r.json.payment).toMatchObject({ status: 'PENDIENTE', due: '1060.00' });
    expect((await purchase(s.id, { number: 'F-77' })).json.code).toBe('DUPLICATE_PURCHASE');
    expect((await purchase((await supplier()).id, { number: 'F-77' })).status).toBe(201); // el mismo número de otro proveedor sí
    expect((await purchase(s.id, { subtotal: 100, taxTotal: 21, withholding: 121 })).status).toBe(400);
    expect((await purchase(s.id, { issuedAt: '2099-01-01' })).json.code).toBe('FUTURE_DATE');
    expect((await purchase(s.id, { subtotal: 10.123 })).status).toBe(400);
    expect((await purchase(s.id, {}, rec)).status).toBe(403);
  });
  it('registra pagos parciales sin pasarse y los anula con motivo', async () => {
    const p = (await purchase((await supplier()).id)).json; // 121
    expect((await pay(p.id, { amount: 50 })).status).toBe(201);
    expect((await get(p.id)).payment).toMatchObject({ status: 'PARCIAL', paid: '50.00', due: '71.00' });
    expect((await pay(p.id, { amount: 72 })).json.code).toBe('EXCEEDS_BALANCE');
    const r = await Promise.all([1, 2].map(() => pay(p.id, { amount: 40 })));
    expect(r.filter((x) => x.status === 201)).toHaveLength(1); // 50 + 40 + 40 > 121
    const done = await pay(p.id, { amount: 31 });
    expect((await get(p.id)).payment.status).toBe('PAGADA');
    expect((await pay(p.id, { amount: 1, paidAt: '2099-01-01' })).status).toBeGreaterThanOrEqual(400);
    const v = (m: string) => api(`/api/purchases/payments/${done.json.id}/void`, { method: 'POST', auth: adm, body: { reason: m } });
    expect((await v('x')).status).toBe(400);
    expect((await v('Importe equivocado')).status).toBe(204);
    expect((await v('Otra vez más')).json.code).toBe('ALREADY_VOIDED');
    expect((await get(p.id)).payment.status).toBe('PARCIAL');
  });
  it('anula una factura recibida solo si no tiene pagos', async () => {
    const p = (await purchase((await supplier()).id)).json;
    await pay(p.id, { amount: 10 });
    const v = () => api(`/api/purchases/invoices/${p.id}/void`, { method: 'POST', auth: adm, body: { reason: 'Registrada por error' } });
    expect((await v()).json.code).toBe('HAS_PAYMENTS');
    const pays = (await get(p.id)).payments;
    await api(`/api/purchases/payments/${pays[0].id}/void`, { method: 'POST', auth: adm, body: { reason: 'Pago mal puesto' } });
    expect((await v()).status).toBe(204);
    expect((await get(p.id)).payment.status).toBe('ANULADA');
    expect((await pay(p.id, { amount: 1 })).json.code).toBe('ALREADY_VOIDED');
  });
  it('filtra por estado, proveedor y vencimiento', async () => {
    const s = await supplier();
    const a = (await purchase(s.id, { dueDate: '2020-01-01' })).json;
    const b = (await purchase(s.id)).json;
    await pay(b.id, { amount: 121 });
    const ids = async (q: string) => (await api(`/api/purchases/invoices?supplierId=${s.id}&${q}`, { auth: adm })).json.map((x: { id: number }) => x.id);
    expect(await ids('status=VENCIDA')).toEqual([a.id]);
    expect(await ids('status=PAGADA')).toEqual([b.id]);
    expect(await ids('status=PENDIENTE')).toEqual([a.id]);
  });
  it('concilia un cargo del banco con la factura del proveedor y lo deshace', async () => {
    const s = await supplier({ name: `Ferretería Zaragoza ${rnd()}` });
    const p = (await purchase(s.id, { number: `FV-${rnd().toUpperCase()}` })).json; // 121
    const e = await imp(`Fecha;Concepto;Importe\n10/03/2026;TRANSFERENCIA ${p.number} ${rnd()};-121,00\n`);
    const tx = await txOf(e.id);
    const sug = (await api(`/api/bank/transactions/${tx.id}/purchase-suggestions`, { auth: adm })).json;
    expect(sug.candidates[0]).toMatchObject({ purchaseId: p.id, byNumber: true, sameAmount: true });
    expect((await api(`/api/bank/transactions/${tx.id}/reconcile`, { method: 'POST', auth: adm, body: { invoiceId: 1 } })).json.code).toBe('NOT_A_CREDIT');
    const rc = await api(`/api/bank/transactions/${tx.id}/reconcile-purchase`, { method: 'POST', auth: adm, body: { purchaseId: p.id } });
    expect(rc.json).toMatchObject({ status: 'CONCILIADO' });
    const after = await get(p.id);
    expect(after.payment.status).toBe('PAGADA');
    expect(after.payments[0]).toMatchObject({ method: 'TRANSFERENCIA' });
    expect((await api(`/api/bank/transactions/${tx.id}/reconcile-purchase`, { method: 'POST', auth: adm, body: { purchaseId: p.id } })).json.code).toBe('NOT_PENDING');
    expect((await api(`/api/bank/transactions/${tx.id}/unreconcile`, { method: 'POST', auth: adm })).status).toBe(204);
    expect((await get(p.id)).payment.status).toBe('PENDIENTE');
    expect((await api(`/api/bank/transactions?importId=${e.id}`, { auth: adm })).json[0]).toMatchObject({ status: 'PENDIENTE', supplierPaymentId: null });
  });
  it('no concilia ingresos con compras ni cargos mayores que lo pendiente, y anular el pago libera el cargo', async () => {
    const s = await supplier();
    const p = (await purchase(s.id, { number: `FW-${rnd().toUpperCase()}`, subtotal: 10, taxTotal: 2.1 })).json; // 12,10
    const e = await imp(`Fecha;Concepto;Importe\n10/03/2026;Cargo ${p.number} ${rnd()};-50,00\n10/03/2026;Ingreso ${rnd()};12,10\n`);
    const [debit, credit] = (await api(`/api/bank/transactions?importId=${e.id}`, { auth: adm })).json.sort((a: { amount: string }, b: { amount: string }) => Number(a.amount) - Number(b.amount));
    expect((await api(`/api/bank/transactions/${debit.id}/reconcile-purchase`, { method: 'POST', auth: adm, body: { purchaseId: p.id } })).json.code).toBe('EXCEEDS_BALANCE');
    expect((await api(`/api/bank/transactions/${credit.id}/reconcile-purchase`, { method: 'POST', auth: adm, body: { purchaseId: p.id } })).json.code).toBe('NOT_A_DEBIT');
    const e2 = await imp(`Fecha;Concepto;Importe\n11/03/2026;Pago ${p.number} ${rnd()};-12,10\n`);
    const tx = await txOf(e2.id);
    await api(`/api/bank/transactions/${tx.id}/reconcile-purchase`, { method: 'POST', auth: adm, body: { purchaseId: p.id } });
    const pid = (await get(p.id)).payments[0].id;
    await api(`/api/purchases/payments/${pid}/void`, { method: 'POST', auth: adm, body: { reason: 'Era de otro proveedor' } });
    expect((await api(`/api/bank/transactions?importId=${e2.id}`, { auth: adm })).json[0]).toMatchObject({ status: 'PENDIENTE', supplierPaymentId: null });
  });
});

describe('exportación para la gestoría (RN-59)', () => {
  const { buildZip } = zipLib;
  const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('contenido de prueba de la factura del proveedor\n')]);
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('datos de imagen de prueba')]);
  const madridToday = () => { const [d, m, y] = expeditionDate(new Date()).split('-'); return `${y}-${m}-${d}`; };
  const period = () => { const t = madridToday(); return `from=${t}&to=${t}`; };
  const summary = async () => (await api(`/api/accounting/summary?${period()}`, { auth: adm })).json;
  const supplier = async () => (await api('/api/purchases/suppliers', { method: 'POST', auth: adm, body: { name: `Proveedor Ñandú ${rnd()}`, email: uniq('prov'), taxId: `B${Math.floor(1e7 + Math.random() * 8e7)}` } })).json;
  const upload = (id: number, data: Buffer, name = 'factura.pdf', token = adm) =>
    fetch(`${base}/api/purchases/invoices/${id}/document`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'x-filename': encodeURIComponent(name), 'content-type': 'application/octet-stream' }, body: new Uint8Array(data) });
  const readZip = (buf: Buffer) => {
    const out = new Map<string, Buffer>();
    const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const n = buf.readUInt16LE(end + 10);
    let p = buf.readUInt32LE(end + 16);
    for (let i = 0; i < n; i++) {
      const size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28), off = buf.readUInt32LE(p + 42);
      const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
      const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
      out.set(name, buf.subarray(start, start + size));
      p += 46 + nameLen;
    }
    return out;
  };

  it('el ZIP guardado se lee de vuelta con nombres y contenidos intactos', () => {
    const z = readZip(buildZip([{ name: 'a.txt', data: Buffer.from('hola') }, { name: 'recibidas/Ñandú 1.pdf', data: PDF }]));
    expect([...z.keys()]).toEqual(['a.txt', 'recibidas/Ñandú 1.pdf']);
    expect(z.get('a.txt')!.toString()).toBe('hola');
    expect(z.get('recibidas/Ñandú 1.pdf')!.equals(PDF)).toBe(true);
  });
  it('adjunta, descarga, sustituye y quita la copia de una factura recibida', async () => {
    const s = await supplier();
    const p = (await api('/api/purchases/invoices', { method: 'POST', auth: adm, body: { supplierId: s.id, number: `D-${rnd()}`, issuedAt: madridToday(), subtotal: 100, taxTotal: 21 } })).json;
    expect((await api(`/api/purchases/invoices/${p.id}/document`, { auth: adm })).status).toBe(404);
    expect((await upload(p.id, Buffer.from('texto plano que no es un documento'))).status).toBe(415);
    expect((await upload(p.id, PDF, 'f.pdf', rec)).status).toBe(403);
    const up = await upload(p.id, PDF, 'Factura marzo.pdf');
    expect(up.status).toBe(200);
    expect(await up.json()).toMatchObject({ docName: 'Factura marzo.pdf', docMime: 'application/pdf', docSize: PDF.length });
    const dl = await fetch(`${base}/api/purchases/invoices/${p.id}/document`, { headers: { authorization: `Bearer ${adm}` } });
    expect(dl.headers.get('content-type')).toBe('application/pdf');
    expect(dl.headers.get('content-security-policy')).toContain('sandbox');
    expect(Buffer.from(await dl.arrayBuffer()).equals(PDF)).toBe(true);
    expect((await upload(p.id, PNG, 'foto.png')).status).toBe(200); // sustituye
    expect((await (await fetch(`${base}/api/purchases/invoices/${p.id}/document`, { headers: { authorization: `Bearer ${adm}` } })).headers.get('content-type'))).toBe('image/png');
    expect((await api(`/api/purchases/invoices/${p.id}/document`, { method: 'DELETE', auth: adm })).status).toBe(204);
    expect((await api(`/api/purchases/invoices/${p.id}/document`, { auth: adm })).status).toBe(404);
  });
  it('valida el periodo y es solo del ADMIN', async () => {
    expect((await api('/api/accounting/summary', { auth: adm })).json.code).toBe('INVALID_PERIOD');
    expect((await api('/api/accounting/summary?from=2026-03-10&to=2026-03-01', { auth: adm })).json.code).toBe('INVALID_PERIOD');
    expect((await api('/api/accounting/summary?from=2024-01-01&to=2026-03-01', { auth: adm })).json.code).toBe('INVALID_PERIOD');
    expect((await api(`/api/accounting/summary?${period()}`, { auth: rec })).status).toBe(403);
    expect((await api(`/api/accounting/export?${period()}`, { auth: rec })).status).toBe(403);
  });
  it('resume IVA repercutido por tipo, IVA soportado, retenciones, cobros y pagos del periodo', async () => {
    const before = await summary();
    const c = await customer();
    const inv = await issued(c, [{ description: 'A', quantity: 1, unitPrice: 100, taxRate: 21 }, { description: 'B', quantity: 1, unitPrice: 50, taxRate: 10 }]); // base 150, cuota 26
    const rect = await api(`/api/invoices/${inv.id}/rectify`, { method: 'POST', auth: adm, body: { reason: 'Devuelve B', lines: [{ description: 'B', quantity: -1, unitPrice: 50, taxRate: 10 }] } });
    await issue(rect.json.id);
    await api(`/api/invoices/${inv.id}/payments`, { method: 'POST', auth: adm, body: { amount: 100, method: 'TARJETA' } });
    const s = await supplier();
    const p = (await api('/api/purchases/invoices', { method: 'POST', auth: adm, body: { supplierId: s.id, number: `R-${rnd()}`, issuedAt: madridToday(), subtotal: 200, taxTotal: 42, withholding: 30, category: 'Alquiler' } })).json;
    await api(`/api/purchases/invoices/${p.id}/payments`, { method: 'POST', auth: adm, body: { amount: 50, method: 'TRANSFERENCIA' } });
    const draftOnly = await draft(c); // un borrador no cuenta
    expect(draftOnly.status).toBe(201);

    const a = await summary();
    const d = (x: number, y: number) => Math.round((x - y) * 100) / 100;
    expect(a.emitidas.count - before.emitidas.count).toBe(2); // la factura y su rectificativa
    expect(d(a.emitidas.base, before.emitidas.base)).toBe(100); // 150 − 50
    expect(d(a.emitidas.tax, before.emitidas.tax)).toBe(21); // 26 − 5
    const rate = (s: typeof a, r: number) => s.emitidas.byRate.find((x: { rate: number }) => x.rate === r) ?? { base: 0, tax: 0 };
    expect(d(rate(a, 10).base, rate(before, 10).base)).toBe(0); // el 10 % queda compensado
    expect(d(rate(a, 21).tax, rate(before, 21).tax)).toBe(21);
    expect(a.recibidas.count - before.recibidas.count).toBe(1);
    expect(d(a.recibidas.tax, before.recibidas.tax)).toBe(42);
    expect(d(a.recibidas.withholding, before.recibidas.withholding)).toBe(30);
    expect(d(a.cobros.total, before.cobros.total)).toBe(100);
    expect(d(a.pagos.total, before.pagos.total)).toBe(50);
    expect(a.recibidas.withoutDocument - before.recibidas.withoutDocument).toBe(1);
  });
  it('genera la hoja de cálculo con resumen, libros y cobros, y el ZIP con las facturas recibidas', async () => {
    const s = await supplier();
    const number = `Z-${rnd()}`;
    const p = (await api('/api/purchases/invoices', { method: 'POST', auth: adm, body: { supplierId: s.id, number, issuedAt: madridToday(), subtotal: 80, taxTotal: 16.8 } })).json;
    await upload(p.id, PDF, 'luz.pdf');
    const inv = await issued(undefined, [{ description: 'Pieza', quantity: 2, unitPrice: 30, taxRate: 21 }]);

    const x = await fetch(`${base}/api/accounting/export?${period()}`, { headers: { authorization: `Bearer ${adm}` } });
    expect(x.status).toBe(200);
    expect(x.headers.get('content-disposition')).toMatch(/gestoria_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.xlsx/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await x.arrayBuffer()) as never);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Resumen', 'Emitidas', 'Recibidas', 'Cobros', 'Pagos']);
    const em = wb.getWorksheet('Emitidas')!;
    const row = em.getRows(2, em.rowCount)!.find((r) => r.getCell(1).value === inv.fullNumber)!;
    expect(row.getCell(6).value).toBe(21);
    expect(row.getCell(7).value).toBe(60);
    expect(row.getCell(9).value).toBe(72.6);
    expect(String(row.getCell(12).value)).toMatch(/^[0-9A-F]{64}$/);
    const rc = wb.getWorksheet('Recibidas')!;
    expect(rc.getRows(2, rc.rowCount)!.some((r) => r.getCell(4).value === number && r.getCell(11).value === '')).toBe(true); // en xlsx no hay archivo

    const z = await fetch(`${base}/api/accounting/export?${period()}&format=zip`, { headers: { authorization: `Bearer ${adm}` } });
    expect(z.headers.get('content-type')).toBe('application/zip');
    const files = readZip(Buffer.from(await z.arrayBuffer()));
    const pdfName = [...files.keys()].find((k) => k.startsWith('recibidas/') && k.includes(number))!;
    expect(pdfName).toMatch(/^recibidas\/\d{4}-\d{2}-\d{2}_Proveedor_Nandu_.+\.pdf$/);
    expect(files.get(pdfName)!.equals(PDF)).toBe(true);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load([...files.entries()].find(([k]) => k.endsWith('.xlsx'))![1] as never);
    const rz = book.getWorksheet('Recibidas')!;
    expect(rz.getRows(2, rz.rowCount)!.some((r) => r.getCell(4).value === number && r.getCell(11).value === pdfName)).toBe(true);
    const log = await prisma.auditLog.findFirst({ where: { action: 'ACCOUNTING_EXPORTED' }, orderBy: { id: 'desc' } });
    expect(log?.data).toMatchObject({ format: 'zip' });
    await prisma.auditLog.deleteMany({ where: { action: 'ACCOUNTING_EXPORTED' } });
  });
});

describe('albaranes (RN-60)', () => {
  const note = (body: object, token = rec) => api('/api/delivery-notes', { method: 'POST', auth: token, body });
  const getNote = async (id: number) => (await api(`/api/delivery-notes/${id}`, { auth: rec })).json;
  const invFrom = (body: object, token = rec) => api('/api/invoices', { method: 'POST', auth: token, body });
  const L = (description: string, unitPrice: number, quantity = 1) => ({ description, quantity, unitPrice, taxRate: 21 });

  /** Reparación con presupuesto aprobado y la herramienta ya reparada. */
  async function repaired(withQuote = true) {
    const cid = await customer();
    const t = await api('/api/tools', { method: 'POST', auth: rec, body: { customerId: cid, type: 'Taladro', brand: 'Bosch', model: 'AL1' } });
    const r = await api('/api/repairs', { method: 'POST', auth: rec, body: { toolId: t.json.id, declaredFault: 'Falla', visualState: 'Ok' } });
    if (withQuote) {
      await api(`/api/repairs/${r.json.id}/transition`, { method: 'POST', auth: tec, body: { to: 'EN_REVISION' } });
      await api(`/api/repairs/${r.json.id}/quote`, { method: 'PUT', auth: tec, body: { items: [{ type: 'LABOR', description: 'Mano de obra', quantity: 1, unitPrice: 40, taxRate: 21 }, { type: 'OTHER', description: 'Escobillas', quantity: 2, unitPrice: 10, taxRate: 21 }] } });
      await prisma.quoteVersion.updateMany({ where: { quote: { repairId: r.json.id } }, data: { status: 'APROBADO' } });
    }
    return { id: r.json.id as number, cid };
  }
  const setStatus = (id: number, status: 'REPARADO' | 'LISTO_PARA_RETIRAR') => prisma.repair.update({ where: { id }, data: { status } });

  it('se genera al entregar, valorado con el presupuesto aprobado, y solo uno por reparación', async () => {
    const { id, cid } = await repaired();
    expect((await note({ repairId: id })).json.code).toBe('REPAIR_NOT_READY'); // aún sin reparar
    await setStatus(id, 'REPARADO');
    const r = await note({ repairId: id, notes: 'Entregada con el maletín' });
    expect(r.status).toBe(201);
    expect(r.json.number).toMatch(/^ALB-\d{4}-\d{6}$/);
    expect(r.json).toMatchObject({ status: 'PENDIENTE', customerId: cid, repairId: id, canInvoice: true, notes: 'Entregada con el maletín' });
    expect(r.json.lines.map((l: { description: string }) => l.description)).toEqual(['Mano de obra', 'Escobillas']);
    expect(Number(r.json.total)).toBe(72.6); // (40 + 20) × 1,21
    expect(r.json.repair).toMatchObject({ tool: { brand: 'Bosch' } });
    expect((await note({ repairId: id })).json.code).toBe('REPAIR_ALREADY_HAS_NOTE');
    expect((await api(`/api/delivery-notes?repairId=${id}`, { auth: rec })).json).toHaveLength(1);
    expect((await api(`/api/delivery-notes/${r.json.id}`, { auth: tec })).status).toBe(403); // el técnico no accede
  });
  it('sin presupuesto (garantía) va sin valorar; uno suelto exige líneas', async () => {
    const { id } = await repaired(false);
    await setStatus(id, 'LISTO_PARA_RETIRAR');
    const w = await note({ repairId: id });
    expect(w.json.lines).toHaveLength(0);
    expect(Number(w.json.total)).toBe(0);
    const cid = await customer();
    expect((await note({ customerId: cid })).json.code).toBe('NO_LINES');
    expect((await note({ customerId: cid, lines: [L('Venta', -5)] })).json.code).toBe('NEGATIVE_LINES');
    const free = await note({ customerId: cid, lines: [L('Taladro nuevo', 100)] });
    expect(free.status).toBe(201);
    expect(free.json.repairId).toBeNull();
  });
  it('se edita y se anula mientras está pendiente', async () => {
    const cid = await customer();
    const n = (await note({ customerId: cid, lines: [L('A', 10)] })).json;
    const up = await api(`/api/delivery-notes/${n.id}`, { method: 'PUT', auth: rec, body: { lines: [L('A', 10), L('B', 20)], notes: 'Revisado' } });
    expect(up.json.lines).toHaveLength(2);
    expect(Number(up.json.total)).toBe(36.3);
    const v = (reason: string) => api(`/api/delivery-notes/${n.id}/void`, { method: 'POST', auth: rec, body: { reason } });
    expect((await v('x')).status).toBe(400);
    expect((await v('Emitido por error')).status).toBe(204);
    expect((await v('Otra vez más')).json.code).toBe('NOT_PENDING');
    expect((await api(`/api/delivery-notes/${n.id}`, { method: 'PUT', auth: rec, body: { notes: 'x' } })).json.code).toBe('NOTE_LOCKED');
    expect((await invFrom({ deliveryNoteIds: [n.id] })).json.code).toBe('NOTE_VOIDED');
    expect((await getNote(n.id)).canInvoice).toBe(false);
  });
  it('se factura: la factura toma sus líneas, el albarán queda enlazado y no se factura dos veces', async () => {
    const cid = await customer();
    const n = (await note({ customerId: cid, lines: [L('Reparación', 100)] })).json;
    const inv = await invFrom({ deliveryNoteIds: [n.id] });
    expect(inv.status).toBe(201);
    expect(inv.json).toMatchObject({ customerId: cid, status: 'BORRADOR' });
    expect(inv.json.lines[0].description).toBe('Reparación');
    expect(inv.json.notes).toContain(n.number);
    expect(inv.json.deliveryNotes).toEqual([{ id: n.id, number: n.number }]);
    const after = await getNote(n.id);
    expect(after).toMatchObject({ status: 'FACTURADO', canInvoice: false, invoice: { id: inv.json.id } });
    expect((await invFrom({ deliveryNoteIds: [n.id] })).json.code).toBe('NOTE_ALREADY_INVOICED');
    expect((await api(`/api/delivery-notes/${n.id}`, { method: 'PUT', auth: rec, body: { notes: 'x' } })).json.code).toBe('NOTE_LOCKED');
    // Al eliminar el borrador el albarán vuelve a estar disponible.
    await api(`/api/invoices/${inv.json.id}`, { method: 'DELETE', auth: rec });
    expect(await getNote(n.id)).toMatchObject({ status: 'PENDIENTE', canInvoice: true, invoice: null });
  });
  it('agrupa varios albaranes del mismo cliente en una factura y no mezcla clientes', async () => {
    const cid = await customer();
    const a = (await note({ customerId: cid, lines: [L('Uno', 10)] })).json;
    const b = (await note({ customerId: cid, lines: [L('Dos', 20), L('Tres', 30)] })).json;
    const other = (await note({ customerId: await customer(), lines: [L('Ajeno', 5)] })).json;
    expect((await invFrom({ deliveryNoteIds: [a.id, other.id] })).json.code).toBe('MIXED_CUSTOMERS');
    const inv = await invFrom({ deliveryNoteIds: [a.id, b.id] });
    expect(inv.status).toBe(201);
    expect(inv.json.lines.map((l: { description: string }) => l.description)).toEqual(['Uno', 'Dos', 'Tres']);
    expect(inv.json.notes).toContain(a.number);
    expect(inv.json.notes).toContain(b.number);
    expect((await getNote(a.id)).invoice.id).toBe(inv.json.id);
    expect((await getNote(b.id)).invoice.id).toBe(inv.json.id);
  });
  it('facturar la reparación usa su albarán; uno sin valorar pide las líneas', async () => {
    const { id } = await repaired();
    await setStatus(id, 'REPARADO');
    const n = (await note({ repairId: id })).json;
    const inv = await invFrom({ repairId: id });
    expect(inv.status).toBe(201);
    expect(inv.json.deliveryNotes[0].id).toBe(n.id);
    expect(Number(inv.json.total)).toBe(72.6);
    expect(inv.json.repairId).toBe(id);

    const w = await repaired(false);
    await setStatus(w.id, 'REPARADO');
    const free = (await note({ repairId: w.id })).json;
    expect((await invFrom({ deliveryNoteIds: [free.id] })).json.code).toBe('NOTE_WITHOUT_LINES');
    const manual = await invFrom({ deliveryNoteIds: [free.id], lines: [L('Revisión', 30)] });
    expect(manual.status).toBe(201);
    expect((await getNote(free.id)).status).toBe('FACTURADO');
  });
  it('dos albaranes a la vez de la misma reparación: solo se crea uno; y dos facturas de la misma reparación, solo una', async () => {
    const { id } = await repaired();
    await setStatus(id, 'REPARADO');
    const a = await Promise.all([1, 2, 3].map(() => note({ repairId: id })));
    expect(a.filter((x) => x.status === 201)).toHaveLength(1);
    expect(a.filter((x) => x.json?.code === 'REPAIR_ALREADY_HAS_NOTE')).toHaveLength(2);
    const w = await repaired();
    const f = await Promise.all([1, 2, 3].map(() => invFrom({ repairId: w.id, lines: [L('Revisión', 30)] })));
    expect(f.filter((x) => x.status === 201)).toHaveLength(1);
  });
  it('dos facturas a la vez del mismo albarán: solo prospera una', async () => {
    const n = (await note({ customerId: await customer(), lines: [L('Pieza', 50)] })).json;
    const r = await Promise.all([1, 2, 3].map(() => invFrom({ deliveryNoteIds: [n.id] })));
    expect(r.filter((x) => x.status === 201)).toHaveLength(1);
  });
  it('si la factura se anula con una rectificativa el albarán se puede facturar de nuevo', async () => {
    const n = (await note({ customerId: await customer(), lines: [L('Pieza', 50)] })).json;
    const inv = (await issue((await invFrom({ deliveryNoteIds: [n.id] })).json.id)).json;
    expect((await getNote(n.id)).canInvoice).toBe(false);
    const rect = await api(`/api/invoices/${inv.id}/rectify`, { method: 'POST', auth: adm, body: { reason: 'Se factura de nuevo' } });
    await issue(rect.json.id);
    expect((await getNote(n.id))).toMatchObject({ status: 'FACTURADO', canInvoice: true });
    const again = await invFrom({ deliveryNoteIds: [n.id] });
    expect(again.status).toBe(201);
    expect((await getNote(n.id)).invoice.id).toBe(again.json.id);
  });
  it('filtra por estado y texto', async () => {
    const cid = await customer();
    const a = (await note({ customerId: cid, lines: [L('A', 10)] })).json;
    const b = (await note({ customerId: cid, lines: [L('B', 10)] })).json;
    await invFrom({ deliveryNoteIds: [b.id] });
    const ids = async (q: string) => (await api(`/api/delivery-notes?customerId=${cid}&${q}`, { auth: rec })).json.map((x: { id: number }) => x.id);
    expect(await ids('status=PENDIENTE')).toEqual([a.id]);
    expect(await ids('status=FACTURADO')).toEqual([b.id]);
    expect((await api(`/api/delivery-notes?q=${a.number}`, { auth: rec })).json.map((x: { id: number }) => x.id)).toContain(a.id);
  });
});
