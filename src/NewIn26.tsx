import './newIn26.css'

export function NewIn26() {
  return <article className="release26">
    <div className="release26-sky" aria-hidden="true">
      <svg viewBox="0 0 480 216" preserveAspectRatio="xMidYMid slice">
        {[0, 1, 2].map(layer => <g key={layer} className="release26-stars">
          {Array.from({ length: 60 }, (_, i) => <circle key={i}
            cx={(i * 137 + layer * 43) % 479} cy={(i * i * 7 + i * 41 + layer * 113) % 215}
            r={0.45 + layer * 0.28} opacity={0.28 + i % 6 / 8} />)}
        </g>)}
        <path className="release26-trail" d="M80 15l-48 28M438 66l-39 23" />
        <path className="release26-flare" d="M350 24q0 13 10 13-10 0-10 13 0-13-10-13 10 0 10-13" />
      </svg>
      <div className="release26-planet" />
      <div className="release26-lockup">
        <strong>2.6</strong>
        <span>9B parameters</span>
      </div>
    </div>
    <div className="release26-copy">
      <h2>Parallax 2.6</h2>
      <p>Meet our new 9-billion-parameter model. Work through a tricky proof, debug your code, or turn a rough idea into a plan, all on your device.</p>
      <p>Choose from seven GGUF downloads, starting at 3.92 GB.</p>
    </div>
  </article>
}
