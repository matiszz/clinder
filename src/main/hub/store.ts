import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import type { Card, DebugEvent, HubState, Session } from './types'

const CLINDER_DIR = path.join(os.homedir(), '.clinder')
const STATE_FILE = path.join(CLINDER_DIR, 'state.json')
const TOKEN_FILE = path.join(CLINDER_DIR, 'token')
const CONFIG_FILE = path.join(CLINDER_DIR, 'config.json')

interface Config {
  /** mute rules: `${host}|${cwd}` — a project on a machine, not a session id,
      so muting survives session restarts */
  muted: string[]
  loginItemInitialized?: boolean
  /** event host name → ssh destination for reaching it, when they differ
      (e.g. injection must ride an Instance Connect alias while the plain
      alias's public IP is unreachable) */
  sshAlias?: Record<string, string>
}

export function clinderDir(): string {
  fs.mkdirSync(CLINDER_DIR, { recursive: true })
  return CLINDER_DIR
}

export function loadOrCreateToken(): string {
  clinderDir()
  try {
    const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim()
    if (t) return t
  } catch {
    /* create below */
  }
  const token = crypto.randomBytes(24).toString('hex')
  fs.writeFileSync(TOKEN_FILE, token + '\n', { mode: 0o600 })
  return token
}

/**
 * All hub state lives here. Emits 'change' with the full HubState on every
 * mutation; persists (debounced) to ~/.clinder/state.json so a restart
 * doesn't lose pending cards.
 */
export class Store extends EventEmitter {
  private sessions = new Map<string, Session>()
  private cards: Card[] = []
  private debugEvents: DebugEvent[] = []
  private config: Config = { muted: [] }
  dnd = false
  private saveTimer: NodeJS.Timeout | null = null

  constructor() {
    super()
    this.load()
    this.loadConfig()
  }

