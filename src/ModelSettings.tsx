import { useState } from 'react'
import { ArrowDownToLine, ArrowUpRight, Box, Check, ChevronDown, Eye, LoaderCircle, Plus, Settings2, Trash2 } from 'lucide-react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { bytes, errorText, familyRank, featuredModel, variantId, type Action, type CatalogModel, type Model, type Snapshot } from './types'
import { ErrorBanner, IconButton, ProgressView } from './ui'

export interface ModelSettingsProps {
  snapshot: Snapshot
  catalog: CatalogModel[]
  action: Action
  load: (id: string) => Promise<boolean>
  importModel: () => Promise<void>
  confirmDelete: (model: Model) => void
  configureModel: (model: Model) => void
  busy: boolean
  setup?: boolean
  initialFamily?: string
}

export function ModelSettings(props: ModelSettingsProps) {
  const { snapshot, catalog, importModel, setup } = props
  const [expanded, setExpanded] = useState<string | null>(props.initialFamily ?? null)
  const visionModels = catalog.filter(model => model.mmproj)
  return <>
    <section className="settings-group model-settings" id={setup ? undefined : 'model-settings'}>
      {!setup && <h2><Box size={19} /> Models</h2>}
      {catalog.toSorted((a, b) => familyRank(a.id) - familyRank(b.id)).map(model => <div className="model-family" key={model.id}>
        <button type="button" className="model-family-trigger" aria-expanded={expanded === model.id}
          onClick={() => setExpanded(expanded === model.id ? null : model.id)}>
          <strong>{model.name}</strong><ChevronDown size={17} />
        </button>
        {expanded === model.id && <div className="family-variants">
          {model.id === featuredModel && <p className="settings-note">{model.description} Add image support under Vision.</p>}
          {!!model.mlx?.length && <p className="settings-note">GGUF · {model.description} Shares the Parallax 2.5 Mini vision projector.</p>}
          {model.status === 'available' ? model.variants.map(variant =>
            <VariantRow key={variant.file} id={variantId(model, variant)} label={variant.quantization} size={variant.bytes} {...props} />
          ) : <p>{model.reason || 'A compatible GGUF is currently unavailable.'}</p>}
          {!!model.mlx?.length && <MlxFiles model={model} />}
          <ModelSource repo={model.repo} />
        </div>}
      </div>)}
      {snapshot.models.filter(model => model.imported).map(model => <ModelRow key={model.id} model={model} {...props} />)}
      {snapshot.importing && <ProgressView progress={snapshot.importing} />}
      <button type="button" className="button ghost" onClick={() => void importModel()} disabled={!!snapshot.importing}><Plus size={16} /> Import GGUF</button>
    </section>
    {visionModels.length > 0 && <VisionSettings snapshot={snapshot} models={visionModels} action={props.action} busy={props.busy} />}
  </>
}

function VisionSettings({ snapshot, models, action, busy }: { snapshot: Snapshot; models: CatalogModel[]; action: Action; busy: boolean }) {
  return <section className="settings-group vision-settings">
    <h2><Eye size={19} /> Vision</h2>
    <p className="settings-note">Image projection models enable vision capabilities for compatible models.</p>
    {models.map(model => {
      const ids = new Set(model.variants.map(variant => variantId(model, variant)))
      const installed = snapshot.models.filter(m => m.availableOnDisk && ids.has(m.id))
      const installedWithVision = installed.length > 0 && installed.every(m => m.mmprojPath)
      const transferId = `${model.id}::mmproj`
      const transfer = snapshot.downloads.find(d => d.id === transferId)
      const downloading = transfer && !['paused', 'error'].includes(transfer.progress.phase)
      const pct = downloading && transfer.progress.total > 0
        ? Math.round((transfer.progress.bytes / transfer.progress.total) * 100)
        : 0
      return <div key={model.id}>
        <div className="setting-row">
          <div>
            <strong>{model.name}</strong>
            <p>{model.mmproj?.bytes ? `${bytes(model.mmproj.bytes)} · Vision projector` : 'Vision projector · Reload the model after downloading'}</p>
          </div>
          <div className="setting-control">
            {installedWithVision
              ? <span className="value-pill good"><Check size={13} /> Ready</span>
              : downloading
                ? <span className="value-pill"><LoaderCircle size={13} className="spin" /> {transfer.progress.total > 0 ? `${pct}%` : 'Checking availability…'}</span>
                : <button type="button" className="button secondary" disabled={busy || (!model.mmproj?.bytes && !installed.length)}
                    onClick={() => void action('download_mmproj', { modelId: model.id })}>
                    <ArrowDownToLine size={14} /> {!model.mmproj?.bytes && !installed.length ? 'Install a GGUF first' : transfer?.progress.phase === 'paused' ? 'Resume' : transfer ? 'Retry' : 'Download'}
                  </button>}
          </div>
        </div>
        {transfer && <ProgressView progress={transfer.progress} />}
        {transfer?.error && <ErrorBanner text={transfer.error} />}
      </div>
    })}
  </section>
}

