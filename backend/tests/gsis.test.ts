import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import sharp from 'sharp';

// La clave es de mentira y GSIS se simula: estos tests no llaman nunca al proveedor real.
process.env.APIKEY_GSIS = 'test-key';

const { cleanup } = await import('./cleanup.js');
const { app } = await import('../src/app.js');
const { prisma } = await import('../src/lib/prisma.js');
const { hashPassword } = await import('../src/lib/security.js');
const { invalidateSettings } = await import('../src/lib/settings.js');
const { resetGsisCallCount } = await import('../src/lib/gsisClient.js');

const realFetch = globalThis.fetch;
type Handler = (path: string, params: URLSearchParams) => Response;
let handler: Handler;
let gsisCalls: string[] = [];
let keysSeen = new Set<string | null>();

const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const notFoundRes = () => new Response(null, { status: 404 });

vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.origin !== 'https://gsis.pdms.com') return realFetch(input, init);
  gsisCalls.push(url.pathname.replace('/api/public', '') + url.search);
  keysSeen.add(new Headers(init?.headers).get('Public-API-Key'));
  return Promise.resolve(handler(url.pathname.replace('/api/public', ''), url.searchParams));
});

let server: Server;
let base: string;
const PW = 'ClaveSegura123';
const DOMAIN = '@gsis.local';
const uniq = (p = 'g') => `test-${p}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${DOMAIN}`;

async function api(path: string, auth?: string) {
  const res = await fetch(base + path, { headers: auth ? { authorization: `Bearer ${auth}` } : {} });
  const buf = Buffer.from(await res.arrayBuffer());
  const type = res.headers.get('content-type') ?? '';
  return { status: res.status, type, buf, json: type.includes('json') ? JSON.parse(buf.toString()) : null, headers: res.headers };
}

// ---- Datos simulados (formato real de GSIS). Los identificadores son altos para no chocar con nada real. ----
const M = 9_000_001, M_ES = 9_000_002, M_GB = 9_000_003;
const P = { a: 9_100_001, b: 9_100_002, del: 9_100_003, sub: 9_100_004 };
const D = { tif: 9_200_001, pdf: 9_200_002, rtf: 9_200_003 };
const desc = (es: string | null, en: string) => [...(es ? [{ languageCode: 'ES', description: es }] : []), { languageCode: 'EN', description: en }];
const summary = (id: number, market: string, status: string, type = '1') => ({ id, brandDescription: 'DEWALT', productNumber: 'TESTMODEL1', typeIdentifier: type, marketCode: market, typeStatus: status });

const partDetails: Record<number, object> = {
  [P.a]: { id: P.a, partNumber: 'N-A', partType: 'Service Part', partDescription: desc('TORNILLO', 'SCREW'), substitutedByPartIds: [], bomEntries: null, documents: [] },
  [P.b]: { id: P.b, partNumber: 'N-B', partType: 'Service Part', partDescription: desc(null, 'GEARCASE'), substitutedByPartIds: [], bomEntries: null, documents: [] },
  [P.sub]: { id: P.sub, partNumber: 'N-OLD', partType: 'Service Part', partDescription: desc('VIEJA', 'OLD'), substitutedByPartIds: [P.b], bomEntries: null, documents: [] },
};
const docDetails: Record<number, object> = {
  [D.tif]: { id: D.tif, fileName: 'EA1.gif', documentType: 'Exploded Diagram', language: 'EN', documentHotspots: [{ itemNumber: 1, itemAlias: null, x: 50, y: 20 }, { itemNumber: 2, itemAlias: null, x: 10, y: 30 }] },
  [D.pdf]: { id: D.pdf, fileName: 'manual.pdf', documentType: 'Instruction Manual', language: 'EN', documentHotspots: [] },
  [D.rtf]: { id: D.rtf, fileName: 'aviso.rtf', documentType: 'Repair Notice or Repair Instruction', language: 'EN', documentHotspots: [] },
};
let tiff: Buffer;

