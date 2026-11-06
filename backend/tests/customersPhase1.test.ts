import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';

vi.mock('../src/lib/email.js', async (orig) => ({ ...(await orig<typeof import('../src/lib/email.js')>()), sendEmail: vi.fn(async () => true) }));

const { cleanup } = await import('./cleanup.js');
const { app } = await import('../src/app.js');
const { prisma } = await import('../src/lib/prisma.js');
const { hashPassword } = await import('../src/lib/security.js');

let server: Server;
let base: string;
const PW = 'ClaveSegura123';
const DOMAIN = '@cust1.local';
const rnd = () => Math.random().toString(36).slice(2, 8);
const uniq = (p = 'c') => `test-${p}-${Date.now()}-${rnd()}${DOMAIN}`;
/** Nombre y teléfono únicos por prueba: así nada de otros tests (que usan «Ana» y 600123456) cuenta como duplicado. */
const aName = () => `Zacarías ${rnd()} Quintanilla ${rnd()}`;
const aPhone = () => `6${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;

async function api(path: string, opts: { method?: string; body?: object; auth?: string } = {}) {
  const res = await fetch(base + path, {
    method: opts.method ?? 'GET',
    headers: { 'content-type': 'application/json', ...(opts.auth ? { authorization: `Bearer ${opts.auth}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => null), headers: res.headers };
}
async function userWith(role: string) {
  const email = uniq(role.toLowerCase());
  const r = await prisma.role.findUniqueOrThrow({ where: { name: role } });
  await prisma.user.create({ data: { email, firstName: 'T', lastName: role, roleId: r.id, passwordHash: await hashPassword(PW), status: 'ACTIVE', emailVerifiedAt: new Date() } });
  return (await api('/api/auth/login', { method: 'POST', body: { email, password: PW } })).json.accessToken as string;
}
let rec: string, tec: string, adm: string;
const create = (body: object, token = rec) => api('/api/customers', { method: 'POST', auth: token, body: { email: uniq('cu'), ...body } });

