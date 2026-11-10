import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import QRCode from 'qrcode'
import { api, apiError, type ApiError } from './api'
import { useAuth } from './auth'
import { Loading } from './Spinner'
import { fmtDateTime } from './status'

export const eur = (n: string | number) => `${Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`
export const day = (d: string | null) => (d ? new Date(d).toLocaleDateString('es-ES') : '—')
const TYPE: Record<string, string> = { F1: 'Factura', F2: 'Factura simplificada', R1: 'Factura rectificativa' }
const PAYMENT: Record<string, string> = { EFECTIVO: 'Efectivo', TARJETA: 'Tarjeta', SEPA: 'Domiciliación SEPA', TRANSFERENCIA: 'Transferencia' }

export type Line = { description: string; quantity: string; unitPrice: string; taxRate: string }
export type LineView = { id: number; description: string; quantity: string; unitPrice: string; taxRate: string; lineNet: string; lineTax: string }
type Addr = { line1: string; line2: string | null; postalCode: string | null; city: string | null; province: string | null }
type Party = { name: string; taxId: string; address?: Addr | string | null; phone?: string | null; website?: string | null }
type Invoice = {
  id: number; fullNumber: string | null; type: 'F1' | 'F2' | 'R1'; status: 'BORRADOR' | 'EMITIDA'; customerId: number; repairId: number | null
  customer: { id: number; name: string; taxId: string | null }; repair: { id: number; number: string } | null
  deliveryNotes: { id: number; number: string }[]
  rectifies: { id: number; fullNumber: string | null } | null; rectifications: { id: number; fullNumber: string | null; status: string; total: string }[]
  rectifyReason: string | null; issuer: Party | null; recipient: Party | null; issuedAt: string | null; dueDate: string | null; paymentMethod: string | null; notes: string | null
  subtotal: string; taxTotal: string; total: string; taxBreakdown: { rate: string; base: string; tax: string }[] | null; lines: LineView[]
  payment: Pay | null; payments: Payment[]
  cancelled: boolean; rectifiedTotal: string | null; qrUrl: string | null; recordHash: string | null
}
type Pay = { net: string; paid: string; due: string; status: 'PENDIENTE' | 'PARCIAL' | 'COBRADA' | 'ANULADA'; overdue: boolean }
type Payment = { id: number; amount: string; method: string; paidAt: string; reference: string | null; notes: string | null; voidedAt: string | null; voidReason: string | null; createdBy: { firstName: string; lastName: string } }
const PAY_LABEL: Record<Pay['status'], string> = { PENDIENTE: 'Pendiente', PARCIAL: 'Cobro parcial', COBRADA: 'Cobrada', ANULADA: 'Anulada' }
const PayBadge = ({ p }: { p: Pay | null }) => (p ? <><span className="badge">{PAY_LABEL[p.status]}</span>{p.overdue && <> <span className="badge disabled">Vencida</span></>}</> : null)
type Row = { payment: Pay | null; id: number; fullNumber: string | null; type: Invoice['type']; status: Invoice['status']; issuedAt: string | null; total: string; customer: { id: number; name: string }; repair: { id: number; number: string } | null }

export const blank = (): Line => ({ description: '', quantity: '1', unitPrice: '0', taxRate: '21' })
export const toLine = (l: LineView): Line => ({ description: l.description, quantity: String(Number(l.quantity)), unitPrice: String(Number(l.unitPrice)), taxRate: String(Number(l.taxRate)) })
export const payload = (ls: Line[]) => ls.map((l) => ({ description: l.description, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice), taxRate: Number(l.taxRate) }))
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100
/** Vista previa de los totales mientras se escribe (la cifra oficial la calcula el servidor al guardar). */
function preview(ls: Line[]) {
  let net = 0, tax = 0
  for (const l of ls) { const n = round2(Number(l.quantity) * Number(l.unitPrice)); net += n; tax += round2(n * Number(l.taxRate) / 100) }
  return { net: round2(net), tax: round2(tax), total: round2(net + tax) }
}

