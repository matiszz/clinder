// Renderer-side mirrors of the hub types (kept minimal on purpose).

export type CardKind = 'question' | 'permission' | 'idle'

export interface CardOption {
  key: string
  label: string
  description?: string
  action: { type: 'option' | 'text' | 'key' | 'focus'; text?: string; index?: number; key?: string }
}

export interface Card {
  id: string
  sessionKey: string
  kind: CardKind
  createdAt: number
  title: string
  detail?: string
  recap?: string
  options: CardOption[]
  status: 'pending' | 'resolved' | 'dismissed'
  error?: string
}

export interface Session {
  key: string
  sessionId: string
  host: string
  cwd: string
  remote: boolean
  name?: string
  emoji?: string
  lastEventAt: number
  ended?: boolean
  muted?: boolean
}

export interface HubState {
  sessions: Record<string, Session>
  cards: Card[]
  dnd: boolean
}

export interface AnswerResult {
  ok: boolean
  error?: string
}

declare global {
  interface Window {
    clinder: {
      getState: () => Promise<HubState>
      getDebug: () => Promise<any[]>
      answer: (cardId: string, optionKey: string, typedText?: string) => Promise<AnswerResult>
      dismiss: (cardId: string) => Promise<void>
      toggleMute: (sessionKey: string) => Promise<boolean>
      focusSession: (sessionKey: string) => Promise<AnswerResult>
      toggleDnd: () => Promise<boolean>
      hide: () => Promise<void>
      onState: (cb: (state: HubState) => void) => () => void
      onDebug: (cb: (events: any[]) => void) => () => void
    }
  }
}

export function pendingCards(state: HubState): Card[] {
  const rank: Record<CardKind, number> = { question: 0, permission: 1, idle: 2 }
  return state.cards
    .filter((c) => c.status === 'pending')
    .sort((a, b) => rank[a.kind] - rank[b.kind] || a.createdAt - b.createdAt)
}

export function sessionLabel(s: Session | undefined): { emoji: string; name: string } {
  if (!s) return { emoji: '❔', name: 'unknown session' }
  const base = s.cwd.split('/').filter(Boolean).pop() ?? s.cwd
  return { emoji: s.emoji ?? '⏳', name: s.name ?? base }
}

export function ago(ts: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  return `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60) ? Math.floor((s % 3600) / 60) + 'm' : ''}`
}
