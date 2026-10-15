import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import type { AddressDraft, ShopInfo } from './address'

type PostalInfo = { postalCode: string; province: string; cities: string[] }

/**
 * Campos de una dirección (controlados). Calle, código postal y localidad son obligatorios; el resto, opcional.
 * `errors` trae los mensajes del servidor por nombre de campo (line1, postalCode, city…).
 */
export function AddressFields({ value, onChange, errors = {}, withLabel = true }: {
  value: AddressDraft; onChange: (next: AddressDraft) => void; errors?: Record<string, string>; withLabel?: boolean
}) {
  const set = (k: keyof AddressDraft) => (e: { target: { value: string } }) => onChange({ ...value, [k]: e.target.value })

  // Autocompletado por código postal (España): la provincia sale siempre; la localidad, si el código sirve a un solo municipio.
  // Solo se pisa lo que está vacío o lo que se rellenó solo antes: lo que la persona escribió a mano se respeta.
  const [found, setFound] = useState<{ code: string; cities: string[] } | null>(null)
  const auto = useRef({ city: '', province: '' })
  const latest = useRef({ value, onChange })
  useEffect(() => { latest.current = { value, onChange } })
  const code = value.postalCode.trim()
  const cities = found && found.code === code ? found.cities : [] // se deriva: si el código cambia, la lista anterior deja de valer
  useEffect(() => {
    if (!/^[0-9]{5}$/.test(code)) return
    let stale = false
    const t = setTimeout(() => {
      api.get<PostalInfo>(`/public/postal-codes/${code}`, { silent: true }).then((r) => {
        if (stale) return
        setFound({ code, cities: r.data.cities })
        const { value: v, onChange: change } = latest.current
        const next = { ...v }
        // Un valor que ya coincide con lo que se sugeriría (p. ej. al editar una dirección guardada) cuenta como automático: si cambia el código, se actualiza.
        if (next.province === r.data.province) auto.current.province = next.province
        if (r.data.cities.length === 1 && next.city === r.data.cities[0]) auto.current.city = next.city
        if (!next.province || next.province === auto.current.province) { next.province = r.data.province; auto.current.province = r.data.province }
        if (r.data.cities.length === 1 && (!next.city || next.city === auto.current.city)) { next.city = r.data.cities[0]; auto.current.city = r.data.cities[0] }
        // El código cambió y la localidad que se había rellenado sola ya no corresponde: se vacía en vez de dejar una equivocada.
        else if (r.data.cities.length !== 1 && next.city && next.city === auto.current.city) { next.city = ''; auto.current.city = '' }
        if (next.province !== v.province || next.city !== v.city) change(next)
      }).catch(() => {}) // código inexistente o sin red: no pasa nada, se escribe a mano
    }, 250)
    return () => { stale = true; clearTimeout(t) }
  }, [code])
  const err = (k: string) => errors[k] && <small className="error">{errors[k]}</small>
  return (
    <div className="addr-grid">
      {withLabel && (
        <label className="span2">Nombre de la dirección (opcional)
          <input value={value.label} onChange={set('label')} maxLength={60} placeholder="Casa, Taller, Obra…" />
        </label>
      )}
      <label className="span2">Calle y número
        <input value={value.line1} onChange={set('line1')} required minLength={3} maxLength={200} autoComplete="address-line1" aria-invalid={!!errors.line1} />
        {err('line1')}
      </label>
      <label className="span2">Piso, puerta, escalera, nave… (opcional)
        <input value={value.line2} onChange={set('line2')} maxLength={120} autoComplete="address-line2" />
      </label>
      <label>Código postal
        <input value={value.postalCode} onChange={set('postalCode')} required maxLength={10} autoComplete="postal-code" inputMode="numeric" aria-invalid={!!errors.postalCode} />
        {err('postalCode')}
      </label>
      <label>Localidad
        <input value={value.city} onChange={set('city')} required minLength={2} maxLength={100} autoComplete="address-level2" aria-invalid={!!errors.city} />
        {err('city')}
      </label>
      {cities.length > 1 && (
        <p className="span2 muted postal-hint">Este código postal corresponde a varios municipios; toque el suyo: {cities.map((c) => (
          <button type="button" className="link" key={c} onClick={() => { auto.current.city = ''; onChange({ ...value, city: c }) }}>{c}</button>
        ))}</p>
      )}
      <label className="span2">Provincia (opcional)
        <input value={value.province} onChange={set('province')} maxLength={80} autoComplete="address-level1" />
      </label>
      <label className="span2">Indicaciones para la recogida (opcional)
        <textarea value={value.notes} onChange={set('notes')} rows={2} maxLength={300} placeholder="Horario, persona de contacto, cómo llegar…" />
      </label>
    </div>
  )
}

/** Qué hacer si no se pide recogida: servicio de transporte recomendado y dirección del taller. */
export function ShopInfoBox({ shop }: { shop: ShopInfo | null }) {
  if (!shop) return null
  return (
    <div className="info-box">
      {shop.transportInfo && <p><b>Servicio de transporte:</b> {shop.transportInfo}</p>}
      {shop.address && <p><b>Dirección del taller:</b> {shop.address}{shop.phone && ` · Tel. ${shop.phone}`}</p>}
    </div>
  )
}
