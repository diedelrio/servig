import type { IconType } from 'react-icons'
import { FaClipboardList, FaFileExport, FaShoppingCart, FaUniversity, FaMoneyCheckAlt, FaCashRegister, FaFileInvoiceDollar, FaClipboardCheck, FaPlusCircle, FaCog, FaHome, FaBoxes, FaCubes, FaDollarSign, FaTruck, FaWarehouse, FaServer, FaSlidersH, FaTools, FaUserAlt, FaUsers, FaWrench } from 'react-icons/fa'
import { MdOutlineMarkEmailRead } from 'react-icons/md'

export type NavItem = {
  to: string
  label: string
  /** Etiqueta corta para la barra inferior móvil del cliente. */
  short?: string
  icon: IconType
  /** Solo activo en la ruta exacta (p. ej. Inicio, para que no quede activo en todo). */
  end?: boolean
  /** Prefijos extra que también marcan el ítem como activo (p. ej. el detalle de una reparación). */
  activeWhen?: string[]
  /** Permiso necesario para verlo (solo personal). */
  can?: string
}
export type NavGroup = { label: string; icon: IconType; prefixes: string[]; children: NavItem[] }
export const isGroup = (n: NavItem | NavGroup): n is NavGroup => 'children' in n

/** Portal del taller (ADMIN, RECEPCION, TECNICO). Cada ítem aparece solo si el usuario tiene el permiso. */
export const STAFF_NAV: (NavItem | NavGroup)[] = [
  // Taller: el trabajo del día a día.
  { to: '/', label: 'Inicio', icon: FaHome, end: true, can: 'dashboard:read' },
  { to: '/repairs', label: 'Reparaciones', icon: FaWrench, can: 'repair:read' },
  { to: '/customers', label: 'Clientes', icon: FaUsers, can: 'customer:read' },
  { to: '/despieces', label: 'Despieces', icon: FaCubes, can: 'repair:read' },
  // Almacén: lo que se vende y se repone.
  {
    label: 'Almacén', icon: FaWarehouse, prefixes: ['/admin/pricelist', '/admin/stock', '/admin/brand-orders'],
    children: [
      { to: '/admin/pricelist', label: 'Lista de precios', icon: FaDollarSign, can: 'pricelist:read' },
      { to: '/admin/stock', label: 'Stock', icon: FaWarehouse, can: 'stock:read' },
      { to: '/admin/brand-orders', label: 'Pedidos a marcas', icon: FaTruck, can: 'brandorder:read' },
    ],
  },
  // Finanzas: de lo que se factura y se cobra a lo que se compra, se paga y se entrega a la gestoría.
  {
    label: 'Finanzas', icon: FaFileInvoiceDollar, prefixes: ['/delivery-notes', '/invoices', '/payments', '/admin/sepa', '/admin/bank', '/admin/purchases', '/admin/accounting'],
    children: [
      { to: '/delivery-notes', label: 'Albaranes', icon: FaClipboardList, can: 'deliverynote:read' },
      { to: '/invoices', label: 'Facturas', icon: FaFileInvoiceDollar, can: 'invoice:read' },
      { to: '/payments', label: 'Cobros', icon: FaCashRegister, can: 'payment:read' },
      { to: '/admin/sepa', label: 'Remesas SEPA', icon: FaMoneyCheckAlt, can: 'sepa:read' },
      { to: '/admin/bank', label: 'Banco', icon: FaUniversity, can: 'bank:read' },
      { to: '/admin/purchases', label: 'Compras', icon: FaShoppingCart, can: 'purchase:read' },
      { to: '/admin/accounting', label: 'Gestoría', icon: FaFileExport, can: 'accounting:read' },
    ],
  },
  // Administración: personas y control del sistema.
  {
    label: 'Administración', icon: FaCog, prefixes: ['/admin/users', '/admin/emails', '/admin/audit'],
    children: [
      { to: '/admin/users', label: 'Usuarios', icon: FaUserAlt, can: 'user:read' },
      { to: '/admin/emails', label: 'Correos', icon: MdOutlineMarkEmailRead, can: 'emaillog:read' },
      { to: '/admin/audit', label: 'Auditoría', icon: FaClipboardCheck, can: 'audit:read' },
    ],
  },
  {
    label: 'Configuración', icon: FaSlidersH, prefixes: ['/config'],
    children: [
      { to: '/config/catalogs', label: 'Catálogos', icon: FaBoxes, can: 'settings:read' },
      { to: '/config/params', label: 'Parámetros', icon: FaSlidersH, can: 'settings:read' },
      { to: '/config/system', label: 'Sistema', icon: FaServer, can: 'settings:read' },
    ],
  },
]

/** Portal del cliente. */
export const CLIENT_NAV: NavItem[] = [
  { to: '/portal', label: 'Inicio', short: 'Inicio', icon: FaHome, end: true },
  { to: '/portal/reparaciones', label: 'Mis reparaciones', short: 'Reparaciones', icon: FaTools, activeWhen: ['/portal/reparaciones', '/portal/repairs'] },
  { to: '/portal/nueva', label: 'Nueva solicitud', short: 'Nueva', icon: FaPlusCircle },
  { to: '/portal/despiece', label: 'Despieces', short: 'Despiece', icon: FaCubes },
  { to: '/perfil', label: 'Mi perfil', short: 'Perfil', icon: FaUserAlt },
]

/** Filtra el menú del personal por permisos y descarta los grupos que quedan vacíos. */
export function visibleStaffNav(can: (p: string) => boolean): (NavItem | NavGroup)[] {
  const out: (NavItem | NavGroup)[] = []
  for (const n of STAFF_NAV) {
    if (isGroup(n)) {
      const children = n.children.filter((c) => !c.can || can(c.can))
      if (children.length) out.push({ ...n, children })
    } else if (!n.can || can(n.can)) {
      out.push(n)
    }
  }
  return out
}

/** Iniciales para el avatar: nombre + apellido; si no hay, la inicial del email; si no, «U». */
export function initials(u: { firstName?: string; lastName?: string; email?: string } | null | undefined) {
  const a = u?.firstName?.trim()[0]
  const b = u?.lastName?.trim()[0]
  if (a || b) return `${a ?? ''}${b ?? ''}`.toUpperCase()
  return (u?.email?.trim()[0] ?? 'U').toUpperCase()
}