export function LinesEditor({ lines, onChange, error }: { lines: Line[]; onChange: (l: Line[]) => void; error?: ApiError | null }) {
  const set = (i: number, k: keyof Line, v: string) => onChange(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)))
  const t = preview(lines)
  const f = error?.fields ?? {}
  return (
    <div>
      <div className="scroll">
        <table>
          <thead><tr><th>Descripción</th><th>Cantidad</th><th>Precio sin IVA</th><th>IVA %</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td><input value={l.description} onChange={(e) => set(i, 'description', e.target.value)} maxLength={300} aria-invalid={!!f[`lines.${i}.description`]} /></td>
                <td><input type="number" step="0.01" value={l.quantity} onChange={(e) => set(i, 'quantity', e.target.value)} /></td>
                <td><input type="number" step="0.01" value={l.unitPrice} onChange={(e) => set(i, 'unitPrice', e.target.value)} /></td>
                <td><input type="number" step="0.01" min="0" max="100" value={l.taxRate} onChange={(e) => set(i, 'taxRate', e.target.value)} /></td>
                <td className="actions"><button type="button" className="link" onClick={() => onChange(lines.filter((_, j) => j !== i))} disabled={lines.length === 1}>Quitar</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row between">
        <button type="button" className="secondary" onClick={() => onChange([...lines, blank()])}>Agregar línea</button>
        <span>Base {eur(t.net)} · IVA {eur(t.tax)} · <b>Total {eur(t.total)}</b></span>
      </div>
    </div>
  )
}

