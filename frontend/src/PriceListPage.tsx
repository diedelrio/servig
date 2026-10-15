import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, apiError } from './api'
import { useAuth } from './auth'
import { fmtDateTime } from './status'
import { eur } from './catalogUtils'
import { downloadFile } from './downloadFile'

type Kind = 'parts' | 'products'
const KIND_LABEL: Record<Kind, string> = { parts: 'Repuestos', products: 'Productos' }

type Row = {
  id: number; active: boolean; brandName: string; ean: string | null; price: string | null
  material?: string; nameEs?: string; namePt?: string | null; nameEn?: string | null; pricePrev?: string | null; bandPrice?: string | null
  code?: string; name?: string; category?: string | null; cost?: string | null
  stock: { onHand: number; reserved: number; available: number }
}
type Page = { total: number; page: number; pageSize: number; items: Row[] }

const LAYOUT_COLUMNS: Record<Kind, { header: string; note: string }[]> = {
  parts: [
    { header: 'Material', note: 'clave del repuesto (obligatoria)' }, { header: 'ES', note: 'nombre en español (obligatoria)' }, { header: 'PT', note: '' }, { header: 'EN', note: '' },
    { header: 'EAN', note: '' }, { header: 'Brand', note: 'marca (obligatoria)' }, { header: 'PVP 2025', note: 'precio anterior, informativo' },
    { header: 'Bandprice 2026', note: 'informativo' }, { header: 'PVP 2026', note: 'precio que se usa en los presupuestos (obligatoria)' },
  ],
  products: [
    { header: 'Código', note: 'clave del producto (obligatoria)' }, { header: 'Descripción', note: 'obligatoria' }, { header: 'Marca', note: 'obligatoria' }, { header: 'Categoría', note: '' },
    { header: 'EAN', note: '' }, { header: 'Coste', note: 'precio de compra, informativo' }, { header: 'PVP', note: 'precio que se usa en los presupuestos (obligatoria)' },
  ],
}

// ---------- Consulta y mantenimiento ----------

function ItemForm({ kind, row, onDone, onCancel }: { kind: Kind; row: Row | null; onDone: () => void; onCancel: () => void }) {
  const [error, setError] = useState('')
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const body: Record<string, unknown> = {}
    for (const [k, v] of f.entries()) body[k] = String(v).trim() === '' ? null : String(v).trim()
    setError('')
    try {
      if (row) await api.patch(`/pricelists/${kind}/${row.id}`, body)
      else await api.post(`/pricelists/${kind}`, body)
      onDone()
    } catch (err) { setError(apiError(err).message) }
  }
  const v = (k: keyof Row) => (row?.[k] as string | null | undefined) ?? ''
  return (
    <form className="panel grid2" onSubmit={submit}>
      {kind === 'parts' ? (
        <>
          <label>Material<input name={row ? undefined : 'material'} defaultValue={v('material')} disabled={!!row} required maxLength={60} /></label>
          <label>Nombre (ES)<input name="nameEs" defaultValue={v('nameEs')} required maxLength={300} /></label>
          <label>Nombre (PT)<input name="namePt" defaultValue={v('namePt')} maxLength={300} /></label>
          <label>Nombre (EN)<input name="nameEn" defaultValue={v('nameEn')} maxLength={300} /></label>
          <label>EAN<input name="ean" defaultValue={v('ean')} maxLength={20} /></label>
          <label>Marca<input name="brandName" defaultValue={v('brandName')} required maxLength={80} /></label>
          <label>PVP anterior (€)<input name="pricePrev" type="number" min="0" step="0.01" defaultValue={v('pricePrev')} /></label>
          <label>Bandprice (€)<input name="bandPrice" type="number" min="0" step="0.01" defaultValue={v('bandPrice')} /></label>
          <label>PVP vigente (€)<input name="price" type="number" min="0" step="0.01" defaultValue={v('price')} /></label>
        </>
      ) : (
        <>
          <label>Código<input name={row ? undefined : 'code'} defaultValue={v('code')} disabled={!!row} required maxLength={60} /></label>
          <label>Descripción<input name="name" defaultValue={v('name')} required maxLength={300} /></label>
          <label>Marca<input name="brandName" defaultValue={v('brandName')} required maxLength={80} /></label>
          <label>Categoría<input name="category" defaultValue={v('category')} maxLength={80} /></label>
          <label>EAN<input name="ean" defaultValue={v('ean')} maxLength={20} /></label>
          <label>Coste (€)<input name="cost" type="number" min="0" step="0.01" defaultValue={v('cost')} /></label>
          <label>PVP (€)<input name="price" type="number" min="0" step="0.01" defaultValue={v('price')} /></label>
        </>
      )}
      {error && <p className="error">{error}</p>}
      <div className="row"><button>Guardar</button><button type="button" className="link" onClick={onCancel}>Cancelar</button></div>
    </form>
  )
}

