import type { Card, CardOption, HookEnvelope, Session } from './types'
import { newId, Store } from './store'

/**
 * Maps raw hook envelopes onto session + card lifecycle.
 * Hook payloads vary across Claude Code versions, so everything here is
 * defensive: missing fields degrade a card, they never drop the event.
 */
export class EventMapper {
  constructor(
    private store: Store,
    private onNewCard: (card: Card, session: Session) => void,
    private onCardRefreshed: (card: Card, session: Session) => void
  ) {}

  handle(envelope: HookEnvelope): void {
    const ev = envelope.event ?? {}
    const sessionId = ev.session_id ?? 'unknown'
    const host = envelope.host || 'local'
    const key = `${host}:${sessionId}`

    this.store.addDebugEvent({ at: Date.now(), host, envelope })

    const session = this.store.upsertSession({
      key,
      sessionId,
      host,
      user: envelope.user,
      cwd: ev.cwd ?? this.store.getSession(key)?.cwd ?? '?',
      remote: host !== 'local',
      itermSession: envelope.iterm,
      tmuxPane: envelope.tmuxPane,
      firstPrompt: envelope.tail?.firstUserPrompt,
      lastEventAt: Date.now(),
      lastTail: envelope.tail
    })

    const name = ev.hook_event_name ?? ''
    switch (name) {
      case 'PreToolUse':
        if (ev.tool_name === 'AskUserQuestion') this.questionCard(session, ev.tool_input)
        break
      case 'PostToolUse':
        if (ev.tool_name === 'AskUserQuestion') {
          this.store.clearSessionCards(session.key, ['question'])
        }
        break
      case 'PermissionRequest':
        this.permissionCard(session, ev)
        break
      case 'Stop':
        this.idleCard(session, 'finished a turn')
        break
      case 'Notification':
        this.notificationCard(session, ev)
        break
      case 'UserPromptSubmit':
        // The user is at that terminal, driving. Everything pending is stale.
        this.store.clearSessionCards(session.key)
        break
      case 'SessionStart':
        break // registry upsert above is enough
      case 'SessionEnd':
        this.store.endSession(session.key)
        break
      default:
        break // unknown event: keep it in the debug explorer only
    }
  }

  private push(session: Session, card: Card): void {
    // muted projects stay on the board (fresh recency, name) but never deal
    // cards, never badge, never pop the panel
    if (this.store.isMutedSession(session)) return
    this.store.addCard(card)
    this.onNewCard(card, session)
  }

  private questionCard(session: Session, toolInput: any): void {
    const questions = Array.isArray(toolInput?.questions) ? toolInput.questions : []
    const q = questions[0] ?? {}
    const rawOptions = Array.isArray(q.options) ? q.options : []

    const options: CardOption[] = rawOptions.map((o: any, i: number) => ({
      key: `opt${i}`,
      label: String(o?.label ?? `option ${i + 1}`),
      description: o?.description ? String(o.description) : undefined,
      action: { type: 'option', index: i + 1 }
    }))
    options.push({ key: 'custom', label: 'type my own…', action: { type: 'text', text: '' } })
    options.push({ key: 'focus', label: 'go to terminal', action: { type: 'focus' } })

    let detail: string | undefined
    if (questions.length > 1) {
      detail = `⚠ ${questions.length} questions in this prompt — answering here picks for the first one only; “go to terminal” is safer.`
    }
    if (q.multiSelect) {
      detail = (detail ? detail + '\n' : '') + '⚠ multi-select question — pick one here or go to terminal.'
    }

    this.push(session, {
      id: newId(),
      sessionKey: session.key,
      kind: 'question',
      createdAt: Date.now(),
      title: String(q.question ?? 'Claude is asking you something'),
      detail,
      options,
      status: 'pending'
    })
  }

  private permissionCard(session: Session, ev: any): void {
    // AskUserQuestion triggers its own PermissionRequest; the question card
    // (from PreToolUse) is the actionable one — don't clobber it.
    if (ev.tool_name === 'AskUserQuestion') return
    const tool = String(ev.tool_name ?? 'a tool')
    const detail = describeToolInput(tool, ev.tool_input)

    const options: CardOption[] = [
      { key: 'deny', label: 'deny', action: { type: 'key', key: 'escape' } },
      { key: 'allow', label: 'allow', action: { type: 'option', index: 1 } },
      { key: 'always', label: 'allow + don’t ask again', action: { type: 'option', index: 2 } },
      { key: 'focus', label: 'go to terminal', action: { type: 'focus' } }
    ]

    this.push(session, {
      id: newId(),
      sessionKey: session.key,
      kind: 'permission',
      createdAt: Date.now(),
      title: `wants to run ${tool}`,
      detail,
      options,
      status: 'pending',
      raw: ev
    })
  }

  private idleCard(session: Session, why: string): void {
    // A pending question/permission card is more specific than "turn ended" — keep it.
    if (this.store.hasPendingCardOfKind(session.key, ['question', 'permission'])) return

    this.push(session, {
      id: newId(),
      sessionKey: session.key,
      kind: 'idle',
      createdAt: Date.now(),
      title: why,
      detail: session.lastTail?.lastAssistantText?.slice(0, 600),
      options: idleOptions(),
      status: 'pending',
      tailText: session.lastTail?.lastAssistantText
    })
  }

  private notificationCard(session: Session, ev: any): void {
    const msg = String(ev.message ?? 'is waiting for you')
    // Permission notifications duplicate PermissionRequest; input-idle duplicates Stop.
    if (this.store.hasPendingCardOfKind(session.key, ['question', 'permission'])) return
    if (this.store.hasPendingCardOfKind(session.key, ['idle'])) {
      // The Stop that dealt this card may have read the transcript before the
      // final message landed — this event's tail is a minute fresher.
      this.refreshIdleCard(session)
      return
    }
    this.idleCard(session, msg)
  }

  private refreshIdleCard(session: Session): void {
    if (this.store.isMutedSession(session)) return
    const text = session.lastTail?.lastAssistantText
    if (!text) return
    const card = this.store.refreshIdleCard(session.key, text, idleOptions())
    if (card) this.onCardRefreshed(card, session)
  }
}

function idleOptions(): CardOption[] {
  return [
    // LLM suggestions replace these placeholders asynchronously (llm.ts).
    { key: 'custom', label: 'type my own…', action: { type: 'text', text: '' } },
    { key: 'focus', label: 'go to terminal', action: { type: 'focus' } }
  ]
}

export function describeToolInput(tool: string, input: any): string {
  if (input == null) return tool
  if (typeof input === 'string') return input
  if (tool === 'Bash' && input.command) return `$ ${input.command}`
  if (input.file_path) return String(input.file_path)
  if (input.url) return String(input.url)
  try {
    const s = JSON.stringify(input)
    return s.length > 400 ? s.slice(0, 400) + '…' : s
  } catch {
    return tool
  }
}
