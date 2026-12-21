import { invoke } from '@tauri-apps/api/core'
import { ArrowRight, ArrowUp, Check, Trash2, CircleHelp, LoaderCircle, Maximize2, Minimize2, Monitor, MousePointer2, Pause, Play, Plus, Power, Sparkles } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type RFB from '@novnc/novnc'
import { errorText, modelIntroKey, type Snapshot } from './types'
import { ErrorBanner, IconButton, Modal } from './ui'
import './pilot.css'

type Computer = { id: string; port: number; password: string }
type Step = { action: string; summary: string; detail: string; frame: string }
type Message = { role: 'user' | 'pilot' | 'activity'; text: string; detail?: string }
type Chat = { id: string; title: string }
type Thread = { messages: Message[]; goal: string }
const prefix = 'parallax.pilot.'
const fresh = (): Chat => ({ id: crypto.randomUUID(), title: 'New goal' })
function read<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(prefix + key) || 'null') ?? fallback }
  catch { return fallback }
}
type Phase = 'idle' | 'running' | 'switching' | 'manual' | 'paused' | 'stopping'

function Flight() {
  return <div className="flight" aria-hidden="true">
    <div className="flight-orbit" />
    <div className="flight-window"><i /><i /><i /><Sparkles size={34} /></div>
    <MousePointer2 size={34} className="flight-cursor" />
  </div>
}

