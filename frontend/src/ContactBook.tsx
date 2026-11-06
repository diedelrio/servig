import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, apiError, type ApiError } from './api'
import { Loading } from './Spinner'

/** Personas de contacto de un cliente (RN-49): administración, jefe de obra, quien aprueba presupuestos… */
export const PURPOSES = { GENERAL: 'General', BILLING: 'Facturas', OPERATIONS: 'Recogidas y entregas', QUOTES: 'Presupuestos' } as const
type Purpose = keyof typeof PURPOSES
type Contact = { id: number; name: string; role: string | null; email: string | null; phone: string | null; purposes: Purpose[]; notes: string | null }
const EMPTY = { name: '', role: '', email: '', phone: '', notes: '' }

export function ContactBook({ customerId, canEdit }: { customerId: number; canEdit: boolean }) {
  const base = `/customers/${customerId}/contacts`
  const [list, setList] = useState<Contact[] | null>(null)
  const [editing, setEditing] = useState<number | 'new' | null>(null)
  const [draft, setDraft] = useState(EMPTY)
  const [purposes, setPurposes] = useState<Purpose[]>([])
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => { api.get<Contact[]>(base).then((r) => setList(r.data)).catch((e) => setError(apiError(e))) }, [base])
  useEffect(load, [load])

  const open = (c: Contact | 'new') => {
    setError(null)
    setDraft(c === 'new' ? EMPTY : { name: c.name, role: c.role ?? '', email: c.email ?? '', phone: c.phone ?? '', notes: c.notes ?? '' })
    setPurposes(c === 'new' ? [] : c.purposes)
    setEditing(c === 'new' ? 'new' : c.id)
  }
  const toggle = (p: Purpose) => setPurposes((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]))

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      const body = { ...draft, purposes }
      if (editing === 'new') await api.post(base, body)
      else await api.patch(`${base}/${editing}`, body)
      setEditing(null); load()
    } catch (err) { setError(apiError(err)) } finally { setBusy(false) }
  }
  const remove = async (c: Contact) => {
    if (!window.confirm(`¿Quitar a ${c.name} de los contactos?`)) return
    try { await api.delete(`${base}/${c.id}`); load() } catch (err) { setError(apiError(err)) }
  }

  if (!list) return error ? <p className="error">{error.message}</p> : <Loading compact />
  const f = error?.fields ?? {}
  const field = (k: keyof typeof EMPTY, label: string, type = 'text') => (
    <label>{label}
      <input type={type} value={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} aria-invalid={!!f[k]} maxLength={k === 'notes' ? 300 : 150} required={k === 'name'} />
      {f[k] && <small className="error">{f[k]}</small>}
    </label>
  )

  return (
    <div>
      {!list.length && editing !== 'new' && <p className="muted">Sin personas de contacto. Los datos de la ficha (arriba) son el contacto principal.</p>}
      {list.length > 0 && (
        <div className="scroll">
          <table>
            <thead><tr><th>Nombre</th><th>Cargo</th><th>Contacto</th><th>Para</th><th /></tr></thead>
            <tbody>
              {list.map((c) => (
                <tr key={c.id}>
                  <td><b>{c.name}</b>{c.notes && <><br /><small className="muted">{c.notes}</small></>}</td>
                  <td>{c.role ?? '—'}</td>
                  <td>{[c.email, c.phone].filter(Boolean).join(' · ')}</td>
                  <td>{c.purposes.length ? c.purposes.map((p) => <span key={p} className="badge">{PURPOSES[p]}</span>) : '—'}</td>
                  <td className="actions">{canEdit && <><button className="link" onClick={() => open(c)}>Editar</button> <button className="link" onClick={() => remove(c)}>Quitar</button></>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {error && editing === null && <p className="error">{error.message}</p>}

      {editing !== null && (
        <form className="grid2" onSubmit={save}>
          {field('name', 'Nombre')}
          {field('role', 'Cargo o relación')}
          {field('email', 'Email', 'email')}
          {field('phone', 'Teléfono', 'tel')}
          {field('notes', 'Observaciones')}
          <fieldset className="check-group">
            <legend>Para qué se le contacta</legend>
            {(Object.keys(PURPOSES) as Purpose[]).map((p) => (
              <label key={p} className="check"><input type="checkbox" checked={purposes.includes(p)} onChange={() => toggle(p)} /> {PURPOSES[p]}</label>
            ))}
          </fieldset>
          {error && !error.fields.name && !error.fields.email && !error.fields.phone && <p className="error">{error.message}</p>}
          <div className="row"><button disabled={busy}>Guardar contacto</button><button type="button" className="link" onClick={() => setEditing(null)}>Cancelar</button></div>
        </form>
      )}
      {canEdit && editing === null && <button type="button" className="secondary" onClick={() => open('new')}>Agregar contacto</button>}
    </div>
  )
}
