import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';

const { app } = await import('../src/app.js');
const { prisma } = await import('../src/lib/prisma.js');
const { lookupPostalCode, knownPostalCodes, provinceCount } = await import('../src/lib/postalCodes.js');

let server: Server;
let base: string;
const get = async (code: string) => {
  const res = await fetch(`${base}/api/public/postal-codes/${code}`);
  return { status: res.status, json: await res.json().catch(() => null), cache: res.headers.get('cache-control') };
};

beforeAll(async () => {
  await new Promise<void>((r) => {
    server = app.listen(0, () => r());
  });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  server.close();
  await prisma.$disconnect();
});

describe('provincia deducida del código postal', () => {
  it('las 52 provincias están y cada una responde por sus dos primeras cifras', () => {
    expect(provinceCount()).toBe(52);
    const casos: [string, string][] = [
      ['01001', 'Álava'], ['03001', 'Alicante'], ['07001', 'Baleares'], ['08001', 'Barcelona'], ['12001', 'Castellón'], ['15001', 'A Coruña'],
      ['28001', 'Madrid'], ['33001', 'Asturias'], ['35001', 'Las Palmas'], ['38001', 'Santa Cruz de Tenerife'], ['46004', 'Valencia'],
      ['48001', 'Vizcaya'], ['50001', 'Zaragoza'], ['51001', 'Ceuta'], ['52001', 'Melilla'],
    ];
    for (const [cp, prov] of casos) expect(lookupPostalCode(cp)?.province, cp).toBe(prov);
    for (let n = 1; n <= 52; n++) expect(lookupPostalCode(`${String(n).padStart(2, '0')}999`)?.province, String(n)).toBeTruthy();
  });

  it('no es un código español: 00, 53 en adelante, otra longitud o letras', () => {
    for (const cp of ['00001', '53001', '99999', '4600', '460044', 'abcde', '46 04', '']) expect(lookupPostalCode(cp), cp).toBeNull();
  });
});

describe('municipios del listado', () => {
  it('casos conocidos, incluidos los que comparten código y los de varias provincias', () => {
    expect(lookupPostalCode('46004')?.cities).toEqual(['Valencia']);
    expect(lookupPostalCode('28001')?.cities).toEqual(['Madrid']);
    expect(lookupPostalCode('35001')?.cities).toEqual(['Las Palmas de Gran Canaria']);
    expect(lookupPostalCode('46110')?.cities).toEqual(['Godella']); // el barrio «Campo Olivar» no aparece: se da el municipio
    const varios = knownPostalCodes().find((cp) => (lookupPostalCode(cp)?.cities.length ?? 0) > 1);
    expect(varios, 'hay códigos que sirven a más de un municipio').toBeTruthy();
  });

  it('coherencia del listado: todo código tiene provincia válida, municipios con texto y sin mayúsculas irregulares', () => {
    const codes = knownPostalCodes();
    expect(codes.length).toBeGreaterThan(10_000);
    for (const cp of codes) {
      const info = lookupPostalCode(cp);
      expect(info, cp).not.toBeNull();
      expect(info!.cities.length, cp).toBeGreaterThan(0);
      for (const c of info!.cities) {
        expect(c.trim(), cp).toBe(c);
        expect(c.length, cp).toBeGreaterThan(1);
        expect(c, cp).not.toMatch(/ (De|Del|Los|Las|Y|En) /); // «de», «del», «los»… van en minúscula (los artículos «El»/«La» sí pueden ir en mayúscula en nombres oficiales)
      }
    }
  });

  it('un código válido que no figura en el listado devuelve la provincia y ninguna localidad', () => {
    const libre = Array.from({ length: 1000 }, (_, i) => `46${String(i).padStart(3, '0')}`).find((cp) => !knownPostalCodes().includes(cp))!;
    expect(lookupPostalCode(libre)).toEqual({ postalCode: libre, province: 'Valencia', cities: [] });
  });
});

describe('GET /api/public/postal-codes/:code', () => {
  it('responde sin sesión con la provincia y los municipios, y se puede cachear', async () => {
    const r = await get('46004');
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ postalCode: '46004', province: 'Valencia', cities: ['Valencia'] });
    expect(r.cache).toContain('max-age');
  });

  it('un código inválido responde 404 (nunca un 500) y no revela nada', async () => {
    for (const cp of ['00000', '99999', '123', 'abcde', '46004%20', '1234567']) {
      const r = await get(cp);
      expect(r.status, cp).toBe(404);
      expect(r.json).toEqual({ error: 'Código postal no válido' });
    }
  });
});
