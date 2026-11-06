import { Fragment, useCallback, useEffect, useState, type ChangeEvent } from 'react'
import { Link } from 'react-router-dom'
import { api, apiError, type ApiError } from './api'
import { useAuth } from './auth'
import { Loading } from './Spinner'

const eur = (n: string | number) => `${Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`
const day = (d: string) => new Date(d).toLocaleDateString('es-ES', { timeZone: 'UTC' })
const STATUS = { PENDIENTE: 'Pendiente', CONCILIADO: 'Conciliado', IGNORADO: 'Ignorado' } as const

type Tx = {
  id: number; bookedAt: string; amount: string; concept: string; status: keyof typeof STATUS; ignoreReason: string | null
  payment: { id: number; invoice: { id: number; fullNumber: string; customer: { name: string } } } | null
  supplierPayment: { id: number; purchaseInvoice: { id: number; number: string; supplier: { name: string } } } | null
}
type PCand = { purchaseId: number; number: string; supplier: string; due: string; byNumber: boolean; sameAmount: boolean; byName: boolean }
type Candidate = { invoiceId: number; fullNumber: string; customer: string; due: string; byNumber: boolean; sameAmount: boolean; byName: boolean }
type Imp = { id: number; filename: string; format: string; total: number; added: number; createdAt: string; user: { firstName: string; lastName: string } }

/** Los bancos exportan en UTF-8 o en ISO-8859-1: se prueba el primero y, si no es válido, el segundo. */
async function readText(f: File) {
  const buf = await f.arrayBuffer()
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf) } catch { return new TextDecoder('iso-8859-1').decode(buf) }
}

function PurchaseSuggestions({ tx, done }: { tx: Tx; done: () => void }) {
  const [list, setList] = useState<PCand[] | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  useEffect(() => { api.get<{ candidates: PCand[] }>(`/bank/transactions/${tx.id}/purchase-suggestions`).then((r) => setList(r.data.candidates)).catch((e) => setError(apiError(e))) }, [tx.id])
  const reconcile = async (purchaseId: number) => {
    setError(null)
    try { await api.post(`/bank/transactions/${tx.id}/reconcile-purchase`, { purchaseId }); done() } catch (e) { setError(apiError(e)) }
  }
  if (!list) return error ? <p className="error">{error.message}</p> : <Loading compact />
  return (
    <div>
      {!list.length && <p className="muted">Ninguna factura de proveedor pendiente encaja con este cargo. Regístrela en Compras o ignore el movimiento.</p>}
      <ul>
        {list.map((c) => (
          <li key={c.purchaseId}>
            {c.number} · {c.supplier} · pendiente {eur(c.due)}
            {c.byNumber && <> <span className="badge">cita el número</span></>}{c.sameAmount && <> <span className="badge">mismo importe</span></>}{c.byName && !c.byNumber && <> <span className="badge">nombre</span></>}
            {' '}<button type="button" className="secondary" onClick={() => reconcile(c.purchaseId)}>Conciliar con esta</button>
          </li>
        ))}
      </ul>
      {error && <p className="error">{error.message}</p>}
    </div>
  )
}

function Suggestions({ tx, done }: { tx: Tx; done: () => void }) {
  if (Number(tx.amount) < 0) return <PurchaseSuggestions tx={tx} done={done} />
  const [list, setList] = useState<Candidate[] | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  useEffect(() => { api.get<{ candidates: Candidate[] }>(`/bank/transactions/${tx.id}/suggestions`).then((r) => setList(r.data.candidates)).catch((e) => setError(apiError(e))) }, [tx.id])
  const reconcile = async (invoiceId: number) => {
    setError(null)
    try { await api.post(`/bank/transactions/${tx.id}/reconcile`, { invoiceId }); done() } catch (e) { setError(apiError(e)) }
  }
  if (!list) return error ? <p className="error">{error.message}</p> : <Loading compact />
  return (
    <div>
      {!list.length && <p className="muted">Ninguna factura pendiente encaja con este ingreso. Si es un pago de otro tipo puede ignorarlo.</p>}
      <ul>
        {list.map((c) => (
          <li key={c.invoiceId}>
            <Link to={`/invoices/${c.invoiceId}`}>{c.fullNumber}</Link> · {c.customer} · pendiente {eur(c.due)}
            {c.byNumber && <> <span className="badge">cita el número</span></>}{c.sameAmount && <> <span className="badge">mismo importe</span></>}{c.byName && !c.byNumber && <> <span className="badge">nombre</span></>}
            {' '}<button type="button" className="secondary" onClick={() => reconcile(c.invoiceId)}>Conciliar con esta</button>
          </li>
        ))}
      </ul>
      {error && <p className="error">{error.message}</p>}
    </div>
  )
}

