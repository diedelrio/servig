import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, apiError, type ApiError } from './api'
import { useAuth } from './auth'
import { blank, day, eur, LinesEditor, payload, toLine, type Line, type LineView } from './Invoicing'
import { Loading } from './Spinner'

const STATUS = { PENDIENTE: 'Pendiente de facturar', FACTURADO: 'Facturado', ANULADO: 'Anulado' } as const
type Status = keyof typeof STATUS
type InvoiceRef = { id: number; fullNumber: string | null; status: string; total: string }
type Row = { id: number; number: string; status: Status; createdAt: string; total: string; canInvoice: boolean; customer: { id: number; name: string }; repair: { id: number; number: string } | null; invoice: InvoiceRef | null }
type Note = Row & {
  notes: string | null; voidReason: string | null; subtotal: string; taxTotal: string; lines: LineView[]
  customer: { id: number; name: string; taxId: string | null; phone: string | null }
  repair: { id: number; number: string; status: string; tool: { brand: string; model: string; serialNumber: string | null } } | null
  business: { name: string; address: string; phone: string; website?: string }
}

/** Una factura aún en borrador no cuenta como «facturado» para el cliente: se muestra el estado real. */
const InvoiceLink = ({ i }: { i: InvoiceRef | null }) => (i ? <Link to={`/invoices/${i.id}`}>{i.fullNumber ?? `borrador #${i.id}`}</Link> : <>—</>)

export function DeliveryNotesPage() {
  const { can } = useAuth()
  const nav = useNavigate()
  const [rows, setRows] = useState<Row[] | null>(null)
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [sel, setSel] = useState<Set<number>>(new Set())
  const [error, setError] = useState<ApiError | null>(null)
  useEffect(() => {
    const t = setTimeout(() => {
      api.get<Row[]>('/delivery-notes', { params: { ...(q ? { q } : {}), ...(status ? { status } : {}) } }).then((r) => setRows(r.data)).catch((e) => setError(apiError(e)))
    }, 250)
    return () => clearTimeout(t)
  }, [q, status])

  // Solo se agrupan albaranes del mismo cliente: al marcar uno, los de otros clientes quedan deshabilitados.
  const first = rows?.find((r) => sel.has(r.id))
  const toggle = (id: number) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  return (
    <section>
      <div className="row between">
        <h1>Albaranes</h1>
        {can('deliverynote:write') && <Link className="btn" to="/delivery-notes/new">Nuevo albarán</Link>}
      </div>
      <p className="muted">El albarán acredita lo que se entrega al cliente, entre el resguardo y la factura. Se factura solo o junto con otros del mismo cliente.</p>
      <div className="row filters">
        <input placeholder="Buscar por número, cliente o reparación" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Estado"><option value="">Todos</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        {can('invoice:write') && <button disabled={!sel.size} onClick={() => nav(`/invoices/new?notes=${[...sel].join(',')}`)}>Facturar seleccionados ({sel.size})</button>}
      </div>
      {error && <p className="error">{error.message}</p>}
      {!rows ? <Loading /> : (
        <div className="scroll"><table>
          <thead><tr><th /><th>Número</th><th>Fecha</th><th>Cliente</th><th>Reparación</th><th>Total</th><th>Estado</th><th>Factura</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={r.status === 'ANULADO' ? 'struck' : ''}>
                <td>{r.canInvoice && can('invoice:write') && <input type="checkbox" checked={sel.has(r.id)} disabled={!!first && first.customer.id !== r.customer.id} onChange={() => toggle(r.id)} aria-label={`Elegir ${r.number}`} />}</td>
                <td><Link to={`/delivery-notes/${r.id}`}>{r.number}</Link></td><td>{day(r.createdAt)}</td>
                <td><Link to={`/customers/${r.customer.id}`}>{r.customer.name}</Link></td>
                <td>{r.repair ? <Link to={`/repairs/${r.repair.id}`}>{r.repair.number}</Link> : '—'}</td>
                <td>{Number(r.total) ? eur(r.total) : <span className="muted">sin valorar</span>}</td>
                <td><span className="badge">{STATUS[r.status]}</span></td><td><InvoiceLink i={r.invoice} /></td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={8}>Sin albaranes</td></tr>}
          </tbody>
        </table></div>
      )}
    </section>
  )
}

