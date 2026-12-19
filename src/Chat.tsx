import { memo, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, ArrowUp, ArrowUpRight, AudioLines, BookOpen, Brain, ChevronRight, GitFork, Code2, FileText, Globe, Image, LoaderCircle, Mic, MicOff, Pencil, RotateCcw, Search, Square, Terminal, ThumbsDown, ThumbsUp, TriangleAlert, Volume2, X } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import Markdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkMath from 'remark-math'
import 'katex/dist/katex.min.css'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import { ContextWheel } from './WorkspaceTools'
import { Choice } from './Choice'
import { greetingFor } from './greeting'
import { splitSearchSources } from './searchSources'
import { bytes, variantId, type Action, type ChatMode, type CatalogModel, type Message, type Project, type SearchStatus, type SquadronWorker, type Snapshot, type Thread, type Turn } from './types'
import { Brand, CopyButton, ErrorBanner, IconButton, ProgressView } from './ui'

const examples = [
  { icon: FileText, title: 'Draft an email', prompt: 'Help me draft a short, friendly email to follow up after a meeting.' },
  { icon: Code2, title: 'Explain some code', prompt: 'Explain how a hash map works with a short TypeScript example.' },
  { icon: BookOpen, title: 'Learn something', prompt: 'Explain why the moon has phases in simple terms.' },
]

export interface Reply {
  chatId: string
  turn: Turn
  message: number | null
  text: string
  reasoning: string
  searchStatus: SearchStatus | null
  squadron: SquadronWorker[][]
}

function codeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(codeText).join('')
  if (node && typeof node === 'object' && 'props' in node) return codeText((node.props as { children?: ReactNode }).children)
  return ''
}

