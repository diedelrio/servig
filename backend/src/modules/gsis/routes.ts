import { Router, type Request, type RequestHandler } from 'express';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpError } from '../../lib/http.js';
import { limit } from '../../lib/rateLimit.js';
import { MAX_DOWNLOAD_BYTES } from '../../lib/gsisClient.js';
import { requireAuth } from '../../middleware/auth.js';
import * as s from './service.js';

/**
 * Despieces. El mismo router se monta dos veces: con sesión (`/api/diagram`, portal del cliente y del taller) y sin ella
 * (`/api/public/diagram`, web pública e iframe), esta última apagada por defecto y con límites más estrictos y menos tipos de documento.
 */
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._\-/]{1,39}$/;

const idParam = (req: Request) => {
  const n = Number(req.params.id);
  if (!/^\d{1,10}$/.test(String(req.params.id)) || !Number.isSafeInteger(n) || n <= 0) throw new HttpError(400, 'Identificador no válido', 'VALIDATION');
  return n;
};

/** Corta la transmisión si el proveedor envía más del máximo permitido (aunque no declarase el tamaño). */
const capBytes = () => {
  let n = 0;
  return new Transform({ transform(chunk, _enc, cb) { n += chunk.length; cb(n > MAX_DOWNLOAD_BYTES ? new Error('too large') : null, chunk); } });
};

export function diagramRouter(scope: s.Scope) {
  const r = Router();
  const x = scope === 'public' ? 1 : 4; // la web pública tiene la cuarta parte del margen
  const enabled: RequestHandler = async (_req, _res, next) => { try { await s.assertEnabled(scope); next(); } catch (e) { next(e); } };
  const cache = (res: import('express').Response, secs: number) => res.setHeader('Cache-Control', `${scope === 'public' ? 'public' : 'private'}, max-age=${secs}`);

  if (scope === 'auth') r.use(requireAuth);
  r.use(enabled);

  r.get('/search', limit(30 * x, 15), async (req, res) => {
    const q = String(req.query.q ?? '').replace(/\s+/g, '');
    if (!MODEL_RE.test(q)) throw new HttpError(400, 'Indique el número de modelo tal como figura en la etiqueta', 'VALIDATION');
    const brand = typeof req.query.brand === 'string' ? req.query.brand.trim().slice(0, 80) : undefined;
    res.json(await s.searchModels(q.toUpperCase(), brand || undefined));
  });

  r.get('/models/:id', limit(30 * x, 15), async (req, res) => {
    res.json(await s.getModel(idParam(req), scope));
  });

  r.get('/parts/:id', limit(60 * x, 15), async (req, res) => {
    res.json(await s.getPart(idParam(req)));
  });

  r.get('/documents/:id', limit(60 * x, 15), async (req, res) => {
    res.json(await s.getDocument(idParam(req), scope));
  });

  r.get('/documents/:id/image', limit(60 * x, 15), async (req, res) => {
    const png = await s.getDocumentImage(idParam(req), scope);
    cache(res, 3600);
    res.type('image/png').send(png);
  });

  r.get('/documents/:id/file', limit(20 * x, 15), async (req, res) => {
    const f = await s.openDocumentFile(idParam(req), scope);
    // Solo se sirven tipos conocidos; cualquier otra cosa se descarga como binario (nunca se interpreta en el navegador).
    const isPdf = f.kind === 'pdf' && /^application\/pdf/i.test(f.contentType);
    const safeName = f.fileName.replace(/[^\w.\-]+/g, '_').slice(0, 100) || 'documento';
    res.setHeader('Content-Type', isPdf ? 'application/pdf' : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${isPdf ? 'inline' : 'attachment'}; filename="${safeName}"`);
    if (f.length) res.setHeader('Content-Length', String(f.length));
    cache(res, 3600);
    try {
      await pipeline(Readable.fromWeb(f.body as import('node:stream/web').ReadableStream), capBytes(), res);
    } catch {
      if (!res.headersSent) throw new HttpError(503, 'El servicio de despieces no está disponible ahora mismo. Inténtalo más tarde.', 'GSIS_UNAVAILABLE');
      res.destroy();
    }
  });

  return r;
}
