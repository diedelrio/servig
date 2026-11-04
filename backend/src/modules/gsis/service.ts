import sharp from 'sharp';
import { HttpError } from '../../lib/http.js';
import { prisma } from '../../lib/prisma.js';
import { getNumber, getValue } from '../../lib/settings.js';
import { gsis, gsisConfigured, notFound, type GsisBomEntry, type GsisDescription, type GsisDocument, type GsisPart } from '../../lib/gsisClient.js';

export type Scope = 'public' | 'auth';

/** Documentos que se pueden ver sin sesión (el resto, como avisos de reparación internos, solo con ella). */
const PUBLIC_DOC_TYPES = new Set(['Exploded Diagram', 'Wiring Diagram', 'Instruction Manual']);
const IMAGE_EXT = new Set(['tif', 'tiff', 'gif', 'png', 'jpg', 'jpeg']);

export async function assertEnabled(scope: Scope) {
  if (!gsisConfigured() || (await getNumber('gsis.enabled')) !== 1) throw new HttpError(503, 'Los despieces no están disponibles', 'GSIS_DISABLED');
  if (scope === 'public' && (await getNumber('gsis.publicEnabled')) !== 1) throw new HttpError(503, 'Los despieces no están disponibles', 'GSIS_DISABLED');
}

// ---- Caché en base de datos con «servir caducado si el proveedor falla» y una sola petición en vuelo por clave ----
const inflight = new Map<string, Promise<unknown>>();

