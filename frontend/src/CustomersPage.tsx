import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, apiError, type ApiError } from './api'
import { useAuth } from './auth'
import { AddressFields } from './AddressFields'
import { addressPayload, EMPTY_ADDRESS, type AddressDraft } from './address'
import { candidatesOf, DuplicateWarning, useDuplicates } from './CustomerDuplicates'

type Row = { id: number; name: string; taxId: string | null; email: string | null; phone: string | null; toolCount: number; active: boolean; tags: string[] }

export type CustomerValues = {
  name?: string; taxId?: string | null; email?: string | null; phone?: string | null; notes?: string | null
  source?: string | null; tags?: string[]; marketingConsent?: boolean
}

const SOURCES = ['Recomendación', 'Pasó por el local', 'Web', 'Marca o distribuidor', 'Redes sociales', 'Otro']

export function CustomerFields({ c, error }: { c?: CustomerValues; error?: ApiError | null }) {
  const f = error?.fields ?? {}
  const field = (name: keyof CustomerValues, label: string, type = 'text', required = false) => (
    <label>{label}
      <input name={name} type={type} required={required} defaultValue={(c?.[name] as string | null | undefined) ?? ''} aria-invalid={!!f[name]} />
      {f[name] && <small className="error">{f[name]}</small>}
    </label>
  )
  return (
    <>
      {field('name', 'Nombre / razón social', 'text', true)}
      {field('taxId', 'DNI / NIF / CIF')}
      {field('email', 'Email', 'email')}
      {field('phone', 'Teléfono', 'tel')}
      <label>Cómo nos conoció
        <input name="source" list="customer-sources" defaultValue={c?.source ?? ''} maxLength={80} />
        <datalist id="customer-sources">{SOURCES.map((s) => <option key={s} value={s} />)}</datalist>
      </label>
      <label>Etiquetas (separadas por comas)
        <input name="tags" defaultValue={(c?.tags ?? []).join(', ')} placeholder="obra, vip, constructora" />
        {f.tags && <small className="error">{f.tags}</small>}
      </label>
      <label>Observaciones<textarea name="notes" rows={2} defaultValue={c?.notes ?? ''} /></label>
      <label className="check">
        <input type="checkbox" name="marketingConsent" defaultChecked={!!c?.marketingConsent} />
        <span>Acepta recibir comunicaciones comerciales (promociones y novedades). Los avisos de sus reparaciones no lo necesitan.</span>
      </label>
    </>
  )
}

/** Lee el formulario de CustomerFields con los tipos que espera la API (etiquetas como lista, consentimiento como sí/no). */
export function customerPayload(form: HTMLFormElement) {
  const fd = new FormData(form)
  const s = (k: string) => String(fd.get(k) ?? '')
  return {
    name: s('name'), taxId: s('taxId'), email: s('email'), phone: s('phone'), notes: s('notes'), source: s('source'),
    tags: s('tags').split(',').map((t) => t.trim()).filter(Boolean),
    marketingConsent: fd.get('marketingConsent') === 'on',
  }
}

export default function CustomersPage() {
  const { can } = useAuth()
  const nav = useNavigate()
  const [rows, setRows] = useState<Row[]>([])
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<'' | 'active' | 'inactive'>('')
  const [showForm, setShowForm] = useState(false)
  // Dirección opcional al dar de alta (RN-42): se puede completar más tarde en la ficha, y puede tener varias.
  const [withAddr, setWithAddr] = useState(false)
  const [addr, setAddr] = useState<AddressDraft>(EMPTY_ADDRESS)
  const [error, setError] = useState<ApiError | null>(null)
  const dups = useDuplicates()

  useEffect(() => {
    const t = setTimeout(() => {
      api.get<Row[]>('/customers', { params: { ...(search ? { search } : {}), ...(status ? { status } : {}) } })
        .then((r) => setRows(r.data))
        .catch((e) => setError(apiError(e)))
    }, 250)
    return () => clearTimeout(t)
  }, [search, status])

  const create = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setError(null)
    try {
      const r = await api.post('/customers', { ...customerPayload(e.currentTarget), ...dups.decision(), ...(withAddr ? { address: addressPayload(addr) } : {}) })
      nav(`/customers/${r.data.id}`)
    } catch (err) {
      const e2 = apiError(err)
      const found = candidatesOf(e2)
      if (found) dups.setCandidates(found) // el servidor encontró parecidos que la pantalla aún no mostraba
      setError(e2)
    }
  }

  return (
    <section>
      <div className="row between">
        <h1>Clientes</h1>
        {can('customer:create') && <button onClick={() => { setShowForm((s) => !s); dups.reset() }}>{showForm ? 'Cancelar' : 'Nuevo cliente'}</button>}
      </div>

      {showForm && (
        <form className="panel grid2" onSubmit={create} onChange={(e) => dups.check(e.currentTarget)}>
          <CustomerFields error={error} />
          <DuplicateWarning d={dups} />
          <label className="check"><input type="checkbox" checked={withAddr} onChange={(e) => setWithAddr(e.target.checked)} /> Indicar la dirección ahora (se puede completar después y agregar más)</label>
          {withAddr && <AddressFields value={addr} onChange={setAddr} errors={Object.fromEntries(Object.entries(error?.fields ?? {}).filter(([k]) => k.startsWith('address.')).map(([k, m]) => [k.slice('address.'.length), m]))} />}
          {error && !Object.keys(error.fields).length && <p className="error">{error.message}</p>}
          <button>Crear cliente</button>
        </form>
      )}

      <div className="row filters">
        <input placeholder="Buscar por nombre, DNI/NIF, email, teléfono o contacto" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} aria-label="Estado">
          <option value="">Todos los estados</option>
          <option value="active">Activos</option>
          <option value="inactive">Inactivos</option>
        </select>
      </div>
      {!showForm && error && <p className="error">{error.message}</p>}

      <div className="scroll">
        <table>
          <thead><tr><th>Nombre</th><th>DNI/NIF/CIF</th><th>Email</th><th>Teléfono</th><th>Herramientas</th></tr></thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id} className={c.active ? '' : 'muted-row'}>
                <td>
                  <Link to={`/customers/${c.id}`}>{c.name}</Link>
                  {!c.active && <> <span className="badge disabled">Inactivo</span></>}
                  {c.tags.map((t) => <span key={t} className="badge tag">{t}</span>)}
                </td>
                <td>{c.taxId ?? '—'}</td><td>{c.email ?? '—'}</td><td>{c.phone ?? '—'}</td><td>{c.toolCount}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={5}>Sin resultados</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  )
}
