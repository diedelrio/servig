import { api } from './api'

export type InvoiceMeta = { filename: string; mime: string; size: number; createdAt: string }

/** Formatos que admite el taller al subir la factura (el servidor comprueba además el contenido real). */
export const INVOICE_ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf'

/** Sube (o reemplaza) la factura de compra de una herramienta: cuerpo binario crudo y nombre original en x-filename. */
export const uploadInvoice = (toolId: number, f: File, base: '/tools' | '/portal/tools' = '/tools') =>
  api.post(`${base}/${toolId}/invoice`, f, { headers: { 'Content-Type': 'application/octet-stream', 'x-filename': encodeURIComponent(f.name) } })
