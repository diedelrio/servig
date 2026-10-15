import { useEffect, useState } from 'react'
import { api } from './api'

import { eur, itemCode, itemName, type CatalogItem, type CatalogKind } from './catalogUtils'

/** Buscador de la lista de precios: escribe código, nombre, EAN o marca y elige. Solo ofrece ítems activos. */
export function CatalogPicker({ kind, onPick, onClose }: { kind: CatalogKind; onPick: (i: CatalogItem) => void; onClose: () => void }) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<CatalogItem[] | null>(null)

  useEffect(() => {
    const t = setTimeout(() => {
      api.get<{ items: CatalogItem[] }>(`/pricelists/${kind}`, { params: { q, active: 'true', pageSize: 8 }, silent: true })
        .then((r) => setRows(r.data.items)).catch(() => setRows([]))
    }, 200)
    return () => clearTimeout(t)
  }, [kind, q])

  return (
    <div className="panel picker">
      <div className="row">
        <input autoFocus placeholder={kind === 'parts' ? 'Buscar repuesto: material, nombre, EAN o marca' : 'Buscar producto: código, nombre, EAN o marca'} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar en la lista de precios" />
        <button type="button" className="link" onClick={onClose}>Cerrar</button>
      </div>
      <div className="scroll">
        <table>
          <thead><tr><th>{kind === 'parts' ? 'Material' : 'Código'}</th><th>Descripción</th><th>Marca</th><th>PVP</th><th>Stock</th><th /></tr></thead>
          <tbody>
            {(rows ?? []).map((i) => (
              <tr key={i.id}>
                <td>{itemCode(i)}</td><td>{itemName(i)}</td><td>{i.brandName}</td>
                <td>{i.price ? eur(i.price) : <span className="badge disabled">Sin precio</span>}</td>
                <td><span className={`badge ${i.stock.available > 0 ? 'active' : 'disabled'}`}>{i.stock.available > 0 ? `${i.stock.available} disp.` : 'Sin stock'}</span></td>
                <td className="actions"><button type="button" className="link" disabled={!i.price} onClick={() => onPick(i)}>Elegir</button></td>
              </tr>
            ))}
            {rows && !rows.length && <tr><td colSpan={6}>{q ? 'Sin resultados.' : 'La lista de precios está vacía: impórtela en Administración › Lista de precios.'}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}
