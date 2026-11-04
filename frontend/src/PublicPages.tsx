import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, apiError, type ApiError } from './api'
import { useBusinessName } from './businessName'
import { useEmbedded } from './embed'
import { type DeliveryMethod } from './address'
import { STATUS_LABEL, fmtDateTime } from './status'
import { Loading } from './Spinner'

/** Dentro de un iframe, los enlaces que salen del formulario abren en pestaña nueva (la web anfitriona no debe navegar a la app). */
const outside = (embedded: boolean) => (embedded ? { target: '_blank', rel: 'noopener noreferrer' } : {})

/** Marco de las páginas públicas (sin sesión): logo y nombre del taller. */
export function PublicCard({ title, children, xwide }: { title: string; children: ReactNode; xwide?: boolean }) {
  const name = useBusinessName()
  return (
    <main className={`card wide${xwide ? " xwide" : ""}`}>
      <div className="row brandrow" style={{ marginBottom: '0.5rem' }}>
        <img className="auth-logo" style={{ margin: 0 }} src="/favicon.svg" alt="" />
        <b>{name}</b>
      </div>
      <h1>{title}</h1>
      {children}
    </main>
  )
}

/** Qué falta para que el taller reciba la herramienta, según cómo llega (RN-41). */
function ArrivalHint({ method }: { method?: DeliveryMethod }) {
  if (method === 'PICKUP') return <>Nos pondremos en contacto con usted para <b>acordar la recogida</b> de la herramienta en el domicilio que indicó.</>
  if (method === 'TRANSPORT') return <>Envíe la herramienta con un <b>servicio de transporte</b>; los datos del taller le llegan por correo.</>
  return <><b>Traiga la herramienta al taller</b> para que la recibamos y la revisemos.</>
}

// ---------- Confirmación desde el correo ----------

export function PublicConfirm() {
  const token = useSearchParams()[0].get('token') ?? ''
  const [res, setRes] = useState<{ number: string; already: boolean; deliveryMethod?: DeliveryMethod } | null>(null)
  const [error, setError] = useState(token ? '' : 'Enlace incompleto.')
  const [busy, setBusy] = useState(false)
  const confirm = async () => {
    setBusy(true); setError('')
    try { setRes((await api.post<{ number: string; already: boolean; deliveryMethod?: DeliveryMethod }>('/public/requests/confirm', { token })).data) } catch (e) { setError(apiError(e).message) } finally { setBusy(false) }
  }
  if (res) {
    return (
      <PublicCard title={res.already ? 'Solicitud ya confirmada' : 'Solicitud registrada'}>
        <p className="ok big">Su número de resguardo es <b>{res.number}</b>.</p>
        <p>Le hemos enviado un correo con un enlace para consultar el estado. <ArrivalHint method={res.deliveryMethod} /></p>
        <p>Si crea su cuenta con este mismo correo verá todas sus reparaciones y podrá aprobar los presupuestos: <Link to="/register">Crear cuenta</Link></p>
      </PublicCard>
    )
  }
  return (
    <PublicCard title="Confirmar solicitud">
      <p>Pulse el botón para confirmar que usted pidió esta reparación.</p>
      {error && <p className="error">{error}</p>}
      <button disabled={busy || !token} onClick={confirm}>Confirmar mi solicitud</button>
    </PublicCard>
  )
}

// ---------- Consulta (sin cuenta) ----------

type Status = {
  deliveryMethod?: DeliveryMethod
  number: string; status: string; receivedAt: string; declaredFault: string; quoteWaiting: boolean; expiresAt: string
  tool: { type: string; brand: string; model: string }
  timeline: { status: string; at: string }[]
  business: { name: string; phone: string }
}

function StatusView({ token, embedded }: { token: string; embedded: boolean }) {
  const [s, setS] = useState<Status | null>(null)
  const [error, setError] = useState('')
  useEffect(() => { api.get<Status>(`/public/status/${encodeURIComponent(token)}`).then((r) => setS(r.data)).catch((e) => setError(apiError(e).message)) }, [token])
  if (error) return <PublicCard title="Consulta"><p className="error">{error}</p><p><Link to="/consulta">Pedir un enlace nuevo</Link></p></PublicCard>
  if (!s) return <PublicCard title="Consulta"><Loading /></PublicCard>
  return (
    <PublicCard title={`Reparación ${s.number}`}>
      <p><span className="badge big">{STATUS_LABEL[s.status] ?? s.status}</span></p>
      <p>{s.tool.type} {s.tool.brand} {s.tool.model}</p>
      <p className="muted">Avería indicada: {s.declaredFault}</p>
      {s.status === 'SOLICITADA' && <p className="callout"><ArrivalHint method={s.deliveryMethod} /></p>}
      {s.quoteWaiting && (
        <div className="callout">
          <p>Hay un <b>presupuesto esperando su respuesta</b>. Para verlo, aprobarlo o rechazarlo debe iniciar sesión con su usuario (si no tiene, cree la cuenta con este mismo correo).</p>
          <div className="row"><Link className="btn" to="/login" {...outside(embedded)}>Iniciar sesión</Link><Link to="/register" {...outside(embedded)}>Crear cuenta</Link></div>
        </div>
      )}
      <h2>Seguimiento</h2>
      <ol className="timeline">{s.timeline.map((t, i) => <li key={i}><b>{STATUS_LABEL[t.status] ?? t.status}</b> <small>{fmtDateTime(t.at)}</small></li>)}</ol>
      <p className="muted">{s.business.name}{s.business.phone && ` · ${s.business.phone}`}. Este enlace vence el {fmtDateTime(s.expiresAt)}.</p>
    </PublicCard>
  )
}

export function PublicLookup() {
  const embedded = useEmbedded()
  const token = useSearchParams()[0].get('token')
  const [error, setError] = useState<ApiError | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  if (token) return <StatusView token={token} embedded={embedded} />
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try { setMsg((await api.post<{ message: string }>('/public/lookup', Object.fromEntries(new FormData(e.currentTarget)))).data.message) } catch (err) { setError(apiError(err)) } finally { setBusy(false) }
  }
  return (
    <PublicCard title="Consultar una reparación">
      <p className="muted">Indique el número de resguardo y el correo con el que se registró. Le enviaremos un enlace temporal para ver el estado.</p>
      {msg ? <p className="ok big">{msg}</p> : (
        <form onSubmit={submit}>
          <label>Número de resguardo<input name="receipt" required maxLength={60} placeholder="REP-2026-000123" /></label>
          <label>Email<input name="email" type="email" required autoComplete="email" /></label>
          {error && <p className="error">{error.message}</p>}
          <div className="row wizard-nav actions-end"><button disabled={busy}>Enviarme el enlace</button></div>
        </form>
      )}
      <p className="public-links"><Link to="/solicitar" {...outside(embedded)}>Pedir una reparación</Link> · <Link to="/login" {...outside(embedded)}>Ya tengo cuenta</Link></p>
    </PublicCard>
  )
}
