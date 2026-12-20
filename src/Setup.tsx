import { useMemo, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, Cpu, Download, HardDrive, LoaderCircle, ShieldCheck, Sparkles } from 'lucide-react'
import { Brand, ErrorBanner, ProgressView } from './ui'
import { GlowOrb } from './rareui/GlowOrb'
import { NewIn26 } from './NewIn26'
import { ModelSettings, type ModelSettingsProps } from './ModelSettings'
import { backendName, bytes, variantId } from './types'

type AutoStep = 'idle' | 'runtime' | 'model' | 'ready' | 'failed'

// The simplest model that fits: prefer Parallax 2 Mini Q4_K_M, fall back to the
// smaller quantization on tight-memory devices.
function recommendedVariant(snapshot: ModelSettingsProps['snapshot'], catalog: ModelSettingsProps['catalog']) {
  const family = catalog.find(entry => entry.id === 'parallax-2-mini' && entry.status === 'available')
  if (!family?.variants.length) return null
  const gib = snapshot.hardware.availableMemory / 2 ** 30
  const want = gib >= 6 ? 'Q4_K_M' : 'Q3_K_M'
  const variant = family.variants.find(item => item.quantization === want) ?? family.variants[0]
  return { id: variantId(family, variant), name: `${family.name} ${variant.quantization}`, bytes: variant.bytes }
}

