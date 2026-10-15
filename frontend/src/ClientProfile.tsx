import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, apiError, type ApiError } from './api'
import { useAuth } from './auth'
import { formatAddress, type Address } from './address'
import { AddressBook } from './AddressBook'
import { MyTools } from './MyTools'
import { Loading } from './Spinner'

type Profile = {
  account: { firstName: string; lastName: string; email: string }
  customer: { name: string; taxId: string | null; phone: string | null; email: string | null; since: string }
  fiscalAddress: Address | null
  counts: { tools: number; repairs: number; openRepairs: number; addresses: number }
}

const TABS = [
  ['datos', 'Mis datos'], ['fiscales', 'Datos fiscales'], ['direcciones', 'Direcciones'], ['herramientas', 'Herramientas'], ['seguridad', 'Seguridad'],
] as const
type Tab = (typeof TABS)[number][0]

/** Resultado de guardar: «Guardado» o el error del servidor (con los campos señalados). */
function useSave() {
  const [msg, setMsg] = useState('')
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => Promise<unknown>, ok = 'Cambios guardados.') => {
    setBusy(true); setMsg(''); setError(null)
    try { await fn(); setMsg(ok) } catch (e) { setError(apiError(e)) } finally { setBusy(false) }
  }
  return { msg, error, busy, run, fields: error?.fields ?? {} }
}

/**
 * Mi perfil del cliente (RN-43): sus datos, datos fiscales, direcciones, herramientas y seguridad en un solo sitio.
 * La pestaña va en la URL (?tab=herramientas) para poder enlazarla desde otras pantallas.
 */
export default function ClientProfile() {
  const [params, setParams] = useSearchParams()
  const [p, setP] = useState<Profile | null>(null)
  const [error, setError] = useState('')
  const tab = (TABS.find(([k]) => k === params.get('tab'))?.[0] ?? 'datos') as Tab

  const load = useCallback(() => { api.get<Profile>('/portal/profile').then((r) => setP(r.data)).catch((e) => setError(apiError(e).message)) }, [])
  useEffect(load, [load])

  if (!p) return <section><h1>Mi perfil</h1>{error ? <p className="error">{error}</p> : <Loading />}</section>
  return (
    <section>
      <h1>Mi perfil</h1>
      <nav className="tabs" role="tablist" aria-label="Secciones del perfil">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setParams(k === 'datos' ? {} : { tab: k }, { replace: true })}>{label}</button>
        ))}
      </nav>
      <div role="tabpanel" className="tabpanel">
        {tab === 'datos' && <DataTab p={p} onSaved={setP} />}
        {tab === 'fiscales' && <FiscalTab p={p} onSaved={setP} reload={load} />}
        {tab === 'direcciones' && <div className="panel"><p className="muted">Las usamos para recoger sus herramientas a domicilio y para sus datos fiscales. Al pedir una reparación podrá elegir cuál.</p><AddressBook base="/portal/addresses" /></div>}
        {tab === 'herramientas' && <div className="panel"><MyTools /></div>}
        {tab === 'seguridad' && <SecurityTab />}
      </div>
    </section>
  )
}

function DataTab({ p, onSaved }: { p: Profile; onSaved: (p: Profile) => void }) {
  const { updateUser } = useAuth()
  const [firstName, setFirstName] = useState(p.account.firstName)
  const [lastName, setLastName] = useState(p.account.lastName)
  const [phone, setPhone] = useState(p.customer.phone ?? '')
  const s = useSave()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    s.run(async () => {
      const r = await api.patch<Profile>('/portal/profile', { firstName, lastName, phone })
      updateUser({ firstName: r.data.account.firstName, lastName: r.data.account.lastName }) // las iniciales de la cabecera
      onSaved(r.data)
    })
  }
  return (
    <>
      <div className="tiles small">
        <Link className="tile" to="/portal/reparaciones"><span className="n">{p.counts.openRepairs}</span><span className="l">Reparaciones abiertas ({p.counts.repairs} en total)</span></Link>
        <Link className="tile" to="?tab=herramientas"><span className="n">{p.counts.tools}</span><span className="l">Herramientas registradas</span></Link>
        <Link className="tile" to="?tab=direcciones"><span className="n">{p.counts.addresses}</span><span className="l">Direcciones guardadas</span></Link>
      </div>
      <form className="panel grid2" onSubmit={submit}>
        <label>Nombre<input value={firstName} onChange={(e) => setFirstName(e.target.value)} required maxLength={80} autoComplete="given-name" aria-invalid={!!s.fields.firstName} />{s.fields.firstName && <small className="error">{s.fields.firstName}</small>}</label>
        <label>Apellidos<input value={lastName} onChange={(e) => setLastName(e.target.value)} required maxLength={80} autoComplete="family-name" aria-invalid={!!s.fields.lastName} />{s.fields.lastName && <small className="error">{s.fields.lastName}</small>}</label>
        <label>Teléfono de contacto<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} autoComplete="tel" /></label>
        <label>Email de acceso<input value={p.account.email} readOnly aria-readonly="true" /><small>Es su usuario y lo que vincula su cuenta con sus reparaciones. Para cambiarlo, contacte con el taller.</small></label>
        {s.error && !Object.keys(s.fields).length && <p className="error">{s.error.message}</p>}
        <div className="row">
          <button disabled={s.busy}>Guardar cambios</button>
          {s.msg && <span className="ok" role="status">{s.msg}</span>}
          <small className="muted">Cliente desde el {new Date(p.customer.since).toLocaleDateString()}</small>
        </div>
      </form>
    </>
  )
}

