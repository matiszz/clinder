// Core domain types shared across the hub.

export interface HookEnvelope {
  v: number
  host: string
  user?: string
  iterm?: string // $ITERM_SESSION_ID, e.g. "w0t2p0:UUID"
  tmuxPane?: string // $TMUX_PANE, e.g. "%5"
  tail?: TranscriptTail
  event: RawHookEvent
}

export interface TranscriptTail {
  lastAssistantText?: string
  recentTools?: string[]
  firstUserPrompt?: string
  mtimeMs?: number
}

// Raw hook payload from Claude Code — fields vary by version, treat everything as optional.
export interface RawHookEvent {
  hook_event_name?: string
  session_id?: string
  cwd?: string
  transcript_path?: string
  tool_name?: string
  tool_input?: any
  message?: string
  prompt?: string
  [key: string]: any
}

export type CardKind = 'question' | 'permission' | 'idle'

// What answering a card should do to the terminal.
export type InjectAction =
  | { type: 'option'; index: number } // press digit (1-based) to pick a menu option
  | { type: 'text'; text: string } // type literal text + Enter
  | { type: 'key'; key: 'enter' | 'escape' } // single control key
  | { type: 'focus' } // just take me to that terminal

export interface CardOption {
  key: string // stable id within the card
  label: string
  description?: string
  action: InjectAction
}

export interface Card {
  id: string
  sessionKey: string
  kind: CardKind
  createdAt: number
  title: string // the question text / tool being requested / "finished a turn"
  detail?: string // command preview, option descriptions, notification message
  recap?: string // LLM plain-language recap (fills in async)
  options: CardOption[] // ordered; UI maps [0]=left [1]=right [2]=up, rest under "more"
  status: 'pending' | 'resolved' | 'dismissed'
  resolution?: string // label of what was picked
  error?: string // injection failure note
  raw?: RawHookEvent
  /** idle cards: the transcript text this card was built from — lets a later
      event with a fresher tail detect and heal a stale card */
  tailText?: string
}

export interface Session {
  key: string // `${host}:${session_id}`
  sessionId: string
  host: string // 'local' or the remote host name
  user?: string
  cwd: string
  remote: boolean
  itermSession?: string
  tmuxPane?: string
  // LLM-generated identity (stable for the session's lifetime)
  name?: string
  emoji?: string
  firstPrompt?: string
  lastEventAt: number
  lastTail?: TranscriptTail
  ended?: boolean
  /** derived from the persistent mute rules at snapshot time */
  muted?: boolean
}

export interface HubState {
  sessions: Record<string, Session>
  cards: Card[]
  dnd: boolean
}

export interface DebugEvent {
  at: number
  host: string
  envelope: HookEnvelope
}
