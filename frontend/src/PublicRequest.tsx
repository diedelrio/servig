import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { api, apiError, type ApiError } from './api'
import { useEmbedded } from './embed'
import { INVOICE_ACCEPT } from './invoiceApi'
import { AddressFields, ShopInfoBox } from './AddressFields'
import { addressPayload, EMPTY_ADDRESS, useShopInfo, type AddressDraft } from './address'
import { PublicCard } from './PublicPages'

type Catalogs = {
  brands: { id: number; name: string }[]
  types: { id: number; name: string }[]
  models: { id: number; name: string; brandId: number; toolTypeId: number }[]
}

const STEPS = ['Sus datos', 'Herramienta', '¿Qué le pasa?']
/** Paso en el que está cada campo del API: si el servidor rechaza uno, se vuelve a ese paso. */
const FIELD_STEP: Record<string, number> = { name: 0, email: 0, phone: 0, deliveryMethod: 0, pickupAddress: 0, modelId: 1, type: 1, brand: 1, model: 1, serialNumber: 1, inWarranty: 1, purchaseDate: 1, invoice: 1, declaredFault: 2, notes: 2 }

/** Tope de la factura en la web pública (lo mismo que comprueba el servidor). */
const INVOICE_MAX = 5 * 1024 * 1024
const today = () => new Date().toISOString().slice(0, 10)
const toBase64 = (f: File) => new Promise<string>((ok, fail) => {
  const r = new FileReader()
  r.onload = () => ok(String(r.result).split(',')[1] ?? '')
  r.onerror = () => fail(r.error)
  r.readAsDataURL(f)
})

const EMPTY = { name: '', email: '', phone: '', type: '', brand: '', model: '', serialNumber: '', declaredFault: '', notes: '' }
type Values = typeof EMPTY

/**
 * Solicitud desde la web en 3 pasos navegables (datos de contacto, herramienta, avería). Nada se registra hasta confirmar desde el
 * correo (así el email queda asociado a su dueño). Pensada también para ir dentro de un iframe de la web del taller (ver `embed.ts`).
 */