beforeAll(async () => {
  await new Promise<void>((r) => { server = app.listen(0, () => r()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  [rec, tec, adm] = await Promise.all([userWith('RECEPCION'), userWith('TECNICO'), userWith('ADMIN')]);
});
afterAll(async () => {
  await cleanup(prisma, DOMAIN);
  await new Promise((r) => server.close(r));
});

describe('posibles duplicados (RN-48)', () => {
  it('avisa por nombre aunque cambie el orden, las tildes o las mayúsculas', async () => {
    const name = aName();
    const a = await create({ name, phone: aPhone() });
    expect(a.status).toBe(201);
    const [first, ...rest] = name.split(' ');
    const swapped = `${rest.join(' ').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '')}, ${first}`;
    const dup = await create({ name: swapped, checkDuplicates: true });
    expect(dup.status).toBe(409);
    expect(dup.json.code).toBe('DUPLICATE_CANDIDATES');
    expect(dup.json.data.candidates).toEqual([expect.objectContaining({ id: a.json.id, reasons: ['name'] })]);
  });

  it('avisa por teléfono aunque cambie el formato (+34, espacios)', async () => {
    const phone = aPhone();
    const a = await create({ name: aName(), phone });
    const dup = await create({ name: aName(), phone: `+34 ${phone.slice(0, 3)} ${phone.slice(3, 6)} ${phone.slice(6)}`, checkDuplicates: true });
    expect(dup.status).toBe(409);
    expect(dup.json.data.candidates[0]).toMatchObject({ id: a.json.id, reasons: ['phone'] });
  });

  it('sin checkDuplicates no avisa (compatibilidad con quien ya usa la API)', async () => {
    const name = aName();
    await create({ name });
    expect((await create({ name })).status).toBe(201);
  });

  it('confirmar exige un motivo; queda anotado en la auditoría', async () => {
    const name = aName();
    const a = await create({ name });
    expect((await create({ name, checkDuplicates: true, confirmDuplicate: true })).status).toBe(409);
    expect((await create({ name, checkDuplicates: true, confirmDuplicate: true, duplicateReason: 'ya' })).status).toBe(409);
    const ok = await create({ name, checkDuplicates: true, confirmDuplicate: true, duplicateReason: 'Es su hijo, otra ficha' });
    expect(ok.status).toBe(201);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'CUSTOMER_CREATED', entityId: String(ok.json.id) } });
    expect(log.data).toMatchObject({ duplicateReviewed: { reason: 'Es su hijo, otra ficha', candidates: [a.json.id] } });
  });

  it('también compara con los contactos de la ficha', async () => {
    const a = await create({ name: aName() });
    const phone = aPhone();
    expect((await api(`/api/customers/${a.json.id}/contacts`, { method: 'POST', auth: rec, body: { name: 'Administración', phone } })).status).toBe(201);
    const dup = await create({ name: aName(), phone, checkDuplicates: true });
    expect(dup.status).toBe(409);
    expect(dup.json.data.candidates[0].id).toBe(a.json.id);
  });

  it('al editar solo avisa por lo que cambia (y no se compara consigo misma)', async () => {
    const other = await create({ name: aName() });
    const a = await create({ name: aName(), phone: aPhone() });
    // Cambiar solo las observaciones no avisa.
    expect((await api(`/api/customers/${a.json.id}`, { method: 'PATCH', auth: rec, body: { notes: 'hola', checkDuplicates: true } })).status).toBe(200);
    // Poner el nombre de otra ficha, sí.
    const clash = await api(`/api/customers/${a.json.id}`, { method: 'PATCH', auth: rec, body: { name: other.json.name, checkDuplicates: true } });
    expect(clash.status).toBe(409);
    expect(clash.json.data.candidates.map((c: { id: number }) => c.id)).toEqual([other.json.id]);
    // Guardar la ficha con su propio nombre no choca consigo misma.
    expect((await api(`/api/customers/${a.json.id}`, { method: 'PATCH', auth: rec, body: { name: a.json.name, checkDuplicates: true } })).status).toBe(200);
  });

  it('la búsqueda previa necesita poder leer clientes', async () => {
    const name = aName();
    const a = await create({ name });
    const r = await api(`/api/customers/duplicates?name=${encodeURIComponent(name)}`, { auth: tec });
    expect(r.status).toBe(200);
    expect(r.json[0].id).toBe(a.json.id);
    expect((await api('/api/customers/duplicates?name=x')).status).toBe(401);
    expect((await api(`/api/customers/duplicates?name=${encodeURIComponent(name)}`, { auth: await userWith('CLIENTE') })).status).toBe(403);
  });

  it('un nombre demasiado corto no genera avisos', async () => {
    await create({ name: 'Al' });
    expect((await create({ name: 'Al', checkDuplicates: true })).status).toBe(201);
  });
});

