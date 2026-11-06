import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type ApiError } from './api'

/** Aviso de posibles clientes repetidos (RN-48): «buscar antes de crear». Se usa al dar de alta y al editar una ficha. */
export type Candidate = { id: number; name: string; taxId: string | null; email: string | null; phone: string | null; active: boolean; reasons: ('name' | 'phone' | 'email' | 'taxId')[] }

const REASON: Record<Candidate['reasons'][number], string> = { name: 'mismo nombre', phone: 'mismo teléfono', email: 'mismo email', taxId: 'mismo NIF' }

/** Los clientes parecidos que devolvió el servidor al rechazar un alta o un cambio. */
export const candidatesOf = (e: ApiError | null): Candidate[] | null =>
  e?.code === 'DUPLICATE_CANDIDATES' ? ((e.data as { candidates?: Candidate[] } | undefined)?.candidates ?? []) : null

/**
 * Consulta las coincidencias mientras se escribe (con una pausa para no consultar en cada letra) y guarda la decisión de la persona:
 * «es otro cliente» + el motivo. Con `original` solo se comparan los datos que cambian respecto a la ficha abierta.
 */
export function useDuplicates(excludeId?: number) {
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const [confirm, setConfirm] = useState(false)
  const [reason, setReason] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const check = useCallback((form: HTMLFormElement, original?: { name?: string | null; phone?: string | null; email?: string | null }) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      const fd = new FormData(form)
      const params: Record<string, string> = {}
      for (const k of ['name', 'phone', 'email', 'taxId'] as const) {
        const v = String(fd.get(k) ?? '').trim()
        if (v && (!original || k === 'taxId' || v !== (original[k as 'name' | 'phone' | 'email'] ?? ''))) params[k] = v
      }
      if (original) delete params.taxId // el NIF repetido lo rechaza la base de datos
      if (excludeId) params.excludeId = String(excludeId)
      if (!Object.keys(params).filter((k) => k !== 'excludeId').length) { setCandidates([]); return }
      api.get<Candidate[]>('/customers/duplicates', { params, silent: true }).then((r) => setCandidates(r.data)).catch(() => setCandidates([]))
    }, 450)
  }, [excludeId])

  return {
    candidates, setCandidates, confirm, setConfirm, reason, setReason, check,
    /** Lo que se añade al guardar: pide el aviso al servidor y, si la persona confirmó, su motivo. */
    decision: () => ({ checkDuplicates: true, ...(confirm ? { confirmDuplicate: true, duplicateReason: reason.trim() } : {}) }),
    reset: () => { setCandidates([]); setConfirm(false); setReason('') },
  }
}

export function DuplicateWarning({ d }: { d: ReturnType<typeof useDuplicates> }) {
  if (!d.candidates.length) return null
  return (
    <div className="callout dup-box" role="alert">
      <b>Posibles coincidencias: ¿es alguno de estos clientes?</b>
      <ul>
        {d.candidates.map((c) => (
          <li key={c.id}>
            <Link to={`/customers/${c.id}`} target="_blank" rel="noopener noreferrer">{c.name}</Link>{' '}
            <small>({[c.taxId, c.email, c.phone].filter(Boolean).join(' · ') || 'sin más datos'}) — {c.reasons.map((r) => REASON[r]).join(', ')}</small>
            {!c.active && <> <span className="badge disabled">Inactivo</span></>}
          </li>
        ))}
      </ul>
      <label className="check"><input type="checkbox" checked={d.confirm} onChange={(e) => d.setConfirm(e.target.checked)} /> No es ninguno: es un cliente distinto y quiero guardarlo igualmente</label>
      {d.confirm && (
        <label>Motivo (queda anotado)
          <input value={d.reason} onChange={(e) => d.setReason(e.target.value)} maxLength={300} placeholder="Ej.: es su hijo, otra empresa del mismo grupo…" />
          {d.reason.trim().length < 5 && <small>Escriba al menos 5 caracteres.</small>}
        </label>
      )}
    </div>
  )
}
