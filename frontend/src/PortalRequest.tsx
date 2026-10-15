import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, apiError, type ApiError } from './api'
import { ToolForm } from './ToolForm'
import { AddressFields, ShopInfoBox } from './AddressFields'
import { addressPayload, EMPTY_ADDRESS, formatAddress, useShopInfo, type Address, type AddressDraft, type DeliveryMethod } from './address'
import { Loading } from './Spinner'

type MyTool = { id: number; type: string; brand: string; model: string; serialNumber: string | null }

/**
 * El cliente pide una reparación nueva: elige una de sus herramientas (o da de alta otra), cuenta la avería y confirma cómo nos la
 * hace llegar (RN-41): que la recojan en una de sus direcciones, enviarla con un transporte o llevarla al taller.
 */
export default function PortalRequest() {
  const nav = useNavigate()
  const preselect = useSearchParams()[0].get('tool') ?? '' // desde «Mis herramientas» del perfil
  const [tools, setTools] = useState<MyTool[] | null>(null)
  const [toolId, setToolId] = useState('')
  const [adding, setAdding] = useState(false)
  const [fault, setFault] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const [toolError, setToolError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)
  // Entrega: sin opción preseleccionada, para que el cliente la confirme a propósito.
  const [addresses, setAddresses] = useState<Address[]>([])
  const [method, setMethod] = useState<DeliveryMethod | ''>('')
  const [addrChoice, setAddrChoice] = useState('') // id de una dirección guardada, o 'new'
  const [draft, setDraft] = useState<AddressDraft>(EMPTY_ADDRESS)
  const [addrErrors, setAddrErrors] = useState<Record<string, string>>({})
  const shop = useShopInfo('/portal/shop')

  const load = useCallback(() => {
    api.get<MyTool[]>('/portal/tools').then((r) => { setTools(r.data); if (!r.data.length) setAdding(true); else if (preselect && r.data.some((t) => String(t.id) === preselect)) setToolId(preselect) }).catch((e) => setError(apiError(e).message))
    api.get<Address[]>('/portal/addresses').then((r) => setAddresses(r.data)).catch(() => {})
  }, [preselect])
  useEffect(load, [load])

  const addTool = async (d: Record<string, FormDataEntryValue | number>) => {
    setToolError(null)
    try {
      const body = Object.fromEntries(Object.entries(d).filter(([, v]) => v !== ''))
      const r = await api.post<MyTool>('/portal/tools', body)
      setTools((t) => [...(t ?? []), r.data]); setToolId(String(r.data.id)); setAdding(false)
    } catch (e) { setToolError(apiError(e)) }
  }

  const chooseMethod = (m: DeliveryMethod) => {
    setMethod(m)
    // Al pedir recogida se propone la dirección predeterminada (el cliente la confirma o elige otra); sin direcciones, se pide una.
    if (m === 'PICKUP' && !addrChoice) setAddrChoice(String((addresses.find((a) => a.isDefault) ?? addresses[0])?.id ?? 'new'))
  }

  const ready = !!toolId && fault.trim().length >= 3 && !!method && (method !== 'PICKUP' || !!addrChoice)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError(''); setAddrErrors({}); setBusy(true)
    try {
      const delivery = method === 'PICKUP' ? (addrChoice === 'new' ? { address: addressPayload(draft) } : { addressId: Number(addrChoice) }) : {}
      const r = await api.post<{ id: number }>('/portal/repairs', {
        toolId: Number(toolId), declaredFault: fault, ...(notes.trim() ? { notes } : {}), deliveryMethod: method, ...delivery,
      })
      nav(`/portal/repairs/${r.data.id}`)
    } catch (err) {
      const apiErr = apiError(err)
      setError(Object.keys(apiErr.fields).length ? 'Revise los datos marcados.' : apiErr.message)
      setAddrErrors(Object.fromEntries(Object.entries(apiErr.fields).filter(([k]) => k.startsWith('address.')).map(([k, v]) => [k.slice('address.'.length), v])))
    } finally { setBusy(false) }
  }

  if (!tools) return <section><h1>Pedir una reparación</h1>{error ? <p className="error">{error}</p> : <Loading />}</section>
  return (
    <section>
      <h1>Pedir una reparación</h1>
      <p className="muted">Cuéntenos qué le pasa a su herramienta y díganos cómo nos la hace llegar. No se repara nada sin su aprobación del presupuesto.</p>

      <h2>1. Herramienta</h2>
      {adding ? (
        <>
          <ToolForm catalogPath="/portal/catalogs" error={toolError} onSubmit={addTool} onCancel={() => setAdding(false)} />
        </>
      ) : (
        <div className="row">
          <select value={toolId} onChange={(e) => setToolId(e.target.value)} aria-label="Herramienta">
            <option value="">Elija una de sus herramientas…</option>
            {tools.map((t) => <option key={t.id} value={t.id}>{t.type} {t.brand} {t.model}{t.serialNumber ? ` · ${t.serialNumber}` : ''}</option>)}
          </select>
          <button type="button" className="link" onClick={() => { setAdding(true); setToolError(null) }}>Agregar otra herramienta</button>
        </div>
      )}

      <form onSubmit={submit}>
        <h2>2. ¿Qué le pasa?</h2>
        <label>Avería (obligatorio)
          <textarea rows={4} required minLength={3} maxLength={2000} value={fault} onChange={(e) => setFault(e.target.value)} placeholder="No enciende, hace ruido, pierde potencia…" />
        </label>
        <label>Observaciones
          <textarea rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Cuándo empezó, si cree que tiene garantía, etc." />
        </label>

        <h2>3. ¿Cómo nos hace llegar la herramienta?</h2>
        <div className="choices" role="radiogroup" aria-label="Cómo llega la herramienta">
          <label className={`choice${method === 'PICKUP' ? ' on' : ''}`}>
            <input type="radio" name="delivery" checked={method === 'PICKUP'} onChange={() => chooseMethod('PICKUP')} />
            <span><b>Que la recojan en mi dirección</b><small>Pasamos a buscarla; le llamaremos para acordar el día y la hora.</small></span>
          </label>
          {method === 'PICKUP' && (
            <div className="choice-body">
              {addresses.length > 0 && <p className="muted">¿Recogemos en esta dirección? Confírmela o elija otra.</p>}
              {addresses.map((a) => (
                <label key={a.id} className="radio">
                  <input type="radio" name="addr" checked={addrChoice === String(a.id)} onChange={() => setAddrChoice(String(a.id))} />
                  <span><b>{a.label || 'Dirección'}</b>{a.isDefault && ' (predeterminada)'} · {formatAddress(a)}{a.notes && <small className="muted"> · {a.notes}</small>}</span>
                </label>
              ))}
              {addresses.length > 0 && (
                <label className="radio"><input type="radio" name="addr" checked={addrChoice === 'new'} onChange={() => setAddrChoice('new')} /> <span>Otra dirección</span></label>
              )}
              {addrChoice === 'new' && (
                <>
                  <AddressFields value={draft} onChange={setDraft} errors={addrErrors} />
                  <p className="muted">Se guardará en sus direcciones para la próxima vez.</p>
                </>
              )}
            </div>
          )}

          <label className={`choice${method === 'TRANSPORT' ? ' on' : ''}`}>
            <input type="radio" name="delivery" checked={method === 'TRANSPORT'} onChange={() => chooseMethod('TRANSPORT')} />
            <span><b>La envío con un servicio de transporte</b><small>La manda usted y nosotros la recibimos en el taller.</small></span>
          </label>
          {method === 'TRANSPORT' && <div className="choice-body"><ShopInfoBox shop={shop} /></div>}

          <label className={`choice${method === 'SHOP' ? ' on' : ''}`}>
            <input type="radio" name="delivery" checked={method === 'SHOP'} onChange={() => chooseMethod('SHOP')} />
            <span><b>La llevo yo al taller</b><small>Se la recibimos en mostrador.</small></span>
          </label>
          {method === 'SHOP' && <div className="choice-body">{shop?.address ? <p><b>Dirección del taller:</b> {shop.address}{shop.phone && ` · Tel. ${shop.phone}`}</p> : <p className="muted">Le indicaremos la dirección del taller por correo.</p>}</div>}
        </div>

        {error && <p className="error">{error}</p>}
        <div className="row">
          <button disabled={busy || !ready}>Enviar solicitud</button>
          <Link to="/portal">Cancelar</Link>
        </div>
      </form>
    </section>
  )
}
