import { useCallback, useEffect, useMemo, useState } from 'react'
import { CardDeck } from './CardDeck'
import { DebugDrawer } from './DebugDrawer'
import type { HubState, Session } from './types'
import { ago, pendingCards, sessionLabel } from './types'

/** The fleet at a glance — every live session, named, newest activity first.
    Muted projects sink to the bottom, dimmed, and can be woken from here. */
function Board({ sessions }: { sessions: Session[] }): React.JSX.Element | null {
  if (!sessions.length) return null
  const ordered = [...sessions].sort((a, b) => Number(!!a.muted) - Number(!!b.muted))
  return (
    <>
      <span className="board-label">sessions</span>
      <ul className="board">
        {ordered.map((s) => {
          const { emoji, name } = sessionLabel(s)
          return (
            <li key={s.key}>
              <div className={s.muted ? 'board-row muted' : 'board-row'}>
                <button
                  className="board-go"
                  title={`${s.cwd} — open this terminal`}
                  onClick={() => void window.clinder.focusSession(s.key)}
                >
                  <span className="board-emoji">{emoji}</span>
                  <span className="board-name">{name}</span>
                  {s.remote && <span className="chip host">{s.host}</span>}
                </button>
                <button
                  className={s.muted ? 'chip mute-btn on' : 'chip mute-btn'}
                  title={
                    s.muted
                      ? 'Muted — this project deals no cards. Click to unmute.'
                      : 'Mute this project — it stays here, but deals no cards'
                  }
                  onClick={() => void window.clinder.toggleMute(s.key)}
                >
                  {s.muted ? 'muted' : 'mute'}
                </button>
                <span className="board-ago">{ago(s.lastEventAt)}</span>
              </div>
            </li>
          )
        })}
      </ul>
    </>
  )
}

export default function App(): React.JSX.Element {
  const [state, setState] = useState<HubState>({ sessions: {}, cards: [], dnd: false })
  const [showDebug, setShowDebug] = useState(false)
  const [, setTick] = useState(0)

  useEffect(() => {
    window.clinder.getState().then(setState)
    const off = window.clinder.onState(setState)
    const t = setInterval(() => setTick((n) => n + 1), 30_000) // keep "ago" fresh
    return () => {
      off()
      clearInterval(t)
    }
  }, [])

  const cards = useMemo(() => pendingCards(state), [state])
  const toggleDnd = useCallback(() => void window.clinder.toggleDnd(), [])

  // Esc hides the panel from the quiet/board state; with a card up the deck
  // owns the keyboard (its Esc closes the sheet first, then hides).
  useEffect(() => {
    if (cards.length > 0) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (showDebug) setShowDebug(false)
      else void window.clinder.hide()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [cards.length, showDebug])

  const sessions = useMemo(
    () =>
      Object.values(state.sessions)
        .filter((s) => !s.ended)
        .sort((a, b) => b.lastEventAt - a.lastEventAt),
    [state.sessions]
  )

  return (
    <div className="panel">
      <header className="panel-head">
        <span className="wordmark">clinder</span>
        <span className={cards.length ? 'count hot' : 'count'}>
          {cards.length ? `${cards.length} waiting` : 'all quiet'}
        </span>
        <button
          className={state.dnd ? 'ghost on' : 'ghost'}
          title={state.dnd ? 'Do not disturb is on — cards gather quietly' : 'Turn on do not disturb'}
          onClick={toggleDnd}
        >
          ☾
        </button>
        <button className="ghost" title="Hide (esc)" onClick={() => void window.clinder.hide()}>
          ✕
        </button>
      </header>

      {cards.length > 0 ? (
        <>
          <CardDeck cards={cards} sessions={state.sessions} />
          <div className="underboard">
            <Board sessions={sessions} />
          </div>
        </>
      ) : (
        <div className="quiet">
          <div className="quiet-hero">
            <span className="quiet-emoji">🍃</span>
            <p>Nothing needs you right now.</p>
          </div>
          <Board sessions={sessions} />
        </div>
      )}

      <footer className="panel-foot">
        <span className="hints">← → ↑ pick · ↓ more · T type · D skip · M mute · G terminal</span>
        <button className="ghost tiny" onClick={() => setShowDebug((v) => !v)} title="Event explorer">
          ⚙
        </button>
      </footer>

      {showDebug && <DebugDrawer onClose={() => setShowDebug(false)} />}
    </div>
  )
}
