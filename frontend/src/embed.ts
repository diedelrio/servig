import { useEffect } from 'react'

/** ¿La página está dentro de un iframe (p. ej. el formulario de la web del taller)? */
export const isEmbedded = () => { try { return window.self !== window.top } catch { return true } }

/**
 * Modo incrustado: marca la página (CSS sin márgenes ni sombras) y avisa a la web que la contiene de la altura del
 * contenido, para que ajuste el iframe sin barra de desplazamiento propia. El mensaje solo lleva un número.
 *   window.addEventListener('message', (e) => { if (e.origin === 'https://app…' && e.data?.type === 'servig:resize') iframe.style.height = e.data.height + 'px' })
 */
export function useEmbedded() {
  const embedded = isEmbedded()
  useEffect(() => {
    if (!embedded) return
    document.documentElement.classList.add('embedded')
    const root = document.getElementById('root')
    const post = () => window.parent.postMessage({ type: 'servig:resize', height: Math.ceil(root?.getBoundingClientRect().height ?? 0) }, '*')
    const obs = new ResizeObserver(post)
    if (root) obs.observe(root)
    post()
    return () => { obs.disconnect(); document.documentElement.classList.remove('embedded') }
  }, [embedded])
  return embedded
}
