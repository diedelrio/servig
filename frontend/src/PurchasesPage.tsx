import { Fragment, useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react'
import { api, apiError, type ApiError } from './api'
import { useAuth } from './auth'
import { downloadFile } from './downloadFile'
import { Loading } from './Spinner'

const eur = (n: string | number) => `${Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`
const day = (d: string | null) => (d ? new Date(d).toLocaleDateString('es-ES', { timeZone: 'UTC' }) : '—')
const today = () => new Date().toISOString().slice(0, 10)
const METHOD: Record<string, string> = { EFECTIVO: 'Efectivo', TARJETA: 'Tarjeta', SEPA: 'Domiciliación', TRANSFERENCIA: 'Transferencia' }
const STATUS: Record<string, string> = { PENDIENTE: 'Pendiente', PARCIAL: 'Pago parcial', PAGADA: 'Pagada', ANULADA: 'Anulada' }
const CATEGORIES = ['Repuestos y material', 'Herramientas', 'Suministros (luz, agua, internet)', 'Alquiler', 'Transporte', 'Servicios profesionales', 'Otros']

type Pay = { paid: string; due: string; status: string; overdue: boolean }
type Supplier = { id: number; name: string; taxId: string | null; email: string | null; phone: string | null; iban: string | null; notes: string | null; active: boolean }
type Purchase = {
  id: number; number: string; issuedAt: string; dueDate: string | null; category: string | null; subtotal: string; taxTotal: string; withholding: string; total: string; notes: string | null
  supplier: { id: number; name: string }; payment: Pay; voidReason: string | null; docName: string | null
  payments?: { id: number; amount: string; method: string; paidAt: string; reference: string | null; voidedAt: string | null; voidReason: string | null }[]
}
const PayBadge = ({ p }: { p: Pay }) => <><span className="badge">{STATUS[p.status]}</span>{p.overdue && <> <span className="badge disabled">Vencida</span></>}</>

function PurchaseDetail({ id, reload }: { id: number; reload: () => void }) {
  const [p, setP] = useState<Purchase | null>(null)
  const [form, setForm] = useState({ amount: '', method: 'TRANSFERENCIA', paidAt: today(), reference: '' })
  const [error, setError] = useState<ApiError | null>(null)
  const load = useCallback(() => { api.get<Purchase>(`/purchases/invoices/${id}`).then((r) => setP(r.data)).catch((e) => setError(apiError(e))) }, [id])
  useEffect(load, [load])
  const run = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); load(); reload() } catch (e) { setError(apiError(e)) } }
  if (!p) return error ? <p className="error">{error.message}</p> : <Loading compact />
  const submit = (e: FormEvent) => { e.preventDefault(); void run(async () => { await api.post(`/purchases/invoices/${id}/payments`, { amount: Number(form.amount || p.payment.due), method: form.method, paidAt: form.paidAt, reference: form.reference }); setForm({ ...form, amount: '', reference: '' }) }) }
  const voidPay = (pid: number) => { const reason = window.prompt('Motivo para anular este pago (mínimo 5 caracteres):'); if (reason) void run(() => api.post(`/purchases/payments/${pid}/void`, { reason })) }
  const voidInv = () => { const reason = window.prompt('Motivo para anular esta factura (mínimo 5 caracteres):'); if (reason) void run(() => api.post(`/purchases/invoices/${id}/void`, { reason })) }
  const upload = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]; e.target.value = ''
    if (f) void run(() => api.put(`/purchases/invoices/${id}/document`, f, { headers: { 'x-filename': encodeURIComponent(f.name), 'content-type': 'application/octet-stream' } }))
  }
  const open = p.payment.status !== 'PAGADA' && p.payment.status !== 'ANULADA'
  return (
    <div className="panel">
      <p>Base {eur(p.subtotal)} · IVA {eur(p.taxTotal)}{Number(p.withholding) > 0 && <> · Retención {eur(p.withholding)}</>} · <b>A pagar {eur(p.total)}</b> · Pagado {eur(p.payment.paid)} · <b>Pendiente {eur(p.payment.due)}</b></p>
      {p.notes && <p>{p.notes}</p>}
      <p>
        Copia de la factura: {p.docName ? <><button className="link" onClick={() => downloadFile(`/purchases/invoices/${id}/document`, p.docName!)}>{p.docName}</button> <button className="link" onClick={() => run(() => api.delete(`/purchases/invoices/${id}/document`))}>Quitar</button></> : <span className="muted">sin archivo (la gestoría la necesita)</span>}
        {' '}<label className="btn secondary">{p.docName ? 'Sustituir' : 'Adjuntar PDF o foto'}<input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" hidden onChange={upload} /></label>
      </p>
      {p.voidReason && <p className="callout">Anulada: {p.voidReason}</p>}
      {!!p.payments?.length && (
        <div className="scroll"><table>
          <thead><tr><th>Fecha</th><th>Forma</th><th>Importe</th><th>Referencia</th><th /></tr></thead>
          <tbody>{p.payments.map((x) => (
            <tr key={x.id} className={x.voidedAt ? 'struck' : ''}><td>{day(x.paidAt)}</td><td>{METHOD[x.method]}</td><td>{eur(x.amount)}</td><td>{x.reference ?? '—'}</td>
              <td className="actions">{x.voidedAt ? <small>Anulado: {x.voidReason}</small> : <button className="link" onClick={() => voidPay(x.id)}>Anular</button>}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      {open && (
        <form className="grid2" onSubmit={submit}>
          <label>Importe<input type="number" step="0.01" min="0.01" value={form.amount} placeholder={p.payment.due} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></label>
          <label>Forma de pago<select value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>{Object.entries(METHOD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>Fecha<input type="date" max={today()} value={form.paidAt} onChange={(e) => setForm({ ...form, paidAt: e.target.value })} /></label>
          <label>Referencia (opcional)<input value={form.reference} maxLength={100} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></label>
          <button>Registrar pago</button>
        </form>
      )}
      {error && <p className="error">{error.message}</p>}
      {p.payment.status !== 'ANULADA' && Number(p.payment.paid) === 0 && <button className="link" onClick={voidInv}>Anular factura</button>}
    </div>
  )
}

function NewPurchase({ suppliers, done }: { suppliers: Supplier[]; done: () => void }) {
  const [f, setF] = useState({ supplierId: '', number: '', issuedAt: today(), dueDate: '', category: '', subtotal: '', taxTotal: '', withholding: '', notes: '' })
  const [error, setError] = useState<ApiError | null>(null)
  const total = (Number(f.subtotal) || 0) + (Number(f.taxTotal) || 0) - (Number(f.withholding) || 0)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    try {
      await api.post('/purchases/invoices', { supplierId: Number(f.supplierId), number: f.number, issuedAt: f.issuedAt, dueDate: f.dueDate, category: f.category, subtotal: Number(f.subtotal), taxTotal: Number(f.taxTotal || 0), ...(f.withholding ? { withholding: Number(f.withholding) } : {}), notes: f.notes })
      done()
    } catch (err) { setError(apiError(err)) }
  }
  const fe = error?.fields ?? {}
  return (
    <form className="panel grid2" onSubmit={submit}>
      <label>Proveedor<select value={f.supplierId} onChange={set('supplierId')} required><option value="">Elegir…</option>{suppliers.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <label>Nº de factura del proveedor<input value={f.number} onChange={set('number')} required maxLength={60} />{fe.number && <small className="error">{fe.number}</small>}</label>
      <label>Fecha de la factura<input type="date" max={today()} value={f.issuedAt} onChange={set('issuedAt')} required /></label>
      <label>Vencimiento<input type="date" value={f.dueDate} onChange={set('dueDate')} /></label>
      <label>Categoría<input list="purchase-cats" value={f.category} onChange={set('category')} maxLength={40} /><datalist id="purchase-cats">{CATEGORIES.map((c) => <option key={c} value={c} />)}</datalist></label>
      <label>Base imponible<input type="number" step="0.01" min="0.01" value={f.subtotal} onChange={set('subtotal')} required /></label>
      <label>Cuota de IVA<input type="number" step="0.01" min="0" value={f.taxTotal} onChange={set('taxTotal')} /></label>
      <label>Retención IRPF (si la hay)<input type="number" step="0.01" min="0" value={f.withholding} onChange={set('withholding')} /></label>
      <label className="span2">Notas<input value={f.notes} onChange={set('notes')} maxLength={500} /></label>
      <p className="span2">A pagar: <b>{eur(total)}</b></p>
      {error && <p className="error span2">{error.message}</p>}
      <div className="row"><button disabled={!f.supplierId || total <= 0}>Registrar factura</button></div>
    </form>
  )
}

function Suppliers({ rows, reload }: { rows: Supplier[]; reload: () => void }) {
  const [adding, setAdding] = useState(false)
  const [f, setF] = useState({ name: '', taxId: '', email: '', phone: '', iban: '', notes: '' })
  const [error, setError] = useState<ApiError | null>(null)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const submit = async (e: FormEvent) => { e.preventDefault(); setError(null); try { await api.post('/purchases/suppliers', f); setAdding(false); setF({ name: '', taxId: '', email: '', phone: '', iban: '', notes: '' }); reload() } catch (err) { setError(apiError(err)) } }
  const fe = error?.fields ?? {}
  return (
    <div>
      <button className="secondary" onClick={() => setAdding(!adding)}>{adding ? 'Cancelar' : 'Nuevo proveedor'}</button>
      {adding && (
        <form className="panel grid2" onSubmit={submit}>
          <label>Nombre<input value={f.name} onChange={set('name')} required />{fe.name && <small className="error">{fe.name}</small>}</label>
          <label>NIF/CIF<input value={f.taxId} onChange={set('taxId')} /></label>
          <label>Email<input type="email" value={f.email} onChange={set('email')} /></label>
          <label>Teléfono<input value={f.phone} onChange={set('phone')} /></label>
          <label>IBAN<input value={f.iban} onChange={set('iban')} />{fe.iban && <small className="error">{fe.iban}</small>}</label>
          <label>Notas<input value={f.notes} onChange={set('notes')} /></label>
          {error && !Object.keys(fe).length && <p className="error">{error.message}</p>}
          <button>Guardar proveedor</button>
        </form>
      )}
      <div className="scroll"><table>
        <thead><tr><th>Nombre</th><th>NIF/CIF</th><th>Contacto</th><th>IBAN</th><th /></tr></thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.id} className={s.active ? '' : 'muted-row'}>
              <td>{s.name}{!s.active && <> <span className="badge disabled">Inactivo</span></>}</td><td>{s.taxId ?? '—'}</td><td>{[s.email, s.phone].filter(Boolean).join(' · ') || '—'}</td><td>{s.iban ? `${s.iban.slice(0, 4)} •••• ${s.iban.slice(-4)}` : '—'}</td>
              <td className="actions"><button className="link" onClick={() => api.patch(`/purchases/suppliers/${s.id}`, { active: !s.active }).then(reload)}>{s.active ? 'Inactivar' : 'Reactivar'}</button></td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={5}>Aún no hay proveedores</td></tr>}
        </tbody>
      </table></div>
    </div>
  )
}

/** Facturas recibidas de proveedores y sus pagos. */
export default function PurchasesPage() {
  const { can } = useAuth()
  const [tab, setTab] = useState<'facturas' | 'proveedores'>('facturas')
  const [rows, setRows] = useState<Purchase[] | null>(null)
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState<number | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const loadSuppliers = useCallback(() => { api.get<Supplier[]>('/purchases/suppliers').then((r) => setSuppliers(r.data)).catch(() => {}) }, [])
  const load = useCallback(() => {
    api.get<Purchase[]>('/purchases/invoices', { params: { ...(q ? { q } : {}), ...(status ? { status } : {}) } }).then((r) => setRows(r.data)).catch((e) => setError(apiError(e)))
  }, [q, status])
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t) }, [load])
  useEffect(loadSuppliers, [loadSuppliers])
  const pending = (rows ?? []).reduce((a, r) => a + (r.payment.status === 'ANULADA' ? 0 : Number(r.payment.due)), 0)
  return (
    <section>
      <div className="row between">
        <h1>Compras</h1>
        {can('purchase:write') && tab === 'facturas' && <button onClick={() => setAdding(!adding)}>{adding ? 'Cancelar' : 'Nueva factura recibida'}</button>}
      </div>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'facturas'} className={tab === 'facturas' ? 'active' : ''} onClick={() => setTab('facturas')}>Facturas recibidas</button>
        <button role="tab" aria-selected={tab === 'proveedores'} className={tab === 'proveedores' ? 'active' : ''} onClick={() => setTab('proveedores')}>Proveedores</button>
      </div>
      {error && <p className="error">{error.message}</p>}
      {tab === 'proveedores' ? <Suppliers rows={suppliers} reload={loadSuppliers} /> : (
        <>
          {adding && <NewPurchase suppliers={suppliers} done={() => { setAdding(false); load() }} />}
          <div className="row filters">
            <input placeholder="Buscar por proveedor o número" value={q} onChange={(e) => setQ(e.target.value)} />
            <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Estado"><option value="">Todas</option><option value="PENDIENTE">Pendientes</option><option value="PARCIAL">Pago parcial</option><option value="PAGADA">Pagadas</option><option value="VENCIDA">Vencidas</option></select>
          </div>
          {!rows ? <Loading /> : (
            <>
              <p>Pendiente de pago en esta lista: <b>{eur(pending)}</b></p>
              <div className="scroll"><table>
                <thead><tr><th>Fecha</th><th>Proveedor</th><th>Nº factura</th><th>Categoría</th><th>Total</th><th>Vence</th><th>Estado</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <Fragment key={r.id}>
                      <tr><td>{day(r.issuedAt)}</td><td>{r.supplier.name}</td><td><button className="link" onClick={() => setOpen(open === r.id ? null : r.id)}>{r.number}</button></td><td>{r.category ?? '—'}</td><td>{eur(r.total)}</td><td>{day(r.dueDate)}</td><td><PayBadge p={r.payment} /></td></tr>
                      {open === r.id && <tr><td colSpan={7}><PurchaseDetail id={r.id} reload={load} /></td></tr>}
                    </Fragment>
                  ))}
                  {!rows.length && <tr><td colSpan={7}>Sin facturas</td></tr>}
                </tbody>
              </table></div>
            </>
          )}
        </>
      )}
    </section>
  )
}
