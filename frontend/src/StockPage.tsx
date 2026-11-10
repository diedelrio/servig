import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, apiError } from './api'
import { useAuth } from './auth'
import { fmtDateTime } from './status'

type Kind = 'parts' | 'products'
type Row = {
  id: number; active: boolean; brandName: string; ean: string | null
  material?: string; nameEs?: string; code?: string; name?: string
  onHand: number; reserved: number; available: number; minimum: number; orderUnit?: number; location: string | null; low: boolean
}
type Page = { total: number; page: number; pageSize: number; items: Row[] }
type Move = { id: number; kind: string; quantity: number; balanceAfter: number; reason: string | null; userName: string | null; repairId: number | null; createdAt: string }

const MOVE_KIND: Record<string, string> = { ENTRADA: 'Entrada', SALIDA: 'Salida', AJUSTE: 'Inventario', RECEPCION_PEDIDO: 'Recepción de pedido', CONSUMO: 'Consumo en reparación' }
type Action = 'ENTRADA' | 'SALIDA' | 'AJUSTE'
const ACTION_HELP: Record<Action, string> = {
  ENTRADA: 'Suma unidades al stock (llegada de mercancía). Si hay reparaciones esperando este repuesto, se les asigna automáticamente por orden de antigüedad.',
  SALIDA: 'Resta unidades disponibles (venta de mostrador, pérdida, devolución…). No se pueden sacar las reservadas para reparaciones.',
  AJUSTE: 'Inventario: indique las unidades contadas y el stock pasa a ser esa cantidad. Si queda por debajo de lo reservado, se liberan las reservas más recientes.',
}

function MovePanel({ kind, row, action, onDone, onCancel }: { kind: Kind; row: Row; action: Action; onDone: () => void; onCancel: () => void }) {
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    setError('')
    try {
      const r = await api.post<{ affectedRepairs: number[] }>(`/stock/${kind}/${row.id}/movements`, { type: action, quantity: Number(f.get('quantity')), reason: String(f.get('reason') ?? '').trim() || null })
      if (r.data.affectedRepairs?.length) setInfo(`Afecta a ${r.data.affectedRepairs.length} reparación(es).`)
      onDone()
    } catch (err) { setError(apiError(err).message) }
  }
  return (
    <form className="panel grid2" onSubmit={submit}>
      <h3>{MOVE_KIND[action]} · {row.material ?? row.code} · {row.nameEs ?? row.name}</h3>
      <p><small className="muted">{ACTION_HELP[action]} Ahora: {row.onHand} en almacén, {row.reserved} reservadas.</small></p>
      <label>{action === 'AJUSTE' ? 'Unidades contadas' : 'Cantidad'}<input name="quantity" type="number" min={action === 'AJUSTE' ? 0 : 1} step="1" required autoFocus defaultValue={action === 'AJUSTE' ? row.onHand : 1} /></label>
      <label>{action === 'AJUSTE' ? 'Motivo (obligatorio)' : 'Motivo o albarán'}<input name="reason" maxLength={300} required={action === 'AJUSTE'} placeholder={action === 'ENTRADA' ? 'p. ej. albarán 123' : ''} /></label>
      {error && <p className="error">{error}</p>}
      {info && <p className="ok">{info}</p>}
      <div className="row"><button>Registrar {MOVE_KIND[action].toLowerCase()}</button><button type="button" className="link" onClick={onCancel}>Cancelar</button></div>
    </form>
  )
}