export function Pilot({ visible, snapshot, open, models }: {
  visible: boolean; snapshot: Snapshot; open: () => void; models: () => void
}) {
  const [intro, setIntro] = useState(() => !localStorage.getItem('parallax.pilot.intro'))
  const [deferIntro] = useState(() => snapshot.settings.onboarded && !localStorage.getItem(modelIntroKey))
  const [runtime, setRuntime] = useState<'checking' | 'installing' | 'missing' | 'ready' | 'error'>('checking')
  const [error, setError] = useState('')
  const [chats, setChats] = useState<Chat[]>(() => read('chats', [fresh()]))
  const [selected, select] = useState(() => chats.find(c => c.id === read('selected', ''))?.id ?? chats[0].id)
  useEffect(() => {
    localStorage.setItem(prefix + 'chats', JSON.stringify(chats))
    localStorage.setItem(prefix + 'selected', JSON.stringify(selected))
  }, [chats, selected])
  const add = () => {
    const chat = fresh()
    setChats(list => [chat, ...list])
    select(chat.id)
  }
  const forget = (id: string) => {
    localStorage.removeItem(prefix + id)
    const remaining = chats.filter(c => c.id !== id)
    if (!remaining.length) remaining.push(fresh())
    setChats(remaining)
    select(remaining[0].id)
  }
  const initialized = useRef(false)
  const prepare = async (installMissing = false) => {
    setRuntime(installMissing ? 'installing' : 'checking')
    setError('')
    try {
      setRuntime(await invoke<'missing' | 'ready'>('pilot_prepare', { installMissing }))
    } catch (e) { setError(errorText(e)); setRuntime('error') }
  }
  useEffect(() => {
    if (initialized.current) return
    initialized.current = true
    // Windows has an interactive installer. Launch it once, never on every boot
    // if the user cancels. Other package managers need an explicit opt-in.
    const first = !localStorage.getItem('parallax.pilot.setup')
    localStorage.setItem('parallax.pilot.setup', '1')
    void prepare(first && navigator.platform.startsWith('Win'))
  }, [])
  const dismiss = () => { localStorage.setItem('parallax.pilot.intro', '1'); setIntro(false) }
  const model = snapshot.server.phase === 'ready' && snapshot.models.find(m => m.id === snapshot.server.modelId && m.mmprojPath)
  const working = runtime === 'checking' || runtime === 'installing'
  const status = <div className="pilot-status" role="status">
    {working && <LoaderCircle className="spin" size={16} />}
    {runtime === 'ready' && <Check size={16} />}
    {{ checking: 'Preparing Docker and Webtop… The first download may take a few minutes.',
      installing: 'Preparing Docker and Webtop. If the installer opens, follow its prompts. Setup will continue automatically.',
      missing: 'Pilot needs Docker. Installation may require administrator access and a restart.',
      ready: 'Webtop is ready', error: 'Pilot setup needs attention' }[runtime]}
  </div>
  const setup = runtime === 'missing' || runtime === 'error'
  const setupButton = <button className="button primary" onClick={() => void prepare(runtime === 'missing')}>
    {runtime === 'missing' ? 'Install Docker' : 'Retry setup'}
  </button>
  return <>
    {intro && (!deferIntro || visible) && <Modal title="Introducing Parallax Pilot" onClose={dismiss}>
      <Flight />
      <p>Give your local AI a computer of its own. Watch it work live, take over with your keyboard and mouse, then hand control back.</p>
      {status}
      {error && <ErrorBanner text={error} />}
      <div className="modal-actions">
        <button className="button ghost" onClick={dismiss}>Maybe later</button>
        {setup ? setupButton : <button className="button primary" onClick={() => { dismiss(); open() }}>Open Pilot <ArrowRight size={16} /></button>}
      </div>
    </Modal>}
    <section className="pilot" hidden={!visible}>
      <div className="pilot-head">
        <select aria-label="Pilot conversations" value={selected} onChange={e => select(e.target.value)}>
          {chats.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
        </select>
        <button className="button secondary" onClick={add}><Plus size={16} /> New chat</button>
        <IconButton title="About Pilot" onClick={() => setIntro(true)}><CircleHelp size={17} /></IconButton>
      </div>
      {error && <ErrorBanner text={error} />}
      {runtime !== 'ready' && <div className="pilot-head">{status}{setup && setupButton}</div>}
      {!model && <button className="button secondary pilot-model" onClick={models}>Load a vision model for AI control <ArrowRight size={15} /></button>}
      {chats.map(chat => <PilotChat key={chat.id} chat={chat} visible={visible && selected === chat.id}
        ready={runtime === 'ready'} model={model ? model.name : ''} remove={() => forget(chat.id)}
        rename={title => setChats(list => list.map(c => c.id === chat.id ? { ...c, title } : c))} />)}
    </section>
  </>
}

function PilotChat({ chat, visible, ready, model, remove, rename }: {
  chat: Chat; visible: boolean; ready: boolean; model: string; remove: () => void; rename: (title: string) => void
}) {
  const [thread, setThread] = useState<Thread>(() => read(chat.id, { messages: [], goal: '' }))
  const saved = useRef(thread)
  const [draft, setDraft] = useState('')
  const [computer, setComputer] = useState<Computer>()
  const [connection, setConnection] = useState<'off' | 'starting' | 'live' | 'offline'>('off')
  const [phase, setPhase] = useState<Phase>(() => thread.goal ? 'paused' : 'idle')
  const [expanded, setExpanded] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const screen = useRef<HTMLDivElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const viewer = useRef<RFB | null>(null)
  const generation = useRef(0)
  const epoch = useRef(0)
  const pending = useRef(false)
  const live = connection === 'live'
  const manual = phase === 'manual'
  const running = phase === 'running'
  const locked = phase === 'switching' || phase === 'stopping' || connection === 'starting'

  const append = (message: Message, goal = saved.current.goal) => {
    const next = { goal, messages: [...saved.current.messages, message] }
    saved.current = next
    setThread(next)
    try { localStorage.setItem(prefix + chat.id, JSON.stringify(next)) }
    catch { setError('Local storage is full. New messages cannot be saved.') }
  }
  useEffect(() => {
    if (visible && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [thread, visible, phase])

  const pause = useCallback(async (take = false) => {
    pending.current = false
    const ticket = ++generation.current
    if (viewer.current) viewer.current.viewOnly = true
    setPhase('switching')
    try {
      const version = computer ? await invoke<number>('pilot_pause', { id: computer.id }) : 0
      if (ticket !== generation.current) return false
      epoch.current = version
      if (take && viewer.current) {
        viewer.current.viewOnly = false
        viewer.current.focus()
        setPhase('manual')
      } else setPhase(saved.current.goal ? 'paused' : 'idle')
      return true
    } catch (e) { setError(errorText(e)); setPhase('paused'); return false }
  }, [computer])

  const start = async (runGoal: boolean) => {
    setError('')
    pending.current = runGoal
    setConnection('starting')
    try {
      const desktop = await invoke<Computer>('pilot_start', { chat: chat.id })
      epoch.current = 0
      setComputer(desktop)
      if (saved.current.messages.length > 1) append({ role: 'activity', text: 'Reopened the desktop with saved files. Check the current screen before continuing.' })
    } catch (e) {
      pending.current = false
      setConnection('off')
      setPhase('paused')
      setError(errorText(e))
    }
  }
  useEffect(() => {
    if (!computer) return
    let disposed = false
    const disconnected = () => {
      if (disposed) return
      viewer.current = null
      setConnection('offline')
      void pause()
    }
    void import('@novnc/novnc').then(({ default: Client }) => {
      if (!screen.current || disposed) return
      const client = new Client(screen.current, 'ws://127.0.0.1:' + computer.port + '/websockify', { credentials: { password: computer.password } })
      viewer.current = client
      client.viewOnly = true
      client.scaleViewport = true
      client.addEventListener('connect', () => { if (!disposed) setConnection('live') })
      client.addEventListener('disconnect', disconnected)
    }).catch(disconnected)
    return () => {
      disposed = true
      generation.current++
      viewer.current?.disconnect()
      viewer.current = null
    }
  }, [computer, retry, pause])

  const drive = async () => {
    if (!viewer.current || !computer || !live || !model || !saved.current.goal) {
      setPhase(saved.current.goal ? 'paused' : 'idle')
      return
    }
    const ticket = ++generation.current
    setPhase('running')
    setError('')
    let repeated = 0
    let previous = ''
    let previousImage = ''
    try {
      while (ticket === generation.current && viewer.current) {
        const { goal, messages } = saved.current
        const history = messages.slice(-16).map(m => m.role + ' — ' + m.text + (m.detail ? ' (' + m.detail + ')' : '')).join('\n').slice(-3600)
        const step = await invoke<Step>('pilot_step', { id: computer.id, epoch: epoch.current, task: goal, history: [history] })
        if (ticket !== generation.current) return
        const final = step.action === 'done' || step.action === 'help'
        append({ role: final ? 'pilot' : 'activity', text: step.summary, detail: step.detail !== step.summary ? step.detail : undefined }, step.action === 'done' ? '' : goal)
        if (final) { setPhase(step.action === 'done' ? 'idle' : 'paused'); return }
        const signature = step.action + (step.detail || step.summary)
        repeated = previous === signature && previousImage === step.frame ? repeated + 1 : 1
        previous = signature
        previousImage = step.frame
        if (repeated >= (step.action === 'wait' ? 12 : 4)) {
          append({ role: 'pilot', text: 'I’m repeating the same step. Can you guide me or take control?' })
          setPhase('paused')
          return
        }
        await new Promise(resolve => setTimeout(resolve, ['wait', 'open'].includes(step.action) ? 1600 : 550))
      }
    } catch (e) {
      if (ticket === generation.current) { setError(errorText(e)); setPhase('paused') }
    }
  }

  useEffect(() => {
    if (!live || !pending.current) return
    // Allow the user to see the live preview before the first step.
    const timer = setTimeout(() => {
      pending.current = false
      void drive()
    }, 900)
    return () => clearTimeout(timer)
  }, [live, computer, model])
  useEffect(() => {
    if (!visible && manual) void pause()
    if (!model && running) void pause()
    if (!visible) setExpanded(false)
  }, [visible, manual, running, model, pause])

  const send = async () => {
    const text = draft.trim()
    if (!ready || !model || locked || manual || connection === 'offline' || (!text && !saved.current.goal) || (running && !text)) return
    if (running && !await pause()) return
    if (text) {
      if (!saved.current.messages.length) rename(text.replace(/\s+/g, ' ').slice(0, 56))
      const goal = saved.current.goal
      append({ role: 'user', text }, goal ? goal + '\nUser update: ' + text : text)
      setDraft('')
    }
    if (!computer) await start(true)
    else await drive()
  }
  const stop = async (erase = false) => {
    setConfirm(false)
    if (computer && !await pause()) return
    setPhase('stopping')
    try {
      if (computer) await invoke('pilot_stop', { id: computer.id })
      setComputer(undefined)
      setConnection('off')
      setPhase(saved.current.goal ? 'paused' : 'idle')
      if (erase) {
        if (thread.messages.length || computer) await invoke('pilot_delete', { chat: chat.id })
        remove()
      }
    } catch (e) { setError(errorText(e)); setPhase('paused') }
  }
  const resume = !draft.trim() && !!thread.goal && !running
  return <div className="pilot-chat" hidden={!visible}>
    <div className="pilot-dialogue">
      <div className="pilot-log" ref={log} role="log" aria-label="Pilot conversation">
        {!thread.messages.length && <div className="pilot-welcome">
          <Sparkles size={27} />
          <h2>What should Pilot accomplish?</h2>
          <p>Describe the result you want. Pilot will start a computer and work toward your goal. You can steer it as it goes.</p>
        </div>}
        {thread.messages.map((m, i) => <div key={i} className={'pilot-message ' + m.role}>
          {m.role === 'pilot' && <strong>Parallax Pilot</strong>}
          {m.role === 'activity' && <Check size={14} />}
          <div>{m.text}{m.detail && <small>{m.detail}</small>}</div>
        </div>)}
        {running && <div className="pilot-status"><LoaderCircle className="spin" size={15} /> Working on your goal…</div>}
        {connection === 'starting' && <div className="pilot-status"><LoaderCircle className="spin" size={15} /> Starting Webtop…</div>}
      </div>
      {error && <ErrorBanner text={error} onDismiss={() => setError('')} />}
      <form className="pilot-compose" onSubmit={e => { e.preventDefault(); void send() }}>
        <textarea aria-label="Message Pilot" rows={3} maxLength={12000} value={draft}
          placeholder={manual ? 'Hand back control to continue' : running ? 'Give Pilot more direction…' : 'Message Pilot…'}
          onChange={e => setDraft(e.target.value)} onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit() }
          }} />
        <div className="pilot-bar">
          <small>{model || 'Vision model required'}</small>
          {running && <button type="button" className="button secondary" onClick={() => void pause()}><Pause size={14} />Pause</button>}
          <button className="button primary" disabled={!model || !ready || locked || manual || connection === 'offline' || (!draft.trim() && !resume)}>
            {resume ? <><Play size={14} />Resume</> : <><ArrowUp size={15} />Send</>}
          </button>
        </div>
      </form>
    </div>
    <aside className={'pilot-machine' + (expanded ? ' enlarged' : '')}>
      <div className="pilot-bar"><Monitor size={16} /><strong>Computer</strong>
        <span className={live ? 'pilot-live' : ''}>{live ? 'Live' : connection === 'off' ? 'Stopped' : connection}</span>
        {computer && <IconButton title={expanded ? 'Restore view' : 'Expand desktop'} onClick={() => setExpanded(!expanded)}>{expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</IconButton>}
        {computer && <IconButton title="Stop computer" disabled={locked} onClick={() => { setExpanded(false); void stop() }}><Power size={16} /></IconButton>}
        <IconButton title="Delete Pilot chat" disabled={locked} onClick={() => { void pause(); setConfirm(true) }}><Trash2 size={16} /></IconButton>
      </div>
      <div hidden={!computer} className={'pilot-screen' + (manual ? ' manual' : '')} ref={screen} onKeyDown={e => e.stopPropagation()} />
      {!computer && <Flight />}
      <div className="pilot-controls">
        {connection === 'offline' ? <button className="button secondary" onClick={() => { setConnection('starting'); setRetry(n => n + 1) }}>Reconnect</button>
        : computer ? <>
          <strong>{manual ? 'Your turn' : running ? 'Working' : thread.goal ? 'Paused' : 'Ready'}</strong>
          <button className={manual ? 'button primary' : 'button secondary'} disabled={!live || locked} onClick={() => {
            if (!manual) { void pause(true); return }
            if (viewer.current) { viewer.current.viewOnly = true; viewer.current.blur() }
            append({ role: 'activity', text: 'You handed back control. Check the screen for changes.' })
            void drive()
          }}><MousePointer2 size={15} />{manual ? 'Hand back to Pilot' : 'Take control'}</button>
        </> : <button className="button secondary" disabled={!ready || locked} onClick={() => void start(false)}><Power size={15} />Start computer</button>}
      </div>
      <small>{manual ? 'Click the desktop to use your keyboard and mouse.' : 'Chat and home files are saved locally. Pilot keeps working while you switch pages.'}</small>
    </aside>
    {confirm && <Modal title="Delete this Pilot chat?" onClose={() => setConfirm(false)}>
      <p>This permanently removes the conversation and its computer’s home files.</p>
      <div className="modal-actions"><button className="button ghost" onClick={() => setConfirm(false)}>Cancel</button><button disabled={locked} className="button danger" onClick={() => void stop(true)}>Delete chat</button></div>
    </Modal>}
  </div>
}
