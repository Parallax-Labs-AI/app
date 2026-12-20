import { Sparkle } from 'lucide-react'
import './newIn26.css'

export function NewIn26() {
  return <article className="mini26">
    <div className="mini26-sky" aria-hidden="true">
      <svg viewBox="0 0 480 204" preserveAspectRatio="xMidYMid slice">
        {[0, 1, 2].map(layer => <g key={layer} className="mini26-stars">
          {Array.from({ length: 48 }, (_, i) => <circle key={i}
            cx={(i * 137 + layer * 43) % 479} cy={(i * i * 7 + i * 41 + layer * 113) % 203}
            r={0.45 + layer * 0.28} opacity={0.28 + i % 6 / 8} />)}
        </g>)}
        <g className="mini26-rings" transform="rotate(-13 240 102)">
          {[0, 1, 2].map(i => <ellipse key={i} cx="240" cy="102" rx={176 + 20 * i} ry={62 + 12 * i} />)}
          <ellipse className="mini26-comet" cx="240" cy="102" rx="196" ry="74" pathLength="100" />
        </g>
      </svg>
      <div className="mini26-number"><span>2</span><span>.</span><span>6</span><Sparkle size={22} /></div>
    </div>
    <div className="mini26-copy">
      <h2>Parallax 2.6 Mini</h2>
      <p>Building on 2.5 Mini, our new model brings sharper reasoning and a more natural conversational style. It follows detailed instructions more closely and keeps track of what matters as you ask follow-up questions.</p>
    </div>
  </article>
}
