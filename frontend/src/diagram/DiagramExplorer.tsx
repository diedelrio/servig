import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { api, apiError } from '../api'
import { downloadFile } from '../downloadFile'
import { Loading } from '../Spinner'
import './diagram.css'

/**
 * Consulta de despieces (RN-47), en tres pasos: 1) número de modelo, 2) variante (combo), 3) piezas y mapa de la herramienta.
 * El mismo componente sirve al portal del cliente y del taller (con sesión, `/diagram`) y a la web pública (sin sesión,
 * `/public/diagram`): solo cambia la base de la API. Todo pasa por nuestro servidor; la clave del proveedor nunca llega aquí.
 */
export type DiagramBase = '/diagram' | '/public/diagram'

type Variant = { id: number; brand: string; productNumber: string; type: string; market: string; status: string; live: boolean }
type Part = {
  itemNumber: string; quantity: number; status: string; partId: number; partType: string | null; partNumber: string | null
  description: string | null; substitutedBy: { partId: number; partNumber: string | null }[]
}
type DocSummary = { id: number; type: string; language: string | null; fileName: string; kind: 'image' | 'pdf' | 'other'; hotspots: number }
type Model = { id: number; brand: string; productNumber: string; type: string; market: string; status: string; description: string | null; category: string | null; parts: Part[]; diagrams: DocSummary[] }
type DocDetail = { id: number; kind: string; width: number | null; height: number | null; hotspots: { item: number; x: number; y: number }[] }

const STEPS = ['Modelo', 'Variante', 'Piezas'] as const
const STEP_TITLE = ['Número de modelo', 'Elija la variante', 'Piezas y mapa de la herramienta']

const DOC_TYPE_ES: Record<string, string> = {
  'Exploded Diagram': 'Despiece', 'Wiring Diagram': 'Esquema eléctrico', 'Instruction Manual': 'Manual de instrucciones', 'Repair Notice or Repair Instruction': 'Aviso de reparación',
}
const docLabel = (d: DocSummary, all: DocSummary[]) => {
  const name = DOC_TYPE_ES[d.type] ?? d.type
  const same = all.filter((x) => x.type === d.type)
  return same.length > 1 ? `${name} ${same.indexOf(d) + 1}` : name
}
const statusLabel = (status: string) => (status === 'Live' ? 'En producción' : status === 'Discontinued' ? 'Descatalogado' : status)

/** De «DWE490 2000W» saca «DWE490»: la primera palabra con algún dígito (los números de modelo los llevan casi siempre). */
export const guessModel = (text: string) => {
  const words = text.trim().split(/\s+/)
  return (words.find((w) => /\d/.test(w)) ?? words[0] ?? '').replace(/[^A-Za-z0-9._\-/]/g, '')
}