function MarkdownLink({ url, children }: { url?: string; children: ReactNode }) {
  const [error, setError] = useState('')
  if (url?.startsWith("#")) return <a className="markdown-link" href={url}>{children}</a>
  if (!url || !/^https?:\/\//i.test(url)) return <span>{children}</span>
  let host = ''
  try { host = new URL(url).hostname.replace(/^www\./i, '') } catch { /* keep empty */ }
  const favicon = host ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=32` : undefined
  return <>
    <a className="link-pill" href={url} onClick={event => {
      event.preventDefault()
      void invoke('open_chat_link', { url }).catch(() => setError('Could not open link.'))
    }}>
      {favicon && <img className="link-pill-favicon" src={favicon} alt="" loading="lazy" />}
      <span className="link-pill-text">{children}</span>
      <ArrowUpRight size={13} className="link-pill-arrow" />
    </a>
    {error && <span role="alert"> {error}</span>}
  </>
}

function fixBrokenLinks(content: string): string {
  // Fix markdown links split across lines. Models sometimes output:
  // [text]\n(url) or [text])\nurl or [text](\nurl)
  return content
    .replace(/\[([^\]\n]{1,200})\]\s*\n\s*\((https?:\/\/[^)\s]+)\)/g, '[$1]($2)')
    .replace(/\[([^\]\n]{1,200})\]\)\s*\n\s*(https?:\/\/\S+)/g, '[$1]($2)')
    .replace(/\[([^\]\n]{1,200})\]\(\s*\n\s*(https?:\/\/[^)\s]+)\)/g, '[$1]($2)')
}

function MessageMarkdown({ content }: { content: string }) {
  const id = useId()
  const fixed = fixBrokenLinks(content)
  return <div className="markdown"><Markdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeHighlight, [rehypeKatex, { trust: false, maxExpand: 200, maxSize: 20, errorColor: '#ff6b6b' }]]} remarkRehypeOptions={{ clobberPrefix: `message-${id}-` }} skipHtml
    components={{
      img: ({ src, alt }) => <MarkdownLink url={typeof src === "string" ? src : undefined}>{alt || "Open image"}</MarkdownLink>,
      a: ({ children, href }) => <MarkdownLink url={href}>{children}</MarkdownLink>,
      pre: ({ children }) => {
        const code = Array.isArray(children) ? children[0] : children
        const language = code && typeof code === 'object' && 'props' in code
          ? (code.props as { className?: string }).className?.match(/language-([^ ]+)/)?.[1] : undefined
        return <div className="code-block"><div className="code-toolbar"><span>{language ?? 'Code'}</span><CopyButton code text={codeText(children).replace(/\n$/, '')} /></div><pre>{children}</pre></div>
      },
    }}>{fixed}</Markdown></div>
}

function SourceList({ sources }: { sources: ReturnType<typeof splitSearchSources>['sources'] }) {
  return <details className="chat-sources">
    <summary>
      <Globe size={15} className="sources-globe" aria-hidden="true" />
      <span>Sources</span>
      <span className="source-count" aria-label={`${sources.length} results`}>{sources.length}</span>
      <ChevronRight className="sources-chevron" size={15} aria-hidden="true" />
    </summary>
    <ul>
      {sources.map(({ url, host, title }) => <li key={url}>
        <MarkdownLink url={url}>
          <span className="source-site">{title || host}</span>
        </MarkdownLink>
      </li>)}
    </ul>
  </details>
}

function SquadronActivity({ workers, live }: { workers: SquadronWorker[]; live?: boolean }) {
  const finished = workers.filter(worker => worker.outcome).length
  const pending = live && finished < workers.length
  return <details className="squadron-activity">
    <summary>
      <GitFork size={15} aria-hidden="true" />
      <span>Parallax Squadron</span>
      <span className="squadron-progress" role="status">
        {pending && <LoaderCircle size={13} className="spin" aria-hidden="true" />}
        {live ? `${finished}/${workers.length} finished` : `${workers.length} ${workers.length === 1 ? 'worker' : 'workers'}`}
      </span>
      <ChevronRight size={14} className="sources-chevron" aria-hidden="true" />
    </summary>
    <ol>
      {workers.map(({ assignment, query, outcome }, index) => {
        const status = outcome?.status === 'complete' ? 'Complete'
          : outcome?.status === 'failed' ? 'Failed'
          : outcome?.status === 'stopped' || !live ? 'Stopped' : 'Pending'
        return <li key={index}>
          <div className="squadron-worker-header"><strong>Worker {index + 1}</strong><span data-status={status}>{status}</span></div>
          <p>{assignment}</p>
          {query && <p className="squadron-query"><Globe size={13} aria-hidden="true" />{query}</p>}
          {outcome && <p className="squadron-report">{outcome.report}</p>}
        </li>
      })}
    </ol>
  </details>
}

const MessageBubble = memo(function MessageBubble({ message, live, searchStatus, edit, regenerate, modelName }: {
  message: Message; live?: boolean; searchStatus?: SearchStatus | null; edit?: () => void; regenerate?: () => void; modelName?: string
}) {
  const [feedback, setFeedback] = useState<'up' | 'down' | null>(null)
  const [isSpeaking, setIsSpeaking] = useState(false)
  const user = message.role === 'user'
  const oldBlock = !user && message.content.trimStart().startsWith('<think>')
    ? message.content.trimStart().slice('<think>'.length) : null
  const end = oldBlock?.indexOf('</think>') ?? -1
  const reasoning = [message.reasoning, oldBlock === null ? '' : end === -1 ? oldBlock : oldBlock.slice(0, end)].filter(Boolean).join('\n\n')
  const content = oldBlock === null ? message.content : end >= 0 ? oldBlock.slice(end + '</think>'.length).trimStart() : ''
  const { body, sources } = user ? { body: content, sources: [] } : splitSearchSources(content)

  const speakText = [reasoning, content].filter(Boolean).join('\n\n')

  const toggleSpeak = () => {
    if (isSpeaking) {
      window.speechSynthesis.cancel()
      setIsSpeaking(false)
    } else if (speakText.trim()) {
      // Cancel any ongoing speech
      window.speechSynthesis.cancel()
      const utterance = new SpeechSynthesisUtterance(speakText)
      utterance.onend = () => setIsSpeaking(false)
      utterance.onerror = () => setIsSpeaking(false)
      // Pick a natural-sounding voice if available
      const voices = window.speechSynthesis.getVoices()
      const preferred = voices.find(v => v.lang.startsWith('en') && /natural|premium|enhanced/i.test(v.name))
        || voices.find(v => v.lang.startsWith('en'))
      if (preferred) utterance.voice = preferred
      utterance.rate = 1.0
      utterance.pitch = 1.0
      window.speechSynthesis.speak(utterance)
      setIsSpeaking(true)
    }
  }

  return <article className={`message ${user ? 'from-user' : 'from-model'}`} aria-label={user ? 'Your message' : 'Model response'}>
    {!user && <div className="message-mark"><Brand /></div>}
    <div className="message-body">
      {!user && <span className="message-author">{modelName || 'Parallax'}</span>}
      {searchStatus === 'searching' ? <div className="turn-search" role="status"><LoaderCircle size={15} className="spin" aria-hidden="true" /> Searching the web...</div>
        : (searchStatus === 'failed' || message.search_failed) && <div className="turn-search search-failed" role="status"><TriangleAlert size={15} aria-hidden="true" /> Failed to search</div>}
      {message.squadron?.map((workers, index) => <SquadronActivity key={index} workers={workers} live={live} />)}
      {user ? <div className="user-content">
        {message.images && message.images.length > 0 && <div className="message-images">
          {message.images.map((img, i) => <img key={i} src={img} alt={`Attachment ${i + 1}`} />)}
        </div>}
        {content && <MessageMarkdown content={content} />}
      </div> : <>
        {reasoning && <details className="reasoning-block">
          <summary><ChevronRight size={16} /> {live && !content.trim() ? 'Thinking…' : 'Reasoning'}</summary>
          <div className="reasoning-content"><MessageMarkdown content={reasoning} /></div>
        </details>}
        {body.trim() ? <MessageMarkdown content={body} /> : live && !reasoning && !sources.length ?
          <span role="status" className="working"><LoaderCircle size={17} className="spin" /> Generating reply…</span> : null}
        {sources.length > 0 && <SourceList sources={sources} />}
      </>}
      {!live && (content || reasoning || message.squadron?.length) && <div className="message-actions">
        {!user && <>
          <IconButton title={isSpeaking ? 'Stop speaking' : 'Read aloud'} onClick={toggleSpeak}>
            {isSpeaking ? <Square size={15} fill="currentColor" /> : <Volume2 size={15} className={isSpeaking ? 'feedback-active' : ''} />}
          </IconButton>
          <IconButton title="Good response" onClick={() => setFeedback(f => f === 'up' ? null : 'up')}><ThumbsUp size={15} className={feedback === 'up' ? 'feedback-active' : ''} /></IconButton>
          <IconButton title="Bad response" onClick={() => setFeedback(f => f === 'down' ? null : 'down')}><ThumbsDown size={15} className={feedback === 'down' ? 'feedback-active' : ''} /></IconButton>
        </>}
        <CopyButton text={user ? content : [reasoning, content].filter(Boolean).join('\n\n')} />
        {edit && <IconButton title="Edit message" onClick={edit}><Pencil size={15} /></IconButton>}
        {regenerate && <IconButton title="Regenerate reply" onClick={regenerate}><RotateCcw size={15} /></IconButton>}
      </div>}
    </div>
  </article>
})

const LazyMessage = memo(function LazyMessage({ message, heightCache, ...props }: {
  message: Message
  heightCache: React.MutableRefObject<Map<number, number>>
  live?: boolean
  searchStatus?: SearchStatus | null
  edit?: () => void
  regenerate?: () => void
  modelName?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(true)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setActive(true)
      } else {
        heightCache.current.set(message.id, el.offsetHeight)
        setActive(false)
      }
    }, { rootMargin: '800px 0px' })
    observer.observe(el)
    return () => observer.disconnect()
  }, [message.id, heightCache])

  const cachedHeight = heightCache.current.get(message.id)
  return <div ref={ref} style={!active && cachedHeight ? { minHeight: cachedHeight } : undefined}>
    {active
      ? <MessageBubble message={message} {...props} />
      : <div className="message-placeholder" aria-hidden="true" />}
  </div>
})

export function Chat({ mode, project, projectControl, mcpControl, usedContext, snapshot, catalog, action, thread, reply, busy, compose, stop, chooseModels, reload, selectModel, toggleSearch, toggleThinking }: {
  mode: ChatMode
  project: Project | null
  projectControl: ReactNode
  mcpControl: ReactNode
  usedContext: number | null
  snapshot: Snapshot
  catalog: CatalogModel[]
  action: Action
  thread: Thread | null
  reply: Reply | null
  busy: boolean
  compose: (turn: Turn) => Promise<void>
  stop: () => void
  chooseModels: () => void
  reload: (id: string) => void
  selectModel: (id: string) => void
  toggleSearch: () => void
  toggleThinking: (id: string, enabled: boolean) => void
}) {
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState<number | null>(null)
  const [images, setImages] = useState<string[]>([])
  const [compacting, setCompacting] = useState(false)
  const [isRecording, setIsRecording] = useState(false)
  const [recordingTime, setRecordingTime] = useState(0)
  const [voiceMode, setVoiceMode] = useState(false)
  const [continuousMode, setContinuousMode] = useState(false)
  const [isSpeaking, setIsSpeaking] = useState(false)
  const [greeting, setGreeting] = useState(() => greetingFor(new Date(), navigator.language))
  const textarea = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const sticky = useRef(true)
  const heightCache = useRef<Map<number, number>>(new Map())
  const mediaRecorder = useRef<MediaRecorder | null>(null)
  const audioChunks = useRef<Blob[]>([])
  const recordingTimer = useRef<number | null>(null)
  const lastSpokenId = useRef<number | null>(null)
  const voiceModeRef = useRef(voiceMode)
  voiceModeRef.current = voiceMode
  const continuousModeRef = useRef(continuousMode)
  continuousModeRef.current = continuousMode
  // Continuous mode audio monitoring
  const audioContextRef = useRef<AudioContext | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const continuousStreamRef = useRef<MediaStream | null>(null)
  const monitorIntervalRef = useRef<number | null>(null)
  const silenceStartRef = useRef<number | null>(null)
  const speechStartRef = useRef<number | null>(null)
  // State refs for use inside the monitoring interval closure
  const isRecordingRef = useRef(isRecording)
  isRecordingRef.current = isRecording
  const busyRef = useRef(busy)
  busyRef.current = busy
  const isSpeakingRef = useRef(isSpeaking)
  isSpeakingRef.current = isSpeaking
  const threadId = thread?.conversation.id
  const activeReply = reply && (!threadId || reply.chatId === threadId) ? reply : null
  const ready = snapshot.server.phase === 'ready'
  const loading = snapshot.server.phase === 'loading'
  const canCompose = ready
  const messages = thread?.messages ?? []
  let visible = messages
  if (activeReply) {
    const turn = activeReply.turn
    if (turn.type === 'send') {
      const last = messages.at(-1)
      visible = last?.role === 'user'
        ? [...messages.slice(0, -1), { ...last, content: `${last.content}\n\n${turn.content}`, images: turn.images ?? last.images }]
        : [...messages, { id: -1, role: 'user', content: turn.content, reasoning: '', search_failed: false, images: turn.images }]
    } else if (turn.type === 'edit') {
      visible = messages.filter(message => message.id <= turn.message).map(message =>
        message.id === turn.message ? { ...message, content: turn.content } : message)
    } else {
      const lastUser = messages.findLastIndex(message => message.role === 'user')
      visible = messages.slice(0, lastUser + 1)
    }
    visible = [...visible, { id: activeReply.message ?? -2, role: 'assistant', content: activeReply.text, reasoning: activeReply.reasoning, search_failed: activeReply.searchStatus === 'failed', squadron: activeReply.squadron }]
  }
  const latest = visible.at(-1)

  useEffect(() => {
    sticky.current = true
    setDraft('')
    setEditing(null)
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [threadId])
  useEffect(() => {
    if (sticky.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [latest?.id, latest?.content, latest?.reasoning, latest?.squadron])
  useEffect(() => {
    const field = textarea.current
    if (field) {
      field.style.height = 'auto'
      field.style.height = `${Math.min(field.scrollHeight, 160)}px`
    }
  }, [draft])

  useEffect(() => {
    const update = () => setGreeting(greetingFor(new Date(), navigator.language))
    const timer = window.setInterval(update, 15_000)
    window.addEventListener('focus', update)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', update) }
  }, [])

  // Build picker options from the catalog: one entry per model family,
  // auto-selecting the best quantization that fits the hardware.

  // Estimate available memory for fit checks (VRAM for CUDA, else system RAM).
  const hardware = snapshot.hardware
  const accelerator = hardware.cuda ? 'cuda' : hardware.metal ? 'metal' : hardware.vulkan ? 'vulkan' : 'cpu'
  const availableBytes = accelerator === 'cuda' && hardware.vram
    ? hardware.vram
    : hardware.availableMemory

  // Quantization quality order (highest first).
  const QUANT_RANK: Record<string, number> = { 'BF16': 7, 'Q8_0': 6, 'Q6_K': 5, 'Q5_K_M': 4, 'Q4_K_M': 3, 'Q3_K_M': 2, 'Q2_K': 1 }

  type PickerEntry = {
    id: string
    familyId: string
    label: string
    detail?: string
    icon?: ReactNode
    badge?: string
    isNew?: boolean
    downloaded: boolean
    downloading: boolean
    progress?: number
    tooBig: boolean
    bytes: number
  }

  const now = new Date()
  const DEPRECATION_SOON_DAYS = 45

  const entries: PickerEntry[] = []
  for (const model of catalog) {
    if (model.status !== 'available' || !model.variants.length) continue

    // Skip models past their deprecation date.
    if (model.deprecationDate) {
      const deprecation = new Date(`${model.deprecationDate}T00:00:00`)
      if (now >= deprecation) continue
    }

    // Badge for models nearing deprecation.
    let badge: string | undefined
    if (model.deprecationDate) {
      const deprecation = new Date(`${model.deprecationDate}T00:00:00`)
      const daysLeft = Math.ceil((deprecation.getTime() - now.getTime()) / 86_400_000)
      if (daysLeft <= DEPRECATION_SOON_DAYS) {
        const dateStr = deprecation.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
        badge = `Leaving ${dateStr}`
      }
    }

    // Pick the best variant that fits the hardware (highest quantization quality).
    const fitting = model.variants
      .filter(v => v.bytes <= availableBytes)
      .sort((a, b) => (QUANT_RANK[b.quantization] ?? 0) - (QUANT_RANK[a.quantization] ?? 0))
    const best = fitting[0]
    const tooBig = !best

    // Check if any variant of this family is downloaded.
    const familyInstalled = snapshot.models.find(m => m.availableOnDisk && m.id.startsWith(`${model.id}-`))
    const familyDownload = snapshot.downloads.find(d => d.id.startsWith(`${model.id}-`) && !['completed', 'paused'].includes(d.progress.phase))

    // The variant to use: best downloaded one, else the best fitting one.
    const targetVariant = familyInstalled
      ? model.variants.find(v => variantId(model, v) === familyInstalled.id) ?? best
      : best

    const targetId = targetVariant ? variantId(model, targetVariant) : ''
    const downloading = !!familyDownload
    const progress = familyDownload && familyDownload.progress.total > 0
      ? Math.round((familyDownload.progress.bytes / familyDownload.progress.total) * 100)
      : undefined

    const isNew = model.id === 'parallax-2.5-mini'
    entries.push({
      id: targetId || model.id,
      familyId: model.id,
      label: model.name,
      detail: downloading ? `${progress ?? 0}%` : familyInstalled ? bytes(targetVariant?.bytes ?? 0) : undefined,
      icon: <Brand />,
      badge,
      isNew,
      downloaded: !!familyInstalled,
      downloading,
      progress,
      tooBig,
      bytes: targetVariant?.bytes ?? 0,
    })
  }
  // Also include imported models that aren't in the catalog.
  for (const model of snapshot.models) {
    if (model.imported && model.availableOnDisk && !entries.some(e => e.id === model.id)) {
      entries.push({
        id: model.id,
        familyId: model.id,
        label: model.name,
        detail: bytes(model.bytes),
        icon: <Brand />,
        downloaded: true,
        downloading: false,
        tooBig: false,
        bytes: model.bytes,
      })
    }
  }

  // Sort: Parallax 2.5 Mini first, then the rest in catalog order.
  entries.sort((a, b) => {
    if (a.familyId === 'parallax-2.5-mini') return -1
    if (b.familyId === 'parallax-2.5-mini') return 1
    return 0
  })

  const serverModelId = snapshot.server.modelId ?? ''
  const activeEntry = serverModelId
    ? entries.find(e => e.downloaded && (e.id === serverModelId || serverModelId.startsWith(`${e.familyId}-`)))
    : undefined
  const activeModel = activeEntry?.id ?? ''

  const handlePick = (id: string) => {
    if (id === 'settings') { chooseModels(); return }
    const entry = entries.find(e => e.id === id)
    if (!entry) return
    if (entry.tooBig) {
      window.alert('Model is too big for your system')
      return
    }
    if (entry.downloaded) {
      if (id !== activeModel || !ready) selectModel(id)
    } else if (!entry.downloading) {
      void action('start_download', { id })
    }
  }

  const thinking = ready && !!activeModel && (snapshot.modelPreferences[activeModel] ?? snapshot.defaultModelPreferences).reasoning !== 'disabled'

  const handleCompact = async () => {
    if (!threadId || compacting || busy) return
    setCompacting(true)
    try {
      await action('compact_chat', { id: threadId })
    } finally {
      setCompacting(false)
    }
  }

  const startRecording = async (existingStream?: MediaStream) => {
    try {
      const stream = existingStream ?? await navigator.mediaDevices.getUserMedia({ audio: true })
      const recorder = new MediaRecorder(stream)
      mediaRecorder.current = recorder
      audioChunks.current = []

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunks.current.push(event.data)
      }

      recorder.onstop = async () => {
        if (!existingStream) stream.getTracks().forEach(track => track.stop())
        const blob = new Blob(audioChunks.current, { type: 'audio/webm' })
        const reader = new FileReader()
        reader.onload = async () => {
          const base64 = (reader.result as string).split(',')[1]
          try {
            const text = await invoke<string>('transcribe_audio', { audioBase64: base64 })
            if (voiceModeRef.current && text.trim()) {
              sticky.current = true
              const turn: Turn = { type: 'send', content: text.trim() }
              void compose(turn)
            } else {
              setDraft(prev => prev ? `${prev} ${text}` : text)
            }
          } catch (error) {
            console.error('Transcription failed:', error)
          }
        }
        reader.readAsDataURL(blob)
      }

      recorder.start()
      setIsRecording(true)
      setRecordingTime(0)
      recordingTimer.current = window.setInterval(() => {
        setRecordingTime(t => t + 1)
      }, 1000)
    } catch (error) {
      console.error('Microphone access failed:', error)
    }
  }

  const stopRecording = () => {
    if (mediaRecorder.current && isRecordingRef.current) {
      mediaRecorder.current.stop()
      setIsRecording(false)
      if (recordingTimer.current) {
        clearInterval(recordingTimer.current)
        recordingTimer.current = null
      }
    }
  }

  // ── Continuous mode: silence-detection voice loop ──────────────────
  const SPEECH_THRESHOLD = 18   // avg frequency value (0-255) above which we consider speech
  const SILENCE_MS = 1400       // stop recording after this much silence
  const MIN_SPEECH_MS = 250     // ignore blips shorter than this

  const stopContinuousMonitoring = () => {
    if (monitorIntervalRef.current) {
      clearInterval(monitorIntervalRef.current)
      monitorIntervalRef.current = null
    }
    if (continuousStreamRef.current) {
      continuousStreamRef.current.getTracks().forEach(t => t.stop())
      continuousStreamRef.current = null
    }
    if (audioContextRef.current) {
      audioContextRef.current.close()
      audioContextRef.current = null
    }
    analyserRef.current = null
    silenceStartRef.current = null
    speechStartRef.current = null
  }

  const startContinuousMonitoring = async () => {
    if (monitorIntervalRef.current) return // already running
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      continuousStreamRef.current = stream
      const ctx = new AudioContext()
      audioContextRef.current = ctx
      const source = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 256
      analyser.smoothingTimeConstant = 0.3
      source.connect(analyser)
      analyserRef.current = analyser

      const dataArray = new Uint8Array(analyser.frequencyBinCount)

      monitorIntervalRef.current = window.setInterval(() => {
        const analyser = analyserRef.current
        if (!analyser) return
        analyser.getByteFrequencyData(dataArray)
        let sum = 0
        for (let i = 0; i < dataArray.length; i++) sum += dataArray[i]
        const avg = sum / dataArray.length
        const now = Date.now()
        const recording = isRecordingRef.current
        const busyNow = busyRef.current
        const speaking = isSpeakingRef.current

        if (avg > SPEECH_THRESHOLD) {
          silenceStartRef.current = null
          if (speaking) {
            // User interrupted TTS — cancel speech and start recording
            window.speechSynthesis.cancel()
            setIsSpeaking(false)
            speechStartRef.current = now
            return
          }
          if (speechStartRef.current === null) {
            speechStartRef.current = now
          } else if (now - speechStartRef.current >= MIN_SPEECH_MS && !recording && !busyNow) {
            speechStartRef.current = null
            void startRecording(continuousStreamRef.current ?? undefined)
          }
        } else {
          speechStartRef.current = null
          if (recording) {
            if (silenceStartRef.current === null) {
              silenceStartRef.current = now
            } else if (now - silenceStartRef.current >= SILENCE_MS) {
              silenceStartRef.current = null
              stopRecording()
            }
          }
        }
      }, 100)
    } catch (error) {
      console.error('Continuous monitoring failed:', error)
    }
  }

  // Auto-speak the latest assistant message when voice mode is on and generation completes
  useEffect(() => {
    if (!voiceMode || busy || isRecording || isSpeaking) return
    const latest = visible.at(-1)
    if (!latest || latest.role !== 'assistant' || latest.id === lastSpokenId.current) return
    const text = [latest.reasoning, latest.content].filter(Boolean).join('\n\n').trim()
    if (!text) return
    lastSpokenId.current = latest.id
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.onend = () => setIsSpeaking(false)
    utterance.onerror = () => setIsSpeaking(false)
    const voices = window.speechSynthesis.getVoices()
    const preferred = voices.find(v => v.lang.startsWith('en') && /natural|premium|enhanced/i.test(v.name))
      || voices.find(v => v.lang.startsWith('en'))
    if (preferred) utterance.voice = preferred
    utterance.rate = 1.0
    window.speechSynthesis.speak(utterance)
    setIsSpeaking(true)
  }, [voiceMode, busy, isRecording, isSpeaking, visible])

  // Voice mode: start/stop recording or continuous monitoring based on mode
  useEffect(() => {
    if (!voiceMode || !canCompose) {
      if (continuousMode) stopContinuousMonitoring()
      return
    }
    if (continuousMode) {
      // Continuous mode: start silence detection instead of auto-recording
      if (!busy && !isRecording && !isSpeaking) {
        void startContinuousMonitoring()
      }
    } else {
      // Classic voice mode: auto-start recording when idle
      if (busy || isRecording || isSpeaking) return
      const latest = visible.at(-1)
      if (latest?.role === 'user') return
      void startRecording()
    }
  }, [voiceMode, continuousMode, busy, isRecording, isSpeaking, canCompose, visible])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopContinuousMonitoring()
      window.speechSynthesis.cancel()
    }
  }, [])

  const submit = () => {
    if ((!draft.trim() && !images.length) || !canCompose || busy) return
    sticky.current = true
    const content = draft.trim()
    const turn: Turn = editing === null
      ? { type: 'send', content, images: images.length ? images : undefined }
      : { type: 'edit', message: editing, content }
    setDraft('')
    setImages([])
    setEditing(null)
    void compose(turn)
  }

  const handleImageSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files
    if (!files) return
    for (const file of Array.from(files)) {
      if (!file.type.startsWith('image/')) continue
      const reader = new FileReader()
      reader.onload = () => setImages(prev => [...prev, reader.result as string])
      reader.readAsDataURL(file)
    }
    event.target.value = ''
  }

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items
    if (!items) return
    const imageFiles: File[] = []
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile()
        if (file) imageFiles.push(file)
      }
    }
    if (imageFiles.length === 0) return
    event.preventDefault()
    for (const file of imageFiles) {
      const reader = new FileReader()
      reader.onload = () => setImages(prev => [...prev, reader.result as string])
      reader.readAsDataURL(file)
    }
  }

  const toggleVoiceMode = () => {
    const next = !voiceMode
    setVoiceMode(next)
    if (!next) {
      setContinuousMode(false)
      stopContinuousMonitoring()
      if (isRecording) stopRecording()
      window.speechSynthesis.cancel()
      setIsSpeaking(false)
    }
  }

  const toggleContinuousMode = () => {
    const next = !continuousMode
    setContinuousMode(next)
    if (!next) {
      stopContinuousMonitoring()
      if (isRecording) stopRecording()
    } else if (!voiceMode) {
      setVoiceMode(true)
    }
  }

  return <div className="chat">
    <div ref={scroller} className={`chat-scroll ${visible.length ? '' : 'empty-scroll'}`} onScroll={event => {
      const el = event.currentTarget
      sticky.current = el.scrollHeight - el.clientHeight - el.scrollTop < 90
    }}>
      {visible.length === 0 ? <div className="chat-empty">
        {mode === 'agent' ? <div className="mechanic-welcome">
          <div className="mechanic-hero">
            <div className="mechanic-icon"><Terminal size={32} /></div>
            <h1>{project ? `Welcome to ${project.name}` : 'Parallax Mechanic'}</h1>
            <p>{project
              ? 'Your AI coding assistant is ready. Ask me to explore, explain, or modify your code.'
              : 'Select a project to start coding with your AI assistant.'}</p>
          </div>
          <div className="mechanic-actions">
            <button className="mechanic-action" onClick={() => {
              setDraft('Explore this project and explain what it does')
              textarea.current?.focus()
            }}>
              <FileText size={18} />
              <span><strong>Explore project</strong><small>Understand the codebase structure</small></span>
              <ArrowRight size={15} />
            </button>
            <button className="mechanic-action" onClick={() => {
              setDraft('Find all TODO and FIXME comments in this project')
              textarea.current?.focus()
            }}>
              <Search size={18} />
              <span><strong>Find code</strong><small>Search for patterns across files</small></span>
              <ArrowRight size={15} />
            </button>
            <button className="mechanic-action" onClick={() => {
              setDraft('Run the test suite and report the results')
              textarea.current?.focus()
            }}>
              <Terminal size={18} />
              <span><strong>Run tests</strong><small>Execute commands in the project</small></span>
              <ArrowRight size={15} />
            </button>
          </div>
        </div> : <>
          <h1>{greeting}</h1>
          {ready && <p>Start a conversation with your local model.</p>}
        </>}
        {ready && mode === 'chat' ? <div className="example-grid">{examples.map(({ icon: Icon, title, prompt }) => <button key={title} className="example" onClick={() => {
          setDraft(prompt)
          textarea.current?.focus()
        }}><Icon size={18} /><span>{title}</span><ArrowRight size={15} /></button>)}</div>
          : loading ? <div className="inline-notice"><LoaderCircle size={17} className="spin" /> Loading model…</div>
          : null}
        {snapshot.runtimeProgress && <ProgressView progress={snapshot.runtimeProgress} />}
      </div> : <div className="message-list">
        {visible.map(message => <LazyMessage key={message.id} message={message} heightCache={heightCache}
          modelName={activeEntry?.label}
          live={!!activeReply && message.id === latest?.id}
          searchStatus={activeReply && message.id === latest?.id ? activeReply.searchStatus : null}
          edit={message.role === 'user' && !busy && ready ? () => { setEditing(message.id); setDraft(message.content); textarea.current?.focus() } : undefined}
          regenerate={message.role === 'assistant' && message.id === latest?.id && !busy && ready ? () => { sticky.current = true; void compose({ type: 'regenerate' }) } : undefined} />)}
        {latest?.role === 'user' && !busy && ready && <button className="button ghost regenerate" onClick={() => { sticky.current = true; void compose({ type: 'regenerate' }) }}><RotateCcw size={15} /> Regenerate reply</button>}
      </div>}
    </div>
    <div className="composer-region">
      {snapshot.server.detail && <div className="chat-status"><ErrorBanner text={snapshot.server.detail} />{snapshot.server.phase === 'error' && snapshot.server.modelId && <button className="button secondary" onClick={() => reload(snapshot.server.modelId!)}>Reload model</button>}</div>}
      <form className="composer" onSubmit={event => { event.preventDefault(); submit() }}>
        {projectControl}
        {editing !== null && <div className="editing-note">Editing this message replaces replies that follow it.<button className="text-link" type="button" onClick={() => { setEditing(null); setDraft('') }}>Cancel edit</button></div>}
        {images.length > 0 && <div className="image-preview">
          {images.map((img, i) => <div className="image-preview-item" key={i}>
            <img src={img} alt={`Upload ${i + 1}`} />
            <button type="button" className="image-remove" onClick={() => setImages(prev => prev.filter((_, idx) => idx !== i))}><X size={12} /></button>
          </div>)}
        </div>}
        <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={handleImageSelect} />
        <div className="composer-input">
          <textarea ref={textarea} rows={1} value={draft} maxLength={60000} onChange={event => setDraft(event.target.value)}
            onPaste={handlePaste}
            aria-label="Message" placeholder={mode === 'agent' && !project ? 'Ask Mechanic anything…' : ready ? 'Message Parallax…' : loading ? 'Model is loading…' : 'Load a model...'}
            disabled={!canCompose} onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit() }
            }} />
        </div>
        <div className="composer-controls">
          <div className="composer-toggles">
          <div className="composer-toggle-group">
          <button type="button" className="composer-toggle" aria-pressed={snapshot.settings.webSearch} disabled={busy}
            title="When enabled, the model can send search queries to public providers" onClick={toggleSearch}><Globe size={15} /></button>
          <button type="button" className="composer-toggle" aria-pressed={thinking} disabled={busy || !ready || !activeModel}
            title="Thinking applies to this model’s next reply" onClick={() => toggleThinking(activeModel, !thinking)}><Brain size={15} /></button>
          <button type="button" className="composer-toggle" disabled={busy || !canCompose}
            title="Attach images for vision models" onClick={() => fileInput.current?.click()}><Image size={15} /></button>
          {mcpControl}
          </div>
          </div>
          <Choice label="Chat model" className="composer-model" disabled={busy || loading}
            value={activeModel || 'settings'}
            placeholder="Select model"
            options={[
              ...entries.map(e => ({
                value: e.id,
                label: e.label,
                icon: e.icon,
                badge: e.badge,
                isNew: e.isNew,
                detail: e.downloading ? `${e.progress ?? 0}%` : e.tooBig ? 'Too big' : undefined,
              })),
              { value: 'settings', label: 'Models in Settings' },
            ]}
            onChange={handlePick} />

          {isRecording && <span className="recording-indicator">
            <span className="recording-dot" />
            {Math.floor(recordingTime / 60)}:{String(recordingTime % 60).padStart(2, '0')}
          </span>}
          <button type="button" className={`mic-button ${voiceMode ? 'voice-active' : ''} ${isRecording ? 'recording' : ''}`}
            aria-label={voiceMode ? 'Voice mode on — tap to exit' : 'Voice mode — tap to start hands-free conversation'}
            title={voiceMode ? 'Voice mode on — tap to exit' : 'Voice mode — tap to start hands-free conversation'}
            disabled={!canCompose || busy}
            onClick={toggleVoiceMode}>
            {isRecording ? <MicOff size={18} /> : <Mic size={18} />}
          </button>
          {voiceMode && <button type="button" className={`composer-toggle voice-mode-toggle ${continuousMode ? 'active' : ''}`}
            aria-pressed={continuousMode}
            title={continuousMode ? 'Continuous mode on — tap to exit' : 'Continuous mode — talk naturally, no tapping'}
            disabled={!canCompose || busy}
            onClick={toggleContinuousMode}>
            <AudioLines size={15} />
          </button>}
          {activeReply ? <button type="button" className="send-button" aria-label="Stop generation" title="Stop generation" onClick={stop}><Square size={15} fill="currentColor" /></button>
            : <button type="submit" className="send-button" aria-label="Send message" title="Send message" disabled={!canCompose || busy || (!draft.trim() && !images.length)}><ArrowUp size={21} /></button>}
        </div>
      </form>
      <div className="composer-footer">
        <span>Parallax can make mistakes. Check important information.</span>
        {snapshot.activeContext !== null && <ContextWheel used={usedContext ?? (!messages.length ? 0 : null)} total={snapshot.activeContext}
          onCompact={threadId && messages.length >= 2 && ready && !busy ? () => void handleCompact() : undefined}
          compacting={compacting} />}
      </div>
    </div>
  </div>
}