const defaultHandler: Handler = (path, q) => {
  if (path === '/productmarkettypes') {
    return q.get('productNumber') === 'TESTMODEL1' ? jsonRes([summary(M, 'B2', 'Live'), summary(M_ES, 'ES', 'Discontinued'), summary(M_GB, 'GB', 'Live')]) : notFoundRes();
  }
  if (path === `/productmarkettypes/${M}`) {
    return jsonRes({
      ...summary(M, 'B2', 'Live'), productDescription: desc('AMOLADORA', 'ANGLE GRINDER'), productHierarchy: { level2: 'METAL', level3: 'AMOLADORAS 230MM' },
      bomEntries: [
        { partId: P.a, itemNumber: '10', quantityPer: 1, bomEntryStatus: 'Active', partType: 'Service Part' },
        { partId: P.b, itemNumber: '2', quantityPer: 2, bomEntryStatus: 'New', partType: 'Service Part' },
        { partId: P.del, itemNumber: '3', quantityPer: 1, bomEntryStatus: 'Deleted', partType: 'Service Part' },
        { partId: P.sub, itemNumber: '4', quantityPer: 1, bomEntryStatus: 'Substituted', partType: 'Service Part' },
      ],
      documents: [{ id: D.tif }, { id: D.pdf }, { id: D.rtf }],
    });
  }
  let m = path.match(/^\/parts\/(\d+)$/);
  if (m) return partDetails[+m[1]] ? jsonRes(partDetails[+m[1]]) : notFoundRes();
  m = path.match(/^\/documents\/(\d+)$/);
  if (m) return docDetails[+m[1]] ? jsonRes(docDetails[+m[1]]) : notFoundRes();
  m = path.match(/^\/documents\/download\/(\d+)$/);
  if (m && +m[1] === D.tif) return new Response(new Uint8Array(tiff), { headers: { 'content-type': 'image/tif' } });
  if (m && +m[1] === D.pdf) return new Response('%PDF-1.4 fake', { headers: { 'content-type': 'application/pdf', 'content-length': '13' } });
  if (m && +m[1] === D.rtf) return new Response('{\\rtf1}', { headers: { 'content-type': 'application/rtf' } });
  return notFoundRes();
};

async function setSetting(key: string, value: string | null) {
  if (value === null) await prisma.settings.deleteMany({ where: { key } });
  else await prisma.settings.upsert({ where: { key }, create: { key, value }, update: { value } });
  invalidateSettings();
}
const wipeCache = () => prisma.gsisCache.deleteMany({ where: { OR: [{ key: { contains: 'TESTMODEL' } }, { key: { contains: 'TESTDOWN' } }, { key: { in: [M, M_ES, M_GB].map((i) => `pmt:${i}`) } }, { key: { in: Object.values(P).map((i) => `part:${i}`) } }, { key: { in: Object.values(D).flatMap((i) => [`doc:${i}`, `img:${i}`]) } }] } });

let token: string;

beforeAll(async () => {
  tiff = await sharp({ create: { width: 200, height: 100, channels: 3, background: '#fff' } }).tiff().toBuffer();
  await new Promise<void>((r) => { server = app.listen(0, () => r()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const role = await prisma.role.findUniqueOrThrow({ where: { name: 'CLIENTE' } });
  const email = uniq();
  await prisma.user.create({ data: { email, firstName: 'Gsis', lastName: 'Test', roleId: role.id, passwordHash: await hashPassword(PW), status: 'ACTIVE', emailVerifiedAt: new Date() } });
  const login = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW }) });
  token = (await login.json()).accessToken;
  await wipeCache();
});
afterAll(async () => {
  await wipeCache();
  await setSetting('gsis.publicEnabled', null);
  await cleanup(prisma, DOMAIN);
  await new Promise((r) => server.close(r));
  vi.unstubAllGlobals();
});
beforeEach(async () => {
  handler = defaultHandler;
  gsisCalls = [];
  keysSeen = new Set();
  resetGsisCallCount();
  await setSetting('gsis.publicEnabled', null);
});

describe('acceso', () => {
  it('la ruta con sesión exige iniciar sesión', async () => {
    expect((await api('/api/diagram/search?q=TESTMODEL1')).status).toBe(401);
  });

  it('la web pública está apagada por defecto y no llama al proveedor', async () => {
    const r = await api('/api/public/diagram/search?q=TESTMODEL1');
    expect(r.status).toBe(503);
    expect(r.json.code).toBe('GSIS_DISABLED');
    expect(gsisCalls).toHaveLength(0);
  });

  it('el interruptor general apaga también la ruta con sesión', async () => {
    await setSetting('gsis.enabled', '0');
    try {
      expect((await api('/api/diagram/search?q=TESTMODEL1', token)).json.code).toBe('GSIS_DISABLED');
    } finally {
      await setSetting('gsis.enabled', null);
    }
  });
});

