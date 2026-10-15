/**
 * Actividad de red de la aplicación: decide cuándo se ve el spinner global (ver Spinner.tsx).
 * Vive fuera de React para que los temporizadores no dependan de renders.
 *
 *  - «write» (POST/PUT/PATCH/DELETE: guardar, enviar, borrar): spinner centrado que bloquea la pantalla, para no repetir la acción.
 *  - «read» (GET: cargar datos): spinner discreto en una esquina, sin bloquear.
 *  Cada uno aparece solo si la operación tarda más de un umbral (así lo rápido no parpadea) y, una vez visible, se queda un mínimo.
 */
export type Kind = 'read' | 'write'
export type Activity = { busyWrite: boolean; busyRead: boolean }

const SHOW_AFTER: Record<Kind, number> = { write: 250, read: 600 } // ms antes de mostrarlo
const MIN_VISIBLE = 450 // ms mínimos una vez visible

const pending = new Map<number, Kind>()
let nextId = 1
let state: Activity = { busyWrite: false, busyRead: false }
const listeners = new Set<() => void>()
const timers: Partial<Record<Kind, ReturnType<typeof setTimeout>>> = {}
const shownAt: Record<Kind, number> = { read: 0, write: 0 }
const key = (k: Kind) => (k === 'write' ? 'busyWrite' : 'busyRead') as keyof Activity

const countOf = (k: Kind) => { let n = 0; for (const v of pending.values()) if (v === k) n++; return n }
const publish = (next: Activity) => {
  if (next.busyWrite === state.busyWrite && next.busyRead === state.busyRead) return
  state = next // objeto nuevo: useSyncExternalStore necesita una referencia estable entre cambios
  listeners.forEach((l) => l())
}
const clear = (k: Kind) => { if (timers[k]) { clearTimeout(timers[k]); timers[k] = undefined } }

function evaluate(k: Kind) {
  const visible = state[key(k)]
  if (countOf(k) > 0) {
    if (visible) clear(k) // volvió la actividad mientras esperaba para ocultarse: se queda
    else if (!timers[k]) {
      timers[k] = setTimeout(() => {
        timers[k] = undefined
        if (countOf(k) > 0) { shownAt[k] = Date.now(); publish({ ...state, [key(k)]: true }) }
      }, SHOW_AFTER[k])
    }
  } else if (!visible) {
    clear(k) // terminó antes del umbral: nunca llegó a mostrarse
  } else if (!timers[k]) {
    timers[k] = setTimeout(() => {
      timers[k] = undefined
      if (countOf(k) === 0) publish({ ...state, [key(k)]: false })
    }, Math.max(0, MIN_VISIBLE - (Date.now() - shownAt[k])))
  }
}

/** Anota que empezó una operación; devuelve su id para cerrarla con endActivity. */
export function beginActivity(kind: Kind): number {
  const id = nextId++
  pending.set(id, kind)
  evaluate(kind)
  return id
}

/** Cierra una operación. Es idempotente: cerrar dos veces el mismo id no hace nada. */
export function endActivity(id: number) {
  const kind = pending.get(id)
  if (!kind) return
  pending.delete(id)
  evaluate(kind)
}

export const getActivity = () => state
export function subscribeActivity(l: () => void) {
  listeners.add(l)
  return () => { listeners.delete(l) }
}
