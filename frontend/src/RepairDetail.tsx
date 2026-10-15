import { useCallback, useEffect, useState, type ChangeEvent, type ReactNode } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { api, apiError } from './api'
import { useAuth } from './auth'
import { ORIGIN_LABEL, STATUS_LABEL, fmtDateTime } from './status'
import type { Tool } from './ToolForm'
import { InvoiceLink } from './invoice'
import { DELIVERY_LABEL, type Delivery } from './address'
import { DiagnosisPanel, QuotePanel } from './RepairPanels'
import { SparePartsPanel } from './SparePartsPanel'
import { RepairAudit } from './AdminPages'
import { Loading } from './Spinner'

type Att = { id: number; filename: string; mime: string; size: number; createdAt: string; visibleToCustomer?: boolean }
export type RepairFull = {
  id: number; number: string; status: string; receivedAt: string; declaredFault: string; visualState: string
  accessories: string | null; notes: string | null; inWarranty: boolean; warrantyClaimed: boolean; requiresQuote: boolean
  customer: { id: number; name: string; taxId: string | null; email: string | null; phone: string | null; addresses: { isFiscal?: boolean; line1: string; line2: string | null; postalCode: string | null; city: string | null; province: string | null }[] }
  delivery: Delivery
  pickupAddress: { notes?: string | null } | null
  tool: Tool
  receivedBy: { firstName: string; lastName: string } | null // nulo en las solicitudes de la web pública
  accountingReceipt: string | null
  history: { id: number; fromStatus: string | null; toStatus: string; createdAt: string; comment: string | null; origin: string; user: { firstName: string; lastName: string } | null }[]
  attachments: Att[]
  diagnoses: { id: number; text: string; visibleToCustomer: boolean; createdAt: string; author: { firstName: string; lastName: string } }[]
  allowedTransitions: { to: string; label: string; needsComment: boolean }[]
  business: { name: string; address: string; phone: string; website?: string; receiptTerms: string }
}

/** Los adjuntos requieren el token, así que se descargan como blob y no con <img src>. */
export function Thumb({ url: src, a, children }: { url: string; a: Pick<Att, 'id' | 'filename' | 'mime'>; children?: ReactNode }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let revoke: string | undefined
    api.get(src, { responseType: 'blob' }).then((r) => { revoke = URL.createObjectURL(r.data); setUrl(revoke) }).catch(() => {})
    return () => { if (revoke) URL.revokeObjectURL(revoke) }
  }, [src])
  const isImg = a.mime.startsWith('image/')
  return (
    <figure className="thumb">
      {url && isImg && <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={a.filename} /></a>}
      {url && !isImg && <a href={url} download={a.filename}>📄 Descargar PDF</a>}
      <figcaption>{a.filename}</figcaption>
      {children}
    </figure>
  )
}

/** Nº de resguardo del sistema contable: lo escribe a mano el personal con permiso para relacionar ambos sistemas. */
function AccountingReceipt({ repairId, value, onSaved }: { repairId: number; value: string | null; onSaved: () => void }) {
  const { can } = useAuth()
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState('')
  const save = async () => {
    setError('')
    try { await api.put(`/repairs/${repairId}/accounting-receipt`, { number: draft }); setDraft(null); onSaved() } catch (e) { setError(apiError(e).message) }
  }
  if (draft === null) {
    return (
      <>
        {value ?? '—'}{' '}
        {can('repair:accounting') && <button className="link" onClick={() => setDraft(value ?? '')}>{value ? 'Editar' : 'Agregar'}</button>}
      </>
    )
  }
  return (
    <>
      <span className="row">
        <input value={draft} maxLength={40} autoFocus placeholder="Nº del sistema contable" onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setDraft(null) }} />
        <button onClick={save}>Guardar</button>
        <button className="link" onClick={() => setDraft(null)}>Cancelar</button>
      </span>
      {error && <small className="error">{error}</small>}
    </>
  )
}

