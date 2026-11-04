import { env } from './env.js';
import { HttpError } from './http.js';
import { getNumber } from './settings.js';

/**
 * Adaptador de la API pública de GSIS (solo lectura). Es el único sitio que conoce la clave y la URL del proveedor:
 * el resto de la app habla con esta interfaz y nunca reenvía al navegador una URL ni una cabecera de GSIS.
 */
const TIMEOUT_MS = 15_000;
const RETRIES = 2; // solo ante fallos transitorios (red, 429, 5xx); un 4xx no se reintenta
export const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

export const gsisConfigured = () => !!env.gsis.apiKey;

const unavailable = (msg = 'El servicio de despieces no está disponible ahora mismo. Inténtalo más tarde.') => new HttpError(503, msg, 'GSIS_UNAVAILABLE');
export const notFound = () => new HttpError(404, 'No encontrado', 'GSIS_NOT_FOUND');

// Tope diario de llamadas al proveedor (por proceso). Al alcanzarlo solo se sirve lo que ya está en caché.
let day = '';
let calls = 0;
async function countCall() {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; calls = 0; }
  if (++calls > (await getNumber('gsis.dailyCallLimit'))) throw unavailable();
}
export const resetGsisCallCount = () => { day = ''; calls = 0; };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Identificadores de GSIS: enteros positivos. Nunca se concatena texto libre en la ruta. */
const idPath = (base: string, id: number) => {
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, 'Identificador no válido', 'VALIDATION');
  return `${base}/${id}`;
};

async function call(path: string, params: Record<string, string | number | boolean> = {}): Promise<Response> {
  if (!env.gsis.apiKey) throw new HttpError(503, 'Los despieces no están configurados', 'GSIS_DISABLED');
  const url = new URL(env.gsis.baseUrl + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));

  for (let attempt = 0; ; attempt++) {
    await countCall();
    let res: Response | null = null;
    try {
      res = await fetch(url, { headers: { 'Public-API-Key': env.gsis.apiKey }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      res = null; // red o timeout
    }
    if (res?.ok) return res;
    if (res?.status === 404) { await res.body?.cancel(); throw notFound(); }
    const transient = !res || res.status === 429 || res.status >= 500;
    await res?.body?.cancel();
    if (transient && attempt < RETRIES) { await sleep(300 * 2 ** attempt); continue; }
    // 400/401/403 = clave o petición rechazada: se registra solo el estado (nunca la URL con credenciales ni el cuerpo).
    console.error(`[gsis] ${path} → ${res ? res.status : 'sin respuesta'}`);
    throw unavailable();
  }
}

async function json<T>(path: string, params?: Record<string, string | number | boolean>): Promise<T> {
  const res = await call(path, params);
  try {
    return (await res.json()) as T;
  } catch {
    throw unavailable();
  }
}

// ---- Tipos tal como los devuelve GSIS (solo los campos que usamos; comprobados con la API real) ----
export type GsisDescription = { languageCode: string; description: string };
export type GsisPmtSummary = { id: number; brandDescription: string; productNumber: string; typeIdentifier: string; marketCode: string; typeStatus: string };
export type GsisBomEntry = { partId: number; itemNumber: string; quantityPer: number; bomEntryStatus: string; partType: string };
export type GsisPmt = GsisPmtSummary & {
  productDescription: GsisDescription[] | null;
  productHierarchy: { level2?: string | null; level3?: string | null } | null;
  bomEntries: GsisBomEntry[] | null;
  documents: { id: number }[] | null;
};
export type GsisPart = {
  id: number; partNumber: string; partType: string; brandDescription?: string | null;
  partDescription: GsisDescription[] | null; additionalDescription?: string | null;
  substitutedByPartIds: number[] | null; bomEntries: GsisBomEntry[] | null; documents: { id: number }[] | null;
};
export type GsisDocument = {
  id: number; fileName: string; documentType: string; language: string | null;
  documentHotspots: { itemNumber: number; itemAlias: string | null; x: number; y: number }[] | null;
};

export const gsis = {
  /** Variantes (tipo × mercado) de un modelo. GSIS responde 404 cuando no hay ninguna: aquí es una lista vacía. */
  async searchModels(q: { productNumber: string; brand?: string; marketCodes?: string }): Promise<GsisPmtSummary[]> {
    const all: GsisPmtSummary[] = [];
    for (let offset = 0; offset < 500; offset += 100) {
      let page: GsisPmtSummary[];
      try {
        page = await json<GsisPmtSummary[]>('/productmarkettypes', { ...q, limit: 100, offset });
      } catch (e) {
        if (e instanceof HttpError && e.code === 'GSIS_NOT_FOUND') break;
        throw e;
      }
      all.push(...page);
      if (page.length < 100) break;
    }
    return all;
  },
  model: (id: number) => json<GsisPmt>(idPath('/productmarkettypes', id)),
  part: (id: number) => json<GsisPart>(idPath('/parts', id)),
  document: (id: number) => json<GsisDocument>(idPath('/documents', id)),
  /** Archivo del documento. Se descarga entero solo si cabe en el tope (diagramas); los PDF grandes se transmiten con `download`. */
  async downloadBuffer(id: number): Promise<{ buffer: Buffer; contentType: string }> {
    const res = await call(idPath('/documents/download', id));
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > MAX_DOWNLOAD_BYTES) { await res.body?.cancel(); throw new HttpError(413, 'El documento es demasiado grande', 'GSIS_TOO_LARGE'); }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > MAX_DOWNLOAD_BYTES) throw new HttpError(413, 'El documento es demasiado grande', 'GSIS_TOO_LARGE');
    return { buffer, contentType: res.headers.get('content-type') ?? 'application/octet-stream' };
  },
  async download(id: number) {
    const res = await call(idPath('/documents/download', id));
    const length = Number(res.headers.get('content-length') ?? 0);
    if (length > MAX_DOWNLOAD_BYTES) { await res.body?.cancel(); throw new HttpError(413, 'El documento es demasiado grande', 'GSIS_TOO_LARGE'); }
    return { body: res.body!, contentType: res.headers.get('content-type') ?? 'application/octet-stream', length: length || undefined };
  },
};
