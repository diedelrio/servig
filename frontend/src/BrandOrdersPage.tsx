import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, apiError } from './api'
import { useAuth } from './auth'
import { fmtDateTime } from './status'
import { CatalogPicker } from './CatalogPicker'
import { itemCode, itemName } from './catalogUtils'
import { Loading } from './Spinner'

type Line = { orderUnit?: number; id: number; sparePartId: number; material: string; ean: string | null; description: string; quantity: number; receivedQty: number; repairs: { repairId: number; number: string; quantity: number; status: string }[] }
type Order = {
  manual?: boolean; id: number; number: string; status: string; notes: string | null; brandReference: string | null; sendError: string | null; expectedAt: string | null
  sentAt: string | null; sentTo: string | null; createdAt: string; brand: { id: number; name: string; orderEmail: string | null }
  totalUnits: number; receivedUnits: number; lines: Line[]
}
type Pending = { brand: string; units: number; items: { material: string; description: string; quantity: number; repairs: string[] }[] }
type BrandRow = { id: number; name: string; orderEmail: string | null }

const STATUS: Record<string, string> = { BORRADOR: 'Borrador', ENVIADO: 'Enviado', CONFIRMADO: 'Confirmado por la marca', RECIBIDO_PARCIAL: 'Recibido parcial', RECIBIDO: 'Recibido', CANCELADO: 'Cancelado' }
const BADGE: Record<string, string> = { RECIBIDO: 'active', CONFIRMADO: 'active', CANCELADO: 'disabled', BORRADOR: 'pending_email_verification' }
const OPEN = ['BORRADOR', 'ENVIADO', 'CONFIRMADO', 'RECIBIDO_PARCIAL']