describe('búsqueda de modelos', () => {
  it('rechaza un número de modelo no válido', async () => {
    for (const q of ['', 'a', '../etc/passwd', 'DWE490?x=1', 'a'.repeat(60)]) {
      expect((await api(`/api/diagram/search?q=${encodeURIComponent(q)}`, token)).status, q).toBe(400);
    }
    expect(gsisCalls).toHaveLength(0);
  });

  it('ordena las variantes: mercado preferido (ES) primero y envía la clave solo en la cabecera', async () => {
    const r = await api('/api/diagram/search?q=%20testmodel1%20', token);
    expect(r.status).toBe(200);
    expect(r.json.query).toBe('TESTMODEL1');
    expect(r.json.variants.map((v: { market: string }) => v.market)).toEqual(['ES', 'B2', 'GB']);
    expect(keysSeen).toEqual(new Set(['test-key']));
    expect(gsisCalls.join()).not.toContain('test-key');
    expect(JSON.stringify(r.json)).not.toContain('gsis.pdms.com');
  });

  it('un modelo sin resultados (404 de GSIS) es una lista vacía, y se cachea', async () => {
    const a = await api('/api/diagram/search?q=TESTMODEL9', token);
    expect(a.status).toBe(200);
    expect(a.json.variants).toEqual([]);
    gsisCalls = [];
    await api('/api/diagram/search?q=TESTMODEL9', token);
    expect(gsisCalls).toHaveLength(0);
  });

  it('la segunda búsqueda sale de la caché', async () => {
    await api('/api/diagram/search?q=TESTMODEL1', token);
    gsisCalls = [];
    expect((await api('/api/diagram/search?q=TESTMODEL1', token)).status).toBe(200);
    expect(gsisCalls).toHaveLength(0);
  });

  it('si GSIS falla y no hay copia, responde 503 sin romper nada más', async () => {
    handler = () => new Response('boom', { status: 500 });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r = await api('/api/diagram/search?q=TESTDOWN1', token);
      expect(r.status).toBe(503);
      expect(r.json.code).toBe('GSIS_UNAVAILABLE');
    } finally {
      spy.mockRestore();
    }
    expect(gsisCalls.length).toBe(3); // 1 intento + 2 reintentos solo por ser un fallo transitorio
  });

  it('un 4xx del proveedor (p. ej. clave rechazada) no se reintenta', async () => {
    handler = () => new Response('no', { status: 401 });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await api('/api/diagram/search?q=TESTDOWN2', token)).status).toBe(503);
    } finally {
      spy.mockRestore();
    }
    expect(gsisCalls.length).toBe(1);
  });
});

