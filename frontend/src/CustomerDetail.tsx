import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api, apiError, type ApiError } from './api'
import { useAuth } from './auth'
import { CustomerFields, customerPayload } from './CustomersPage'
import { ContactBook } from './ContactBook'
import { SepaMandates } from './SepaPages'
import { candidatesOf, DuplicateWarning, useDuplicates } from './CustomerDuplicates'
import { downloadFile } from './downloadFile'
import { AddressBook } from './AddressBook'
import { ToolForm, type Tool } from './ToolForm'
import { InvoiceLink } from './invoice'
import { uploadInvoice } from './invoiceApi'
import { STATUS_LABEL, fmtDateTime } from './status'
import { Loading } from './Spinner'

type Customer = {
  id: number; name: string; taxId: string | null; email: string | null; phone: string | null; notes: string | null
  version: number; active: boolean; inactiveReason: string | null; inactiveAt: string | null; source: string | null; tags: string[]
  marketingConsent: boolean; marketingConsentAt: string | null; marketingConsentSource: string | null
  createdAt: string; quotes: { repairId: number; repairNumber: string; version: number; status: string; total: string; sentAt: string | null; current: boolean }[]; documents: { id: number; repairId: number; repairNumber: string; filename: string; mime: string; size: number; createdAt: string; visibleToCustomer: boolean }[]; tools: Tool[]; repairs: { id: number; number: string; status: string; receivedAt: string; toolId: number; declaredFault: string }[]; portalUser: { email: string; status: string } | null
}

const QSTATUS: Record<string, string> = { BORRADOR: 'Borrador', ENVIADO: 'Enviado', APROBADO: 'Aprobado', RECHAZADO: 'Rechazado', VENCIDO: 'Vencido', CANCELADO: 'Retirado' }
const eur = (n: string) => `${Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`