function OrderDetail({ id, onChange, onClose }: { id: number; onChange: () => void; onClose: () => void }) {
  const { can } = useAuth()
  const write = can('brandorder:write')
  const [o, setO] = useState<Order | null>(null)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [recv, setRecv] = useState<Record<number, string> | null>(null)
  const [adding, setAdding] = useState(false)

  const load = useCallback(() => { api.get<Order>(`/brand-orders/${id}`).then((r) => setO(r.data)).catch((e) => setError(apiError(e).message)) }, [id])
  useEffect(load, [load])
  if (!o) return error ? <p className="error">{error}</p> : <Loading />

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setError(''); setInfo('')
    try { await fn(); if (ok) setInfo(ok); load(); onChange() } catch (e) { setError(apiError(e).message); load() }
  }
  const draft = o.status === 'BORRADOR'
  const canReceive = ['ENVIADO', 'CONFIRMADO', 'RECIBIDO_PARCIAL'].includes(o.status)
  const closed = o.status === 'RECIBIDO' || o.status === 'CANCELADO'

  const saveMeta = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    run(() => api.patch(`/brand-orders/${o.id}`, { brandReference: String(f.get('ref') ?? '').trim() || null, expectedAt: String(f.get('expected') ?? '') || null, notes: String(f.get('notes') ?? '').trim() || null }), 'Datos guardados.')
  }
  const receive = () => run(async () => {
    const lines = Object.entries(recv ?? {}).map(([lineId, q]) => ({ lineId: Number(lineId), quantity: Number(q) || 0 })).filter((l) => l.quantity > 0)
    if (!lines.length) throw { response: { data: { error: 'Indique cuántas unidades llegaron' } } }
    const r = await api.post<{ readyToRepair: { id: number; number: string }[] }>(`/brand-orders/${o.id}/receive`, { lines })
    setRecv(null)
    setInfo(r.data.readyToRepair.length ? `Recibido. Reparaciones que ya tienen todos sus repuestos: ${r.data.readyToRepair.map((x) => x.number).join(', ')}.` : 'Recepción registrada: el stock se actualizó.')
  })

  return (
    <div className="panel">
      <div className="row between">
        <h2>{o.number} · {o.brand.name} <span className={`badge ${BADGE[o.status] ?? ''}`}>{STATUS[o.status]}</span></h2>
        <button className="link" onClick={onClose}>Cerrar</button>
      </div>
      <p><small className="muted">
        {o.brand.orderEmail ? <>Se envía a {o.brand.orderEmail}</> : <b className="error">La marca no tiene correo de pedidos (configúrelo en la pestaña Marcas).</b>}
        {o.sentAt && <> · enviado el {fmtDateTime(o.sentAt)}</>}
        {o.manual && draft && <> · pedido manual: no se envía solo, envíelo cuando lo decida</>}
      </small></p>
      {o.sendError && <p className="error">{o.sendError}</p>}
      {error && <p className="error">{error}</p>}
      {info && <p className="ok">{info}</p>}

      <div className="scroll"><table>
        <thead><tr><th>Material</th><th>Descripción</th><th>EAN</th><th>Pedido</th><th>Recibido</th><th>Para las reparaciones</th><th /></tr></thead>
        <tbody>
          {o.lines.map((l) => (
            <tr key={l.id}>
              <td>{l.material}</td><td>{l.description}</td><td>{l.ean ?? '—'}</td>
              <td>{draft && write ? <input className="num" type="number" min={l.orderUnit ?? 1} step={l.orderUnit ?? 1} defaultValue={l.quantity} aria-label={`Cantidad ${l.material}`} onBlur={(e) => Number(e.target.value) !== l.quantity && Number(e.target.value) >= 1 && run(() => api.patch(`/brand-orders/${o.id}/lines/${l.id}`, { quantity: Number(e.target.value) }))} /> : l.quantity}</td>
              <td>{canReceive && write && recv
                ? <input className="num" type="number" min="0" max={l.quantity - l.receivedQty} step="1" value={recv[l.id] ?? ''} aria-label={`Recibidas ${l.material}`} onChange={(e) => setRecv({ ...recv, [l.id]: e.target.value })} />
                : l.receivedQty}</td>
              <td>{l.repairs.length ? l.repairs.map((r) => <span key={r.repairId}><Link to={`/repairs/${r.repairId}`}>{r.number}</Link> ×{r.quantity} </span>) : <small className="muted">stock</small>}</td>
              <td className="actions">{draft && write && <button className="link" onClick={() => run(() => api.delete(`/brand-orders/${o.id}/lines/${l.id}`))}>Quitar</button>}</td>
            </tr>
          ))}
          {!o.lines.length && <tr><td colSpan={7}>Sin líneas.</td></tr>}
        </tbody>
      </table></div>
      <p><small className="muted">{o.receivedUnits} de {o.totalUnits} unidades recibidas</small></p>

      {draft && write && (adding
        ? <CatalogPicker kind="parts" onClose={() => setAdding(false)} onPick={(i) => { setAdding(false); run(() => api.post(`/brand-orders/${o.id}/lines`, { sparePartId: i.id, quantity: i.stock.orderUnit ?? 1 }), `${itemCode(i)} · ${itemName(i)} agregado.`) }} />
        : <button className="link" onClick={() => setAdding(true)}>+ Agregar repuesto al pedido</button>)}

      {!closed && write && (
        <form className="grid2" onSubmit={saveMeta}>
          <label>Nº de pedido / confirmación de la marca<input name="ref" defaultValue={o.brandReference ?? ''} maxLength={80} /></label>
          <label>Entrega prevista<input name="expected" type="date" defaultValue={o.expectedAt ?? ''} /></label>
          <label>Observaciones (van en el correo)<input name="notes" defaultValue={o.notes ?? ''} maxLength={1000} /></label>
          <div className="row"><button className="link">Guardar datos</button></div>
        </form>
      )}

      {write && !closed && (
        <div className="row">
          {draft && <button disabled={!o.lines.length} onClick={() => confirm(`¿Enviar el pedido ${o.number} a ${o.brand.name} (${o.brand.orderEmail ?? 'sin correo'})?`) && run(() => api.post(`/brand-orders/${o.id}/send`), 'Pedido enviado a la marca.')}>Enviar a la marca</button>}
          {!draft && <button className="link" onClick={() => confirm('¿Reenviar el correo del pedido a la marca?') && run(() => api.post(`/brand-orders/${o.id}/send`), 'Correo reenviado.')}>Reenviar correo</button>}
          {o.status === 'ENVIADO' && <button className="link" onClick={() => run(() => api.patch(`/brand-orders/${o.id}`, { status: 'CONFIRMADO' }), 'Pedido confirmado por la marca.')}>Marcar como confirmado</button>}
          {canReceive && (recv
            ? <><button onClick={receive}>Registrar recepción</button><button className="link" onClick={() => setRecv(null)}>Cancelar</button></>
            : <button onClick={() => setRecv(Object.fromEntries(o.lines.map((l) => [l.id, String(l.quantity - l.receivedQty)])))}>Recibir mercancía</button>)}
          <button className="link" onClick={() => confirm('¿Cancelar el pedido? Los repuestos que esperaba volverán a «solicitado» para incluirlos en otro pedido.') && run(() => api.post(`/brand-orders/${o.id}/cancel`), 'Pedido cancelado.')}>Cancelar pedido</button>
        </div>
      )}
    </div>
  )
}