function FiscalTab({ p, onSaved, reload }: { p: Profile; onSaved: (p: Profile) => void; reload: () => void }) {
  const [name, setName] = useState(p.customer.name)
  const [taxId, setTaxId] = useState(p.customer.taxId ?? '')
  const [addresses, setAddresses] = useState<Address[] | null>(null)
  const s = useSave()
  const a = useSave()
  useEffect(() => { api.get<Address[]>('/portal/addresses').then((r) => setAddresses(r.data)).catch(() => setAddresses([])) }, [p.fiscalAddress?.id])

  const submit = (e: FormEvent) => { e.preventDefault(); s.run(async () => { onSaved((await api.patch<Profile>('/portal/profile', { name, taxId })).data) }) }
  const chooseFiscal = (id: string) => a.run(async () => {
    if (id) await api.patch(`/portal/addresses/${id}`, { isFiscal: true })
    else if (p.fiscalAddress) await api.patch(`/portal/addresses/${p.fiscalAddress.id}`, { isFiscal: false })
    reload()
  }, 'Domicilio fiscal actualizado.')

  return (
    <>
      <form className="panel grid2" onSubmit={submit}>
        <label className="span2">Nombre o razón social<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={150} autoComplete="organization" aria-invalid={!!s.fields.name} />{s.fields.name && <small className="error">{s.fields.name}</small>}</label>
        <label>NIF / NIE / CIF<input value={taxId} onChange={(e) => setTaxId(e.target.value)} maxLength={30} placeholder="12345678Z, X1234567L, B12345674…" aria-invalid={!!s.fields.taxId || s.error?.code === 'DUPLICATE_TAXID'} />
          {s.fields.taxId ? <small className="error">{s.fields.taxId}</small> : <small>Con la letra o el dígito final. Déjelo vacío si no desea indicarlo.</small>}
        </label>
        {s.error && !Object.keys(s.fields).length && <p className="error span2">{s.error.message}</p>}
        <div className="row span2"><button disabled={s.busy}>Guardar datos fiscales</button>{s.msg && <span className="ok" role="status">{s.msg}</span>}</div>
      </form>

      <h2>Domicilio fiscal</h2>
      <div className="panel">
        {addresses === null ? <Loading compact /> : addresses.length === 0 ? (
          <p className="muted">Aún no tiene direcciones. <Link to="?tab=direcciones">Agregue una</Link> y márquela como domicilio fiscal.</p>
        ) : (
          <>
            <label>Domicilio fiscal
              <select value={p.fiscalAddress?.id ?? ''} onChange={(e) => chooseFiscal(e.target.value)} disabled={a.busy}>
                <option value="">Sin domicilio fiscal</option>
                {addresses.map((x) => <option key={x.id} value={x.id}>{x.label ? `${x.label} · ` : ''}{formatAddress(x)}</option>)}
              </select>
            </label>
            {p.fiscalAddress && <p className="muted">{formatAddress(p.fiscalAddress)}</p>}
            <p className="muted">Para cambiar sus datos o agregar otro domicilio, vaya a <Link to="?tab=direcciones">Direcciones</Link>.</p>
          </>
        )}
        {a.msg && <p className="ok" role="status">{a.msg}</p>}
        {a.error && <p className="error">{a.error.message}</p>}
      </div>
    </>
  )
}

function SecurityTab() {
  const { user, logout } = useAuth()
  const s = useSave()
  const [sent, setSent] = useState('')
  if (!user) return null
  return (
    <>
      <div className="panel">
        <h3>Contraseña</h3>
        <p>Para cambiarla le enviamos un correo con un enlace seguro, válido durante una hora.</p>
        <div className="row">
          <button disabled={s.busy} onClick={() => s.run(async () => { setSent((await api.post<{ message: string }>('/auth/forgot-password', { email: user.email })).data.message) }, '')}>Enviar enlace para cambiar la contraseña</button>
        </div>
        {sent && <p className="ok" role="status">{sent}</p>}
        {s.error && <p className="error">{s.error.message}</p>}
      </div>
      <div className="row"><button className="danger" onClick={logout}>Cerrar sesión</button></div>
    </>
  )
}