function MlxFiles({ model }: { model: CatalogModel }) {
  const [error, setError] = useState('')
  return <>
    <p className="settings-note">MLX for Apple silicon · Open a complete package on Hugging Face for use in an MLX runtime.</p>
    {model.mlx?.map(item => <div className="variant-line" key={item.file}>
      <div><strong>MLX {item.quantization}</strong><small>{bytes(item.packageBytes)} total · {bytes(item.bytes)} weights</small></div>
      <button className="button secondary" onClick={() => void openUrl(
        `https://huggingface.co/${model.repo}/tree/${model.revision}/${item.file.slice(0, item.file.lastIndexOf('/'))}`
      ).catch(reason => setError(errorText(reason)))}>View files <ArrowUpRight size={14} /></button>
    </div>)}
    {error && <ErrorBanner text={error} onDismiss={() => setError('')} />}
  </>
}

function ModelSource({ repo }: { repo: string }) {
  const [error, setError] = useState('')
  return <>
    <button type="button" className="text-link" onClick={() => void openUrl(`https://huggingface.co/${repo}`).catch(reason => setError(errorText(reason)))}>Model details <ArrowUpRight size={13} /></button>
    {error && <ErrorBanner text={error} onDismiss={() => setError('')} />}
  </>
}

function VariantRow({ id, label, size, ...props }: ModelSettingsProps & { id: string; label: string; size: number }) {
  const { snapshot, action } = props
  const installed = snapshot.models.find(model => model.id === id && model.availableOnDisk)
  const loaded = snapshot.server.phase === 'ready' && snapshot.server.modelId === id
  const transfer = snapshot.downloads.find(download => download.id === id)
  const active = !!transfer && !['paused', 'error'].includes(transfer.progress.phase)
  const waiting = transfer && ['pausing', 'canceling'].includes(transfer.progress.phase)
  return <div className="variant-row">
    <div className="variant-line">
      <div><strong>{label}</strong><small>{bytes(size)}{loaded ? ' · Loaded' : installed ? ' · Installed' : ''}</small></div>
      {installed ? <InstalledActions model={installed} {...props} /> : active ? <div className="installed-actions">
        <button className="button secondary" disabled={!!waiting} onClick={() => void action('control_download', { id, discard: false })}>Pause</button>
        <button className="button ghost" disabled={!!waiting} onClick={() => void action('control_download', { id, discard: true })}>Cancel</button>
      </div> : <div className="installed-actions">
        <button className="button secondary" onClick={() => void action('start_download', { id })}><ArrowDownToLine size={16} />{transfer?.progress.phase === 'paused' ? 'Resume' : transfer ? 'Retry' : 'Download'}</button>
        {transfer && <button className="button ghost" onClick={() => void action('control_download', { id, discard: true })}>Discard</button>}
      </div>}
    </div>
    {transfer && <ProgressView progress={transfer.progress} />}
    {transfer?.error && <ErrorBanner text={transfer.error} />}
  </div>
}

function ModelRow({ model, ...props }: ModelSettingsProps & { model: Model }) {
  return <div className="imported-row">
    <div className="model-icon"><Box size={20} /></div>
    <div className="imported-name"><strong>{model.name}</strong><p>{model.quantization ?? model.architecture} · {model.availableOnDisk ? bytes(model.bytes) : 'File missing'}</p></div>
    <InstalledActions model={model} {...props} />
  </div>
}

function InstalledActions({ model, snapshot, action, load, confirmDelete, configureModel, busy }: ModelSettingsProps & { model: Model }) {
  const id = model.id
  const active = snapshot.server.modelId === id
  const loading = snapshot.server.phase === 'loading'
  return <div className="installed-actions">
    {active && snapshot.server.phase === 'ready'
      ? <button className="button secondary" disabled={busy} onClick={() => void action('unload_model')}>Unload</button>
      : <button className="button primary" disabled={busy || loading || !model.availableOnDisk} onClick={() => void load(id)}>
        {active && loading && <LoaderCircle size={15} className="spin" />}{active && loading ? 'Checking and loading…' : 'Load model'}
      </button>}
    <IconButton title={`${model.name} options`} disabled={busy || loading || !model.availableOnDisk} onClick={() => configureModel(model)}><Settings2 size={17} /></IconButton>
    <IconButton title={`Delete ${model.name}`} disabled={busy || loading} onClick={() => confirmDelete(model)}><Trash2 size={16} /></IconButton>
  </div>
}
