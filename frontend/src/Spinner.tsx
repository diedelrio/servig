import { useSyncExternalStore } from 'react'
import { getActivity, subscribeActivity } from './activity'

/** Spinner circular. Sin `label` es decorativo (el texto de al lado ya informa); con `label` lo anuncian los lectores de pantalla. */
export function Spinner({ size = 'md', label }: { size?: 'sm' | 'md' | 'lg'; label?: string }) {
  return <span className={`spinner ${size}`} role={label ? 'status' : undefined} aria-label={label} aria-hidden={label ? undefined : true} />
}

/** Marcador de «cargando» para pantallas y paneles que aún no tienen sus datos. `compact` para huecos pequeños. */
export function Loading({ text = 'Cargando…', compact = false }: { text?: string; compact?: boolean }) {
  return (
    <div className={`loading${compact ? ' compact' : ''}`} role="status" aria-live="polite">
      <Spinner size={compact ? 'md' : 'lg'} />
      <span>{text}</span>
    </div>
  )
}

/**
 * Indicador global de actividad (una sola vez en toda la aplicación, ver activity.ts):
 *  - guardar/enviar/borrar tarda → spinner centrado que bloquea la pantalla (evita pulsar dos veces);
 *  - cargar datos tarda → spinner discreto en una esquina, sin bloquear.
 */
export function ActivityIndicator() {
  const a = useSyncExternalStore(subscribeActivity, getActivity)
  if (a.busyWrite) {
    return (
      <div className="hud-backdrop" role="status" aria-live="polite" aria-busy="true">
        <div className="hud"><Spinner size="lg" /><span>Procesando…</span></div>
      </div>
    )
  }
  if (a.busyRead) {
    return (
      <div className="busy-pill" role="status" aria-live="polite" aria-busy="true">
        <Spinner size="md" />
        <span className="sr-only">Cargando…</span>
      </div>
    )
  }
  return null
}
