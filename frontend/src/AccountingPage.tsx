import { useEffect, useState } from 'react'
import { api, apiError, type ApiError } from './api'
import { downloadFile } from './downloadFile'
import { Loading } from './Spinner'

const eur = (n: number) => `${n.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`
const pad = (n: number) => String(n).padStart(2, '0')
const lastDay = (y: number, m: number) => new Date(y, m, 0).getDate()
const quarter = (y: number, q: number) => ({ from: `${y}-${pad(q * 3 - 2)}-01`, to: `${y}-${pad(q * 3)}-${pad(lastDay(y, q * 3))}` })

type Summary = {
  from: string; to: string
  emitidas: { count: number; base: number; tax: number; total: number; byRate: { rate: number; base: number; tax: number }[] }
  recibidas: { count: number; base: number; tax: number; withholding: number; total: number; withoutDocument: number }
  cobros: { count: number; total: number; byMethod: Record<string, number> }
  pagos: { count: number; total: number; byMethod: Record<string, number> }
}

/** Paquete para la gestoría: libros de facturas emitidas y recibidas, cobros y pagos de un periodo, con las facturas recibidas adjuntas. */
export default function AccountingPage() {
  const now = new Date()
  const [year, setYear] = useState(now.getFullYear())
  const [range, setRange] = useState(quarter(now.getFullYear(), Math.ceil((now.getMonth() + 1) / 3)))
  const [s, setS] = useState<Summary | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (range.from > range.to) return
    api.get<Summary>('/accounting/summary', { params: range }).then((r) => { setS(r.data); setError(null) }).catch((e) => setError(apiError(e)))
  }, [range])

  const download = async (format: 'xlsx' | 'zip') => {
    setBusy(true); setError(null)
    try { await downloadFile(`/accounting/export?from=${range.from}&to=${range.to}&format=${format}`, `gestoria_${range.from}_${range.to}.${format}`) } catch (e) { setError(apiError(e)) } finally { setBusy(false) }
  }

  return (
    <section>
      <h1>Gestoría</h1>
      <p className="muted">Todo lo que su gestoría necesita de un periodo, en una hoja de cálculo: facturas emitidas (con el IVA por tipo), facturas recibidas, cobros y pagos. La versión ZIP añade las facturas recibidas en PDF.</p>
      <div className="row filters">
        <label>Año<input type="number" min="2020" max="2100" value={year} onChange={(e) => setYear(Number(e.target.value))} style={{ width: '6rem' }} /></label>
        {[1, 2, 3, 4].map((q) => <button key={q} type="button" className="secondary" onClick={() => setRange(quarter(year, q))}>{q}.º trimestre</button>)}
        <button type="button" className="secondary" onClick={() => setRange({ from: `${year}-01-01`, to: `${year}-12-31` })}>Año completo</button>
      </div>
      <div className="row filters">
        <label>Desde<input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></label>
        <label>Hasta<input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></label>
      </div>
      {error && <p className="error">{error.message}</p>}
      {!s ? <Loading /> : (
        <>
          <div className="panel">
            <h2>Facturas emitidas — IVA repercutido</h2>
            <div className="scroll"><table>
              <thead><tr><th>Tipo de IVA</th><th>Base</th><th>Cuota</th></tr></thead>
              <tbody>
                {s.emitidas.byRate.map((r) => <tr key={r.rate}><td>{r.rate} %</td><td>{eur(r.base)}</td><td>{eur(r.tax)}</td></tr>)}
                <tr><td><b>Total ({s.emitidas.count} {s.emitidas.count === 1 ? 'factura' : 'facturas'})</b></td><td><b>{eur(s.emitidas.base)}</b></td><td><b>{eur(s.emitidas.tax)}</b></td></tr>
              </tbody>
            </table></div>
            <p className="muted">Las rectificativas restan. Importe total facturado: {eur(s.emitidas.total)}.</p>
          </div>
          <div className="panel">
            <h2>Facturas recibidas — IVA soportado</h2>
            <p>{s.recibidas.count} {s.recibidas.count === 1 ? 'factura' : 'facturas'} · base {eur(s.recibidas.base)} · IVA {eur(s.recibidas.tax)} · retenciones {eur(s.recibidas.withholding)} · total {eur(s.recibidas.total)}</p>
            {s.recibidas.withoutDocument > 0 && <p className="callout">{s.recibidas.withoutDocument} factura(s) recibida(s) sin archivo adjunto: súbalas en Compras para que vayan en el paquete.</p>}
          </div>
          <div className="panel">
            <h2>Cobros y pagos</h2>
            <p>Cobrado {eur(s.cobros.total)} ({s.cobros.count}) {Object.entries(s.cobros.byMethod).map(([m, v]) => <span key={m} className="badge">{m}: {eur(v)}</span>)}</p>
            <p>Pagado {eur(s.pagos.total)} ({s.pagos.count}) {Object.entries(s.pagos.byMethod).map(([m, v]) => <span key={m} className="badge">{m}: {eur(v)}</span>)}</p>
          </div>
          <div className="row">
            <button disabled={busy} onClick={() => download('zip')}>Descargar paquete completo (ZIP)</button>
            <button className="secondary" disabled={busy} onClick={() => download('xlsx')}>Solo la hoja de cálculo</button>
          </div>
        </>
      )}
    </section>
  )
}
