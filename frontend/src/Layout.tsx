import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from './auth'
import { AdminShell } from './layout/AdminShell'
import { ClientShell } from './layout/ClientShell'
import { Loading } from './Spinner'

/**
 * Protege la ruta (sesión y, opcionalmente, un permiso o un rol) y aplica el marco del portal que corresponde:
 * el del cliente (CLIENTE) o el del taller (ADMIN, RECEPCION y TECNICO, con el menú filtrado por permisos).
 */
export function AppLayout({ permission, role, children }: { permission?: string; role?: string; children: ReactNode }) {
  const { user, loading, can } = useAuth()
  const { pathname, search } = useLocation()
  if (loading) return <Loading />
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(pathname + search)}`} replace />
  if (permission && !can(permission)) return <Navigate to="/" replace />
  if (role && user.role !== role) return <Navigate to="/" replace />
  return user.role === 'CLIENTE' ? <ClientShell>{children}</ClientShell> : <AdminShell>{children}</AdminShell>
}
