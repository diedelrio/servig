import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, apiError, type ApiError } from './api'
import { draftOf, EMPTY_ADDRESS, formatAddress, type Address, type AddressDraft } from './address'
import { AddressFields } from './AddressFields'
import { Loading } from './Spinner'

/**
 * Libreta de direcciones de un cliente (RN-42): varias, una predeterminada. La usa el personal en la ficha del cliente
 * (base = /customers/:id/addresses) y el propio cliente en su perfil (base = /portal/addresses).
 */
export function AddressBook({ base, canEdit = true }: { base: string; canEdit?: boolean }) {
  const [list, setList] = useState<Address[] | null>(null)
  const [editing, setEditing] = useState<number | 'new' | null>(null)
  const [draft, setDraft] = useState<AddressDraft>(EMPTY_ADDRESS)
  const [makeDefault, setMakeDefault] = useState(false)
  const [fiscal, setFiscal] = useState(false) // domicilio fiscal (datos fiscales del cliente)
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    api.get<Address[]>(base).then((r) => setList(r.data)).catch((e) => setError(apiError(e)))
  }, [base])
  useEffect(load, [load])

  const open = (a: Address | 'new') => {
    setError(null)
    setDraft(a === 'new' ? EMPTY_ADDRESS : draftOf(a))
    setMakeDefault(false)
    setFiscal(a !== 'new' && a.isFiscal)
    setEditing(a === 'new' ? 'new' : a.id)
  }

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      const body = { ...draft, ...(makeDefault ? { isDefault: true } : {}), isFiscal: fiscal }
      if (editing === 'new') await api.post(base, body)
      else await api.patch(`${base}/${editing}`, body)
      setEditing(null)
      load()
    } catch (err) { setError(apiError(err)) } finally { setBusy(false) }
  }

  const act = async (fn: () => Promise<unknown>) => {
    setError(null)
    try { await fn(); load() } catch (err) { setError(apiError(err)) }
  }
  const remove = (a: Address) => {
    if (confirm(`¿Eliminar la dirección «${a.label || a.line1}»? Los pedidos ya hechos conservan la suya.`)) act(() => api.delete(`${base}/${a.id}`))
  }

  if (!list) return error ? <p className="error">{error.message}</p> : <Loading compact />
  const f = error?.fields ?? {}

  return (
    <div>
      {list.length === 0 && editing === null && <p className="muted">Sin direcciones. Agregue una para poder pedir la recogida de herramientas a domicilio.</p>}
      <ul className="addr-list">
        {list.map((a) => (
          <li key={a.id} className="addr-card">
            <div>
              <b>{a.label || 'Dirección'}</b> {a.isDefault && <span className="badge active">Predeterminada</span>} {a.isFiscal && <span className="badge">Domicilio fiscal</span>}
              <div>{formatAddress(a)}</div>
              {a.notes && <small className="muted">{a.notes}</small>}
              {(!a.postalCode || !a.city) && <div><small className="error">Incompleta: falta el código postal o la localidad.</small></div>}
            </div>
            {canEdit && (
              <div className="row">
                <button type="button" className="link" onClick={() => open(a)}>Editar</button>
                {!a.isDefault && <button type="button" className="link" onClick={() => act(() => api.patch(`${base}/${a.id}`, { isDefault: true }))}>Hacer predeterminada</button>}
                {!a.isFiscal && <button type="button" className="link" onClick={() => act(() => api.patch(`${base}/${a.id}`, { isFiscal: true }))}>Usar como domicilio fiscal</button>}
                <button type="button" className="link" onClick={() => remove(a)}>Eliminar</button>
              </div>
            )}
          </li>
        ))}
      </ul>

      {editing !== null ? (
        <form className="panel" onSubmit={save}>
          <h3>{editing === 'new' ? 'Nueva dirección' : 'Editar dirección'}</h3>
          <AddressFields value={draft} onChange={setDraft} errors={f} />
          {list.length > 0 && !(editing !== 'new' && list.find((a) => a.id === editing)?.isDefault) && (
            <label className="check"><input type="checkbox" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} /> Usar como dirección predeterminada</label>
          )}
          <label className="check"><input type="checkbox" checked={fiscal} onChange={(e) => setFiscal(e.target.checked)} /> Es mi domicilio fiscal (el de mis facturas)</label>
          {error && !Object.keys(f).length && <p className="error">{error.message}</p>}
          <div className="row"><button disabled={busy}>Guardar</button><button type="button" className="link" onClick={() => setEditing(null)}>Cancelar</button></div>
        </form>
      ) : (
        <>
          {error && <p className="error">{error.message}</p>}
          {canEdit && <button type="button" className="secondary" onClick={() => open('new')}>Agregar dirección</button>}
        </>
      )}
    </div>
  )
}
