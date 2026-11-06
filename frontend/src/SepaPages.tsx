import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { api, apiError, type ApiError } from './api'
import { useAuth } from './auth'
import { downloadFile } from './downloadFile'
import { Loading } from './Spinner'

const eur = (n: string | number) => `${Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`
const day = (d: string) => new Date(d).toLocaleDateString('es-ES', { timeZone: 'UTC' })
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
const BATCH = { CREADA: 'Pendiente de cobro', CERRADA: 'Cerrada', ANULADA: 'Anulada' } as const
const ITEM = { PENDIENTE: 'Pendiente', COBRADO: 'Cobrado', DEVUELTO: 'Devuelto' } as const

type Mandate = { id: number; reference: string; holder: string; ibanMasked: string; signedAt: string; active: boolean; revokedAt: string | null }

/** Mandatos SEPA de un cliente: la autorización firmada para cargar en su cuenta. Un mandato nuevo revoca el anterior. */
export function SepaMandates({ customerId }: { customerId: number }) {
  const { can } = useAuth()
  const [list, setList] = useState<Mandate[] | null>(null)
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({ iban: '', holder: '', signedAt: inDays(0) })
  const [error, setError] = useState<ApiError | null>(null)
  const load = useCallback(() => { api.get<Mandate[]>(`/sepa/customers/${customerId}/mandates`).then((r) => setList(r.data)).catch((e) => setError(apiError(e))) }, [customerId])
  useEffect(load, [load])
  if (!can('sepa:read')) return null
  const save = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    try { await api.post(`/sepa/customers/${customerId}/mandates`, { iban: form.iban, signedAt: form.signedAt, ...(form.holder ? { holder: form.holder } : {}) }); setAdding(false); setForm({ iban: '', holder: '', signedAt: inDays(0) }); load() } catch (err) { setError(apiError(err)) }
  }
  const revoke = async (m: Mandate) => {
    if (!window.confirm('¿Revocar este mandato? Ya no se podrán remesar cobros de este cliente.')) return
    try { await api.post(`/sepa/mandates/${m.id}/revoke`); load() } catch (err) { setError(apiError(err)) }
  }
  const f = error?.fields ?? {}
  return (
    <>
      <h2>Domiciliación bancaria (SEPA)</h2>
      <div className="panel">
        {!list ? <Loading compact /> : !list.length ? <p className="muted">Sin mandato. Con uno firmado se pueden cobrar sus facturas por remesa.</p> : (
          <div className="scroll"><table>
            <thead><tr><th>Referencia</th><th>Titular</th><th>Cuenta</th><th>Firmado</th><th>Estado</th><th /></tr></thead>
            <tbody>{list.map((m) => (
              <tr key={m.id} className={m.active ? '' : 'muted-row'}>
                <td>{m.reference}</td><td>{m.holder}</td><td>{m.ibanMasked}</td><td>{day(m.signedAt)}</td>
                <td>{m.active ? <span className="badge">Activo</span> : <span className="badge disabled">Revocado</span>}</td>
                <td className="actions">{m.active && can('sepa:write') && <button className="link" onClick={() => revoke(m)}>Revocar</button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        {error && !adding && <p className="error">{error.message}</p>}
        {adding && (
          <form className="grid2" onSubmit={save}>
            <label>IBAN<input value={form.iban} onChange={(e) => setForm({ ...form, iban: e.target.value })} placeholder="ES00 0000 0000 0000 0000 0000" required aria-invalid={!!f.iban} />{f.iban && <small className="error">{f.iban}</small>}</label>
            <label>Titular (si es distinto del cliente)<input value={form.holder} maxLength={70} onChange={(e) => setForm({ ...form, holder: e.target.value })} /></label>
            <label>Fecha de firma<input type="date" max={inDays(0)} value={form.signedAt} onChange={(e) => setForm({ ...form, signedAt: e.target.value })} required /></label>
            {error && !f.iban && <p className="error">{error.message}</p>}
            <div className="row"><button>Guardar mandato</button><button type="button" className="link" onClick={() => setAdding(false)}>Cancelar</button></div>
          </form>
        )}
        {can('sepa:write') && !adding && <button type="button" className="secondary" onClick={() => { setAdding(true); setError(null) }}>{list?.some((m) => m.active) ? 'Nuevo mandato (revoca el actual)' : 'Registrar mandato'}</button>}
      </div>
    </>
  )
}

type Cand = { invoiceId: number; fullNumber: string; customer: { id: number; name: string }; due: string; overdue: boolean }
type Item = { id: number; amount: string; status: keyof typeof ITEM; sequence: string; returnReason: string | null; invoice: { id: number; fullNumber: string; customer: { name: string } }; mandate: { ibanMasked: string } }
type Batch = { id: number; number: string; collectionDate: string; status: keyof typeof BATCH; total: string; count: number; items?: Item[] }

function BatchDetail({ id, reload }: { id: number; reload: () => void }) {
  const { can } = useAuth()
  const [b, setB] = useState<Batch | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [info, setInfo] = useState('')
  const load = useCallback(() => { api.get<Batch>(`/sepa/batches/${id}`).then((r) => setB(r.data)).catch((e) => setError(apiError(e))) }, [id])
  useEffect(load, [load])
  const run = async (fn: () => Promise<unknown>, ok?: string) => { setError(null); setInfo(''); try { await fn(); if (ok) setInfo(ok); load(); reload() } catch (e) { setError(apiError(e)) } }
  if (!b) return error ? <p className="error">{error.message}</p> : <Loading compact />
  const write = can('sepa:write')
  return (
    <div className="panel">
      <div className="row between">
        <h3>{b.number} · {BATCH[b.status]}</h3>
        <span>Cobro el {day(b.collectionDate)} · {b.count} recibos · <b>{eur(b.total)}</b></span>
      </div>
      {info && <p className="ok">{info}</p>}
      {error && <p className="error">{error.message}</p>}
      <div className="scroll"><table>
        <thead><tr><th>Factura</th><th>Cliente</th><th>Cuenta</th><th>Secuencia</th><th>Importe</th><th>Estado</th><th /></tr></thead>
        <tbody>{b.items?.map((i) => (
          <tr key={i.id}>
            <td><Link to={`/invoices/${i.invoice.id}`}>{i.invoice.fullNumber}</Link></td><td>{i.invoice.customer.name}</td><td>{i.mandate.ibanMasked}</td><td>{i.sequence}</td><td>{eur(i.amount)}</td>
            <td><span className="badge">{ITEM[i.status]}</span>{i.returnReason && <small className="muted"> {i.returnReason}</small>}</td>
            <td className="actions">{write && i.status === 'COBRADO' && <button className="link" onClick={() => { const reason = window.prompt('Motivo de la devolución (p. ej. el código que indica el banco):'); if (reason) void run(() => api.post(`/sepa/items/${i.id}/return`, { reason })) }}>Devolver</button>}</td>
          </tr>
        ))}</tbody>
      </table></div>
      {write && b.status === 'CREADA' && (
        <div className="row">
          <button onClick={() => run(() => downloadFile(`/sepa/batches/${b.id}/xml`, `${b.number}.xml`))}>Descargar archivo para el banco</button>
          <button className="secondary" onClick={() => run(async () => { const r = await api.post<{ collected: number; failed: number }>(`/sepa/batches/${b.id}/collect`); setInfo(`Cobros registrados: ${r.data.collected}${r.data.failed ? ` · sin registrar: ${r.data.failed}` : ''}.`) })}>El banco ya cobró: registrar cobros</button>
          <button className="link" onClick={() => window.confirm('¿Anular la remesa? Sus facturas quedan libres para otra remesa.') && void run(() => api.post(`/sepa/batches/${b.id}/cancel`))}>Anular remesa</button>
        </div>
      )}
      {b.status === 'CREADA' && <p className="muted">Entregue el archivo al banco (banca online → adeudos SEPA). Cuando el banco haya cargado los recibos en la fecha de cobro, registre los cobros aquí o concílielos desde el extracto.</p>}
    </div>
  )
}

/** Remesas de adeudos directos: elegir facturas con mandato, generar el archivo del banco y registrar los cobros. */
export default function SepaPage() {
  const { can } = useAuth()
  const [cands, setCands] = useState<Cand[] | null>(null)
  const [batches, setBatches] = useState<Batch[]>([])
  const [sel, setSel] = useState<Set<number>>(new Set())
  const [date, setDate] = useState(inDays(3))
  const [open, setOpen] = useState<number | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const load = useCallback(() => {
    api.get<Cand[]>('/sepa/candidates').then((r) => setCands(r.data)).catch((e) => setError(apiError(e)))
    api.get<Batch[]>('/sepa/batches').then((r) => setBatches(r.data)).catch(() => {})
  }, [])
  useEffect(load, [load])
  const toggle = (id: number) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const total = (cands ?? []).filter((c) => sel.has(c.invoiceId)).reduce((a, c) => a + Number(c.due), 0)
  const create = async () => {
    setError(null)
    try { const r = await api.post<Batch>('/sepa/batches', { collectionDate: date, invoiceIds: [...sel] }); setSel(new Set()); setOpen(r.data.id); load() } catch (e) { setError(apiError(e)) }
  }
  return (
    <section>
      <h1>Remesas SEPA</h1>
      <p className="muted">Cobro por domiciliación de las facturas de clientes con mandato firmado. Genera el archivo (pain.008) para subir a la banca online.</p>
      {error && <p className="error">{error.message}</p>}
      <h2>Facturas pendientes con mandato</h2>
      {!cands ? <Loading /> : (
        <div className="panel">
          <div className="scroll"><table>
            <thead><tr><th /><th>Factura</th><th>Cliente</th><th>Pendiente</th></tr></thead>
            <tbody>
              {cands.map((c) => <tr key={c.invoiceId}><td><input type="checkbox" checked={sel.has(c.invoiceId)} onChange={() => toggle(c.invoiceId)} aria-label={`Elegir ${c.fullNumber}`} /></td><td><Link to={`/invoices/${c.invoiceId}`}>{c.fullNumber}</Link>{c.overdue && <> <span className="badge disabled">Vencida</span></>}</td><td>{c.customer.name}</td><td>{eur(c.due)}</td></tr>)}
              {!cands.length && <tr><td colSpan={4}>No hay facturas pendientes de clientes con mandato activo.</td></tr>}
            </tbody>
          </table></div>
          {can('sepa:write') && cands.length > 0 && (
            <div className="row">
              <label>Fecha de cobro<input type="date" min={inDays(1)} max={inDays(60)} value={date} onChange={(e) => setDate(e.target.value)} /></label>
              <button disabled={!sel.size} onClick={create}>Crear remesa ({sel.size} · {eur(total)})</button>
            </div>
          )}
        </div>
      )}
      <h2>Remesas</h2>
      <div className="scroll"><table>
        <thead><tr><th>Número</th><th>Fecha de cobro</th><th>Recibos</th><th>Total</th><th>Estado</th></tr></thead>
        <tbody>
          {batches.map((b) => <tr key={b.id}><td><button className="link" onClick={() => setOpen(open === b.id ? null : b.id)}>{b.number}</button></td><td>{day(b.collectionDate)}</td><td>{b.count}</td><td>{eur(b.total)}</td><td><span className="badge">{BATCH[b.status]}</span></td></tr>)}
          {!batches.length && <tr><td colSpan={5}>Aún no hay remesas</td></tr>}
        </tbody>
      </table></div>
      {open && <BatchDetail key={open} id={open} reload={load} />}
    </section>
  )
}