export function InvoicesPage() {
  const { can } = useAuth()
  const [rows, setRows] = useState<Row[] | null>(null)
  const [q, setQ] = useState(useSearchParams()[0].get('q') ?? '')
  const [status, setStatus] = useState('')
  const [type, setType] = useState('')
  const [payment, setPayment] = useState('')
  const [error, setError] = useState<ApiError | null>(null)
  useEffect(() => {
    const t = setTimeout(() => {
      api.get<Row[]>('/invoices', { params: { ...(q ? { q } : {}), ...(status ? { status } : {}), ...(type ? { type } : {}), ...(payment ? { payment } : {}) } }).then((r) => setRows(r.data)).catch((e) => setError(apiError(e)))
    }, 250)
    return () => clearTimeout(t)
  }, [q, status, type, payment])
  return (
    <section>
      <div className="row between">
        <h1>Facturas</h1>
        {can('invoice:write') && <Link className="btn" to="/invoices/new">Nueva factura</Link>}
      </div>
      <div className="row filters">
        <input placeholder="Buscar por número, cliente o reparación" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Estado"><option value="">Todas</option><option value="BORRADOR">Borradores</option><option value="EMITIDA">Emitidas</option></select>
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Tipo"><option value="">Todos los tipos</option><option value="F1">Facturas</option><option value="F2">Simplificadas</option><option value="R1">Rectificativas</option></select>
        <select value={payment} onChange={(e) => setPayment(e.target.value)} aria-label="Cobro"><option value="">Todos los cobros</option><option value="PENDIENTE">Pendientes</option><option value="PARCIAL">Cobro parcial</option><option value="COBRADA">Cobradas</option><option value="VENCIDA">Vencidas</option></select>
      </div>
      {error && <p className="error">{error.message}</p>}
      {!rows ? <Loading /> : (
        <div className="scroll">
          <table>
            <thead><tr><th>Número</th><th>Tipo</th><th>Fecha</th><th>Cliente</th><th>Reparación</th><th>Total</th><th>Cobro</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><Link to={`/invoices/${r.id}`}>{r.fullNumber ?? `Borrador #${r.id}`}</Link>{r.status === 'BORRADOR' && <> <span className="badge">Borrador</span></>}</td>
                  <td>{TYPE[r.type]}</td><td>{day(r.issuedAt)}</td>
                  <td><Link to={`/customers/${r.customer.id}`}>{r.customer.name}</Link></td>
                  <td>{r.repair ? <Link to={`/repairs/${r.repair.id}`}>{r.repair.number}</Link> : '—'}</td>
                  <td>{eur(r.total)}</td><td><PayBadge p={r.payment} /></td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={7}>Sin resultados</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

type Cust = { id: number; name: string; taxId: string | null }

/** Alta de un borrador: desde una reparación (toma el presupuesto aprobado) o para un cliente con líneas libres. */
export function NewInvoice() {
  const nav = useNavigate()
  const [sp] = useSearchParams()
  const repairId = sp.get('repairId') ? Number(sp.get('repairId')) : undefined
  const noteIds = sp.get('notes') ? sp.get('notes')!.split(',').map(Number).filter(Boolean) : undefined
  const [customerId, setCustomerId] = useState<number | undefined>(sp.get('customerId') ? Number(sp.get('customerId')) : undefined)
  const [search, setSearch] = useState('')
  const [found, setFound] = useState<Cust[]>([])
  const [picked, setPicked] = useState<Cust | null>(null)
  const [lines, setLines] = useState<Line[]>([blank()])
  const [error, setError] = useState<ApiError | null>(null)
  const [trying, setTrying] = useState(!!repairId || !!noteIds)

  const create = useCallback(async (body: object) => {
    setError(null)
    try { nav(`/invoices/${(await api.post<{ id: number }>('/invoices', body)).data.id}`, { replace: true }) } catch (e) { setError(apiError(e)); setTrying(false) }
  }, [nav])
  useEffect(() => { if (noteIds) void create({ deliveryNoteIds: noteIds }); else if (repairId) void create({ repairId }) }, [repairId, noteIds?.join(','), create]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!customerId || picked) return
    api.get<Cust>(`/customers/${customerId}`).then((r) => setPicked(r.data)).catch(() => {})
  }, [customerId, picked])
  useEffect(() => {
    if (search.trim().length < 2) { setFound([]); return }
    const t = setTimeout(() => { api.get<Cust[]>('/customers', { params: { search, status: 'active' } }).then((r) => setFound(r.data.slice(0, 8))) }, 250)
    return () => clearTimeout(t)
  }, [search])

  if (trying) return <Loading text="Preparando la factura…" />
  const submit = (e: FormEvent) => { e.preventDefault(); void create({ ...(noteIds ? { deliveryNoteIds: noteIds } : repairId ? { repairId } : { customerId }), lines: payload(lines) }) }
  return (
    <section>
      <h1>Nueva factura</h1>
      {noteIds && error?.code === 'NOTE_WITHOUT_LINES' && <p className="callout">El albarán no está valorado (por ejemplo, una reparación en garantía). Indique a mano lo que se factura.</p>}
      {repairId && error?.code === 'NO_APPROVED_QUOTE' && <p className="callout">La reparación no tiene un presupuesto aprobado. Indique a mano lo que se factura.</p>}
      <form className="panel grid1" onSubmit={submit}>
        {!repairId && !noteIds && (
          <div>
            {picked ? <p>Cliente: <b>{picked.name}</b> {picked.taxId ?? <span className="muted">(sin NIF: saldrá como factura simplificada)</span>} <button type="button" className="link" onClick={() => { setPicked(null); setCustomerId(undefined) }}>Cambiar</button></p> : (
              <label>Cliente
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Busque por nombre, NIF, email o teléfono" />
                {found.map((c) => <button type="button" key={c.id} className="link" onClick={() => { setPicked(c); setCustomerId(c.id) }}>{c.name}{c.taxId ? ` · ${c.taxId}` : ''}</button>)}
              </label>
            )}
          </div>
        )}
        <LinesEditor lines={lines} onChange={setLines} error={error} />
        {error && error.code !== 'NO_APPROVED_QUOTE' && error.code !== 'NOTE_WITHOUT_LINES' && <p className="error">{error.message}</p>}
        <div className="row"><button disabled={(!repairId && !noteIds && !customerId) || lines.some((l) => !l.description.trim())}>Crear borrador</button><Link to="/invoices">Cancelar</Link></div>
      </form>
    </section>
  )
}

function InvoiceSheet({ inv }: { inv: Invoice }) {
  const [qr, setQr] = useState('')
  useEffect(() => { if (inv.qrUrl) QRCode.toDataURL(inv.qrUrl, { margin: 1, width: 150 }).then(setQr).catch(() => {}) }, [inv.qrUrl])
  const issuer = inv.issuer, rec = inv.recipient
  const addr = (a?: Addr | string | null) => (!a ? '' : typeof a === 'string' ? a : [a.line1, a.line2, [a.postalCode, a.city].filter(Boolean).join(' '), a.province].filter(Boolean).join(', '))
  return (
    <section className="receipt">
      <header>
        <h1>{issuer?.name}</h1>
        <p>NIF {issuer?.taxId}{addr(issuer?.address) && ` · ${addr(issuer?.address)}`}{issuer?.phone && ` · ${issuer.phone}`}</p>
      </header>
      <h2 className="rnum">{TYPE[inv.type]} · {inv.fullNumber}</h2>
      <p>Fecha de expedición: <b>{day(inv.issuedAt)}</b>{inv.dueDate && <> · Vencimiento: <b>{day(inv.dueDate)}</b></>}{inv.paymentMethod && <> · Pago: <b>{PAYMENT[inv.paymentMethod]}</b></>}</p>
      {rec ? <p>Cliente: <b>{rec.name}</b> · NIF {rec.taxId}{addr(rec.address) && ` · ${addr(rec.address)}`}</p> : <p>Cliente: <b>{inv.customer.name}</b></p>}
      {inv.rectifies && <p>Rectifica la factura <b>{inv.rectifies.fullNumber}</b>. Motivo: {inv.rectifyReason}</p>}
      {inv.repair && <p>Reparación: <b>{inv.repair.number}</b></p>}
      {inv.deliveryNotes.length > 0 && <p>Albarán{inv.deliveryNotes.length > 1 ? 'es' : ''}: <b>{inv.deliveryNotes.map((d) => d.number).join(', ')}</b></p>}
      <div className="scroll">
        <table className="rtable">
          <thead><tr><th>Descripción</th><th>Cant.</th><th>Precio</th><th>IVA</th><th>Importe</th></tr></thead>
          <tbody>
            {inv.lines.map((l) => <tr key={l.id}><td>{l.description}</td><td>{Number(l.quantity)}</td><td>{eur(l.unitPrice)}</td><td>{Number(l.taxRate)} %</td><td>{eur(l.lineNet)}</td></tr>)}
          </tbody>
        </table>
      </div>
      <table className="rtable">
        <tbody>
          {(inv.taxBreakdown ?? []).map((b) => <tr key={b.rate}><th>Base al {Number(b.rate)} %</th><td>{eur(b.base)}</td><th>Cuota</th><td>{eur(b.tax)}</td></tr>)}
          <tr><th>Total</th><td colSpan={3}><b>{eur(inv.total)}</b></td></tr>
        </tbody>
      </table>
      {inv.notes && <p>Notas: {inv.notes}</p>}
      {qr && (
        <p className="row">
          <img src={qr} alt="QR de verificación" width={110} height={110} />
          <small>Factura verificable en la sede electrónica de la Agencia Tributaria (código QR).<br />Huella: {inv.recordHash?.slice(0, 16)}…</small>
        </p>
      )}
    </section>
  )
}

const today = () => new Date().toISOString().slice(0, 10)

/** Cobros de una factura emitida: resumen, historial y alta. Un cobro erróneo se anula con motivo, no se borra. */
function PaymentsPanel({ inv, reload }: { inv: Invoice; reload: () => void }) {
  const { can } = useAuth()
  const p = inv.payment!
  const [form, setForm] = useState({ amount: '', method: 'EFECTIVO', paidAt: today(), reference: '' })
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null)
    try { await api.post(`/invoices/${inv.id}/payments`, { amount: Number(form.amount || p.due), method: form.method, paidAt: form.paidAt, reference: form.reference }); setForm({ ...form, amount: '', reference: '' }); reload() } catch (err) { setError(apiError(err)) } finally { setBusy(false) }
  }
  const voidIt = async (x: Payment) => {
    const reason = window.prompt(`Motivo para anular el cobro de ${eur(x.amount)} (mínimo 5 caracteres):`)
    if (!reason) return
    try { await api.post(`/invoices/payments/${x.id}/void`, { reason }); reload() } catch (err) { setError(apiError(err)) }
  }
  return (
    <div className="panel noprint">
      <div className="row between"><h2>Cobros <PayBadge p={p} /></h2><span>Cobrado {eur(p.paid)} de {eur(p.net)} · <b>Pendiente {eur(p.due)}</b></span></div>
      {inv.payments.length > 0 && (
        <div className="scroll"><table>
          <thead><tr><th>Fecha</th><th>Forma</th><th>Importe</th><th>Referencia</th><th>Registró</th><th /></tr></thead>
          <tbody>{inv.payments.map((x) => (
            <tr key={x.id} className={x.voidedAt ? 'struck' : ''}>
              <td>{day(x.paidAt)}</td><td>{PAYMENT[x.method]}</td><td>{eur(x.amount)}</td><td>{x.reference ?? '—'}</td><td>{x.createdBy.firstName} {x.createdBy.lastName}</td>
              <td className="actions">{x.voidedAt ? <small>Anulado: {x.voidReason}</small> : can('payment:void') && <button className="link" onClick={() => voidIt(x)}>Anular</button>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {can('payment:write') && p.status !== 'COBRADA' && p.status !== 'ANULADA' && (
        <form className="grid2" onSubmit={submit}>
          <label>Importe<input type="number" step="0.01" min="0.01" value={form.amount} placeholder={p.due} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></label>
          <label>Forma de pago<select value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>{Object.entries(PAYMENT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>Fecha<input type="date" max={today()} value={form.paidAt} onChange={(e) => setForm({ ...form, paidAt: e.target.value })} /></label>
          <label>Referencia (opcional)<input value={form.reference} maxLength={100} onChange={(e) => setForm({ ...form, reference: e.target.value })} placeholder="Nº de operación, recibo…" /></label>
          <button disabled={busy}>Registrar cobro</button>
        </form>
      )}
      {error && <p className="error">{error.message}</p>}
    </div>
  )
}

type Report = { rows: { id: number; amount: string; method: string; paidAt: string; reference: string | null; invoice: { id: number; fullNumber: string; customer: { id: number; name: string } } }[]; totals: Record<string, string>; total: string }

/** Cobros de un periodo con el total por forma de pago (cierre de caja). */
export function PaymentsPage() {
  const [from, setFrom] = useState(today())
  const [to, setTo] = useState(today())
  const [method, setMethod] = useState('')
  const [r, setR] = useState<Report | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  useEffect(() => {
    api.get<Report>('/invoices/payments', { params: { from, to, ...(method ? { method } : {}) } }).then((x) => setR(x.data)).catch((e) => setError(apiError(e)))
  }, [from, to, method])
  return (
    <section>
      <h1>Cobros</h1>
      <div className="row filters">
        <label>Desde<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>Hasta<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <select value={method} onChange={(e) => setMethod(e.target.value)} aria-label="Forma de pago"><option value="">Todas las formas</option>{Object.entries(PAYMENT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      </div>
      {error && <p className="error">{error.message}</p>}
      {!r ? <Loading /> : (
        <>
          <p>{Object.entries(r.totals).map(([k, v]) => <span key={k} className="badge">{PAYMENT[k]}: {eur(v)}</span>)} <b>Total {eur(r.total)}</b></p>
          <div className="scroll"><table>
            <thead><tr><th>Fecha</th><th>Factura</th><th>Cliente</th><th>Forma</th><th>Importe</th><th>Referencia</th></tr></thead>
            <tbody>
              {r.rows.map((x) => <tr key={x.id}><td>{day(x.paidAt)}</td><td><Link to={`/invoices/${x.invoice.id}`}>{x.invoice.fullNumber}</Link></td><td>{x.invoice.customer.name}</td><td>{PAYMENT[x.method]}</td><td>{eur(x.amount)}</td><td>{x.reference ?? '—'}</td></tr>)}
              {!r.rows.length && <tr><td colSpan={6}>Sin cobros en el periodo</td></tr>}
            </tbody>
          </table></div>
        </>
      )}
    </section>
  )
}

export default function InvoiceDetail() {
  const id = Number(useParams().id)
  const nav = useNavigate()
  const { can } = useAuth()
  const [inv, setInv] = useState<Invoice | null>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [meta, setMeta] = useState({ type: 'F1', notes: '', paymentMethod: '', dueDate: '' })
  const [error, setError] = useState<ApiError | null>(null)
  const [info, setInfo] = useState('')
  const [busy, setBusy] = useState(false)
  const [rectifying, setRectifying] = useState(false)
  const [reason, setReason] = useState('')
  const [partial, setPartial] = useState(false)
  const [diff, setDiff] = useState<Line[]>([])

  const load = useCallback(() => {
    api.get<Invoice>(`/invoices/${id}`).then((r) => {
      setInv(r.data)
      setLines(r.data.lines.map(toLine))
      setMeta({ type: r.data.type, notes: r.data.notes ?? '', paymentMethod: r.data.paymentMethod ?? '', dueDate: r.data.dueDate ? r.data.dueDate.slice(0, 10) : '' })
    }).catch((e) => setError(apiError(e)))
  }, [id])
  useEffect(load, [load])

  const run = async (fn: () => Promise<unknown>, ok: string, after?: () => void) => {
    setBusy(true); setError(null); setInfo('')
    try { await fn(); setInfo(ok); after?.(); load() } catch (e) { setError(apiError(e)) } finally { setBusy(false) }
  }
  if (!inv) return error ? <p className="error">{error.message}</p> : <Loading />

  const save = (e: FormEvent) => { e.preventDefault(); void run(() => api.put(`/invoices/${id}`, { ...(inv.type === 'R1' ? {} : { type: meta.type }), lines: payload(lines), notes: meta.notes, paymentMethod: meta.paymentMethod, dueDate: meta.dueDate }), 'Borrador guardado.') }
  const issue = () => {
    if (!window.confirm('Al emitir se asigna el número de factura y ya no se podrá modificar ni borrar; solo corregir con una rectificativa. ¿Emitir?')) return
    void run(() => api.post(`/invoices/${id}/issue`), 'Factura emitida.')
  }
  const remove = async () => {
    if (!window.confirm('¿Eliminar este borrador?')) return
    try { await api.delete(`/invoices/${id}`); nav('/invoices') } catch (e) { setError(apiError(e)) }
  }
  const startRectify = () => { setRectifying(true); setError(null); setPartial(false); setReason(''); setDiff(inv.lines.map((l) => ({ ...toLine(l), quantity: '-1' }))) }
  const rectify = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null)
    try {
      const r = await api.post<{ id: number }>(`/invoices/${id}/rectify`, { reason, ...(partial ? { lines: payload(diff) } : {}) })
      nav(`/invoices/${r.data.id}`)
    } catch (err) { setError(apiError(err)) } finally { setBusy(false) }
  }
  const sel = (k: keyof typeof meta) => ({ value: meta[k], onChange: (e: { target: { value: string } }) => setMeta({ ...meta, [k]: e.target.value }) })

  if (inv.status === 'EMITIDA') {
    return (
      <section>
        <div className="noprint row between">
          <Link to="/invoices">← Facturas</Link>
          <div className="row">
            {inv.cancelled && <span className="badge disabled">Anulada</span>}
            {inv.rectifiedTotal && !inv.cancelled && Number(inv.rectifiedTotal) !== 0 && <span className="badge">Rectificada parcialmente ({eur(inv.rectifiedTotal)})</span>}
            {can('invoice:issue') && inv.type !== 'R1' && !inv.cancelled && <button className="secondary" onClick={startRectify}>Rectificar</button>}
            <button onClick={() => window.print()}>Imprimir / Guardar PDF</button>
          </div>
        </div>
        {error && !rectifying && <p className="error noprint">{error.message}</p>}
        {inv.rectifications.length > 0 && (
          <p className="callout noprint">Rectificativas: {inv.rectifications.map((r) => <span key={r.id}><Link to={`/invoices/${r.id}`}>{r.fullNumber ?? `borrador #${r.id}`}</Link> ({eur(r.total)}) </span>)}</p>
        )}
        {rectifying && (
          <form className="panel grid1 noprint" onSubmit={rectify}>
            <p>La rectificativa no modifica la factura original: emite otra con el importe de la corrección, y ambas quedan registradas.</p>
            <label>Motivo (obligatorio)<input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} required placeholder="Ej.: error en el precio, devolución del producto…" /></label>
            <label className="check"><input type="checkbox" checked={partial} onChange={(e) => setPartial(e.target.checked)} /> Corregir solo una parte (si no, se anula la factura entera)</label>
            {partial && <><p className="muted">Escriba las líneas de la corrección con cantidad negativa para restar.</p><LinesEditor lines={diff} onChange={setDiff} error={error} /></>}
            {error && <p className="error">{error.message}</p>}
            <div className="row"><button disabled={busy || reason.trim().length < 5}>Crear rectificativa</button><button type="button" className="link" onClick={() => setRectifying(false)}>Cancelar</button></div>
          </form>
        )}
        {inv.payment && inv.payment.status !== 'ANULADA' && <PaymentsPanel inv={inv} reload={load} />}
        <InvoiceSheet inv={inv} />
        <p className="muted noprint">Emitida el {fmtDateTime(inv.issuedAt!)}. Una factura emitida no puede modificarse.</p>
      </section>
    )
  }

  return (
    <section>
      <div className="row between">
        <h1>{TYPE[inv.type]} <span className="badge">Borrador</span></h1>
        <Link to="/invoices">← Facturas</Link>
      </div>
      <p>Cliente: <Link to={`/customers/${inv.customer.id}`}>{inv.customer.name}</Link> {inv.customer.taxId ?? <span className="muted">(sin NIF)</span>}{inv.repair && <> · Reparación <Link to={`/repairs/${inv.repair.id}`}>{inv.repair.number}</Link></>}{inv.deliveryNotes.map((d) => <span key={d.id}> · Albarán <Link to={`/delivery-notes/${d.id}`}>{d.number}</Link></span>)}{inv.rectifies && <> · Rectifica <Link to={`/invoices/${inv.rectifies.id}`}>{inv.rectifies.fullNumber}</Link> ({inv.rectifyReason})</>}</p>
      {info && <p className="ok">{info}</p>}
      <form className="panel grid1" onSubmit={save}>
        <LinesEditor lines={lines} onChange={setLines} error={error} />
        <div className="grid2">
          {inv.type !== 'R1' && <label>Tipo<select {...sel('type')}><option value="F1">Factura completa</option><option value="F2">Factura simplificada (sin datos del cliente)</option></select></label>}
          <label>Forma de pago<select {...sel('paymentMethod')}><option value="">Sin indicar</option>{Object.entries(PAYMENT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>Vencimiento<input type="date" {...sel('dueDate')} /></label>
        </div>
        <label>Notas<textarea rows={2} maxLength={1000} {...sel('notes')} /></label>
        {error && <p className="error">{error.message}</p>}
        <div className="row">
          {can('invoice:write') && <button disabled={busy}>Guardar borrador</button>}
          {can('invoice:issue') && <button type="button" className="secondary" disabled={busy} onClick={issue}>Emitir factura</button>}
          {can('invoice:write') && <button type="button" className="link" onClick={remove}>Eliminar borrador</button>}
        </div>
        {!can('invoice:issue') && <small className="muted">Solo un administrador puede emitir la factura.</small>}
      </form>
    </section>
  )
}