function Movements({ kind, row, onClose }: { kind: Kind; row: Row; onClose: () => void }) {
  const [rows, setRows] = useState<Move[] | null>(null)
  useEffect(() => { api.get<Move[]>(`/stock/${kind}/${row.id}/movements`).then((r) => setRows(r.data)).catch(() => setRows([])) }, [kind, row.id])
  return (
    <div className="panel">
      <div className="row between"><h3>Movimientos · {row.material ?? row.code}</h3><button className="link" onClick={onClose}>Cerrar</button></div>
      <div className="scroll"><table>
        <thead><tr><th>Fecha</th><th>Tipo</th><th>Cant.</th><th>Saldo</th><th>Motivo</th><th>Usuario</th></tr></thead>
        <tbody>
          {rows?.map((m) => (
            <tr key={m.id}><td>{fmtDateTime(m.createdAt)}</td><td>{MOVE_KIND[m.kind]}</td><td>{m.quantity > 0 ? `+${m.quantity}` : m.quantity}</td><td>{m.balanceAfter}</td>
              <td>{m.reason ?? '—'}{m.repairId && <> · <Link to={`/repairs/${m.repairId}`}>reparación #{m.repairId}</Link></>}</td><td>{m.userName ?? 'Sistema'}</td></tr>
          ))}
          {rows && !rows.length && <tr><td colSpan={6}>Sin movimientos.</td></tr>}
        </tbody>
      </table></div>
    </div>
  )
}

function StockTab({ kind }: { kind: Kind }) {
  const { can } = useAuth()
  const write = can('stock:write')
  const [filters, setFilters] = useState({ q: '', filter: '', active: 'true' })
  const [page, setPage] = useState(1)
  const [data, setData] = useState<Page | null>(null)
  const [panel, setPanel] = useState<{ row: Row; action: Action | 'MOVES' | 'EDIT' } | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    api.get<Page>(`/stock/${kind}`, { params: { ...filters, page, pageSize: 50 }, silent: true }).then((r) => setData(r.data)).catch((e) => setError(apiError(e).message))
  }, [kind, filters, page])
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t) }, [load])
  const set = (p: Partial<typeof filters>) => { setFilters({ ...filters, ...p }); setPage(1) }
  const pages = data ? Math.max(Math.ceil(data.total / data.pageSize), 1) : 1

  const toggle = async (r: Row) => {
    setError('')
    if (r.active && !window.confirm(`¿Inactivar ${r.material ?? r.code}? Ya no se podrá presupuestar (el stock se conserva).`)) return
    try { await api.post(`/stock/${kind}/${r.id}/active`, { active: !r.active }); load() } catch (e) { setError(apiError(e).message) }
  }
  const saveSettings = async (e: FormEvent<HTMLFormElement>, r: Row) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    try { await api.patch(`/stock/${kind}/${r.id}`, { minimum: Number(f.get('minimum')), ...(kind === 'parts' ? { orderUnit: Number(f.get('orderUnit')) || 1 } : {}), location: String(f.get('location') ?? '').trim() || null }); setPanel(null); load() } catch (er) { setError(apiError(er).message) }
  }

  return (
    <>
      <div className="row filters">
        <input placeholder="Buscar material/código, nombre, EAN o marca" value={filters.q} onChange={(e) => set({ q: e.target.value })} aria-label="Filtrar lista" />
        <select value={filters.filter} onChange={(e) => set({ filter: e.target.value })} aria-label="Existencias">
          <option value="">Todas las existencias</option><option value="inStock">Con stock</option><option value="low">Bajo mínimo</option><option value="reserved">Con reservas</option>
        </select>
        <select value={filters.active} onChange={(e) => set({ active: e.target.value })} aria-label="Estado">
          <option value="true">Activos</option><option value="false">Inactivos</option><option value="">Todos</option>
        </select>
      </div>
      {error && <p className="error">{error}</p>}
      {panel && (panel.action === 'MOVES'
        ? <Movements kind={kind} row={panel.row} onClose={() => setPanel(null)} />
        : panel.action === 'EDIT'
          ? (
            <form className="panel grid2" onSubmit={(e) => saveSettings(e, panel.row)}>
              <h3>Mínimo, unidad de pedido y ubicación · {panel.row.material ?? panel.row.code}</h3>
              <label>Stock mínimo (avisa cuando lo disponible llega a esa cantidad)<input name="minimum" type="number" min="0" step="1" defaultValue={panel.row.minimum} /></label>
              {kind === 'parts' && <label>Unidad mínima de pedido (la marca solo vende de N en N; 1 = por unidades)<input name="orderUnit" type="number" min="1" step="1" defaultValue={panel.row.orderUnit ?? 1} /></label>}
              <label>Ubicación<input name="location" maxLength={60} defaultValue={panel.row.location ?? ''} placeholder="p. ej. Estante B-3" /></label>
              <div className="row"><button>Guardar</button><button type="button" className="link" onClick={() => setPanel(null)}>Cancelar</button></div>
            </form>
          )
          : <MovePanel kind={kind} row={panel.row} action={panel.action} onCancel={() => setPanel(null)} onDone={() => { setPanel(null); load() }} />)}
      <div className="scroll">
        <table>
          <thead><tr><th>{kind === 'parts' ? 'Material' : 'Código'}</th><th>Descripción</th><th>Marca</th><th>En almacén</th><th>Reservado</th><th>Disponible</th><th>Mín.</th><th>Ubicación</th><th /></tr></thead>
          <tbody>
            {data?.items.map((r) => (
              <tr key={r.id} className={r.active ? undefined : 'struck'}>
                <td>{r.material ?? r.code}</td><td>{r.nameEs ?? r.name}</td><td>{r.brandName}</td>
                <td>{r.onHand}</td><td>{r.reserved}</td>
                <td><span className={`badge ${r.available > 0 ? 'active' : 'disabled'}`}>{r.available}</span>{r.low && <> <span className="badge pending_email_verification" title="Disponible igual o por debajo del mínimo">Bajo mínimo</span></>}</td>
                <td>{r.minimum || '—'}</td><td>{r.location ?? '—'}</td>
                <td className="actions">
                  {!r.active && <span className="badge disabled">Inactivo</span>}
                  {write && r.active && <button className="link" onClick={() => setPanel({ row: r, action: 'ENTRADA' })}>Ingresar</button>}
                  {write && <button className="link" onClick={() => setPanel({ row: r, action: 'SALIDA' })}>Retirar</button>}
                  {write && <button className="link" onClick={() => setPanel({ row: r, action: 'AJUSTE' })}>Inventario</button>}
                  {write && <button className="link" onClick={() => setPanel({ row: r, action: 'EDIT' })}>Mín./ubicación</button>}
                  <button className="link" onClick={() => setPanel({ row: r, action: 'MOVES' })}>Movimientos</button>
                  {write && <button className="link" onClick={() => toggle(r)}>{r.active ? 'Inactivar' : 'Activar'}</button>}
                </td>
              </tr>
            ))}
            {data && !data.items.length && <tr><td colSpan={9}>Sin resultados. La lista de precios se carga en Administración › Lista de precios.</td></tr>}
          </tbody>
        </table>
      </div>
      {data && data.total > 0 && (
        <div className="row between">
          <small className="muted">{data.total} ítems</small>
          <div className="row">
            <button className="link" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹ Anterior</button>
            <small>Página {page} de {pages}</small>
            <button className="link" disabled={page >= pages} onClick={() => setPage(page + 1)}>Siguiente ›</button>
          </div>
        </div>
      )}
    </>
  )
}

export function StockPage() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'productos' ? 'productos' : 'repuestos'
  return (
    <section>
      <h1>Stock</h1>
      <nav className="tabs" role="tablist" aria-label="Stock">
        {([['repuestos', 'Repuestos'], ['productos', 'Productos']] as const).map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setParams(k === 'repuestos' ? {} : { tab: k }, { replace: true })}>{label}</button>
        ))}
      </nav>
      <div role="tabpanel" className="tabpanel"><StockTab key={tab} kind={tab === 'repuestos' ? 'parts' : 'products'} /></div>
    </section>
  )
}
