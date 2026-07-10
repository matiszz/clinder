import { useCallback, useEffect, useMemo, useState } from 'react'
import { CardDeck } from './CardDeck'
import { DebugDrawer } from './DebugDrawer'
import type { HubState } from './types'
import { ago, pendingCards, sessionLabel } from './types'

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
          title="Do not disturb — cards accumulate quietly"
          onClick={toggleDnd}
        >
          {state.dnd ? '💤' : '🔔'}
        </button>
        <button className="ghost" title="Hide (esc)" onClick={() => void window.clinder.hide()}>
          ✕
        </button>
      </header>

      {cards.length > 0 ? (
        <CardDeck cards={cards} sessions={state.sessions} />
      ) : (
        <div className="quiet">
          <div className="quiet-hero">
            <span className="quiet-emoji">🧘</span>
            <p>No one is waiting on you.</p>
          </div>
          {sessions.length > 0 && (
            <ul className="board">
              {sessions.map((s) => {
                const { emoji, name } = sessionLabel(s)
                return (
                  <li key={s.key}>
                    <button
                      className="board-row"
                      title={`${s.cwd} — click to open this terminal`}
                      onClick={() => void window.clinder.focusSession(s.key)}
                    >
                      <span className="board-emoji">{emoji}</span>
                      <span className="board-name">{name}</span>
                      {s.remote && <span className="chip host">{s.host}</span>}
                      <span className="board-ago">{ago(s.lastEventAt)}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}

      <footer className="panel-foot">
        <span className="hints">← → ↑ pick · ↓ more · T type · D skip · G terminal</span>
        <button className="ghost tiny" onClick={() => setShowDebug((v) => !v)} title="Event explorer">
          ⚙
        </button>
      </footer>

      {showDebug && <DebugDrawer onClose={() => setShowDebug(false)} />}
    </div>
  )
}
