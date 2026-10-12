import { api } from './api'
import type { InvoiceMeta } from './invoiceApi'

/**
 * Enlace a la factura de compra. Requiere sesión, así que se descarga con el token y se abre como blob.
 * `url` es la ruta del API (personal: /tools/:id/invoice; cliente: /portal/repairs/:id/invoice).
 */
export function InvoiceLink({ url, invoice }: { url: string; invoice: InvoiceMeta | null | undefined }) {
  if (!invoice) return <span className="muted">Sin factura adjunta</span>
  const open = async () => {
    const r = await api.get(url, { responseType: 'blob' })
    const blob = URL.createObjectURL(r.data)
    if (invoice.mime === 'application/pdf') {
      // Los PDF se descargan: la política de seguridad de contenido no permite incrustarlos desde una pestaña blob:.
      const a = document.createElement('a')
      a.href = blob
      a.download = invoice.filename
      a.click()
    } else {
      window.open(blob, '_blank', 'noopener')
    }
    setTimeout(() => URL.revokeObjectURL(blob), 60_000)
  }
  return <button type="button" className="link" onClick={() => open().catch(() => {})} title="Factura de compra">📎 {invoice.filename}</button>
}
