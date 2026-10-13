import { useState } from 'react'

/** Preferencia de apariencia: automática (sigue al sistema), clara u oscura. Se guarda solo en este navegador. */
export type ThemePref = 'auto' | 'light' | 'dark'
const KEY = 'theme'

export function readThemePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'light' || v === 'dark' ? v : 'auto'
  } catch { return 'auto' }
}

/** Aplica y guarda la preferencia. Los colores los resuelve el CSS por el atributo data-theme (ver index.css). */
export function setThemePref(p: ThemePref) {
  const root = document.documentElement
  if (p === 'auto') root.removeAttribute('data-theme')
  else root.setAttribute('data-theme', p)
  try {
    if (p === 'auto') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, p)
  } catch { /* sin almacenamiento: vale para esta visita */ }
}

export function useThemePref(): [ThemePref, (p: ThemePref) => void] {
  const [pref, set] = useState<ThemePref>(readThemePref)
  return [pref, (p) => { setThemePref(p); set(p) }]
}