async function cached<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  const p = (async () => {
    const ttlMs = (await getNumber('gsis.cacheTtlHours')) * 3_600_000;
    const hit = await prisma.gsisCache.findUnique({ where: { key }, select: { payload: true, fetchedAt: true } });
    if (hit?.payload != null && Date.now() - hit.fetchedAt.getTime() < ttlMs) return hit.payload as T;
    try {
      const fresh = await loader();
      const payload = fresh as object;
      await prisma.gsisCache.upsert({ where: { key }, create: { key, payload, fetchedAt: new Date() }, update: { payload, fetchedAt: new Date() } });
      return fresh;
    } catch (e) {
      if (hit?.payload != null && e instanceof HttpError && e.code === 'GSIS_UNAVAILABLE') return hit.payload as T; // copia caducada mejor que nada
      throw e;
    }
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function mapLimit<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

/** Español si existe; si no, inglés; si no, lo primero que haya. */
const pickDescription = (list: GsisDescription[] | null | undefined) =>
  (list?.find((d) => d.languageCode === 'ES') ?? list?.find((d) => d.languageCode === 'EN') ?? list?.[0])?.description ?? null;

const brandKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const kindOf = (fileName: string) => {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  return IMAGE_EXT.has(ext) ? ('image' as const) : ext === 'pdf' ? ('pdf' as const) : ('other' as const);
};
const itemSort = (a: string, b: string) => {
  const na = parseInt(a, 10), nb = parseInt(b, 10);
  return (Number.isNaN(na) ? Infinity : na) - (Number.isNaN(nb) ? Infinity : nb) || a.localeCompare(b);
};

// ---- Búsqueda de modelos ----
export async function searchModels(productNumber: string, brand?: string) {
  const list = await cached(`pmt-search:${productNumber}`, () => gsis.searchModels({ productNumber }));
  const preferred = (await getValue('gsis.preferredMarkets')).split(',');
  const rank = (m: string) => { const i = preferred.indexOf(m); return i < 0 ? preferred.length : i; };
  const bk = brand ? brandKey(brand) : null;
  const variants = list
    .map((v) => ({ id: v.id, brand: v.brandDescription, productNumber: v.productNumber, type: v.typeIdentifier, market: v.marketCode, status: v.typeStatus, live: v.typeStatus === 'Live' }))
    .sort((a, b) =>
      Number(bk ? brandKey(b.brand) === bk : 0) - Number(bk ? brandKey(a.brand) === bk : 0) ||
      rank(a.market) - rank(b.market) || Number(b.live) - Number(a.live) || a.type.localeCompare(b.type, 'en', { numeric: true }));
  return { query: productNumber, variants };
}

// ---- Piezas ----
type PartInfo = { id: number; partNumber: string | null; partType: string | null; description: string | null; substitutedByPartIds: number[]; components: GsisBomEntry[] };

async function partInfo(id: number): Promise<PartInfo> {
  return cached(`part:${id}`, async () => {
    const p: GsisPart = await gsis.part(id);
    return {
      id, partNumber: p.partNumber, partType: p.partType, description: pickDescription(p.partDescription),
      substitutedByPartIds: p.substitutedByPartIds ?? [],
      components: (p.bomEntries ?? []).filter((b) => b.bomEntryStatus !== 'Deleted'),
    };
  }).catch((e) => {
    if (e instanceof HttpError && e.code === 'GSIS_NOT_FOUND') return { id, partNumber: null, partType: null, description: null, substitutedByPartIds: [], components: [] };
    throw e;
  });
}

async function bomLines(entries: GsisBomEntry[]) {
  const live = entries.filter((b) => b.bomEntryStatus !== 'Deleted'); // las líneas eliminadas ya no existen para el cliente
  const infos = new Map((await mapLimit([...new Set(live.map((b) => b.partId))], 8, partInfo)).map((p) => [p.id, p]));
  const lines = await mapLimit(live, 8, async (b) => {
    const p = infos.get(b.partId)!;
    const substitutedBy = b.bomEntryStatus === 'Substituted'
      ? (await mapLimit(p.substitutedByPartIds.slice(0, 3), 3, partInfo)).map((s) => ({ partId: s.id, partNumber: s.partNumber }))
      : [];
    return {
      itemNumber: b.itemNumber, quantity: b.quantityPer, status: b.bomEntryStatus, partId: b.partId, partType: b.partType,
      partNumber: p.partNumber, description: p.description, substitutedBy,
    };
  });
  return lines.sort((a, b) => itemSort(a.itemNumber, b.itemNumber));
}

export async function getPart(id: number) {
  const p = await partInfo(id);
  if (!p.partNumber) throw notFound();
  return { id, partNumber: p.partNumber, partType: p.partType, description: p.description, components: p.partType === 'Assembly' ? await bomLines(p.components) : [] };
}

// ---- Documentos y diagramas ----
async function docInfo(id: number) {
  return cached(`doc:${id}`, async () => {
    const d: GsisDocument = await gsis.document(id);
    return {
      id, fileName: d.fileName, type: d.documentType, language: d.language, kind: kindOf(d.fileName),
      hotspots: (d.documentHotspots ?? []).map((h) => ({ item: h.itemNumber, alias: h.itemAlias, x: h.x, y: h.y })),
    };
  });
}

/** Fuera de la web pública solo se muestran los tipos de documento autorizados; para el resto, «no encontrado». */
async function visibleDoc(id: number, scope: Scope) {
  const d = await docInfo(id);
  if (scope === 'public' && !PUBLIC_DOC_TYPES.has(d.type)) throw notFound();
  return d;
}

type ImageInfo = { width: number; height: number };

/** Los diagramas llegan en TIFF (los navegadores no lo muestran): se convierten una vez a PNG y se guardan en la caché. */
async function diagramImage(id: number): Promise<{ png: Buffer } & ImageInfo> {
  const key = `img:${id}`;
  const ttlMs = (await getNumber('gsis.cacheTtlHours')) * 3_600_000;
  const hit = await prisma.gsisCache.findUnique({ where: { key } });
  const fresh = hit?.blob && hit.payload && Date.now() - hit.fetchedAt.getTime() < ttlMs;
  const toResult = (h: NonNullable<typeof hit>) => ({ png: Buffer.from(h.blob!), ...(h.payload as ImageInfo) });
  if (fresh) return toResult(hit);

  const running = inflight.get(key) as Promise<{ png: Buffer } & ImageInfo> | undefined;
  if (running) return running;
  const p = (async () => {
    try {
      const { buffer } = await gsis.downloadBuffer(id);
      let png: Buffer, info: { width: number; height: number };
      try {
        ({ data: png, info } = await sharp(buffer, { limitInputPixels: 80_000_000 }).png({ compressionLevel: 9, palette: true }).toBuffer({ resolveWithObject: true }));
      } catch {
        throw new HttpError(502, 'No se puede mostrar este diagrama', 'GSIS_BAD_IMAGE');
      }
      const payload: ImageInfo = { width: info.width, height: info.height };
      await prisma.gsisCache.upsert({ where: { key }, create: { key, payload, blob: new Uint8Array(png), fetchedAt: new Date() }, update: { payload, blob: new Uint8Array(png), fetchedAt: new Date() } });
      return { png, ...payload };
    } catch (e) {
      if (hit?.blob && hit.payload && e instanceof HttpError && e.code === 'GSIS_UNAVAILABLE') return toResult(hit);
      throw e;
    }
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export async function getDocument(id: number, scope: Scope) {
  const d = await visibleDoc(id, scope);
  const dims = d.kind === 'image' ? await diagramImage(id) : null;
  // Las coordenadas de los puntos están en píxeles de la imagen original: width/height permiten escalarlas a cualquier tamaño en pantalla.
  return { id: d.id, type: d.type, language: d.language, fileName: d.fileName, kind: d.kind, width: dims?.width ?? null, height: dims?.height ?? null, hotspots: d.hotspots };
}

export async function getDocumentImage(id: number, scope: Scope) {
  const d = await visibleDoc(id, scope);
  if (d.kind !== 'image') throw new HttpError(415, 'Este documento no es una imagen', 'GSIS_NOT_IMAGE');
  return (await diagramImage(id)).png;
}

/** Descarga de un documento (PDF…): se transmite desde el servidor; el navegador nunca ve la dirección de GSIS. */
export async function openDocumentFile(id: number, scope: Scope) {
  const d = await visibleDoc(id, scope);
  const file = await gsis.download(id);
  return { ...file, fileName: d.fileName, kind: d.kind };
}

// ---- Un modelo completo: datos + lista de piezas + diagramas ----
export async function getModel(id: number, scope: Scope) {
  const m = await cached(`pmt:${id}`, () => gsis.model(id));
  const diagrams = (await mapLimit((m.documents ?? []).map((d) => d.id), 5, (docId) => docInfo(docId).catch((e) => {
    if (e instanceof HttpError && e.code === 'GSIS_NOT_FOUND') return null;
    throw e;
  })))
    .filter((d): d is NonNullable<typeof d> => !!d && (scope === 'auth' || PUBLIC_DOC_TYPES.has(d.type)))
    .map((d) => ({ id: d.id, type: d.type, language: d.language, fileName: d.fileName, kind: d.kind, hotspots: d.hotspots.length }))
    .sort((a, b) => Number(b.type === 'Exploded Diagram') - Number(a.type === 'Exploded Diagram') || a.id - b.id);
  return {
    id: m.id, brand: m.brandDescription, productNumber: m.productNumber, type: m.typeIdentifier, market: m.marketCode, status: m.typeStatus,
    description: pickDescription(m.productDescription), category: m.productHierarchy?.level3 ?? m.productHierarchy?.level2 ?? null,
    parts: await bomLines(m.bomEntries ?? []), diagrams,
  };
}
