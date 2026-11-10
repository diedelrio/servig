export type CatalogKind = 'parts' | 'products'
export type CatalogItem = {
  id: number; brandName: string; price: string | null; active: boolean
  material?: string; nameEs?: string; code?: string; name?: string
  stock: { onHand: number; reserved: number; available: number; orderUnit?: number }
}
export const itemCode = (i: CatalogItem) => i.material ?? i.code ?? ''
export const itemName = (i: CatalogItem) => i.nameEs ?? i.name ?? ''
export const eur = (n: number | string) => `${Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`