/** Los documentos requieren sesión, así que se descargan con el token y se abren como blob. */
function OpenDoc({ repairId, doc }: { repairId: number; doc: { id: number; filename: string; mime: string } }) {
  const open = async () => {
    const r = await api.get(`/repairs/${repairId}/attachments/${doc.id}`, { responseType: 'blob' })
    const url = URL.createObjectURL(r.data)
    if (doc.mime === 'application/pdf') {
      // Los PDF se descargan: la política de seguridad de contenido no permite incrustarlos desde una pestaña blob:.
      const a = document.createElement('a')
      a.href = url
      a.download = doc.filename
      a.click()
    } else {
      window.open(url, '_blank', 'noopener')
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
  return <button className="link" onClick={open}>{doc.filename}</button>
}

export default function CustomerDetail() {
  const id = Number(useParams().id)
  const { can } = useAuth()
  const [c, setC] = useState<Customer | null>(null)
  const [missing, setMissing] = useState(false)
  const [editing, setEditing] = useState(false)
  const [toolForm, setToolForm] = useState<'new' | number | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [info, setInfo] = useState('')
  const [inactivating, setInactivating] = useState(false)
  const [reason, setReason] = useState('')
  const dups = useDuplicates(id)

  const load = useCallback(() => {
    api.get<Customer>(`/customers/${id}`).then((r) => setC(r.data)).catch(() => setMissing(true))
  }, [id])
  useEffect(load, [load])

  const run = async (fn: () => Promise<unknown>, ok: string, done: () => void) => {
    setError(null)
    setInfo('')
    try { await fn(); setInfo(ok); done(); load() } catch (e) {
      const er = apiError(e)
      const found = candidatesOf(er)
      if (found) dups.setCandidates(found) // el servidor encontró parecidos que la pantalla aún no mostraba
      setError(er)
    }
  }

  if (missing) return <section><h1>Cliente no encontrado</h1><Link to="/customers">Volver</Link></section>
  if (!c) return <Loading />

  const toolName = (toolId: number) => {
    const t = c.tools.find((x) => x.id === toolId)
    return t ? `${t.brand} ${t.model}` : '—'
  }

  const saveCustomer = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    // version: la de la ficha que se abrió. Si otra persona la cambió mientras tanto, el servidor lo rechaza (409 STALE_VERSION) en vez de pisar su trabajo.
    const data = { ...customerPayload(e.currentTarget), version: c.version, ...dups.decision() }
    run(() => api.patch(`/customers/${id}`, data), 'Cliente actualizado.', () => { setEditing(false); dups.reset() })
  }
  const inactivate = (e: FormEvent) => {
    e.preventDefault()
    run(() => api.post(`/customers/${id}/inactivate`, { reason }), 'Cliente inactivado.', () => { setInactivating(false); setReason('') })
  }
  const reactivate = () => run(() => api.post(`/customers/${id}/reactivate`, {}), 'Cliente reactivado.', () => {})
  const exportData = () => downloadFile(`/customers/${id}/export`, `cliente-${id}.json`).catch((e) => setError(apiError(e)))
  const openRepairs = error?.code === 'HAS_OPEN_REPAIRS' ? ((error.data as { repairs?: { id: number; number: string; status: string }[] } | undefined)?.repairs ?? []) : []
  const day = (d: string | null) => (d ? new Date(d).toLocaleDateString() : '—')

  return (
    <section>
      <p><Link to="/customers">← Clientes</Link></p>
      <div className="row between">
        <h1>{c.name} {!c.active && <span className="badge disabled">Inactivo</span>}</h1>
        {!editing && (
          <div className="row">
            {can('customer:update') && <button onClick={() => { setEditing(true); setInactivating(false); setError(null); dups.reset() }}>Editar</button>}
            {can('customer:update') && (c.active
              ? <button className="secondary" onClick={() => { setInactivating((v) => !v); setError(null) }}>Inactivar</button>
              : <button className="secondary" onClick={reactivate}>Reactivar</button>)}
            {can('invoice:write') && c.active && <Link className="btn secondary" to={`/invoices/new?customerId=${c.id}`}>Nueva factura</Link>}
            {can('customer:export') && <button className="secondary" onClick={exportData} title="Descarga todos sus datos en un archivo (derecho de acceso)">Exportar datos</button>}
          </div>
        )}
      </div>
      {info && <p className="ok">{info}</p>}
      {error && !editing && !inactivating && <p className="error">{error.message}</p>}
      {!c.active && <p className="callout">Cliente inactivo desde el {day(c.inactiveAt)}: {c.inactiveReason}. Conserva todo su historial, pero no admite reparaciones nuevas hasta reactivarlo.</p>}

      {inactivating && c.active && (
        <form className="panel grid1" onSubmit={inactivate}>
          <p>Un cliente inactivo no admite reparaciones nuevas, pero conserva todo su historial. Se puede reactivar cuando quiera.</p>
          <label>Motivo (obligatorio; queda anotado)
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} required placeholder="Ej.: cierre de la empresa, no desea seguir trabajando con el taller…" />
          </label>
          {error && <p className="error">{error.message}</p>}
          {openRepairs.length > 0 && (
            <ul>{openRepairs.map((r) => <li key={r.id}><Link to={`/repairs/${r.id}`}>{r.number}</Link> · {STATUS_LABEL[r.status] ?? r.status}</li>)}</ul>
          )}
          <div className="row"><button disabled={reason.trim().length < 5}>Inactivar cliente</button><button type="button" className="link" onClick={() => { setInactivating(false); setError(null) }}>Cancelar</button></div>
        </form>
      )}

      {editing ? (
        <form className="panel grid2" onSubmit={saveCustomer} onChange={(e) => dups.check(e.currentTarget, c)}>
          <CustomerFields c={c} error={error} />
          <DuplicateWarning d={dups} />
          {error?.code === 'STALE_VERSION'
            ? <div className="callout">{error.message} <button type="button" className="link" onClick={() => { setEditing(false); setError(null); load() }}>Recargar la ficha</button></div>
            : error && !Object.keys(error.fields).length && <p className="error">{error.message}</p>}
          <div className="row"><button>Guardar</button><button type="button" className="link" onClick={() => { setEditing(false); dups.reset() }}>Cancelar</button></div>
        </form>
      ) : (
        <dl className="panel details">
          <dt>DNI/NIF/CIF</dt><dd>{c.taxId ?? '—'}</dd>
          <dt>Email</dt><dd>{c.email ?? '—'}</dd>
          <dt>Teléfono</dt><dd>{c.phone ?? '—'}</dd>
          <dt>Cómo nos conoció</dt><dd>{c.source ?? '—'}</dd>
          <dt>Etiquetas</dt><dd>{c.tags.length ? c.tags.map((t) => <span key={t} className="badge tag">{t}</span>) : '—'}</dd>
          <dt>Comunicaciones comerciales</dt><dd>{c.marketingConsent ? `Sí, desde el ${day(c.marketingConsentAt)}${c.marketingConsentSource ? ` (${c.marketingConsentSource})` : ''}` : 'No'}</dd>
          <dt>Observaciones</dt><dd>{c.notes ?? '—'}</dd>
          <dt>Alta</dt><dd>{new Date(c.createdAt).toLocaleDateString()}</dd>
          <dt>Acceso al portal</dt><dd>{c.portalUser ? `Vinculado (${c.portalUser.email})` : 'Sin cuenta vinculada'}</dd>
        </dl>
      )}

      <h2>Direcciones</h2>
      <div className="panel"><AddressBook base={`/customers/${c.id}/addresses`} canEdit={can('customer:update')} /></div>

      <SepaMandates customerId={c.id} />

      <h2>Personas de contacto</h2>
      <div className="panel"><ContactBook customerId={c.id} canEdit={can('customer:update')} /></div>

      <div className="row between">
        <h2>Herramientas</h2>
        {can('tool:create') && toolForm === null && <button onClick={() => { setToolForm('new'); setError(null) }}>Agregar herramienta</button>}
      </div>

      {toolForm === 'new' && (
        <ToolForm withInvoice error={error} onCancel={() => setToolForm(null)}
          onSubmit={(d, inv) => run(async () => { const r = await api.post<Tool>('/tools', { ...d, customerId: id }); if (inv) await uploadInvoice(r.data.id, inv) }, 'Herramienta agregada.', () => setToolForm(null))} />
      )}

      <div className="scroll">
        <table>
          <thead><tr><th>Tipo</th><th>Marca</th><th>Modelo</th><th>N.º serie</th><th>Compra</th><th>Garantía</th><th /></tr></thead>
          <tbody>
            {c.tools.map((t) => toolForm === t.id ? (
              <tr key={t.id}><td colSpan={7}>
                <ToolForm withInvoice tool={t} error={error} onCancel={() => setToolForm(null)}
                  onSubmit={(d, inv) => run(async () => { await api.patch(`/tools/${t.id}`, d); if (inv) await uploadInvoice(t.id, inv) }, 'Herramienta actualizada.', () => setToolForm(null))} />
              </td></tr>
            ) : (
              <tr key={t.id}>
                <td>{t.type}</td><td>{t.brand}</td><td>{t.model}</td><td>{t.serialNumber ?? '—'}</td><td>{t.purchaseDate ?? '—'}{t.invoice && <><br /><InvoiceLink url={`/tools/${t.id}/invoice`} invoice={t.invoice} /></>}</td>
                <td>{t.warrantyExpiresAt ? <span className={`badge ${t.warrantyActive ? 'active' : 'disabled'}`}>{t.warrantyActive ? 'Vigente' : 'Vencida'} · {t.warrantyExpiresAt}</span> : '—'}</td>
                <td className="actions">{can('repair:create') && c.active && <Link to={`/repairs/new?customerId=${c.id}&toolId=${t.id}`}>Recibir</Link>}{' '}{can('tool:update') && <button className="link" onClick={() => { setToolForm(t.id); setError(null) }}>Editar</button>}</td>
              </tr>
            ))}
            {!c.tools.length && <tr><td colSpan={7}>Sin herramientas registradas</td></tr>}
          </tbody>
        </table>
      </div>

      <h2>Reparaciones</h2>
      <div className="scroll">
        <table>
          <thead><tr><th>Número</th><th>Fecha</th><th>Herramienta</th><th>Avería</th><th>Estado</th></tr></thead>
          <tbody>
            {c.repairs.map((r) => (
              <tr key={r.id}>
                <td><Link to={`/repairs/${r.id}`}>{r.number}</Link></td>
                <td>{fmtDateTime(r.receivedAt)}</td>
                <td>{toolName(r.toolId)}</td>
                <td>{r.declaredFault.slice(0, 60)}</td>
                <td>{STATUS_LABEL[r.status]}</td>
              </tr>
            ))}
            {!c.repairs.length && <tr><td colSpan={5}>Sin reparaciones</td></tr>}
          </tbody>
        </table>
      </div>

      <h2>Presupuestos</h2>
      <div className="scroll">
        <table>
          <thead><tr><th>Reparación</th><th>Versión</th><th>Estado</th><th>Total</th><th>Enviado</th></tr></thead>
          <tbody>
            {c.quotes.map((q) => (
              <tr key={`${q.repairId}-${q.version}`}>
                <td><Link to={`/repairs/${q.repairId}`}>{q.repairNumber}</Link></td>
                <td>v{q.version}{q.current && ' (vigente)'}</td><td>{QSTATUS[q.status]}</td><td>{eur(q.total)}</td>
                <td>{q.sentAt ? fmtDateTime(q.sentAt) : '—'}</td>
              </tr>
            ))}
            {!c.quotes.length && <tr><td colSpan={5}>Sin presupuestos</td></tr>}
          </tbody>
        </table>
      </div>

      <h2>Documentos</h2>
      <div className="scroll">
        <table>
          <thead><tr><th>Archivo</th><th>Reparación</th><th>Fecha</th><th>Cliente lo ve</th></tr></thead>
          <tbody>
            {c.documents.map((d) => (
              <tr key={d.id}>
                <td><OpenDoc repairId={d.repairId} doc={d} /></td>
                <td><Link to={`/repairs/${d.repairId}`}>{d.repairNumber}</Link></td>
                <td>{fmtDateTime(d.createdAt)}</td><td>{d.visibleToCustomer ? 'Sí' : 'No'}</td>
              </tr>
            ))}
            {!c.documents.length && <tr><td colSpan={4}>Sin documentos</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  )
}
