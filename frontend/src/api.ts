import axios, { AxiosError } from 'axios'
import { beginActivity, endActivity } from './activity'

declare module 'axios' {
  interface AxiosRequestConfig {
    /** No activa el spinner global: para consultas en segundo plano (autocompletado, sondeos, búsqueda al escribir). */
    silent?: boolean
    /** Interno: id de la actividad que representa esta petición (se conserva en los reintentos). */
    _activityId?: number
  }
}

export type User = { id: number; email: string; firstName: string; lastName: string; role: string; permissions: string[]; customerId: number | null }

export const api = axios.create({ baseURL: '/api', withCredentials: true })

let accessToken: string | null = null
export const setAccessToken = (t: string | null) => { accessToken = t }

api.interceptors.request.use((cfg) => {
  if (accessToken) cfg.headers.Authorization = `Bearer ${accessToken}`
  return cfg
})

// Un solo refresh a la vez: el refresh token rota, dos en paralelo cerrarían la sesión.
type Session = { accessToken: string; user: User }
let refreshing: Promise<Session> | null = null
export const refreshSession = () =>
  (refreshing ??= api.post<Session>('/auth/refresh', undefined, { silent: true }).then((r) => {
    setAccessToken(r.data.accessToken)
    return r.data
  }).finally(() => { refreshing = null }))

api.interceptors.response.use(undefined, async (err: AxiosError) => {
  const cfg = err.config as (typeof err.config & { _retry?: boolean }) | undefined
  if (err.response?.status === 401 && cfg && !cfg._retry && !cfg.url?.startsWith('/auth/')) {
    cfg._retry = true
    try {
      await refreshSession()
      return api(cfg)
    } catch { /* sin sesión: cae al rechazo original */ }
  }
  return Promise.reject(err)
})

// Actividad de red → spinner global (Spinner.tsx). Cada petición cuenta una sola vez aunque el interceptor de arriba la reintente tras
// renovar la sesión (el id viaja en la configuración) y se cierra siempre, con éxito o con error. Cerrar dos veces no hace nada.
api.interceptors.request.use((cfg) => {
  if (!cfg.silent && cfg._activityId === undefined) cfg._activityId = beginActivity(/^(get|head)$/i.test(cfg.method ?? 'get') ? 'read' : 'write')
  return cfg
})
const finish = (cfg?: { _activityId?: number }) => { if (cfg?._activityId !== undefined) endActivity(cfg._activityId) }
api.interceptors.response.use(
  (res) => { finish(res.config); return res },
  (err: AxiosError) => { finish(err.config); return Promise.reject(err) },
)

/** `data` trae información extra de algunos errores (p. ej. los clientes parecidos de un 409 DUPLICATE_CANDIDATES). */
export type ApiError = { message: string; code?: string; fields: Record<string, string>; data?: unknown }
export function apiError(e: unknown): ApiError {
  const d = (e as AxiosError<{ error?: string; code?: string; details?: { field: string; message: string }[]; data?: unknown }>).response?.data
  const fields: Record<string, string> = {}
  d?.details?.forEach((x) => { fields[x.field] ??= x.message })
  return { message: d?.error ?? 'No se pudo conectar con el servidor', code: d?.code, fields, data: d?.data }
}