function OrdersTab({ refresh, onChange }: { refresh: number; onChange: () => void }) {
  const [status, setStatus] = useState('open')
  const [rows, setRows] = useState<Order[] | null>(null)
  const [sel, setSel] = useState<number | null>(null)
  const load = useCallback(() => {
    api.get<Order[]>('/brand-orders', { params: { status: status === 'open' ? OPEN.join(',') : status || undefined }, silent: true }).then((r) => setRows(r.data)).catch(() => setRows([]))
  }, [status])
  useEffect(load, [load, refresh])
  return (
    <>
      <div className="row filters">
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Estado">
          <option value="open">En curso</option><option value="">Todos</option>
          {Object.entries(STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>
      {sel && <OrderDetail id={sel} onClose={() => setSel(null)} onChange={() => { load(); onChange() }} />}
      <div className="scroll"><table>
        <thead><tr><th>Pedido</th><th>Marca</th><th>Estado</th><th>Unidades</th><th>Enviado</th><th>Ref. marca</th><th>Prevista</th><th /></tr></thead>
        <tbody>
          {rows?.map((o) => (
            <tr key={o.id}>
              <td>{o.number}{o.manual && <> <span className="badge">Manual</span></>}</td><td>{o.brand.name}</td><td><span className={`badge ${BADGE[o.status] ?? ''}`}>{STATUS[o.status]}</span>{o.sendError && <div><small className="error">{o.sendError}</small></div>}</td>
              <td>{o.receivedUnits}/{o.totalUnits}</td><td>{o.sentAt ? fmtDateTime(o.sentAt) : '—'}</td><td>{o.brandReference ?? '—'}</td><td>{o.expectedAt ?? '—'}</td>
              <td className="actions"><button className="link" onClick={() => setSel(o.id)}>Abrir</button></td>
            </tr>
          ))}
          {rows && !rows.length && <tr><td colSpan={8}>No hay pedidos {status === 'open' ? 'en curso' : 'con ese estado'}.</td></tr>}
        </tbody>
      </table></div>
    </>
  )
}

type ReorderItem = {
  sparePartId: number; material: string; ean: string | null; description: string; onHand: number; reserved: number; available: number; minimum: number
  onOrder: number; orders: string[]; orderUnit: number; suggested: number; covered: boolean
}
type ReorderGroup = { brandId: number | null; brand: string; units: number; items: ReorderItem[] }

/** Reposición a mano: lo que está en el mínimo o por debajo, con la cantidad que falta (en múltiplos de la unidad de pedido), para armar el pedido. */
function ReorderTab({ onChange, goToOrders }: { onChange: () => void; goToOrders: () => void }) {
  const { can } = useAuth()
  const [criterion, setCriterion] = useState<'atOrBelow' | 'below'>('atOrBelow')
  const [covered, setCovered] = useState(false)
  const [q, setQ] = useState('')
  const [groups, setGroups] = useState<ReorderGroup[] | null>(null)
  const [qty, setQty] = useState<Record<number, number>>({})
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    api.get<ReorderGroup[]>('/brand-orders/reorder', { params: { criterion, ...(q ? { q } : {}), ...(covered ? { includeCovered: true } : {}) } }).then((r) => {
      setGroups(r.data)
      // Parten elegidos y con la cantidad sugerida los que realmente hay que pedir; el usuario ajusta o descarta.
      const items = r.data.flatMap((g) => g.items)
      setQty(Object.fromEntries(items.map((i) => [i.sparePartId, i.suggested || i.orderUnit])))
      setPicked(new Set(items.filter((i) => i.suggested > 0).map((i) => i.sparePartId)))
    }).catch((e) => setError(apiError(e).message))
  }, [criterion, covered, q])
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t) }, [load])

  const toggle = (id: number) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const setGroup = (g: ReorderGroup, on: boolean) => setPicked((s) => { const n = new Set(s); g.items.forEach((i) => (on ? n.add(i.sparePartId) : n.delete(i.sparePartId))); return n })
  const create = async (g: ReorderGroup) => {
    const lines = g.items.filter((i) => picked.has(i.sparePartId)).map((i) => ({ sparePartId: i.sparePartId, quantity: qty[i.sparePartId] }))
    setError(''); setInfo(''); setBusy(true)
    try {
      const r = await api.post<{ number: string; totalUnits: number; brand: { name: string } }>('/brand-orders/manual', { ...(g.brandId ? { brandId: g.brandId } : { brandName: g.brand }), lines })
      setInfo(`Pedido ${r.data.number} a ${r.data.brand.name} en borrador (${r.data.totalUnits} unidades). Revíselo y envíelo desde «Pedidos».`)
      load(); onChange()
    } catch (e) { setError(apiError(e).message) } finally { setBusy(false) }
  }
  const bad = (i: ReorderItem) => !Number.isInteger(qty[i.sparePartId]) || qty[i.sparePartId] < i.orderUnit || qty[i.sparePartId] % i.orderUnit !== 0

  return (
    <>
      <p>Repuestos cuyo stock disponible (existencias menos reservas) está en el mínimo o por debajo. Se descuenta lo que ya está pedido y se propone la cantidad para
        quedar por encima del mínimo, en múltiplos de la unidad mínima de pedido de cada repuesto. El pedido queda en borrador: no se envía solo.</p>
      <div className="row filters">
        <input placeholder="Buscar material, nombre, EAN o marca" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar" />
        <select value={criterion} onChange={(e) => setCriterion(e.target.value as typeof criterion)} aria-label="Criterio">
          <option value="atOrBelow">En el mínimo o por debajo</option><option value="below">Solo por debajo del mínimo</option>
        </select>
        <label className="check"><input type="checkbox" checked={covered} onChange={(e) => setCovered(e.target.checked)} /> Mostrar los que ya están cubiertos por pedidos</label>
      </div>
      {error && <p className="error">{error}</p>}
      {info && <p className="ok">{info} <button className="link" onClick={goToOrders}>Ver pedidos</button></p>}
      {!groups ? <Loading /> : groups.map((g) => {
        const chosen = g.items.filter((i) => picked.has(i.sparePartId))
        const invalid = chosen.some(bad)
        return (
          <div key={g.brand} className="panel">
            <div className="row between">
              <h3>{g.brand} <small className="muted">· {g.items.length} repuestos</small></h3>
              {can('brandorder:write') && <button disabled={busy || !chosen.length || invalid} onClick={() => create(g)}>Crear pedido ({chosen.reduce((a, i) => a + (qty[i.sparePartId] || 0), 0)} uds.)</button>}
            </div>
            <div className="scroll"><table>
              <thead><tr>
                <th><input type="checkbox" aria-label={`Elegir todos de ${g.brand}`} checked={g.items.length > 0 && g.items.every((i) => picked.has(i.sparePartId))} onChange={(e) => setGroup(g, e.target.checked)} /></th>
                <th>Material</th><th>Descripción</th><th>Disponible</th><th>Mínimo</th><th>Ya pedido</th><th>Unidad de pedido</th><th>Pedir</th>
              </tr></thead>
              <tbody>
                {g.items.map((i) => (
                  <tr key={i.sparePartId} className={i.covered ? 'muted-row' : ''}>
                    <td><input type="checkbox" checked={picked.has(i.sparePartId)} onChange={() => toggle(i.sparePartId)} aria-label={`Elegir ${i.material}`} /></td>
                    <td>{i.material}</td><td>{i.description}</td>
                    <td><span className={`badge ${i.available <= 0 ? 'disabled' : ''}`}>{i.available}</span>{i.reserved > 0 && <small className="muted"> ({i.onHand} − {i.reserved} reservadas)</small>}</td>
                    <td>{i.minimum}</td>
                    <td>{i.onOrder ? <span title={i.orders.join(', ')}>{i.onOrder}</span> : '—'}</td>
                    <td>{i.orderUnit > 1 ? `de ${i.orderUnit} en ${i.orderUnit}` : 'por unidades'}</td>
                    <td><input className="num" type="number" min={i.orderUnit} step={i.orderUnit} value={qty[i.sparePartId] ?? ''} aria-label={`Cantidad ${i.material}`} aria-invalid={picked.has(i.sparePartId) && bad(i)}
                      onChange={(e) => setQty({ ...qty, [i.sparePartId]: Number(e.target.value) })} /></td>
                  </tr>
                ))}
              </tbody>
            </table></div>
            {invalid && <p className="error">Alguna cantidad no es múltiplo de la unidad de pedido de la marca.</p>}
          </div>
        )
      })}
      {groups && !groups.length && <p className="callout">No hay repuestos en el mínimo o por debajo{covered ? '' : ' que falten por pedir'}. Los mínimos se definen en Stock.</p>}
    </>
  )
}