export default function PublicRequest() {
  const embedded = useEmbedded()
  const [step, setStep] = useState(0)
  const [reached, setReached] = useState(0) // paso más lejano al que ya llegó: los anteriores se pueden revisitar desde la barra
  const [v, setV] = useState<Values>(EMPTY)
  // Cómo llega la herramienta (RN-41): recogida a domicilio (con dirección) o la trae/envía el cliente.
  const [pickup, setPickup] = useState(false)
  const [addr, setAddr] = useState<AddressDraft>(EMPTY_ADDRESS)
  const [selfMethod, setSelfMethod] = useState<'SHOP' | 'TRANSPORT'>('SHOP')
  const shop = useShopInfo('/public/shop')
  const [cat, setCat] = useState<Catalogs | null>(null)
  const [brandId, setBrandId] = useState('')
  const [typeId, setTypeId] = useState('')
  const [modelId, setModelId] = useState('')
  const [free, setFree] = useState(false)
  const [inWarranty, setInWarranty] = useState(false)
  const [purchaseDate, setPurchaseDate] = useState('')
  const [invoice, setInvoice] = useState<File | null>(null)
  const [invoiceError, setInvoiceError] = useState('')
  const [error, setError] = useState<ApiError | null>(null)
  const [done, setDone] = useState('')
  const [busy, setBusy] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const focusHeading = useRef(false)

  useEffect(() => { api.get<Catalogs>('/public/catalogs').then((r) => { setCat(r.data); if (!r.data.models.length) setFree(true) }).catch(() => setFree(true)) }, [])
  useEffect(() => { if (focusHeading.current) { focusHeading.current = false; headingRef.current?.focus({ preventScroll: embedded }) } }, [step, embedded])

  const set = (k: keyof Values) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV((p) => ({ ...p, [k]: e.target.value }))
  const brandModels = cat?.models.filter((m) => String(m.brandId) === brandId) ?? []
  const types = cat?.types.filter((t) => brandModels.some((m) => m.toolTypeId === t.id)) ?? []
  const models = brandModels.filter((m) => String(m.toolTypeId) === typeId)
  const f = error?.fields ?? {}
  const addrErrors = Object.fromEntries(Object.entries(f).filter(([k]) => k.startsWith('pickupAddress.')).map(([k, m]) => [k.slice('pickupAddress.'.length), m]))

  const pickInvoice = (file: File | undefined) => {
    setInvoiceError('')
    if (!file) return setInvoice(null)
    if (!INVOICE_ACCEPT.split(',').includes(file.type)) return setInvoiceError('Formato no permitido (solo JPG, PNG, WebP o PDF)')
    if (file.size > INVOICE_MAX) return setInvoiceError('La factura supera el máximo de 5 MB')
    setInvoice(file)
  }

  /** Avanzar exige que el paso actual sea válido (solo hay montados los campos de ese paso); retroceder es libre. */
  const goTo = (n: number) => {
    if (n > step && !formRef.current?.reportValidity()) return
    if (n > step && step === 1 && inWarranty && !invoice) { setInvoiceError(invoiceError || 'Adjunte la copia de la factura'); return }
    focusHeading.current = true
    setStep(n); setReached((r) => Math.max(r, n))
  }

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (step < STEPS.length - 1) return goTo(step + 1) // Intro en un campo = «Siguiente»
    if (!e.currentTarget.reportValidity()) return
    setBusy(true); setError(null)
    const body: Record<string, unknown> = { ...v, website: String(new FormData(e.currentTarget).get('website') ?? '') }
    if (inWarranty && invoice) {
      body.inWarranty = true
      body.purchaseDate = purchaseDate
      try { body.invoice = { filename: invoice.name, data: await toBase64(invoice) } } catch { setBusy(false); setInvoiceError('No se pudo leer el archivo; vuelva a elegirlo'); setStep(1); return }
    }
    body.deliveryMethod = pickup ? 'PICKUP' : selfMethod
    if (pickup) body.pickupAddress = addressPayload(addr)
    if (!free) { delete body.type; delete body.brand; delete body.model; body.modelId = Number(modelId) }
    for (const k of Object.keys(body)) if (body[k] === '') delete body[k]
    try {
      setDone((await api.post<{ message: string }>('/public/requests', body)).data.message)
    } catch (err) {
      const apiErr = apiError(err)
      setError(apiErr)
      const bad = Object.keys(apiErr.fields).map((k) => FIELD_STEP[k.split('.')[0]]).filter((s) => s !== undefined)
      if (bad.length) { focusHeading.current = true; setStep(Math.min(...bad)) }
    } finally { setBusy(false) }
  }

  const extLink = embedded ? { target: '_blank', rel: 'noopener noreferrer' } : {}

  if (done) {
    return (
      <PublicCard title="Revise su correo">
        <p className="ok big" role="status">{done}</p>
        <p>Abra el mensaje y pulse <b>Confirmar mi solicitud</b>. Hasta entonces no se registra nada. Si no lo ve, mire en la carpeta de correo no deseado.</p>
        {!embedded && <p><Link to="/login">Ir al inicio</Link></p>}
      </PublicCard>
    )
  }
  return (
    <PublicCard title="Pedir una reparación">
      <p className="muted">No necesita crear una cuenta: le enviaremos un correo para confirmar la solicitud y para consultar su estado.</p>

      <ol className="stepper" aria-label="Pasos de la solicitud">
        {STEPS.map((t, i) => (
          <li key={t}>
            <button type="button" aria-current={i === step ? 'step' : undefined} disabled={i > reached} onClick={() => goTo(i)}>
              <span className="n" aria-hidden>{i < reached && i !== step ? '✓' : i + 1}</span>
              <span><span className="sr-only">Paso </span>{t}</span>
            </button>
          </li>
        ))}
      </ol>

      <form ref={formRef} onSubmit={submit}>
        <h2 ref={headingRef} tabIndex={-1} className="step-title">Paso {step + 1} de {STEPS.length}: {STEPS[step]}</h2>

        {step === 0 && (
          <>
            <p className="muted">Persona o empresa que trae la herramienta, y cómo podemos contactarla.</p>
            <label>Nombre o razón social<input name="name" value={v.name} onChange={set('name')} required maxLength={150} autoComplete="name" aria-invalid={!!f.name} />{f.name && <small className="error">{f.name}</small>}</label>
            <label>Email<input name="email" type="email" value={v.email} onChange={set('email')} required autoComplete="email" aria-invalid={!!f.email} />{f.email && <small className="error">{f.email}</small>}</label>
            <label>Teléfono de contacto<input name="phone" type="tel" value={v.phone} onChange={set('phone')} required maxLength={40} pattern="[+\d][\d\s\(\)\.\-]{5,39}" title="Solo números (puede llevar +, espacios o guiones), al menos 6" autoComplete="tel" aria-invalid={!!f.phone} />{f.phone && <small className="error">{f.phone}</small>}</label>
            <div className="delivery-box">
              <label className="switch-row">
                <input type="checkbox" role="switch" className="switch" checked={pickup} onChange={(e) => setPickup(e.target.checked)} />
                <span><b>¿Quiere que recojamos la herramienta?</b><small>Pasamos a buscarla por el domicilio que nos indique.</small></span>
              </label>
              {pickup ? (
                <>
                  <h3>Domicilio de recogida</h3>
                  <AddressFields value={addr} onChange={setAddr} errors={addrErrors} withLabel={false} />
                  {f.pickupAddress && <small className="error">{f.pickupAddress}</small>}
                </>
              ) : (
                <>
                  <p className="muted">Entonces nos la hace llegar usted. ¿Cómo?</p>
                  <div className="choice-row">
                    <label className="radio"><input type="radio" name="self" checked={selfMethod === 'SHOP'} onChange={() => setSelfMethod('SHOP')} /> La llevaré al taller</label>
                    <label className="radio"><input type="radio" name="self" checked={selfMethod === 'TRANSPORT'} onChange={() => setSelfMethod('TRANSPORT')} /> La enviaré con un servicio de transporte</label>
                  </div>
                  <ShopInfoBox shop={shop} />
                </>
              )}
            </div>
          </>
        )}

        {step === 1 && (
          <>
            {cat && !free ? (
              <>
                <label>Marca
                  <select value={brandId} required onChange={(e) => { setBrandId(e.target.value); setTypeId(''); setModelId('') }}>
                    <option value="">Elegir…</option>
                    {cat.brands.filter((b) => cat.models.some((m) => m.brandId === b.id)).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </label>
                <label>Tipo de herramienta
                  <select value={typeId} required disabled={!brandId} onChange={(e) => { setTypeId(e.target.value); setModelId('') }}>
                    <option value="">Elegir…</option>{types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </label>
                <label>Modelo
                  <select value={modelId} required disabled={!typeId} onChange={(e) => setModelId(e.target.value)}>
                    <option value="">Elegir…</option>{models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </select>
                  {f.modelId && <small className="error">{f.modelId}</small>}
                </label>
                <p className="muted">¿No está en la lista? <button type="button" className="link" onClick={() => setFree(true)}>Escribirlo a mano</button></p>
              </>
            ) : (
              <>
                <label>Tipo (taladro, amoladora…)<input name="type" value={v.type} onChange={set('type')} required maxLength={80} aria-invalid={!!f.type} />{f.type && <small className="error">{f.type}</small>}</label>
                <label>Marca<input name="brand" value={v.brand} onChange={set('brand')} required maxLength={80} aria-invalid={!!f.brand} />{f.brand && <small className="error">{f.brand}</small>}</label>
                <label>Modelo<input name="model" value={v.model} onChange={set('model')} required maxLength={80} aria-invalid={!!f.model} />{f.model && <small className="error">{f.model}</small>}</label>
                {cat?.models.length ? <p className="muted"><button type="button" className="link" onClick={() => setFree(false)}>Elegir del listado</button></p> : null}
              </>
            )}
            <label>Número de serie (opcional)<input name="serialNumber" value={v.serialNumber} onChange={set('serialNumber')} maxLength={80} /></label>

            <label className="check"><input type="checkbox" checked={inWarranty} onChange={(e) => setInWarranty(e.target.checked)} /> La herramienta está en garantía</label>
            {inWarranty && (
              <>
                <label>Fecha de compra<input name="purchaseDate" type="date" value={purchaseDate} onChange={(e) => setPurchaseDate(e.target.value)} required min="1990-01-01" max={today()} aria-invalid={!!f.purchaseDate} />{f.purchaseDate && <small className="error">{f.purchaseDate}</small>}</label>
                <div className="field">
                  <span className="field-label">Copia de la factura (JPG, PNG, WebP o PDF · máx. 5 MB)</span>
                  {invoice ? (
                    <p className="row">📎 {invoice.name} <small>({Math.max(1, Math.round(invoice.size / 1024))} KB)</small> <button type="button" className="link" onClick={() => { setInvoice(null); setInvoiceError('') }}>Quitar</button></p>
                  ) : (
                    <input type="file" accept={INVOICE_ACCEPT} aria-label="Copia de la factura" onChange={(e) => pickInvoice(e.target.files?.[0])} aria-invalid={!!(invoiceError || f.invoice)} />
                  )}
                  {(invoiceError || f.invoice) && <small className="error">{invoiceError || f.invoice}</small>}
                </div>
                <p className="callout">El personal del taller revisará la documentación enviada y validará con la marca si la garantía está en curso.</p>
              </>
            )}
          </>
        )}

        {step === 2 && (
          <>
            <label>Avería<textarea name="declaredFault" value={v.declaredFault} onChange={set('declaredFault')} rows={4} required minLength={3} maxLength={2000} placeholder="No enciende, hace ruido, pierde potencia…" aria-invalid={!!f.declaredFault} />{f.declaredFault && <small className="error">{f.declaredFault}</small>}</label>
            <label>Observaciones (opcional)<textarea name="notes" value={v.notes} onChange={set('notes')} rows={3} maxLength={2000} /></label>
            {/* Campo trampa contra robots: oculto para las personas. */}
            <input name="website" tabIndex={-1} autoComplete="off" aria-hidden style={{ position: 'absolute', left: '-9999px', width: 1, height: 1, opacity: 0 }} />
          </>
        )}

        {error && <p className="error" role="alert">{Object.keys(f).length ? 'Revise los campos marcados.' : error.message}</p>}
        <div className="row between wizard-nav">
          {step > 0 ? <button type="button" className="secondary" onClick={() => goTo(step - 1)}>← Atrás</button> : <span />}
          {step < STEPS.length - 1 ? <button>Siguiente →</button> : <button disabled={busy}>{busy ? 'Enviando…' : 'Enviar solicitud'}</button>}
        </div>
      </form>
      <p className="public-links"><Link to="/consulta" {...extLink}>Consultar una reparación</Link> · <Link to="/login" {...extLink}>Ya tengo cuenta</Link></p>
    </PublicCard>
  )
}