  private loadConfig(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))
      this.config = { muted: [], ...raw }
    } catch {
      /* first run */
    }
  }

  private saveConfig(): void {
    try {
      clinderDir()
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(this.config, null, 2) + '\n')
    } catch (err) {
      console.error('[store] config persist failed:', err)
    }
  }

  // ---- muting ----

  private muteKey(s: Pick<Session, 'host' | 'cwd'>): string {
    return `${s.host}|${s.cwd}`
  }

  isMutedSession(s: Pick<Session, 'host' | 'cwd'>): boolean {
    return this.config.muted.includes(this.muteKey(s))
  }

  /** Toggle mute for the project behind this session. Returns the new state. */
  toggleMute(sessionKey: string): boolean {
    const s = this.sessions.get(sessionKey)
    if (!s) return false
    const key = this.muteKey(s)
    const muted = !this.config.muted.includes(key)
    this.config.muted = muted
      ? [...this.config.muted, key]
      : this.config.muted.filter((k) => k !== key)
    this.saveConfig()
    if (muted) {
      // silence everything already queued from any session of that project
      for (const other of this.sessions.values()) {
        if (this.muteKey(other) === key) this.clearSessionCards(other.key)
      }
    }
    this.changed()
    return muted
  }

  sshAliasFor(host: string): string {
    return this.config.sshAlias?.[host] ?? host
  }

  get loginItemInitialized(): boolean {
    return !!this.config.loginItemInitialized
  }

  markLoginItemInitialized(): void {
    this.config.loginItemInitialized = true
    this.saveConfig()
  }

  private load(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
      for (const s of Object.values(raw.sessions ?? {}) as Session[]) {
        this.sessions.set(s.key, s)
      }
      this.cards = (raw.cards ?? []).filter((c: Card) => c.status === 'pending')
      this.dnd = !!raw.dnd
    } catch {
      /* first run or corrupt state — start fresh */
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      try {
        clinderDir()
        fs.writeFileSync(STATE_FILE, JSON.stringify(this.snapshot(), null, 2))
      } catch (err) {
        console.error('[store] persist failed:', err)
      }
    }, 250)
  }

  snapshot(): HubState {
    // muted is derived from config at snapshot time so the flag is always fresh
    const sessions: Record<string, Session> = {}
    for (const [k, s] of this.sessions) sessions[k] = { ...s, muted: this.isMutedSession(s) }
    return {
      sessions,
      cards: this.cards,
      dnd: this.dnd
    }
  }

  private changed(): void {
    this.scheduleSave()
    this.emit('change', this.snapshot())
  }

  // ---- sessions ----

  upsertSession(partial: Session): Session {
    const existing = this.sessions.get(partial.key)
    const merged: Session = { ...existing, ...partial }
    // Never let a sparse later event erase identity/routing info.
    if (existing) {
      merged.name = partial.name ?? existing.name
      merged.emoji = partial.emoji ?? existing.emoji
      merged.itermSession = partial.itermSession ?? existing.itermSession
      merged.tmuxPane = partial.tmuxPane ?? existing.tmuxPane
      merged.firstPrompt = existing.firstPrompt ?? partial.firstPrompt
      merged.lastTail = partial.lastTail ?? existing.lastTail
    }
    this.sessions.set(merged.key, merged)
    this.changed()
    return merged
  }

  getSession(key: string): Session | undefined {
    return this.sessions.get(key)
  }

  nameSession(key: string, name: string, emoji: string): void {
    const s = this.sessions.get(key)
    if (!s) return
    s.name = name
    s.emoji = emoji
    this.changed()
  }

  endSession(key: string): void {
    const s = this.sessions.get(key)
    if (s) s.ended = true
    this.cards = this.cards.filter((c) => c.sessionKey !== key || c.status !== 'pending')
    this.changed()
  }

  /** Drop sessions with no activity for a while so the registry doesn't grow forever. */
  pruneStale(maxAgeMs = 24 * 3600_000): void {
    const cutoff = Date.now() - maxAgeMs
    for (const [key, s] of this.sessions) {
      if (s.lastEventAt < cutoff) {
        this.sessions.delete(key)
        this.cards = this.cards.filter((c) => c.sessionKey !== key)
      }
    }
    this.changed()
  }

  // ---- cards ----

  pendingCards(): Card[] {
    const rank = { question: 0, permission: 1, idle: 2 }
    return this.cards
      .filter((c) => c.status === 'pending')
      .sort((a, b) => rank[a.kind] - rank[b.kind] || a.createdAt - b.createdAt)
  }

  /** One pending card per session: the new card replaces any pending one. */
  addCard(card: Card): void {
    for (const c of this.cards) {
      if (c.sessionKey === card.sessionKey && c.status === 'pending') c.status = 'dismissed'
    }
    this.cards.push(card)
    if (this.cards.length > 200) this.cards = this.cards.slice(-100)
    this.changed()
  }

  getCard(id: string): Card | undefined {
    return this.cards.find((c) => c.id === id)
  }

  hasPendingCardOfKind(sessionKey: string, kinds: Card['kind'][]): boolean {
    return this.cards.some(
      (c) => c.sessionKey === sessionKey && c.status === 'pending' && kinds.includes(c.kind)
    )
  }

  resolveCard(id: string, resolution: string): void {
    const c = this.getCard(id)
    if (!c) return
    c.status = 'resolved'
    c.resolution = resolution
    this.changed()
  }

  dismissCard(id: string): void {
    const c = this.getCard(id)
    if (!c) return
    c.status = 'dismissed'
    this.changed()
  }

  setCardError(id: string, error: string): void {
    const c = this.getCard(id)
    if (!c) return
    c.error = error
    c.status = 'pending' // keep it around so the user can retry / go to terminal
    this.changed()
  }

  /** The transcript tail can lag Stop — the final assistant message may still
      be mid-write when the hook reads it. When a later event carries fresher
      text, heal the pending idle card in place instead of leaving the user
      looking at the second-to-last message. Returns the card if it changed. */
  refreshIdleCard(sessionKey: string, tailText: string, options: Card['options']): Card | null {
    const c = this.cards.find(
      (x) => x.sessionKey === sessionKey && x.status === 'pending' && x.kind === 'idle'
    )
    if (!c || c.tailText === tailText) return null
    c.tailText = tailText
    c.detail = tailText.slice(0, 600)
    c.recap = undefined // stale — the llm layer recomputes it
    c.options = options // stale suggestions too; placeholders until Haiku answers
    this.changed()
    return c
  }

  setCardRecap(id: string, recap: string): void {
    const c = this.getCard(id)
    if (!c) return
    c.recap = recap
    this.changed()
  }

  setCardOptions(id: string, options: Card['options']): void {
    const c = this.getCard(id)
    if (!c) return
    c.options = options
    this.changed()
  }

  clearSessionCards(sessionKey: string, kinds?: Card['kind'][]): void {
    let touched = false
    for (const c of this.cards) {
      if (c.sessionKey !== sessionKey || c.status !== 'pending') continue
      if (kinds && !kinds.includes(c.kind)) continue
      c.status = 'dismissed'
      touched = true
    }
    if (touched) this.changed()
  }

  setDnd(v: boolean): void {
    this.dnd = v
    this.changed()
  }

  // ---- debug events (in-memory only, for the event explorer) ----

  addDebugEvent(e: DebugEvent): void {
    this.debugEvents.push(e)
    if (this.debugEvents.length > 100) this.debugEvents = this.debugEvents.slice(-50)
    this.emit('debug', this.debugEvents)
  }

  getDebugEvents(): DebugEvent[] {
    return this.debugEvents
  }
}

export function newId(): string {
  return crypto.randomBytes(8).toString('hex')
}
