import { getBusiness, getValue } from './settings.js';

/** Cómo llega la herramienta al taller (RN-41). */
export const DELIVERY_METHODS = ['PICKUP', 'TRANSPORT', 'SHOP'] as const;
export type DeliveryMethod = (typeof DELIVERY_METHODS)[number];

/** Una dirección tal como se guarda en un pedido: copia, no referencia a la libreta del cliente. */
export type AddressSnapshot = {
  label?: string | null; line1: string; line2?: string | null
  postalCode?: string | null; city?: string | null; province?: string | null; notes?: string | null
};

type AddressLike = AddressSnapshot & { id?: number; customerId?: number; isDefault?: boolean };

/** Solo los campos de la dirección (sin id ni dueño): lo que se congela en el pedido. */
export function snapshotOf(a: AddressLike): AddressSnapshot {
  return { label: a.label ?? null, line1: a.line1, line2: a.line2 ?? null, postalCode: a.postalCode ?? null, city: a.city ?? null, province: a.province ?? null, notes: a.notes ?? null };
}

/** «C/ Colón 12, 2.º B, 46004 Valencia (Valencia)». Las direcciones antiguas traen todo en la primera línea: se muestran tal cual. */
export function formatAddress(a: AddressSnapshot | null | undefined): string {
  if (!a) return '';
  const place = [a.postalCode, a.city].filter(Boolean).join(' ');
  const base = [a.line1, a.line2, place].filter(Boolean).join(', ');
  return a.province && a.province !== a.city ? `${base} (${a.province})` : base;
}

/** Lo que el cliente necesita saber para hacernos llegar la herramienta sin recogida: dirección del taller y servicio de transporte. */
export async function getShopInfo() {
  const b = await getBusiness();
  return { name: b.name, address: b.address, phone: b.phone, transportInfo: await getValue('pickup.transportInfo') };
}

export type DeliveryView = { method: DeliveryMethod; addressText: string | null };
export type ShopInfo = Awaited<ReturnType<typeof getShopInfo>>;
export type DeliveryMail = DeliveryView & { shop: ShopInfo };

/** Entrega + datos del taller: lo que necesita una plantilla de correo para explicar cómo hacer llegar la herramienta. */
export async function deliveryMail(method: DeliveryMethod, pickupAddress: unknown): Promise<DeliveryMail> {
  return { ...deliveryView(method, pickupAddress), shop: await getShopInfo() };
}

/** Resumen de la entrega de un pedido para mostrar en pantallas y correos. */
export function deliveryView(method: DeliveryMethod, pickupAddress: unknown): DeliveryView {
  const snap = pickupAddress && typeof pickupAddress === 'object' ? (pickupAddress as AddressSnapshot) : null;
  return { method, addressText: method === 'PICKUP' && snap ? formatAddress(snap) : null };
}
