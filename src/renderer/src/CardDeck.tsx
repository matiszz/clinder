import { useCallback, useEffect, useRef, useState } from 'react'
import { motion, useMotionValue, useReducedMotion, useTransform } from 'motion/react'
import type { Card, CardOption, Session } from './types'
import { ago, sessionLabel } from './types'

const THRESHOLD = 90
const VELOCITY = 550

type Dir = 0 | 1 | 2 | 3 // left, right, up, down
const DIR_VECTOR: Record<Dir, { x: number; y: number }> = {
  0: { x: -1, y: 0 },
  1: { x: 1, y: 0 },
  2: { x: 0, y: -1 },
  3: { x: 0, y: 1 }
}

export function CardDeck({
  cards,
  sessions
}: {
  cards: Card[]
  sessions: Record<string, Session>
}): React.JSX.Element {
  const top = cards[0]
  const session = sessions[top.sessionKey]
  const [sheet, setSheet] = useState(false)
  const [typing, setTyping] = useState(false)
  const [busy, setBusy] = useState(false)
  const [exitDir, setExitDir] = useState<Dir | null>(null)
  const [hoverDir, setHoverDir] = useState<Dir | null>(null)

  const reducedMotion = useReducedMotion()
  const x = useMotionValue(0)
  const y = useMotionValue(0)
  // gentle tilt, like a card held loosely — not a fling warning
  const rotate = useTransform(x, [-240, 240], reducedMotion ? [0, 0] : [-8, 8])

  // New top card → clean slate.
  useEffect(() => {
    setSheet(false)
    setTyping(false)
    setBusy(false)
    setExitDir(null)
    setHoverDir(null)
    x.set(0)
    y.set(0)
  }, [top.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const act = useCallback(
    async (option: CardOption, typedText?: string, dir: Dir | null = null) => {
      if (busy) return
      if (option.action.type === 'text' && !option.action.text && !typedText) {
        setTyping(true)
        return
      }
      setBusy(true)
      if (dir !== null) setExitDir(dir)
      const res = await window.clinder.answer(top.id, option.key, typedText)
      setBusy(false)
      if (!res.ok) {
        setExitDir(null) // spring back; the error banner arrives via state
        if (res.error === 'needs-text') setTyping(true)
      } else if (option.action.type === 'focus') {
        setExitDir(null)
      }
      setTyping(false)
      setSheet(false)
    },
    [busy, top.id]
  )

  const actDir = useCallback(
    (dir: Dir) => {
      if (dir === 3) {
        setSheet(true)
        return
      }
      const option = top.options[dir]
      if (option) void act(option, undefined, dir)
    },
    [top, act]
  )

  // Keyboard: the fast path.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (typing) return // textarea owns the keyboard
      if (e.key === 'Escape') {
        if (sheet) setSheet(false)
        else void window.clinder.hide()
        return
      }
      if (e.key === 'ArrowLeft') actDir(0)
      else if (e.key === 'ArrowRight') actDir(1)
      else if (e.key === 'ArrowUp') actDir(2)
      else if (e.key === 'ArrowDown' || e.key === ' ') setSheet((v) => !v)
      else if (/^[1-9]$/.test(e.key)) {
        const option = top.options[Number(e.key) - 1]
        if (option) void act(option, undefined, 1)
      } else if (e.key === 't' || e.key === 'T') setTyping(true)
      else if (e.key === 'm' || e.key === 'M') {
        setExitDir(3)
        void window.clinder.toggleMute(top.sessionKey)
      } else if (e.key === 'd' || e.key === 'D' || e.key === 'Backspace') {
        setExitDir(3)
        void window.clinder.dismiss(top.id)
      } else if (e.key === 'g' || e.key === 'G') void window.clinder.focusSession(top.sessionKey)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [top, sheet, typing, act, actDir])

  const onDrag = useCallback(() => {
    const dx = x.get()
    const dy = y.get()
    if (Math.abs(dx) < 40 && Math.abs(dy) < 40) {
      setHoverDir(null)
    } else if (Math.abs(dx) >= Math.abs(dy)) {
      setHoverDir(dx < 0 ? 0 : 1)
    } else {
      setHoverDir(dy < 0 ? 2 : 3)
    }
  }, [x, y])

  const onDragEnd = useCallback(
    (_: unknown, info: { offset: { x: number; y: number }; velocity: { x: number; y: number } }) => {
      setHoverDir(null)
      const { offset, velocity } = info
      const passed = (o: number, v: number): boolean => Math.abs(o) > THRESHOLD || Math.abs(v) > VELOCITY
      if (Math.abs(offset.x) >= Math.abs(offset.y) && passed(offset.x, velocity.x)) {
        actDir(offset.x < 0 ? 0 : 1)
      } else if (Math.abs(offset.y) > Math.abs(offset.x) && passed(offset.y, velocity.y)) {
        actDir(offset.y < 0 ? 2 : 3)
      }
    },
    [actDir]
  )

  const vec = exitDir !== null ? DIR_VECTOR[exitDir] : null
  const { emoji, name } = sessionLabel(session)

  return (
    <div className="deck">
      {/* the deck behind: top edges of the next cards peeking out */}
      <div className="peeks">
        {cards.length > 2 && <div className="peek-bar far" />}
        {cards.length > 1 && <div className="peek-bar near" />}
      </div>

      <motion.div
        className={`card kind-${top.kind}${busy ? ' busy' : ''}`}
        style={{ x, y, rotate, zIndex: 5 }}
        drag={!busy && !typing && !sheet}
        dragSnapToOrigin
        whileDrag={reducedMotion ? undefined : { scale: 1.015 }} /* lifted, in hand */
        onDrag={onDrag}
        onDragEnd={onDragEnd}
        animate={
          vec
            ? reducedMotion
              ? { opacity: 0, transition: { duration: 0.18, ease: 'easeOut' } }
              : {
                  x: vec.x * 640,
                  y: vec.y * 760,
                  opacity: 0,
                  // spring picks up the drag's live velocity — no seam at release
                  transition: { type: 'spring', bounce: 0, duration: 0.45 }
                }
            : { x: 0, y: 0, opacity: 1, transition: { type: 'spring', bounce: 0, duration: 0.4 } }
        }
      >
        <div className="card-session">
          <span className="s-emoji">{emoji}</span>
          <span className="s-name">{name}</span>
          {session?.remote && <span className="chip host">{session.host}</span>}
          <span className={`chip kind ${top.kind}`}>{top.kind}</span>
          <span className="s-ago">{ago(top.createdAt)}</span>
        </div>

        <h1 className="card-title">{top.title}</h1>
        {top.detail && <pre className="card-detail">{top.detail}</pre>}
        {top.recap ? (
          <p className="card-recap">{top.recap}</p>
        ) : (
          <p className="card-recap pending">summarizing…</p>
        )}
        {top.error && (
          <p className="card-error">
            Couldn’t reach that terminal ({top.error}) — “go to terminal” will take you there.
          </p>
        )}
        {busy && <p className="card-busy">typing into terminal…</p>}

        <div className="compass">
          <CompassSlot dir="←" option={top.options[0]} hot={hoverDir === 0} onPick={() => actDir(0)} />
          <CompassSlot dir="→" option={top.options[1]} hot={hoverDir === 1} onPick={() => actDir(1)} />
          <CompassSlot dir="↑" option={top.options[2]} hot={hoverDir === 2} onPick={() => actDir(2)} />
          <CompassSlot
            dir="↓"
            option={{ key: '_more', label: 'more…', action: { type: 'key' } }}
            hot={hoverDir === 3}
            onPick={() => setSheet(true)}
          />
        </div>
      </motion.div>

      {cards.length > 1 && (
        <div className="deck-dots">
          {cards.slice(0, 7).map((c, i) => (
            <span key={c.id} className={i === 0 ? 'dot on' : 'dot'} />
          ))}
          {cards.length > 7 && <span className="dot-more">+{cards.length - 7}</span>}
        </div>
      )}

      {sheet && (
        <div className="sheet" onClick={() => setSheet(false)}>
          <div className="sheet-body" onClick={(e) => e.stopPropagation()}>
            {top.options.map((o, i) => (
              <button key={o.key} className="sheet-option" onClick={() => void act(o, undefined, 1)}>
                <span className="sheet-n">{i + 1}</span>
                <span>
                  {o.label}
                  {o.description && <em>{o.description}</em>}
                </span>
              </button>
            ))}
            <button
              className="sheet-option muted"
              onClick={() => {
                setExitDir(3)
                void window.clinder.dismiss(top.id)
              }}
            >
              <span className="sheet-n">d</span>
              <span>skip for now</span>
            </button>
            <button
              className="sheet-option muted"
              onClick={() => {
                setExitDir(3)
                void window.clinder.toggleMute(top.sessionKey)
              }}
            >
              <span className="sheet-n">m</span>
              <span>
                mute this project
                <em>stays on the board, deals no more cards — unmute from the board</em>
              </span>
            </button>
          </div>
        </div>
      )}

      {typing && (
        <TypeBox
          onSubmit={(text) => {
            const custom = top.options.find((o) => o.action.type === 'text' && !o.action.text)
            if (custom) void act(custom, text, 2)
          }}
          onClose={() => setTyping(false)}
        />
      )}
    </div>
  )
}

function CompassSlot({
  dir,
  option,
  hot,
  onPick
}: {
  dir: string
  option?: CardOption
  hot: boolean
  onPick: () => void
}): React.JSX.Element {
  if (!option) return <div className="slot empty" />
  return (
    <button className={hot ? 'slot hot' : 'slot'} onClick={onPick} title={option.description}>
      <span className="slot-dir">{dir}</span>
      <span className="slot-label">{option.label}</span>
    </button>
  )
}

function TypeBox({
  onSubmit,
  onClose
}: {
  onSubmit: (text: string) => void
  onClose: () => void
}): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => ref.current?.focus(), [])
  return (
    <div className="sheet" onClick={onClose}>
      <div className="typebox" onClick={(e) => e.stopPropagation()}>
        <textarea
          ref={ref}
          placeholder="steer this session…  (enter to send)"
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              const text = ref.current?.value.trim()
              if (text) onSubmit(text)
            } else if (e.key === 'Escape') {
              onClose()
            }
          }}
        />
        <span className="typebox-hint">enter sends to the terminal · esc cancels</span>
      </div>
    </div>
  )
}
