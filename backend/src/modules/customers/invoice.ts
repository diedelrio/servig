import { audit } from '../../lib/audit.js';
import { sniff } from '../../lib/fileType.js';
import { HttpError } from '../../lib/http.js';
import { prisma } from '../../lib/prisma.js';
import { getNumber } from '../../lib/settings.js';
import * as storage from '../../lib/storage.js';

/** Lo que se muestra de la factura de una herramienta (nunca la clave de almacenamiento). */
export const invoiceMeta = { select: { filename: true, mime: true, size: true, createdAt: true } } as const;

export const INVOICE_FORMAT_MESSAGE = 'Formato no permitido (solo JPG, PNG, WebP o PDF)';

const safeName = (n: string) => n.replace(/[\\/\0\r\n]/g, '_').slice(0, 150) || 'factura';

/** Comprueba el contenido real del archivo (no el tipo que declara quien lo sube) y lo guarda. */
export async function storeInvoiceFile(data: Buffer, filename: string, maxBytes: number) {
  if (!data.length) throw new HttpError(400, 'Archivo vacío');
  if (data.length > maxBytes) throw new HttpError(413, `El archivo supera el máximo de ${Math.floor(maxBytes / 1024 / 1024)} MB`);
  const type = sniff(data);
  if (!type) throw new HttpError(415, INVOICE_FORMAT_MESSAGE);
  return { storageKey: await storage.save(data, type.ext), filename: safeName(filename), mime: type.mime, size: data.length };
}

/** Sube o reemplaza la factura de compra de la herramienta (el archivo anterior se borra). userId null = lo subió el cliente por la web. */
export async function setToolInvoice(userId: number | null, toolId: number, filename: string, data: Buffer) {
  if (!(await prisma.tool.findUnique({ where: { id: toolId }, select: { id: true } }))) throw new HttpError(404, 'Herramienta no encontrada');
  const file = await storeInvoiceFile(data, filename, (await getNumber('attachments.maxMb')) * 1024 * 1024);
  const previous = await prisma.toolInvoice.findUnique({ where: { toolId }, select: { storageKey: true } });
  const row = await prisma.toolInvoice.upsert({
    where: { toolId },
    create: { toolId, ...file, uploadedById: userId },
    update: { ...file, uploadedById: userId, createdAt: new Date() },
    ...invoiceMeta,
  });
  if (previous) await storage.remove(previous.storageKey);
  await audit('TOOL_INVOICE_SET', 'Tool', toolId, userId, { mime: file.mime, size: file.size, replaced: !!previous });
  return row;
}

export async function getToolInvoice(toolId: number) {
  const inv = await prisma.toolInvoice.findUnique({ where: { toolId } });
  if (!inv) throw new HttpError(404, 'La herramienta no tiene factura adjunta');
  return { meta: inv, stream: await storage.read(inv.storageKey) };
}