export function Setup({ finish, getRuntime, ...library }: ModelSettingsProps & {
  finish: () => Promise<void>
  getRuntime: () => Promise<boolean>
}) {
  const { snapshot, catalog, action, load } = library
  const [advanced, setAdvanced] = useState(false)
  const [step, setStep] = useState(snapshot.runtime.installed.length ? 3 : 0)
  const [installing, setInstalling] = useState(false)
  const [auto, setAuto] = useState<AutoStep>('idle')
  const [autoError, setAutoError] = useState('')
  const loading = snapshot.server.phase === 'loading'

  const recommended = useMemo(() => recommendedVariant(snapshot, catalog), [snapshot, catalog])
  const installed = snapshot.models.find(model => model.id === recommended?.id && model.availableOnDisk)
  const transfer = recommended ? snapshot.downloads.find(item => item.id === recommended.id) : null
  const autoStep = installed ? 'ready' : auto
  const autoBusy = autoStep === 'runtime' || autoStep === 'model'
  const showWelcome = !advanced && step === 0 && autoStep === 'idle' && !installed && !transfer
  const showAuto = !advanced && step === 0 && !showWelcome

  // One click: install the verified runtime, then start the recommended model
  // download in the background. The poll loop drives the rest of the UI.
  const beginAuto = async () => {
    setAutoError('')
    if (installed) return
    if (transfer && !['paused', 'error'].includes(transfer.progress.phase)) return
    setAuto('runtime')
    if (!await getRuntime()) {
      setAuto(snapshot.runtime.installed.length ? 'model' : 'failed')
      if (!snapshot.runtime.installed.length) setAutoError('Runtime setup failed. You can retry, or continue in advanced setup.')
      return
    }
    if (!recommended) { setAdvanced(true); setStep(3); return }
    setAuto('model')
    if (!await action('start_download', { id: recommended.id })) setAuto('failed')
  }

  return <div className="setup-page">
    <div className="setup-header"><span>Device setup</span><button className="button ghost" onClick={() => void finish()}>Set up later</button></div>
    {!advanced && <div className="setup-stage">
      {showWelcome && <div className="setup-welcome">
        <div className="empty-orbit">
          <GlowOrb size={128} state="idle" labels={{ idle: 'Welcome' }} />
          <span className="empty-orbit-mark"><Brand /></span>
        </div>
        <h1>AI that runs on<br />your hardware.</h1>
        <p>One click installs the verified runtime and downloads the right Parallax model. After setup, chat works offline.</p>
        <div className="welcome-actions">
          <button className="button primary hero-action" onClick={() => void beginAuto()} disabled={autoBusy}>
            {autoBusy ? <LoaderCircle size={17} className="spin" /> : <Sparkles size={17} />}
            {autoBusy ? 'Setting up…' : 'Set up Parallax'}
          </button>
          <button className="button ghost hero-action" onClick={() => { setAdvanced(true); setStep(2) }}>Advanced setup</button>
        </div>
        <div className="privacy-line"><ShieldCheck size={15} /> Conversations stay on this device</div>
        {autoError && <ErrorBanner text={autoError} />}
        {snapshot.server.detail && <ErrorBanner text={snapshot.server.detail} />}
        <NewIn26 />
      </div>}
      {showAuto && <section className="setup-body">
        <div className="model-icon large"><Download size={25} /></div>
        <h1>Getting everything ready</h1>
        <p>Installing the runtime and downloading {recommended?.name ?? 'your model'}. You can keep this window open — it runs in the background.</p>
        {snapshot.runtimeProgress && <ProgressView progress={snapshot.runtimeProgress} />}
        {transfer && <ProgressView progress={transfer.progress} />}
        {transfer?.error && <ErrorBanner text={transfer.error} />}
        {installed && snapshot.server.phase !== 'ready' && <div className="setup-actions">
          <button className="button primary" disabled={loading} onClick={() => void load(installed.id)}>
            {loading ? <LoaderCircle size={16} className="spin" /> : null}{loading ? 'Loading…' : 'Load and start chatting'}
          </button>
          <button className="button ghost" onClick={() => { setAdvanced(true); setStep(3) }}>Choose another model</button>
        </div>}
        {snapshot.server.phase === 'ready' && <button className="button primary" onClick={() => void finish()}>Open chat <ArrowRight size={17} /></button>}
      </section>}
    </div>}
    {advanced && <div className={`setup-stage ${step === 3 ? 'wide' : ''}`}>
      <ol className="step-list" aria-label="Setup steps">
        {['Runtime', 'Model'].map((label, index) => <li key={label} aria-current={step === index + 2 ? 'step' : undefined} className={step === index + 2 ? 'current' : step > index + 2 ? 'passed' : ''}><span>{step > index + 2 ? <Check size={12} /> : index + 1}</span>{label}</li>)}
      </ol>
      {step === 2 && <section className="setup-body">
        <div className="model-icon large"><Cpu size={27} /></div>
        <h1>Get your device ready</h1>
        <p>Parallax will install a verified llama.cpp runtime for this device. You’ll need an internet connection for the download.</p>
        <dl className="hardware-list">
          <div><dt>Platform</dt><dd>{{ macos: 'macOS', windows: 'Windows', linux: 'Linux' }[snapshot.hardware.os] ?? snapshot.hardware.os} · {snapshot.hardware.arch === 'aarch64' ? 'ARM64' : snapshot.hardware.arch === 'x86_64' ? 'x64' : snapshot.hardware.arch}</dd></div>
          <div><dt>Processor</dt><dd>{snapshot.hardware.cpu}</dd></div>
          <div><dt>System memory</dt><dd>{snapshot.hardware.memory ? bytes(snapshot.hardware.memory) : 'Unavailable'}</dd></div>
          <div><dt>Graphics</dt><dd>{snapshot.hardware.gpu ?? 'No compatible GPU detected'}</dd></div>
          <div><dt>Selected runtime</dt><dd>{backendName(snapshot.runtime.suggested)}</dd></div>
        </dl>
        {snapshot.runtimeProgress && <ProgressView progress={snapshot.runtimeProgress} />}
        <div className="setup-actions">
          <button className="button ghost" disabled={installing} onClick={() => { setAdvanced(false); setStep(0) }}><ArrowLeft size={17} /> Back</button>
          <button className="button primary" disabled={installing} onClick={async () => {
            setInstalling(true)
            if (await getRuntime()) setStep(3)
            setInstalling(false)
          }}>{installing ? <LoaderCircle size={16} className="spin" /> : <Download size={16} />}{installing ? 'Setting up runtime' : 'Set up runtime'}</button>
        </div>
      </section>}
      {step === 3 && <section className="setup-body choice">
        <div className="model-icon large"><HardDrive size={25} /></div>
        <h1>Choose a model</h1>
        <p>Download a model and select Load model to start chatting.</p>
        {loading && <div className="inline-notice"><LoaderCircle className="spin" size={17} /> Loading the model into memory…</div>}
        {snapshot.runtimeProgress && <ProgressView progress={snapshot.runtimeProgress} />}
        {snapshot.server.detail && <ErrorBanner text={snapshot.server.detail} />}
        <ModelSettings {...library} setup />
        <div className="setup-actions">
          <button className="button ghost" disabled={loading} onClick={() => setStep(2)}><ArrowLeft size={17} /> Back</button>
          {snapshot.server.phase === 'ready' && <button className="button primary" onClick={() => void finish()}>Open chat <ArrowRight size={17} /></button>}
        </div>
      </section>}
    </div>}
  </div>
}