function ListTab({ kind }: { kind: Kind }) {
  const { can } = useAuth()
  const write = can('pricelist:write')
  const [filters, setFilters] = useState({ q: '', brand: '', active: 'true' })
  const [page, setPage] = useState(1)
  const [data, setData] = useState<Page | null>(null)
  const [brands, setBrands] = useState<string[]>([])
  const [form, setForm] = useState<'new' | Row | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    api.get<Page>(`/pricelists/${kind}`, { params: { ...filters, page, pageSize: 50 }, silent: true }).then((r) => setData(r.data)).catch((e) => setError(apiError(e).message))
  }, [kind, filters, page])
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t) }, [load])
  useEffect(() => { api.get<string[]>(`/pricelists/${kind}/brands`, { silent: true }).then((r) => setBrands(r.data)).catch(() => {}) }, [kind, data?.total])

  const toggle = async (r: Row) => {
    setError('')
    try { await api.patch(`/pricelists/${kind}/${r.id}`, { active: !r.active }); load() } catch (e) { setError(apiError(e).message) }
  }
  const set = (p: Partial<typeof filters>) => { setFilters({ ...filters, ...p }); setPage(1) }
  const pages = data ? Math.max(Math.ceil(data.total / data.pageSize), 1) : 1

  return (
    <>
      <div className="row filters">
        <input placeholder={kind === 'parts' ? 'Buscar material, nombre, EAN o marca' : 'Buscar código, nombre, EAN, marca o categoría'} value={filters.q} onChange={(e) => set({ q: e.target.value })} aria-label="Filtrar lista" />
        <select value={filters.brand} onChange={(e) => set({ brand: e.target.value })} aria-label="Marca">
          <option value="">Todas las marcas</option>{brands.map((b) => <option key={b}>{b}</option>)}
        </select>
        <select value={filters.active} onChange={(e) => set({ active: e.target.value })} aria-label="Estado">
          <option value="true">Activos</option><option value="false">Inactivos</option><option value="">Todos</option>
        </select>
        {write && !form && <button onClick={() => setForm('new')}>Nuevo {kind === 'parts' ? 'repuesto' : 'producto'}</button>}
      </div>
      {error && <p className="error">{error}</p>}
      {form && <ItemForm kind={kind} row={form === 'new' ? null : form} onCancel={() => setForm(null)} onDone={() => { setForm(null); load() }} />}
      <div className="scroll">
        <table>
          <thead>
            {kind === 'parts'
              ? <tr><th>Material</th><th>Descripción</th><th>EAN</th><th>Marca</th><th>PVP 2025</th><th>Bandprice</th><th>PVP 2026</th><th>Stock</th><th /></tr>
              : <tr><th>Código</th><th>Descripción</th><th>Marca</th><th>Categoría</th><th>EAN</th><th>Coste</th><th>PVP</th><th>Stock</th><th /></tr>}
          </thead>
          <tbody>
            {data?.items.map((r) => (
              <tr key={r.id} className={r.active ? undefined : 'struck'}>
                {kind === 'parts' ? (
                  <><td>{r.material}</td><td>{r.nameEs}</td><td>{r.ean ?? '—'}</td><td>{r.brandName}</td><td>{r.pricePrev ? eur(r.pricePrev) : '—'}</td><td>{r.bandPrice ? eur(r.bandPrice) : '—'}</td><td><b>{r.price ? eur(r.price) : '—'}</b></td></>
                ) : (
                  <><td>{r.code}</td><td>{r.name}</td><td>{r.brandName}</td><td>{r.category ?? '—'}</td><td>{r.ean ?? '—'}</td><td>{r.cost ? eur(r.cost) : '—'}</td><td><b>{r.price ? eur(r.price) : '—'}</b></td></>
                )}
                <td>{r.stock.available}{r.stock.reserved > 0 && <small className="muted"> ({r.stock.reserved} res.)</small>}</td>
                <td className="actions">
                  {!r.active && <span className="badge disabled">Inactivo</span>}
                  {write && <button className="link" onClick={() => setForm(r)}>Editar</button>}
                  {write && <button className="link" onClick={() => toggle(r)}>{r.active ? 'Inactivar' : 'Activar'}</button>}
                </td>
              </tr>
            ))}
            {data && !data.items.length && <tr><td colSpan={9}>{filters.q || filters.brand ? 'Sin resultados.' : 'La lista está vacía: impórtela desde la pestaña «Importar».'}</td></tr>}
          </tbody>
        </table>
      </div>
      {data && data.total > 0 && (
        <div className="row between">
          <small className="muted">{data.total} {KIND_LABEL[kind].toLowerCase()}</small>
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

// ---------- Importación ----------

type Summary = {
  kind: string; filename: string; rowsRead: number; created: number; updated: number; unchanged: number; skipped: number; deactivated: number
  errors: { row: number; message: string }[]; errorCount: number; dryRun: boolean; importId?: number
  preview: { created: Record<string, string | null>[]; updated: { before: Record<string, string | null>; after: Record<string, string | null> }[] }
}

function ImportTab({ onImported }: { onImported: () => void }) {
  const [kind, setKind] = useState<Kind>('parts')
  const [file, setFile] = useState<File | null>(null)
  const [deactivate, setDeactivate] = useState(false)
  const [result, setResult] = useState<Summary | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const send = async (dryRun: boolean) => {
    if (!file) return
    if (!dryRun && !window.confirm(`Se guardará una copia de la lista actual de ${KIND_LABEL[kind].toLowerCase()} y después se aplicarán los cambios del archivo. ¿Continuar?`)) return
    setError(''); setBusy(true); setResult(null)
    try {
      const r = await api.post<Summary>(`/pricelists/${kind}/import`, file, {
        params: { dryRun: dryRun ? 1 : 0, deactivateMissing: deactivate ? 1 : 0 },
        headers: { 'Content-Type': 'application/octet-stream', 'x-filename': encodeURIComponent(file.name) },
      })
      setResult(r.data)
      if (!dryRun) onImported()
    } catch (e) {
      const d = apiError(e)
      setError(d.message + Object.entries(d.fields).map(([f, m]) => ` · ${f}: ${m}`).join(''))
    } finally { setBusy(false) }
  }

  return (
    <div className="panel grid1">
      <p>Elija qué lista actualiza y suba el archivo (<b>.xlsx</b> o <b>.csv</b>). Antes de cambiar nada se guarda una copia de la lista actual; después se
        actualizan los registros que cambiaron y se agregan los nuevos. Puede <b>simular</b> primero para ver qué ocurriría.</p>
      <label>Lista a actualizar
        <select value={kind} onChange={(e) => { setKind(e.target.value as Kind); setResult(null); setError('') }}>
          <option value="parts">Repuestos</option><option value="products">Productos</option>
        </select>
      </label>
      <div>
        <small className="muted">Columnas esperadas en la primera fila:</small>
        <div className="scroll"><table>
          <thead><tr>{LAYOUT_COLUMNS[kind].map((c) => <th key={c.header}>{c.header}</th>)}</tr></thead>
          <tbody><tr>{LAYOUT_COLUMNS[kind].map((c) => <td key={c.header}><small className="muted">{c.note || 'opcional'}</small></td>)}</tr></tbody>
        </table></div>
        <button type="button" className="link" onClick={() => downloadFile(`/pricelists/${kind}/template`, `plantilla-${kind}.xlsx`).catch((e) => setError(apiError(e).message))}>Descargar plantilla de {KIND_LABEL[kind].toLowerCase()}</button>
      </div>
      <label>Archivo<input type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setResult(null); setError('') }} /></label>
      <label className="check"><input type="checkbox" checked={deactivate} onChange={(e) => setDeactivate(e.target.checked)} /> Dar de baja lo que no figure en el archivo (queda inactivo, no se borra)</label>
      {error && <p className="error">{error}</p>}
      <div className="row">
        <button type="button" disabled={!file || busy} onClick={() => send(true)}>Simular</button>
        <button type="button" disabled={!file || busy} onClick={() => send(false)}>Importar</button>
      </div>

      {result && (
        <div className="panel">
          <h3>{result.dryRun ? 'Simulación (no se cambió nada)' : 'Importación realizada'} · {result.filename}</h3>
          <p>
            <span className="badge">{result.rowsRead} filas leídas</span>{' '}
            <span className="badge active">{result.created} nuevos</span>{' '}
            <span className="badge active">{result.updated} actualizados</span>{' '}
            <span className="badge">{result.unchanged} sin cambios</span>{' '}
            {result.skipped > 0 && <span className="badge disabled">{result.skipped} omitidas con error</span>}{' '}
            {result.deactivated > 0 && <span className="badge disabled">{result.deactivated} dados de baja</span>}
          </p>
          {!result.dryRun && <p className="ok">Se guardó una copia de la lista anterior (importación n.º {result.importId}).</p>}
          {result.preview.updated.length > 0 && (
            <div className="scroll"><table>
              <thead><tr><th>Cambios (primeros {result.preview.updated.length})</th><th>Antes</th><th>Después</th></tr></thead>
              <tbody>{result.preview.updated.map((u, i) => {
                const diff = Object.keys(u.after).filter((k) => u.before[k] !== u.after[k])
                return <tr key={i}><td>{u.after.material ?? u.after.code}</td><td>{diff.map((k) => <div key={k}><small>{k}: {u.before[k] ?? '—'}</small></div>)}</td><td>{diff.map((k) => <div key={k}><small><b>{u.after[k] ?? '—'}</b></small></div>)}</td></tr>
              })}</tbody>
            </table></div>
          )}
          {result.errorCount > 0 && (
            <>
              <h4>Filas con error ({result.errorCount}{result.errors.length < result.errorCount ? `, se muestran ${result.errors.length}` : ''})</h4>
              <div className="scroll"><table><thead><tr><th>Fila</th><th>Motivo</th></tr></thead><tbody>{result.errors.map((e, i) => <tr key={i}><td>{e.row}</td><td>{e.message}</td></tr>)}</tbody></table></div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

// ---------- Historial ----------

type Imp = { id: number; kind: 'PARTS' | 'PRODUCTS'; filename: string; createdAt: string; rowsRead: number; created: number; updated: number; unchanged: number; skipped: number; deactivated: number; backupRows: number; backupPurgedAt: string | null }

function HistoryTab({ refreshKey }: { refreshKey: number }) {
  const [kind, setKind] = useState<Kind>('parts')
  const [rows, setRows] = useState<Imp[] | null>(null)
  useEffect(() => { api.get<Imp[]>(`/pricelists/${kind}/imports`).then((r) => setRows(r.data)).catch(() => setRows([])) }, [kind, refreshKey])
  return (
    <>
      <div className="row filters">
        <select value={kind} onChange={(e) => setKind(e.target.value as Kind)} aria-label="Lista">
          <option value="parts">Repuestos</option><option value="products">Productos</option>
        </select>
      </div>
      <div className="scroll"><table>
        <thead><tr><th>Fecha</th><th>Archivo</th><th>Filas</th><th>Nuevos</th><th>Actualizados</th><th>Sin cambios</th><th>Omitidas</th><th>Bajas</th><th>Copia</th></tr></thead>
        <tbody>
          {rows?.map((r) => (
            <tr key={r.id}><td>{fmtDateTime(r.createdAt)}</td><td>{r.filename}</td><td>{r.rowsRead}</td><td>{r.created}</td><td>{r.updated}</td><td>{r.unchanged}</td><td>{r.skipped}</td><td>{r.deactivated}</td>
              <td>{r.backupPurgedAt ? <small className="muted">eliminada por antigüedad</small> : <small>{r.backupRows} filas</small>}</td></tr>
          ))}
          {rows && !rows.length && <tr><td colSpan={9}>Todavía no se importó ningún archivo.</td></tr>}
        </tbody>
      </table></div>
    </>
  )
}

// ---------- Página ----------

export function PriceListPage() {
  const { can } = useAuth()
  const [params, setParams] = useSearchParams()
  const [refresh, setRefresh] = useState(0)
  const tabs = [
    ['repuestos', 'Repuestos'], ['productos', 'Productos'],
    ...(can('pricelist:import') ? [['importar', 'Importar desde Excel']] : []), ['historial', 'Historial'],
  ]
  const tab = tabs.some(([k]) => k === params.get('tab')) ? params.get('tab')! : 'repuestos'
  return (
    <section>
      <h1>Lista de precios</h1>
      <nav className="tabs" role="tablist" aria-label="Lista de precios">
        {tabs.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setParams(k === 'repuestos' ? {} : { tab: k }, { replace: true })}>{label}</button>
        ))}
      </nav>
      <div role="tabpanel" className="tabpanel">
        {tab === 'repuestos' && <ListTab key={`p${refresh}`} kind="parts" />}
        {tab === 'productos' && <ListTab key={`q${refresh}`} kind="products" />}
        {tab === 'importar' && <ImportTab onImported={() => setRefresh((n) => n + 1)} />}
        {tab === 'historial' && <HistoryTab refreshKey={refresh} />}
      </div>
    </section>
  )
}
