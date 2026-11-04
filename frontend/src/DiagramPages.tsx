import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, apiError } from './api'
import { DiagramExplorer, guessModel } from './diagram/DiagramExplorer'
import { useEmbedded } from './embed'
import { PublicCard } from './PublicPages'
import { Loading } from './Spinner'

type Tool = { id: number; type: string; brand: string; model: string }

/** Portal del cliente: despiece de una de sus herramientas registradas o de cualquier modelo escrito a mano. */
export function PortalDiagram() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'modelo' ? 'modelo' : 'mis'
  const [tools, setTools] = useState<Tool[] | null>(null)
  const [error, setError] = useState('')
  const [tool, setTool] = useState<Tool | null>(null)

  useEffect(() => { api.get<Tool[]>('/portal/tools').then((r) => setTools(r.data)).catch((e) => setError(apiError(e).message)) }, [])

  return (
    <section>
      <h1>Despiece de mi herramienta</h1>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'mis'} onClick={() => setParams({}, { replace: true })}>Mis herramientas</button>
        <button role="tab" aria-selected={tab === 'modelo'} onClick={() => setParams({ tab: 'modelo' }, { replace: true })}>Buscar por modelo</button>
      </div>

      {tab === 'modelo' && <DiagramExplorer base="/diagram" />}

      {tab === 'mis' && (tool ? (
        <>
          <div className="row between" style={{ marginBottom: '0.8rem' }}>
            <p style={{ margin: 0 }}>Herramienta: <b>{tool.type} {tool.brand} {tool.model}</b></p>
            <button type="button" className="secondary" onClick={() => setTool(null)}>Elegir otra</button>
          </div>
          <DiagramExplorer key={tool.id} base="/diagram" initialQuery={guessModel(tool.model)} initialBrand={tool.brand} />
        </>
      ) : error ? <p className="error">{error}</p> : !tools ? <Loading compact /> : tools.length === 0 ? (
        <p className="muted">Todavía no tiene herramientas registradas. Puede <button type="button" className="link" onClick={() => setParams({ tab: 'modelo' }, { replace: true })}>buscar por el número de modelo</button> de la etiqueta.</p>
      ) : (
        <>
          <p className="muted">Elija una de sus herramientas para ver su despiece y la lista de piezas.</p>
          <ul className="tool-list">
            {tools.map((t) => (
              <li key={t.id} className="tool-card row between">
                <b>{t.type} {t.brand} {t.model}</b>
                <button type="button" onClick={() => setTool(t)}>Ver despiece</button>
              </li>
            ))}
          </ul>
        </>
      ))}
    </section>
  )
}

/** Personal del taller: búsqueda libre por número de modelo. */
export function StaffDiagram() {
  const params = useSearchParams()[0]
  const model = params.get('model') ?? ''
  const brand = params.get('brand') ?? undefined
  return (
    <section>
      <h1>Despieces</h1>
      <DiagramExplorer base="/diagram" initialQuery={guessModel(model)} initialBrand={brand} />
    </section>
  )
}

/** Web pública y iframe (sin sesión). `?model=DWE490` rellena y lanza la búsqueda. */
export function PublicDiagram() {
  useEmbedded()
  const model = useSearchParams()[0].get('model') ?? ''
  return (
    <PublicCard title="Despiece de su herramienta" xwide>
      <p className="muted">Escriba el número de modelo que figura en la etiqueta de su herramienta para ver su despiece y la lista de piezas.</p>
      <DiagramExplorer base="/public/diagram" initialQuery={guessModel(model)} />
    </PublicCard>
  )
}