export default function BankPage() {
  const { can } = useAuth()
  const [rows, setRows] = useState<Tx[] | null>(null)
  const [imports, setImports] = useState<Imp[]>([])
  const [status, setStatus] = useState('PENDIENTE')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<number | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [info, setInfo] = useState('')
  const write = can('bank:write')

  const load = useCallback(() => {
    api.get<Tx[]>('/bank/transactions', { params: { ...(status ? { status } : {}), ...(q ? { q } : {}) } }).then((r) => setRows(r.data)).catch((e) => setError(apiError(e)))
    api.get<Imp[]>('/bank/imports').then((r) => setImports(r.data)).catch(() => {})
  }, [status, q])
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t) }, [load])

  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]; e.target.value = ''
    if (!f) return
    setError(null); setInfo('')
    try {
      const r = await api.post<{ added: number; duplicates: number; total: number }>('/bank/imports', { filename: f.name, content: await readText(f) })
      setInfo(`Importados ${r.data.added} movimientos nuevos de ${r.data.total}${r.data.duplicates ? ` (${r.data.duplicates} ya estaban)` : ''}.`)
      load()
    } catch (err) { setError(apiError(err)) }
  }
  const auto = async () => {
    setError(null)
    try { const r = await api.post<{ reviewed: number; reconciled: number }>('/bank/auto-reconcile'); setInfo(`Conciliados ${r.data.reconciled} de ${r.data.reviewed} ingresos pendientes (solo los que citan el número de factura y su importe exacto).`); load() } catch (err) { setError(apiError(err)) }
  }
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); setOpen(null); load() } catch (err) { setError(apiError(err)) } }
  const ignore = (t: Tx) => {
    const reason = window.prompt('Motivo para ignorar este movimiento (por ejemplo: comisión, traspaso propio):')
    if (reason) void act(() => api.post(`/bank/transactions/${t.id}/ignore`, { reason }))
  }

  return (
    <section>
      <div className="row between">
        <h1>Banco</h1>
        {write && (
          <div className="row">
            <button className="secondary" onClick={auto}>Conciliar automáticamente</button>
            <label className="btn">Importar extracto<input type="file" accept=".csv,.txt,.n43,.q43,.c43,.xls" hidden onChange={upload} /></label>
          </div>
        )}
      </div>
      <p className="muted">Suba el archivo que descarga de su banco (Norma 43 o CSV). Los ingresos se concilian con las facturas pendientes y se registran como cobro.</p>
      {info && <p className="ok">{info}</p>}
      {error && <p className="error">{error.message}</p>}
      <div className="row filters">
        <input placeholder="Buscar en el concepto" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Estado">
          <option value="">Todos</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      {!rows ? <Loading /> : (
        <div className="scroll"><table>
          <thead><tr><th>Fecha</th><th>Concepto</th><th>Importe</th><th>Estado</th><th /></tr></thead>
          <tbody>
            {rows.map((t) => (
              <Fragment key={t.id}>
                <tr>
                  <td>{day(t.bookedAt)}</td><td>{t.concept}</td>
                  <td style={{ color: Number(t.amount) < 0 ? 'var(--danger, #b3261e)' : undefined }}>{eur(t.amount)}</td>
                  <td><span className="badge">{STATUS[t.status]}</span>{t.payment && <> <Link to={`/invoices/${t.payment.invoice.id}`}>{t.payment.invoice.fullNumber}</Link></>}{t.supplierPayment && <> {t.supplierPayment.purchaseInvoice.supplier.name} · {t.supplierPayment.purchaseInvoice.number}</>}{t.ignoreReason && <small className="muted"> {t.ignoreReason}</small>}</td>
                  <td className="actions">
                    {write && t.status === 'PENDIENTE' && <button className="link" onClick={() => setOpen(open === t.id ? null : t.id)}>Conciliar</button>}
                    {write && t.status === 'PENDIENTE' && <button className="link" onClick={() => ignore(t)}>Ignorar</button>}
                    {write && t.status === 'CONCILIADO' && <button className="link" onClick={() => act(() => api.post(`/bank/transactions/${t.id}/unreconcile`))}>Deshacer</button>}
                    {write && t.status === 'IGNORADO' && <button className="link" onClick={() => act(() => api.post(`/bank/transactions/${t.id}/unignore`))}>Recuperar</button>}
                  </td>
                </tr>
                {open === t.id && <tr key={`${t.id}-s`}><td colSpan={5}><Suggestions tx={t} done={() => { setOpen(null); load() }} /></td></tr>}
              </Fragment>
            ))}
            {!rows.length && <tr><td colSpan={5}>Sin movimientos</td></tr>}
          </tbody>
        </table></div>
      )}
      {imports.length > 0 && (
        <details className="panel">
          <summary>Extractos importados ({imports.length})</summary>
          <ul>{imports.map((i) => <li key={i.id}>{i.filename} · {i.format} · {i.added}/{i.total} nuevos · {new Date(i.createdAt).toLocaleString('es-ES')} · {i.user.firstName} {i.user.lastName}</li>)}</ul>
        </details>
      )}
    </section>
  )
}