function PendingTab({ onChange }: { onChange: () => void }) {
  const { can } = useAuth()
  const [rows, setRows] = useState<Pending[] | null>(null)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const load = useCallback(() => { api.get<Pending[]>('/brand-orders/pending').then((r) => setRows(r.data)).catch(() => setRows([])) }, [])
  useEffect(load, [load])
  const sync = async () => {
    setError(''); setInfo('')
    try {
      const r = await api.post<{ orders: Order[] }>('/brand-orders/sync', {})
      setInfo(r.data.orders.length ? `Pedidos en borrador: ${r.data.orders.map((o) => o.number).join(', ')}. Revíselos en «Pedidos» y envíelos.` : 'No había nada pendiente de pedir.')
      load(); onChange()
    } catch (e) { setError(apiError(e).message) }
  }
  return (
    <>
      <p>Repuestos que faltan para reparaciones aprobadas y todavía no están en ningún pedido. Una vez al día (a la hora configurada) se agrupan por marca y se envían solos;
        también puede generarlos ahora.</p>
      {error && <p className="error">{error}</p>}{info && <p className="ok">{info}</p>}
      {can('brandorder:write') && <p><button disabled={!rows?.length} onClick={sync}>Generar pedidos ahora</button></p>}
      {rows?.map((b) => (
        <div key={b.brand} className="panel">
          <h3>{b.brand} <small className="muted">· {b.units} unidades</small></h3>
          <div className="scroll"><table>
            <thead><tr><th>Material</th><th>Descripción</th><th>Cant.</th><th>Reparaciones</th></tr></thead>
            <tbody>{b.items.map((i) => <tr key={i.material}><td>{i.material}</td><td>{i.description}</td><td>{i.quantity}</td><td>{[...new Set(i.repairs)].join(', ')}</td></tr>)}</tbody>
          </table></div>
        </div>
      ))}
      {rows && !rows.length && <p className="callout">No hay repuestos pendientes de pedir.</p>}
    </>
  )
}