export function DiagramExplorer({ base, initialQuery = '', initialBrand }: { base: DiagramBase; initialQuery?: string; initialBrand?: string }) {
  const [step, setStep] = useState(0)
  const [q, setQ] = useState(initialQuery)
  const [variants, setVariants] = useState<Variant[] | null>(null)
  const [searched, setSearched] = useState('')
  const [draftId, setDraftId] = useState<number | null>(null) // lo que marca el combo
  const [chosenId, setChosenId] = useState<number | null>(null) // la variante ya confirmada (paso 3)
  const [thumb, setThumb] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const mounted = useRef(false)

  // Al cambiar de paso el foco pasa al título (lectores de pantalla y teclado), salvo en la primera carga.
  useEffect(() => { if (mounted.current) headingRef.current?.focus(); else mounted.current = true }, [step])

  const search = async (query: string) => {
    setBusy(true); setError(''); setVariants(null); setDraftId(null); setChosenId(null)
    try {
      const r = await api.get<{ query: string; variants: Variant[] }>(`${base}/search`, { params: { q: query, ...(initialBrand ? { brand: initialBrand } : {}) } })
      const list = r.data.variants
      setVariants(list); setSearched(r.data.query); setDraftId(list[0]?.id ?? null)
      if (list.length === 1) { setChosenId(list[0].id); setStep(2) } // una sola variante: no hay nada que elegir
      else if (list.length > 1) setStep(1)
    } catch (e) { setError(apiError(e).message) } finally { setBusy(false) }
  }
  const submit = (e: FormEvent) => { e.preventDefault(); if (q.trim()) search(q) }
  useEffect(() => { if (initialQuery.trim()) search(initialQuery) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const chosen = variants?.find((v) => v.id === chosenId) ?? null
  const reached = chosenId ? 2 : variants && variants.length > 1 ? 1 : 0 // hasta dónde se puede saltar con el menú de pasos
  const askVariant = (variants?.length ?? 0) > 1

  return (
    <div className="dg">
      <ol className="stepper" aria-label="Pasos de la consulta">
        {STEPS.map((t, i) => (
          <li key={t}>
            <button type="button" aria-current={i === step ? 'step' : undefined} disabled={i > reached} onClick={() => setStep(i)}>
              <span className="n" aria-hidden>{i < reached && i !== step ? '✓' : i + 1}</span>
              <span><span className="sr-only">Paso </span>{t}</span>
            </button>
          </li>
        ))}
      </ol>

      {/* Cabecera fija: lo que se ingresó, lo que se eligió y la miniatura del mapa. */}
      {variants && variants.length > 0 && (
        <div className="dg-summary" aria-label="Resumen de la consulta">
          <dl>
            <div><dt>Modelo ingresado</dt><dd><b>{searched}</b> <button type="button" className="link" onClick={() => setStep(0)}>Cambiar</button></dd></div>
            {chosen && (
              <div>
                <dt>Variante elegida</dt>
                <dd>
                  <b>{chosen.brand} {chosen.productNumber}</b>{' '}
                  <span className="badge">Mercado {chosen.market}</span> <span className="badge">Tipo {chosen.type}</span> <span className={`badge ${chosen.live ? 'active' : ''}`}>{statusLabel(chosen.status)}</span>
                  {askVariant && <> <button type="button" className="link" onClick={() => setStep(1)}>Cambiar</button></>}
                </dd>
              </div>
            )}
          </dl>
          {thumb && <img className="dg-thumb" src={thumb} alt="Vista previa del despiece" />}
        </div>
      )}

      <h2 ref={headingRef} tabIndex={-1} className="step-title">Paso {step + 1} de {STEPS.length}: {STEP_TITLE[step]}</h2>

      {step === 0 && (
        <>
          <form className="dg-search" onSubmit={submit}>
            <label>Número de modelo
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ej.: DWE490" maxLength={40} autoComplete="off" autoCapitalize="characters" spellCheck={false} />
            </label>
            <button disabled={busy || !q.trim()}>Buscar</button>
          </form>
          <p className="muted dg-hint">Lo encontrará en la etiqueta de la herramienta, junto al número de serie. Escríbalo sin espacios.</p>
          {error && <p className="error" role="alert">{error}</p>}
          {busy && <Loading compact text="Buscando…" />}
          {variants && variants.length === 0 && (
            <p className="callout">No encontramos «{searched}». Compruebe que coincide con la etiqueta (sin espacios ni guiones de más) o contacte con el taller.</p>
          )}
        </>
      )}

      {step === 1 && variants && (
        <div className="dg-variant">
          <label>Variante del modelo
            <select value={draftId ?? ''} onChange={(e) => setDraftId(Number(e.target.value))}>
              {variants.map((v) => <option key={v.id} value={v.id}>{v.brand} {v.productNumber} · mercado {v.market} · tipo {v.type} · {statusLabel(v.status)}</option>)}
            </select>
          </label>
          <small className="muted">Hay {variants.length} variantes de «{searched}» (según el mercado y la revisión). Si no está seguro, deje la primera: es la del mercado preferente del taller.</small>
          <div className="row wizard-nav">
            <button type="button" className="secondary" onClick={() => setStep(0)}>Atrás</button>
            <button type="button" disabled={!draftId} onClick={() => { setChosenId(draftId); setStep(2) }}>Ver piezas</button>
          </div>
        </div>
      )}

      {chosenId && <div hidden={step !== 2}><ModelView key={chosenId} base={base} id={chosenId} onThumb={setThumb} /></div>}
    </div>
  )
}

/** Carga el dibujo de un documento (datos + imagen). Es aparte para que la cabecera pueda mostrar la misma imagen como miniatura. */
function useDiagramImage(base: DiagramBase, docId: number | null) {
  const [loaded, setLoaded] = useState<{ docId: number; doc: DocDetail; src: string } | null>(null)
  const [failed, setFailed] = useState<{ docId: number; message: string } | null>(null)
  useEffect(() => {
    if (!docId) return
    let url = ''
    let dead = false
    Promise.all([api.get<DocDetail>(`${base}/documents/${docId}`), api.get<Blob>(`${base}/documents/${docId}/image`, { responseType: 'blob' })])
      .then(([d, img]) => { if (dead) return; url = URL.createObjectURL(img.data); setLoaded({ docId, doc: d.data, src: url }) })
      .catch((e) => { if (!dead) setFailed({ docId, message: apiError(e).message }) })
    return () => { dead = true; if (url) URL.revokeObjectURL(url) }
  }, [base, docId])
  return { loaded: loaded?.docId === docId ? loaded : null, error: failed?.docId === docId ? failed.message : '' }
}

function ModelView({ base, id, onThumb }: { base: DiagramBase; id: number; onThumb: (src: string) => void }) {
  const [model, setModel] = useState<Model | null>(null)
  const [error, setError] = useState('')
  const [docId, setDocId] = useState<number | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>())
  const image = useDiagramImage(base, docId)

  useEffect(() => {
    api.get<Model>(`${base}/models/${id}`)
      .then((r) => { setModel(r.data); setDocId(r.data.diagrams.find((d) => d.kind === 'image')?.id ?? null) })
      .catch((e) => setError(apiError(e).message))
  }, [base, id])

  // La cabecera de la consulta enseña el mismo dibujo en miniatura.
  const thumbSrc = image.loaded?.src ?? ''
  useEffect(() => { onThumb(thumbSrc); return () => onThumb('') }, [thumbSrc, onThumb])

  const select = (item: string | null, from: 'table' | 'diagram') => {
    setSelected((cur) => (cur === item ? null : item))
    if (item && from === 'diagram') rowRefs.current.get(item)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase()
    return f ? (model?.parts ?? []).filter((p) => `${p.itemNumber} ${p.partNumber ?? ''} ${p.description ?? ''}`.toLowerCase().includes(f)) : (model?.parts ?? [])
  }, [model, filter])

  if (error) return <p className="error" role="alert">{error}</p>
  if (!model) return <Loading compact text="Cargando el despiece…" />

  const images = model.diagrams.filter((d) => d.kind === 'image')
  const files = model.diagrams.filter((d) => d.kind !== 'image')
  return (
    <section className="dg-model">
      <p className="muted dg-desc">{[model.description, model.category].filter(Boolean).join(' · ')}</p>

      {images.length > 1 && (
        <div className="tabs" role="tablist">
          {images.map((d) => <button key={d.id} role="tab" aria-selected={docId === d.id} onClick={() => setDocId(d.id)}>{docLabel(d, images)}</button>)}
        </div>
      )}

      <div className="dg-body">
        {docId ? <DiagramViewer image={image} selected={selected} onSelect={(i) => select(i, 'diagram')} /> : <p className="callout">Este modelo no tiene un diagrama de despiece disponible. Consulte la lista de piezas.</p>}

        <div className="dg-parts">
          <div className="row between">
            <h3>Piezas ({model.parts.length})</h3>
            <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filtrar por ítem, referencia…" aria-label="Filtrar piezas" />
          </div>
          <div className="scroll dg-table">
            <table>
              <thead><tr><th>Ítem</th><th>Referencia</th><th>Descripción</th><th>Cant.</th></tr></thead>
              <tbody>
                {shown.map((p, i) => (
                  <tr key={`${p.itemNumber}-${p.partId}-${i}`} ref={(el) => { if (el && !rowRefs.current.has(p.itemNumber)) rowRefs.current.set(p.itemNumber, el) }}
                    className={`${selected === p.itemNumber ? 'dg-sel' : ''} ${p.status === 'Substituted' ? 'struck' : ''}`} onClick={() => select(p.itemNumber, 'table')} aria-selected={selected === p.itemNumber}>
                    <td><b>{p.itemNumber}</b></td>
                    <td>{p.partNumber ?? '—'}</td>
                    <td className="dg-wrap">
                      {p.description ?? '—'}
                      {p.status === 'Substituted' && <small className="dg-subst"> Sustituida{p.substitutedBy.length ? ` por ${p.substitutedBy.map((s) => s.partNumber ?? s.partId).join(', ')}` : ''}</small>}
                      {p.partType === 'Assembly' && <small className="muted"> (conjunto)</small>}
                    </td>
                    <td>{p.quantity}</td>
                  </tr>
                ))}
                {!shown.length && <tr><td colSpan={4}>{model.parts.length ? 'Ninguna pieza coincide con el filtro.' : 'Este modelo no tiene lista de piezas.'}</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="muted dg-note">Pulse una fila o un número del dibujo para localizarlo. Las referencias son informativas: confirme con el taller la compatibilidad antes de pedir un repuesto.</p>
        </div>
      </div>

      {files.length > 0 && (
        <div className="dg-files">
          <h3>Documentos</h3>
          <ul>{files.map((d) => <li key={d.id}><DocLink base={base} doc={d} label={docLabel(d, files)} /></li>)}</ul>
        </div>
      )}
    </section>
  )
}

/** Sin sesión, el enlace directo basta (el servidor retransmite el archivo); con sesión hay que enviar el token, así que se descarga. */
function DocLink({ base, doc, label }: { base: DiagramBase; doc: DocSummary; label: string }) {
  const url = `${base}/documents/${doc.id}/file`
  const text = <>{label} <span className="muted">· {doc.fileName}{doc.language ? ` · ${doc.language}` : ''}</span></>
  return base === '/public/diagram'
    ? <a href={`/api${url}`} target="_blank" rel="noopener noreferrer">{text}</a>
    : <button type="button" className="link" onClick={() => downloadFile(url, doc.fileName).catch(() => {})}>{text}</button>
}

const ZOOMS = [1, 1.5, 2, 3]

function DiagramViewer({ image, selected, onSelect }: { image: ReturnType<typeof useDiagramImage>; selected: string | null; onSelect: (item: string) => void }) {
  const [zoom, setZoom] = useState(1)
  const hsRefs = useRef(new Map<string, HTMLButtonElement>())

  // Al elegir una pieza en la tabla, el dibujo se desplaza hasta su número.
  useEffect(() => { if (selected) hsRefs.current.get(selected)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }) }, [selected])

  if (image.error) return <p className="error" role="alert">{image.error}</p>
  if (!image.loaded) return <Loading compact text="Cargando el dibujo…" />
  const { doc, src } = image.loaded
  const { width, height } = doc
  return (
    <div className="dg-viewer">
      <div className="dg-zoom" role="group" aria-label="Ampliación">
        {ZOOMS.map((z) => <button key={z} type="button" className={zoom === z ? '' : 'secondary'} aria-pressed={zoom === z} onClick={() => setZoom(z)}>{z * 100}%</button>)}
      </div>
      <div className="dg-canvas">
        <div className="dg-stage" style={{ width: `${zoom * 100}%` }}>
          <img src={src} alt="Diagrama de despiece" width={width ?? undefined} height={height ?? undefined} draggable={false} />
          {width && height && doc.hotspots.map((h) => {
            const item = String(h.item)
            return (
              <button key={`${h.item}-${h.x}-${h.y}`} type="button" ref={(el) => { if (el) hsRefs.current.set(item, el) }}
                className={`dg-hs ${selected === item ? 'on' : ''}`} style={{ left: `${(h.x / width) * 100}%`, top: `${(h.y / height) * 100}%` }}
                aria-label={`Pieza ${item}`} aria-pressed={selected === item} onClick={() => onSelect(item)} />
            )
          })}
        </div>
      </div>
    </div>
  )
}