/** Alta de un albarán: desde una reparación (abre el que ya tiene o lo genera con el presupuesto aprobado) o suelto, para un cliente. */
export function NewDeliveryNote() {
  const nav = useNavigate()
  const [sp] = useSearchParams()
  const repairId = sp.get('repairId') ? Number(sp.get('repairId')) : undefined
  const [customerId, setCustomerId] = useState<number | undefined>(sp.get('customerId') ? Number(sp.get('customerId')) : undefined)
  const [picked, setPicked] = useState<{ id: number; name: string } | null>(null)
  const [search, setSearch] = useState('')
  const [found, setFound] = useState<{ id: number; name: string; taxId: string | null }[]>([])
  const [lines, setLines] = useState<Line[]>([blank()])
  const [notes, setNotes] = useState('')
  const [error, setError] = useState<ApiError | null>(null)
  const [trying, setTrying] = useState(!!repairId)

  const started = useRef(false) // el modo estricto de React ejecuta los efectos dos veces: solo se pide una vez
  useEffect(() => {
    if (!repairId || started.current) return
    started.current = true
    api.get<Row[]>('/delivery-notes', { params: { repairId } }).then(async (r) => {
      const existing = r.data.find((n) => n.status !== 'ANULADO')
      if (existing) { nav(`/delivery-notes/${existing.id}`, { replace: true }); return }
      const c = await api.post<{ id: number }>('/delivery-notes', { repairId })
      nav(`/delivery-notes/${c.data.id}`, { replace: true })
    }).catch((e) => { setError(apiError(e)); setTrying(false) })
  }, [repairId, nav])
  useEffect(() => { if (customerId && !picked) api.get<{ id: number; name: string }>(`/customers/${customerId}`).then((r) => setPicked(r.data)).catch(() => {}) }, [customerId, picked])
  useEffect(() => {
    if (search.trim().length < 2) { setFound([]); return }
    const t = setTimeout(() => { api.get<typeof found>('/customers', { params: { search, status: 'active' } }).then((r) => setFound(r.data.slice(0, 8))) }, 250)
    return () => clearTimeout(t)
  }, [search])

  if (trying) return <Loading text="Preparando el albarán…" />
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    try { const r = await api.post<{ id: number }>('/delivery-notes', { customerId, lines: payload(lines), notes }); nav(`/delivery-notes/${r.data.id}`, { replace: true }) } catch (err) { setError(apiError(err)) }
  }
  return (
    <section>
      <h1>Nuevo albarán</h1>
      {repairId && error && <><p className="error">{error.message}</p><Link to={`/repairs/${repairId}`}>← Volver a la reparación</Link></>}
      {!repairId && (
        <form className="panel grid1" onSubmit={submit}>
          {picked ? <p>Cliente: <b>{picked.name}</b> <button type="button" className="link" onClick={() => { setPicked(null); setCustomerId(undefined) }}>Cambiar</button></p> : (
            <label>Cliente
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Busque por nombre, NIF, email o teléfono" />
              {found.map((c) => <button type="button" key={c.id} className="link" onClick={() => { setPicked(c); setCustomerId(c.id) }}>{c.name}{c.taxId ? ` · ${c.taxId}` : ''}</button>)}
            </label>
          )}
          <LinesEditor lines={lines} onChange={setLines} error={error} />
          <label>Observaciones<textarea rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
          {error && <p className="error">{error.message}</p>}
          <div className="row"><button disabled={!customerId || lines.some((l) => !l.description.trim())}>Crear albarán</button><Link to="/delivery-notes">Cancelar</Link></div>
        </form>
      )}
    </section>
  )
}

function NoteSheet({ n }: { n: Note }) {
  return (
    <section className="receipt">
      <header>
        <h1>{n.business.name}</h1>
        <p>{[n.business.address, n.business.phone, n.business.website].filter(Boolean).join(' · ')}</p>
      </header>
      <h2 className="rnum">Albarán de entrega · {n.number}</h2>
      <p>Fecha: <b>{day(n.createdAt)}</b>{n.repair && <> · Resguardo: <b>{n.repair.number}</b></>}</p>
      <p>Cliente: <b>{n.customer.name}</b>{n.customer.taxId && <> · NIF {n.customer.taxId}</>}</p>
      {n.repair && <p>Herramienta: <b>{n.repair.tool.brand} {n.repair.tool.model}</b>{n.repair.tool.serialNumber && <> · Nº de serie {n.repair.tool.serialNumber}</>}</p>}
      {n.lines.length > 0 && (
        <>
          <div className="scroll"><table className="rtable">
            <thead><tr><th>Descripción</th><th>Cant.</th><th>Precio</th><th>IVA</th><th>Importe</th></tr></thead>
            <tbody>{n.lines.map((l) => <tr key={l.id}><td>{l.description}</td><td>{Number(l.quantity)}</td><td>{eur(l.unitPrice)}</td><td>{Number(l.taxRate)} %</td><td>{eur(l.lineNet)}</td></tr>)}</tbody>
          </table></div>
          <table className="rtable"><tbody>
            <tr><th>Base</th><td>{eur(n.subtotal)}</td><th>IVA</th><td>{eur(n.taxTotal)}</td></tr>
            <tr><th>Total</th><td colSpan={3}><b>{eur(n.total)}</b></td></tr>
          </tbody></table>
        </>
      )}
      {n.notes && <p>Observaciones: {n.notes}</p>}
      <p className="terms">Este albarán no es una factura: el importe se facturará aparte. El cliente recibe la mercancía y la herramienta en el estado descrito.</p>
      <div className="sign-row">
        <div className="sign-box"><span>Entrega (taller)</span></div>
        <div className="sign-box"><span>Recibí conforme (cliente) · Nombre, DNI y fecha</span></div>
      </div>
    </section>
  )
}