describe('ediciones simultáneas (RN-49)', () => {
  it('rechaza guardar con una versión vieja y acepta la vigente', async () => {
    const c = await create({ name: aName() });
    expect(c.json.version).toBe(1);
    const first = await api(`/api/customers/${c.json.id}`, { method: 'PATCH', auth: rec, body: { notes: 'A', version: 1 } });
    expect(first.status).toBe(200);
    expect(first.json.version).toBe(2);
    const stale = await api(`/api/customers/${c.json.id}`, { method: 'PATCH', auth: rec, body: { notes: 'B', version: 1 } });
    expect(stale.status).toBe(409);
    expect(stale.json.code).toBe('STALE_VERSION');
    expect(stale.json.data.version).toBe(2);
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: c.json.id } })).notes).toBe('A'); // no pisó nada
    expect((await api(`/api/customers/${c.json.id}`, { method: 'PATCH', auth: rec, body: { notes: 'B', version: 2 } })).status).toBe(200);
  });

  it('sin versión también guarda y la sube', async () => {
    const c = await create({ name: aName() });
    expect((await api(`/api/customers/${c.json.id}`, { method: 'PATCH', auth: rec, body: { notes: 'x' } })).json.version).toBe(2);
  });

  it('dos guardados a la vez con la misma versión: solo uno gana', async () => {
    const c = await create({ name: aName() });
    const both = await Promise.all([1, 2].map((n) => api(`/api/customers/${c.json.id}`, { method: 'PATCH', auth: rec, body: { notes: `n${n}`, version: 1 } })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});

describe('personas de contacto (RN-49)', () => {
  it('alta, edición y baja con permisos y validación', async () => {
    const c = await create({ name: aName() });
    const url = `/api/customers/${c.json.id}/contacts`;
    expect((await api(url, { method: 'POST', auth: rec, body: { name: 'Sin datos' } })).status).toBe(400); // hace falta email o teléfono
    expect((await api(url, { method: 'POST', auth: rec, body: { name: 'Mal', email: 'no-es-email' } })).status).toBe(400);
    expect((await api(url, { method: 'POST', auth: rec, body: { name: 'Mal', phone: '12' } })).status).toBe(400);
    expect((await api(url, { method: 'POST', auth: rec, body: { name: 'Mal', phone: '600111222', purposes: ['OTRO'] } })).status).toBe(400);
    expect((await api(url, { method: 'POST', auth: tec, body: { name: 'T', phone: '600111222' } })).status).toBe(403); // el técnico solo lee

    const ok = await api(url, { method: 'POST', auth: rec, body: { name: 'Marta Gómez', role: 'Administración', email: 'MARTA@x.es', purposes: ['BILLING', 'QUOTES'] } });
    expect(ok.status).toBe(201);
    expect(ok.json).toMatchObject({ email: 'marta@x.es', purposes: ['BILLING', 'QUOTES'] });

    expect((await api(`${url}/${ok.json.id}`, { method: 'PATCH', auth: rec, body: { email: '' } })).status).toBe(400); // se quedaría sin forma de contacto
    const upd = await api(`${url}/${ok.json.id}`, { method: 'PATCH', auth: rec, body: { phone: '600111222', email: '' } });
    expect(upd.status).toBe(200);
    expect(upd.json).toMatchObject({ email: null, phone: '600111222' });

    expect((await api(url, { auth: tec })).json).toHaveLength(1);
    expect((await api(`/api/customers/${c.json.id}`, { auth: rec })).json.contacts).toHaveLength(1);
    expect((await api(`${url}/${ok.json.id}`, { method: 'DELETE', auth: rec })).status).toBe(204);
    expect((await api(url, { auth: rec })).json).toEqual([]);
    expect(await prisma.auditLog.count({ where: { entityId: String(c.json.id), action: { startsWith: 'CUSTOMER_CONTACT_' } } })).toBe(3);
  });

  it('un contacto de otro cliente responde 404', async () => {
    const a = await create({ name: aName() });
    const b = await create({ name: aName() });
    const ct = await api(`/api/customers/${a.json.id}/contacts`, { method: 'POST', auth: rec, body: { name: 'X', phone: '600111222' } });
    expect((await api(`/api/customers/${b.json.id}/contacts/${ct.json.id}`, { method: 'PATCH', auth: rec, body: { name: 'Y' } })).status).toBe(404);
    expect((await api(`/api/customers/${b.json.id}/contacts/${ct.json.id}`, { method: 'DELETE', auth: rec })).status).toBe(404);
  });

  it('el buscador de clientes encuentra por el nombre de un contacto', async () => {
    const c = await create({ name: aName() });
    const who = `Contacto${rnd()}`;
    await api(`/api/customers/${c.json.id}/contacts`, { method: 'POST', auth: rec, body: { name: who, phone: '600111222' } });
    const r = await api(`/api/customers?search=${who}`, { auth: rec });
    expect(r.json.map((x: { id: number }) => x.id)).toEqual([c.json.id]);
  });
});

describe('origen, etiquetas y consentimiento (RN-49, RN-51)', () => {
  it('guarda el origen y las etiquetas sin repetidas, y se filtra por etiqueta', async () => {
    const tag = `obra${rnd()}`;
    const c = await create({ name: aName(), source: 'Recomendación', tags: [tag, tag.toUpperCase(), ' vip '] });
    expect(c.json.source).toBe('Recomendación');
    expect(c.json.tags).toEqual([tag, 'vip']);
    expect((await api(`/api/customers?tag=${tag}`, { auth: rec })).json.map((x: { id: number }) => x.id)).toEqual([c.json.id]);
    expect((await api(`/api/customers/${c.json.id}`, { method: 'PATCH', auth: rec, body: { tags: [] } })).json.tags).toEqual([]);
    expect((await create({ name: aName(), tags: Array.from({ length: 11 }, (_, i) => `t${i}`) })).status).toBe(400);
  });

  it('el consentimiento comercial anota fecha y vía, se puede retirar y queda auditado', async () => {
    const c = await create({ name: aName(), marketingConsent: true, marketingConsentSource: 'Mostrador' });
    expect(c.json).toMatchObject({ marketingConsent: true, marketingConsentSource: 'Mostrador' });
    expect(c.json.marketingConsentAt).toBeTruthy();
    const off = await api(`/api/customers/${c.json.id}`, { method: 'PATCH', auth: rec, body: { marketingConsent: false } });
    expect(off.json).toMatchObject({ marketingConsent: false, marketingConsentAt: null, marketingConsentSource: null });
    await api(`/api/customers/${c.json.id}`, { method: 'PATCH', auth: rec, body: { marketingConsent: false } }); // sin cambio: no se vuelve a anotar
    expect(await prisma.auditLog.count({ where: { action: 'CUSTOMER_CONSENT_CHANGED', entityId: String(c.json.id) } })).toBe(2);
  });

  it('guardar la ficha con el mismo consentimiento no reinicia su fecha', async () => {
    const c = await create({ name: aName(), marketingConsent: true });
    await new Promise((r) => setTimeout(r, 20));
    const again = await api(`/api/customers/${c.json.id}`, { method: 'PATCH', auth: rec, body: { notes: 'x', marketingConsent: true, marketingConsentSource: 'Web' } });
    expect(again.json.marketingConsentAt).toBe(c.json.marketingConsentAt);
    expect(again.json.marketingConsentSource).toBe('taller');
  });

  it('por defecto no hay consentimiento', async () => {
    expect((await create({ name: aName() })).json.marketingConsent).toBe(false);
  });
});

describe('inactivar y reactivar (RN-50)', () => {
  const tool = async (customerId: number) => (await api('/api/tools', { method: 'POST', auth: rec, body: { customerId, type: 'Taladro', brand: 'Bosch', model: 'GSB' } })).json.id as number;
  const receive = (toolId: number) => api('/api/repairs', { method: 'POST', auth: rec, body: { toolId, declaredFault: 'No enciende', visualState: 'Rayada' } });

  it('exige un motivo y avisa de las reparaciones sin cerrar', async () => {
    const c = await create({ name: aName() });
    const t = await tool(c.json.id);
    const r = await receive(t);
    expect(r.status).toBe(201);
    expect((await api(`/api/customers/${c.json.id}/inactivate`, { method: 'POST', auth: rec, body: { reason: 'no' } })).status).toBe(400);
    const open = await api(`/api/customers/${c.json.id}/inactivate`, { method: 'POST', auth: rec, body: { reason: 'Ya no trabaja con nosotros' } });
    expect(open.status).toBe(409);
    expect(open.json.code).toBe('HAS_OPEN_REPAIRS');
    expect(open.json.data.repairs).toEqual([expect.objectContaining({ id: r.json.id, number: r.json.number })]);
    // Cancelada la reparación, ya se puede.
    expect((await api(`/api/repairs/${r.json.id}/transition`, { method: 'POST', auth: rec, body: { to: 'CANCELADO', comment: 'Prueba' } })).status).toBe(200);
    const done = await api(`/api/customers/${c.json.id}/inactivate`, { method: 'POST', auth: rec, body: { reason: 'Ya no trabaja con nosotros' } });
    expect(done.status).toBe(200);
    expect(done.json).toMatchObject({ active: false, inactiveReason: 'Ya no trabaja con nosotros' });
    expect((await api(`/api/customers/${c.json.id}/inactivate`, { method: 'POST', auth: rec, body: { reason: 'otra vez' } })).json.code).toBe('ALREADY_INACTIVE');
  });

  it('un cliente inactivo no admite reparaciones nuevas hasta reactivarlo, y conserva su historial', async () => {
    const c = await create({ name: aName() });
    const t = await tool(c.json.id);
    expect((await api(`/api/customers/${c.json.id}/inactivate`, { method: 'POST', auth: rec, body: { reason: 'Cierre de la empresa' } })).status).toBe(200);
    const blocked = await receive(t);
    expect(blocked.status).toBe(409);
    expect(blocked.json.code).toBe('CUSTOMER_INACTIVE');
    expect((await api(`/api/customers/${c.json.id}`, { auth: rec })).json.tools).toHaveLength(1); // sigue visible
    expect((await api(`/api/customers/${c.json.id}/reactivate`, { method: 'POST', auth: rec, body: {} })).json).toMatchObject({ active: true, inactiveReason: null });
    expect((await receive(t)).status).toBe(201);
    expect((await api(`/api/customers/${c.json.id}/reactivate`, { method: 'POST', auth: rec, body: {} })).json.code).toBe('ALREADY_ACTIVE');
  });

  it('se filtra la lista por estado y solo quien edita clientes puede inactivar', async () => {
    const c = await create({ name: aName() });
    expect((await api(`/api/customers/${c.json.id}/inactivate`, { method: 'POST', auth: tec, body: { reason: 'Sin permiso' } })).status).toBe(403);
    await api(`/api/customers/${c.json.id}/inactivate`, { method: 'POST', auth: rec, body: { reason: 'Se mudó al extranjero' } });
    const q = encodeURIComponent(c.json.name);
    expect((await api(`/api/customers?search=${q}&status=inactive`, { auth: rec })).json.map((x: { id: number }) => x.id)).toEqual([c.json.id]);
    expect((await api(`/api/customers?search=${q}&status=active`, { auth: rec })).json).toEqual([]);
    expect(await prisma.auditLog.count({ where: { action: 'CUSTOMER_INACTIVATED', entityId: String(c.json.id) } })).toBe(1);
  });
});

describe('exportación de datos (RN-51)', () => {
  it('solo el administrador la descarga y trae los datos y su historial', async () => {
    const c = await create({ name: aName(), phone: aPhone(), tags: ['vip'] });
    await api(`/api/customers/${c.json.id}/contacts`, { method: 'POST', auth: rec, body: { name: 'Marta', phone: '600111222' } });
    expect((await api(`/api/customers/${c.json.id}/export`, { auth: rec })).status).toBe(403);
    expect((await api(`/api/customers/${c.json.id}/export`)).status).toBe(401);
    const r = await api(`/api/customers/${c.json.id}/export`, { auth: adm });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-disposition')).toContain(`cliente-${c.json.id}.json`);
    expect(r.json.customer).toMatchObject({ id: c.json.id, name: c.json.name, tags: ['vip'] });
    expect(r.json.customer.contacts).toHaveLength(1);
    expect(r.json.changeHistory.map((h: { action: string }) => h.action)).toEqual(expect.arrayContaining(['CUSTOMER_CREATED', 'CUSTOMER_CONTACT_ADDED']));
    expect(await prisma.auditLog.count({ where: { action: 'CUSTOMER_EXPORTED', entityId: String(c.json.id) } })).toBe(1);
    expect((await api('/api/customers/99999999/export', { auth: adm })).status).toBe(404);
  });
});