describe('modelo, piezas y diagramas', () => {
  it('devuelve la lista de piezas ordenada, sin las eliminadas, en español y con sustituciones', async () => {
    const r = await api(`/api/diagram/models/${M}`, token);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id: M, productNumber: 'TESTMODEL1', description: 'AMOLADORA', category: 'AMOLADORAS 230MM', market: 'B2' });
    expect(r.json.parts.map((p: { itemNumber: string }) => p.itemNumber)).toEqual(['2', '4', '10']); // orden numérico, sin la «3» eliminada
    const [p2, p4, p10] = r.json.parts;
    expect(p2).toMatchObject({ partNumber: 'N-B', description: 'GEARCASE', quantity: 2 }); // sin traducción al español → inglés
    expect(p10).toMatchObject({ partNumber: 'N-A', description: 'TORNILLO' });
    expect(p4.substitutedBy).toEqual([{ partId: P.b, partNumber: 'N-B' }]);
    expect(JSON.stringify(r.json)).not.toContain('gsis.pdms.com');
  });

  it('con sesión ve todos los documentos; el despiece va primero', async () => {
    const r = await api(`/api/diagram/models/${M}`, token);
    expect(r.json.diagrams.map((d: { id: number }) => d.id)).toEqual([D.tif, D.pdf, D.rtf]);
    expect(r.json.diagrams[0]).toMatchObject({ kind: 'image', type: 'Exploded Diagram', hotspots: 2 });
  });

  it('la web pública solo ve los tipos de documento autorizados', async () => {
    await setSetting('gsis.publicEnabled', '1');
    const r = await api(`/api/public/diagram/models/${M}`);
    expect(r.status).toBe(200);
    expect(r.json.diagrams.map((d: { id: number }) => d.id)).toEqual([D.tif, D.pdf]);
    expect((await api(`/api/public/diagram/documents/${D.rtf}`)).status).toBe(404);
    expect((await api(`/api/public/diagram/documents/${D.rtf}/file`)).status).toBe(404);
    expect((await api(`/api/diagram/documents/${D.rtf}/file`, token)).status).toBe(200);
  });

  it('un modelo inexistente es 404 y un identificador raro, 400', async () => {
    expect((await api('/api/diagram/models/123456789', token)).status).toBe(404);
    for (const id of ['abc', '0', '-1', '1e3', '99999999999']) expect((await api(`/api/diagram/models/${id}`, token)).status, id).toBe(400);
  });

  it('el diagrama se convierte a PNG, con medidas y puntos; la segunda vez sale de la caché', async () => {
    const doc = await api(`/api/diagram/documents/${D.tif}`, token);
    expect(doc.status).toBe(200);
    expect(doc.json).toMatchObject({ kind: 'image', width: 200, height: 100, type: 'Exploded Diagram' });
    expect(doc.json.hotspots).toEqual([{ item: 1, alias: null, x: 50, y: 20 }, { item: 2, alias: null, x: 10, y: 30 }]);

    gsisCalls = [];
    const img = await api(`/api/diagram/documents/${D.tif}/image`, token);
    expect(img.status).toBe(200);
    expect(img.type).toContain('image/png');
    expect([...img.buf.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
    expect(gsisCalls).toHaveLength(0);
  });

  it('un documento que no es imagen no se sirve como imagen', async () => {
    expect((await api(`/api/diagram/documents/${D.pdf}/image`, token)).status).toBe(415);
  });

  it('el PDF se transmite por el servidor con tipo y nombre seguros', async () => {
    const r = await api(`/api/diagram/documents/${D.pdf}/file`, token);
    expect(r.status).toBe(200);
    expect(r.type).toContain('application/pdf');
    expect(r.headers.get('content-disposition')).toBe('inline; filename="manual.pdf"');
    expect(r.buf.toString()).toBe('%PDF-1.4 fake');
    const other = await api(`/api/diagram/documents/${D.rtf}/file`, token);
    expect(other.type).toContain('application/octet-stream');
    expect(other.headers.get('content-disposition')).toContain('attachment');
  });

  it('si GSIS cae se sirve la copia caducada', async () => {
    await api(`/api/diagram/models/${M}`, token);
    await prisma.gsisCache.updateMany({ where: { key: { startsWith: 'pmt:' + M } }, data: { fetchedAt: new Date(Date.now() - 200 * 3_600_000) } });
    handler = () => new Response('boom', { status: 503 });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r = await api(`/api/diagram/models/${M}`, token);
      expect(r.status).toBe(200);
      expect(r.json.productNumber).toBe('TESTMODEL1');
    } finally {
      spy.mockRestore();
    }
  });

  it('el tope diario de llamadas protege la cuota (y lo cacheado sigue sirviéndose)', async () => {
    await api('/api/diagram/search?q=TESTMODEL1', token);
    await setSetting('gsis.dailyCallLimit', '100');
    resetGsisCallCount();
    try {
      handler = () => jsonRes([]);
      for (let i = 0; i < 100; i++) await api(`/api/diagram/search?q=TESTMODEL${100 + i}`, token); // 100 llamadas
      expect((await api('/api/diagram/search?q=TESTMODEL999', token)).json.code).toBe('GSIS_UNAVAILABLE');
      expect((await api('/api/diagram/search?q=TESTMODEL1', token)).status).toBe(200); // en caché
    } finally {
      await setSetting('gsis.dailyCallLimit', null);
      await prisma.gsisCache.deleteMany({ where: { key: { startsWith: 'pmt-search:TESTMODEL' } } });
    }
  });
});
