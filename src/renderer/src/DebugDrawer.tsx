import { useEffect, useState } from 'react'

interface DebugEvent {
  at: number
  host: string
  envelope: { event?: { hook_event_name?: string; session_id?: string }; [k: string]: any }
}

/** Event explorer: the raw hook payloads, newest first — for trusting the pipe. */
export function DebugDrawer({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [events, setEvents] = useState<DebugEvent[]>([])
  const [open, setOpen] = useState<number | null>(null)

  useEffect(() => {
    window.clinder.getDebug().then(setEvents)
    return window.clinder.onDebug(setEvents)
  }, [])

  const list = [...events].reverse()

  return (
    <div className="drawer">
      <div className="drawer-head">
        <span>event explorer</span>
        <span className="drawer-sub">{events.length} events</span>
        <button className="ghost" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="drawer-list">
        {list.length === 0 && <p className="drawer-empty">no hook events yet — run `clinder doctor` or start a claude session</p>}
        {list.map((e, i) => (
          <div key={i}>
            <button className="drawer-row" onClick={() => setOpen(open === i ? null : i)}>
              <span className="drawer-time">{new Date(e.at).toLocaleTimeString()}</span>
              <span className="drawer-name">{e.envelope.event?.hook_event_name ?? '?'}</span>
              <span className="drawer-host">{e.host}</span>
              <span className="drawer-sess">{(e.envelope.event?.session_id ?? '').slice(0, 8)}</span>
            </button>
            {open === i && <pre className="drawer-json">{JSON.stringify(e.envelope, null, 2)}</pre>}
          </div>
        ))}
      </div>
    </div>
  )
}
