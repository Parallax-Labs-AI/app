import { X } from 'lucide-react'
import GravityLetters from './rareui/GravityLetters'
import { IconButton } from './ui'

// A little animated intro for the new Parallax 2.5 generation. Shown on the
// setup welcome and once in chat. Hold anywhere on the panel to pour more 2.5s.
export function NewIn25({ compact = false, onDismiss }: { compact?: boolean; onDismiss?: () => void }) {
  return <aside className={`intro-card ${compact ? 'intro-compact' : ''}`}>
    {onDismiss && <span className="intro-dismiss">
      <IconButton title="Dismiss" onClick={onDismiss}><X size={15} /></IconButton>
    </span>}
    <div className="intro-stage" aria-hidden="true">
      <GravityLetters type="numbers" items={['2', '.', '5']} maxGlyphs={26} size={30} color="var(--accent)" gravity={640} />
    </div>
    <div className="intro-copy">
      <p className="intro-kicker">New</p>
      <h2>Parallax 2.5 Mini</h2>
      <p>The next generation of Parallax models is rolling out now. It appears in the model picker as soon as the official files are verified{compact ? '' : ' — hold anywhere on the panel above to pour some 2.5s'}.</p>
    </div>
  </aside>
}
