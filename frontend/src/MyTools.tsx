import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { api, apiError } from './api'
import { INVOICE_ACCEPT, uploadInvoice, type InvoiceMeta } from './invoiceApi'
import { InvoiceLink } from './invoice'
import { Loading } from './Spinner'

type Tool = {
  id: number; type: string; brand: string; model: string; serialNumber: string | null; description: string | null
  purchaseDate: string | null; warrantyExpiresAt: string | null; warrantyActive: boolean; invoice: InvoiceMeta | null
}

/**
 * «Mis herramientas» del perfil del cliente (RN-43): las consulta con su garantía y su factura, corrige nº de serie, fecha de compra y
 * descripción, adjunta la factura y pide una reparación sobre ellas. Tipo, marca, modelo y garantía los fija el taller.
 */
export function MyTools() {
  const [tools, setTools] = useState<Tool[] | null>(null)
  const [editing, setEditing] = useState<number | null>(null)
  const [draft, setDraft] = useState({ serialNumber: '', purchaseDate: '', description: '' })
  const [msg, setMsg] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => { api.get<Tool[]>('/portal/tools').then((r) => setTools(r.data)).catch((e) => setError(apiError(e).message)) }, [])
  useEffect(load, [load])

  const open = (t: Tool) => { setEditing(t.id); setMsg(''); setError(''); setDraft({ serialNumber: t.serialNumber ?? '', purchaseDate: t.purchaseDate ?? '', description: t.description ?? '' }) }

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(''); setMsg('')
    try { await api.patch(`/portal/tools/${editing}`, draft); setEditing(null); setMsg('Cambios guardados.'); load() } catch (err) { setError(apiError(err).message) } finally { setBusy(false) }
  }

  const attach = async (t: Tool, file: File | undefined) => {
    if (!file) return
    setError(''); setMsg('')
    try { await uploadInvoice(t.id, file, '/portal/tools'); setMsg(`Factura de ${t.brand} ${t.model} guardada.`); load() } catch (err) { setError(apiError(err).message) }
  }

  if (!tools) return error ? <p className="error">{error}</p> : <Loading compact />
  return (
    <div>
      <p className="muted">Estas son las herramientas que tiene registradas en el taller. La garantía la confirma el taller con la marca, por eso no se puede editar.</p>
      {msg && <p className="ok" role="status">{msg}</p>}
      {error && <p className="error">{error}</p>}
      {tools.length === 0 && <p className="muted">Todavía no tiene herramientas registradas. Se agregan al pedir una reparación.</p>}
      <ul className="tool-list">
        {tools.map((t) => (
          <li key={t.id} className="tool-card">
            <div className="row between">
              <h3>{t.type} {t.brand} {t.model}</h3>
              {t.warrantyExpiresAt && <span className={`badge ${t.warrantyActive ? 'active' : 'disabled'}`}>Garantía {t.warrantyActive ? 'vigente' : 'vencida'} · {t.warrantyExpiresAt}</span>}
            </div>
            {editing === t.id ? (
              <form className="grid1" onSubmit={save}>
                <label>Número de serie<input value={draft.serialNumber} onChange={(e) => setDraft({ ...draft, serialNumber: e.target.value })} maxLength={80} /></label>
                <label>Fecha de compra<input type="date" value={draft.purchaseDate} onChange={(e) => setDraft({ ...draft, purchaseDate: e.target.value })} /></label>
                <label>Descripción (opcional)<input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} maxLength={1000} placeholder="Para reconocerla: «la del taller», «de la obra»…" /></label>
                <div className="row"><button disabled={busy}>Guardar</button><button type="button" className="link" onClick={() => setEditing(null)}>Cancelar</button></div>
              </form>
            ) : (
              <dl className="details">
                <dt>Nº de serie</dt><dd>{t.serialNumber ?? '—'}</dd>
                <dt>Fecha de compra</dt><dd>{t.purchaseDate ?? '—'}</dd>
                {t.description && <><dt>Descripción</dt><dd>{t.description}</dd></>}
                <dt>Factura de compra</dt>
                <dd>
                  <InvoiceLink url={`/portal/tools/${t.id}/invoice`} invoice={t.invoice} />{' '}
                  <label className="file-link">{t.invoice ? 'Reemplazar' : 'Adjuntar'}
                    <input type="file" accept={INVOICE_ACCEPT} onChange={(e) => { attach(t, e.target.files?.[0]); e.target.value = '' }} />
                  </label>
                </dd>
              </dl>
            )}
            {editing !== t.id && (
              <div className="row">
                <Link className="btn" to={`/portal/nueva?tool=${t.id}`}>Pedir una reparación</Link>
                <button type="button" className="secondary" onClick={() => open(t)}>Corregir datos</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
