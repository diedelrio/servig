import { api } from './api'

/** Descarga un archivo protegido por sesión (el enlace directo no llevaría el token). */
export async function downloadFile(url: string, filename: string) {
  const r = await api.get<Blob>(url, { responseType: 'blob' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(r.data)
  a.download = filename
  a.click()
  URL.revokeObjectURL(a.href)
}