function BrandsTab() {
  const { can } = useAuth()
  const edit = can('settings:update')
  const [rows, setRows] = useState<BrandRow[] | null>(null)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const load = useCallback(() => { api.get<BrandRow[]>('/brand-orders/brands').then((r) => setRows(r.data)).catch(() => setRows([])) }, [])
  useEffect(load, [load])
  const save = async (b: BrandRow, value: string) => {
    setError(''); setInfo('')
    try { await api.put(`/brand-orders/brands/${b.id}/email`, { orderEmail: value.trim() || null }); setInfo(`Correo de ${b.name} guardado.`); load() } catch (e) { setError(apiError(e).message) }
  }
  return (
    <>
      <p>Correo al que se envían los pedidos de repuestos de cada marca. Admite varios separados por coma.</p>
      {error && <p className="error">{error}</p>}{info && <p className="ok">{info}</p>}
      <div className="scroll"><table>
        <thead><tr><th>Marca</th><th>Correo de pedidos</th></tr></thead>
        <tbody>
          {rows?.map((b) => (
            <tr key={b.id}><td>{b.name}</td><td>{edit
              ? <input defaultValue={b.orderEmail ?? ''} maxLength={254} placeholder="pedidos@marca.com" aria-label={`Correo de ${b.name}`} onBlur={(e) => e.target.value.trim() !== (b.orderEmail ?? '') && save(b, e.target.value)} />
              : b.orderEmail ?? <small className="muted">sin configurar</small>}</td></tr>
          ))}
          {rows && !rows.length && <tr><td colSpan={2}>Aún no hay marcas con repuestos: importe la lista de precios.</td></tr>}
        </tbody>
      </table></div>
    </>
  )
}

export function BrandOrdersPage() {
  const [params, setParams] = useSearchParams()
  const [refresh, setRefresh] = useState(0)
  const tabs = [['pedidos', 'Pedidos'], ['reposicion', 'Reposición'], ['pendientes', 'Pendientes de pedir'], ['marcas', 'Marcas']] as const
  const tab = tabs.find(([k]) => k === params.get('tab'))?.[0] ?? 'pedidos'
  return (
    <section>
      <h1>Pedidos a marcas</h1>
      <nav className="tabs" role="tablist" aria-label="Pedidos a marcas">
        {tabs.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setParams(k === 'pedidos' ? {} : { tab: k }, { replace: true })}>{label}</button>
        ))}
      </nav>
      <div role="tabpanel" className="tabpanel">
        {tab === 'pedidos' && <OrdersTab refresh={refresh} onChange={() => setRefresh((n) => n + 1)} />}
        {tab === 'reposicion' && <ReorderTab onChange={() => setRefresh((n) => n + 1)} goToOrders={() => setParams({}, { replace: true })} />}
        {tab === 'pendientes' && <PendingTab onChange={() => setRefresh((n) => n + 1)} />}
        {tab === 'marcas' && <BrandsTab />}
      </div>
    </section>
  )
}