export default function RepairDetail() {
  const id = Number(useParams().id)
  const { can } = useAuth()
  const uploadErrors = (useLocation().state as { uploadErrors?: string[] } | null)?.uploadErrors ?? []
  const [r, setR] = useState<RepairFull | null>(null)
  const [missing, setMissing] = useState(false)
  const [error, setError] = useState('')
  const [comment, setComment] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    api.get<RepairFull>(`/repairs/${id}`).then((x) => setR(x.data)).catch(() => setMissing(true))
  }, [id])
  useEffect(load, [load])

  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    setError('')
    for (const f of Array.from(e.target.files ?? [])) {
      try {
        await api.post(`/repairs/${id}/attachments`, f, { headers: { 'Content-Type': 'application/octet-stream', 'x-filename': encodeURIComponent(f.name) } })
      } catch (err) { setError(`${f.name}: ${apiError(err).message}`) }
    }
    e.target.value = ''
    load()
  }

  const [reception, setReception] = useState({ visualState: '', accessories: '' })
  const transition = async (to: string, needsComment: boolean) => {
    setActionError('')
    if (needsComment && !comment.trim()) { setActionError('Esta acción requiere un comentario.'); return }
    const receiving = to === 'RECIBIDO' && r?.status === 'SOLICITADA'
    if (receiving && !reception.visualState.trim()) { setActionError('Describe el estado visual de la herramienta recibida.'); return }
    setBusy(true)
    try {
      await api.post(`/repairs/${id}/transition`, { to, comment, ...(receiving ? { reception } : {}) })
      setComment('')
      load()
    } catch (e) { setActionError(apiError(e).message); load() } finally { setBusy(false) }
  }

  if (missing) return <section><h1>Reparación no encontrada</h1><Link to="/repairs">Volver</Link></section>
  if (!r) return <Loading />

  return (
    <section>
      <p><Link to="/repairs">← Reparaciones</Link></p>
      <div className="row between">
        <h1>{r.number} <span className="badge">{STATUS_LABEL[r.status]}</span></h1>
        <Link className="btn" to={`/repairs/${r.id}/receipt`}>Imprimir resguardo</Link>
      </div>
      {uploadErrors.length > 0 && <p className="error">No se pudieron subir: {uploadErrors.join('; ')}</p>}

      {r.status === 'SOLICITADA' && r.delivery.method === 'PICKUP' && (
        <p className="callout">Recogida a domicilio pendiente: <b>{r.delivery.addressText}</b>{r.pickupAddress?.notes && ` (${r.pickupAddress.notes})`}. Contactar con {r.customer.name}{r.customer.phone && ` · ${r.customer.phone}`} para acordar el día y la hora; al recoger la herramienta, registrar la recepción.</p>
      )}
      {r.status === 'SOLICITADA' && r.delivery.method === 'TRANSPORT' && <p className="callout">El cliente la enviará con un servicio de transporte: registrar la recepción cuando llegue.</p>}

      <dl className="panel details">
        <dt>Cliente</dt><dd><Link to={`/customers/${r.customer.id}`}>{r.customer.name}</Link> {r.customer.phone && `· ${r.customer.phone}`}</dd>
        <dt>Herramienta</dt><dd>{r.tool.type} {r.tool.brand} {r.tool.model} {r.tool.serialNumber && `· S/N ${r.tool.serialNumber}`}</dd>
        <dt>Recibida</dt><dd>{fmtDateTime(r.receivedAt)}{r.receivedBy ? ` por ${r.receivedBy.firstName} ${r.receivedBy.lastName}` : ' · solicitud web'}</dd>
        <dt>Resguardo contable</dt><dd><AccountingReceipt repairId={r.id} value={r.accountingReceipt} onSaved={load} /></dd>
        <dt>Avería declarada</dt><dd>{r.declaredFault}</dd>
        <dt>Estado visual</dt><dd>{r.visualState}</dd>
        <dt>Accesorios</dt><dd>{r.accessories ?? '—'}</dd>
        <dt>Entrega</dt><dd>{DELIVERY_LABEL[r.delivery.method]}{r.delivery.addressText && ` · ${r.delivery.addressText}`}{r.pickupAddress?.notes && <small className="muted"> · {r.pickupAddress.notes}</small>}</dd>
        <dt>Garantía</dt><dd>{r.inWarranty ? 'Sí' : 'No'}{r.inWarranty && !r.requiresQuote && ' · sin presupuesto'}{r.warrantyClaimed && <> · <b>declarada por el cliente</b>{!r.inWarranty && ' (pendiente de validar con la marca)'}</>}</dd>
        <dt>Compra</dt><dd>{r.tool.purchaseDate ?? '—'} · <InvoiceLink url={`/tools/${r.tool.id}/invoice`} invoice={r.tool.invoice} /></dd>
        <dt>Observaciones</dt><dd>{r.notes ?? '—'}</dd>
      </dl>

      {r.allowedTransitions.length > 0 && (
        <div className="panel">
          <h2>Acciones</h2>
          {r.status === 'SOLICITADA' && (
            <>
              <p className="callout">Solicitud del cliente: la herramienta aún no está en el taller. Al recibirla, anota cómo llega.</p>
              <label>Estado visual al recibirla (obligatorio)
                <input value={reception.visualState} onChange={(e) => setReception({ ...reception, visualState: e.target.value })} maxLength={1000} />
              </label>
              <label>Accesorios
                <input value={reception.accessories} onChange={(e) => setReception({ ...reception, accessories: e.target.value })} maxLength={1000} />
              </label>
            </>
          )}
          <label>Comentario (obligatorio al cancelar o devolver sin reparar)
            <input value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} />
          </label>
          <div className="row actionsrow">
            {r.allowedTransitions.map((t) => (
              <button key={t.to} disabled={busy} className={t.to === 'CANCELADO' ? 'danger' : undefined} onClick={() => transition(t.to, t.needsComment)}>{t.label}</button>
            ))}
          </div>
          {actionError && <p className="error">{actionError}</p>}
        </div>
      )}

      <DiagnosisPanel repair={r} onChange={load} />
      <QuotePanel repair={r} onChange={load} />
      <SparePartsPanel repair={r} onChange={load} />

      <h2>Historial</h2>
      <ol className="timeline">
        {r.history.map((h) => (
          <li key={h.id}>
            <b>{STATUS_LABEL[h.toStatus]}</b> <small>{fmtDateTime(h.createdAt)}</small>
            <div><small>{h.user ? `${h.user.firstName} ${h.user.lastName}` : ORIGIN_LABEL[h.origin]}{h.comment && ` · ${h.comment}`}</small></div>
          </li>
        ))}
      </ol>

      <div className="row between">
        <h2>Fotos y documentos</h2>
        {can('repair:attach') && <label className="btn">Agregar<input type="file" multiple hidden accept="image/jpeg,image/png,image/webp,application/pdf" onChange={upload} /></label>}
      </div>
      {error && <p className="error">{error}</p>}
      <div className="thumbs">
        {r.attachments.map((a) => (
          <Thumb key={a.id} url={`/repairs/${r.id}/attachments/${a.id}`} a={a}>
            {can('repair:attach') && (
              <label className="check"><input type="checkbox" checked={!!a.visibleToCustomer}
                onChange={(e) => api.patch(`/repairs/${r.id}/attachments/${a.id}`, { visibleToCustomer: e.target.checked }).then(load).catch((err) => setError(apiError(err).message))} /> <small>Visible al cliente</small></label>
            )}
          </Thumb>
        ))}
        {!r.attachments.length && <p>Sin adjuntos.</p>}
      </div>
      {can('audit:read') && <RepairAudit repairId={r.id} />}
    </section>
  )
}
