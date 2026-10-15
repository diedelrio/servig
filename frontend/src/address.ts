import { useEffect, useState } from 'react'
import { api } from './api'

/** Dirección de la libreta de un cliente (RN-42). */
export type Address = {
  id: number; label: string | null; line1: string; line2: string | null
  postalCode: string | null; city: string | null; province: string | null; notes: string | null; isDefault: boolean; isFiscal: boolean
}
/** Lo que se edita en un formulario (todo texto, '' = vacío). */
export type AddressDraft = { label: string; line1: string; line2: string; postalCode: string; city: string; province: string; notes: string }
export const EMPTY_ADDRESS: AddressDraft = { label: '', line1: '', line2: '', postalCode: '', city: '', province: '', notes: '' }

export const draftOf = (a: Partial<Address> | null | undefined): AddressDraft => ({
  label: a?.label ?? '', line1: a?.line1 ?? '', line2: a?.line2 ?? '', postalCode: a?.postalCode ?? '', city: a?.city ?? '', province: a?.province ?? '', notes: a?.notes ?? '',
})
/** Lo que se envía al servidor: sin los campos opcionales vacíos. */
export const addressPayload = (d: AddressDraft) => Object.fromEntries(Object.entries(d).filter(([, v]) => v.trim() !== '')) as Partial<AddressDraft>

/** Cómo llega la herramienta al taller (RN-41). */
export type DeliveryMethod = 'PICKUP' | 'TRANSPORT' | 'SHOP'
export const DELIVERY_LABEL: Record<DeliveryMethod, string> = {
  PICKUP: 'Recogida a domicilio', TRANSPORT: 'La envía por transporte', SHOP: 'La lleva al taller',
}
export type Delivery = { method: DeliveryMethod; addressText: string | null }

type AddressLike = { line1: string; line2?: string | null; postalCode?: string | null; city?: string | null; province?: string | null } | null | undefined
/** «C/ Colón 12, 3.º B, 46004 Valencia (Valencia)». Igual que en el servidor; las direcciones antiguas traen todo en la primera línea. */
export function formatAddress(a: AddressLike): string {
  if (!a) return ''
  const place = [a.postalCode, a.city].filter(Boolean).join(' ')
  const base = [a.line1, a.line2, place].filter(Boolean).join(', ')
  return a.province && a.province !== a.city ? `${base} (${a.province})` : base
}

/** Dirección del taller y servicio de transporte (para quien no pide recogida). `path` es la ruta pública o la del portal. */
export type ShopInfo = { name: string; address: string; phone: string; transportInfo: string }
export function useShopInfo(path: '/public/shop' | '/portal/shop') {
  const [shop, setShop] = useState<ShopInfo | null>(null)
  useEffect(() => { api.get<ShopInfo>(path, { silent: true }).then((r) => setShop(r.data)).catch(() => {}) }, [path])
  return shop
}