export default function DeliveryNoteDetail() {
  const id = Number(useParams().id)
  const nav = useNavigate()
  const { can } = useAuth()
  const [n, setN] = useState<Note | null>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [notes, setNotes] = useState('')
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [info, setInfo] = useState('')

  const load = useCallback(() => {
    api.get<Note>(`/delivery-notes/${id}`).then((r) => { setN(r.data); setLines(r.data.lines.length ? r.data.lines.map(toLine) : [blank()]); setNotes(r.data.notes ?? '') }).catch((e) => setError(apiError(e)))
  }, [id])
  useEffect(load, [load])
  if (!n) return error ? <p className="error">{error.message}</p> : <Loading />

  const save = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    try { await api.put(`/delivery-notes/${id}`, { lines: lines.filter((l) => l.description.trim()).length ? payload(lines.filter((l) => l.description.trim())) : [], notes }); setEditing(false); setInfo('Albarán guardado.'); load() } catch (err) { setError(apiError(err)) }
  }
  const voidIt = async () => {
    const reason = window.prompt('Motivo para anular el albarán (mínimo 5 caracteres):')
    if (!reason) return
    try { await api.post(`/delivery-notes/${id}/void`, { reason }); load() } catch (err) { setError(apiError(err)) }
  }
  const pending = n.status === 'PENDIENTE'
  return (
    <section>
      <div className="noprint row between">
        <Link to="/delivery-notes">← Albaranes</Link>
        <div className="row">
          <span className="badge">{STATUS[n.status]}</span>
          {can('invoice:write') && n.canInvoice && <Link className="btn secondary" to={`/invoices/new?notes=${n.id}`}>Generar factura</Link>}
          {can('deliverynote:write') && pending && !editing && <button className="secondary" onClick={() => { setEditing(true); setInfo('') }}>Editar</button>}
          {can('deliverynote:write') && pending && <button className="link" onClick={voidIt}>Anular</button>}
          <button onClick={() => window.print()}>Imprimir / Guardar PDF</button>
        </div>
      </div>
      {info && <p className="ok noprint">{info}</p>}
      {error && !editing && <p className="error noprint">{error.message}</p>}
      {n.status === 'ANULADO' && <p className="callout noprint">Anulado: {n.voidReason}</p>}
      {n.invoice && <p className="callout noprint">Factura: <InvoiceLink i={n.invoice} /> {n.invoice.status === 'BORRADOR' && '(en borrador)'}{n.status === 'FACTURADO' && n.canInvoice && ' · anulada: se puede volver a facturar'}</p>}
      {editing ? (
        <form className="panel grid1 noprint" onSubmit={save}>
          <LinesEditor lines={lines} onChange={setLines} error={error} />
          <label>Observaciones<textarea rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
          {error && <p className="error">{error.message}</p>}
          <div className="row"><button>Guardar</button><button type="button" className="link" onClick={() => { setEditing(false); setError(null) }}>Cancelar</button></div>
        </form>
      ) : <NoteSheet n={n} />}
      {pending && !n.lines.length && <p className="muted noprint">Este albarán no está valorado (p. ej. una reparación en garantía). Para facturarlo, indique primero las líneas con «Editar».</p>}
      <p className="muted noprint">{n.repair && <>Reparación <Link to={`/repairs/${n.repair.id}`}>{n.repair.number}</Link>. </>}<button className="link" onClick={() => nav(-1)}>Volver</button></p>
    </section>
  )
}
