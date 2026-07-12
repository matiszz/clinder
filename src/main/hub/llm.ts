import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Card, CardOption, Session } from './types'
import type { Store } from './store'

const HAIKU = 'claude-haiku-4-5-20251001'

/** The app may be launched from Finder with a bare PATH — find claude anyway. */
function resolveClaudeBin(): string {
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude'
  ]
  for (const c of candidates) {
    try {
      fs.accessSync(c, fs.constants.X_OK)
      return c
    } catch {
      /* next */
    }
  }
  return 'claude' // hope PATH has it
}
const CLAUDE_BIN = resolveClaudeBin()
const LLM_TIMEOUT = 60_000
const MAX_CONCURRENT = 2

/**
 * Everything soft-intelligence: session naming, plain-language recaps,
 * suggested next prompts. All async and best-effort — cards render
 * instantly without these and fill in when Haiku answers.
 *
 * Uses the local `claude` CLI so it rides the existing subscription.
 * CLINDER_SILENT=1 makes our own hook exit immediately, so these calls
 * can never feed back into the hub.
 */
export class Llm {
  private running = 0
  private queue: Array<() => Promise<void>> = []
  private disabled = false

  constructor(private store: Store) {}

  private enqueue(job: () => Promise<void>): void {
    if (this.disabled) return
    this.queue.push(job)
    this.pump()
  }

  private pump(): void {
    while (this.running < MAX_CONCURRENT && this.queue.length) {
      const job = this.queue.shift()!
      this.running++
      job()
        .catch((err) => console.error('[llm]', err.message))
        .finally(() => {
          this.running--
          this.pump()
        })
    }
  }

  private ask(prompt: string): Promise<any> {
    return new Promise((resolve, reject) => {
      execFile(
        CLAUDE_BIN,
        ['--model', HAIKU, '-p', prompt],
        {
          timeout: LLM_TIMEOUT,
          cwd: os.homedir(),
          env: { ...process.env, CLINDER_SILENT: '1' },
          maxBuffer: 1024 * 1024
        },
        (err, stdout) => {
          if (err) {
            if ((err as any).code === 'ENOENT') {
              this.disabled = true
              console.error('[llm] `claude` CLI not found — recaps/naming disabled')
            }
            reject(new Error(err.message))
            return
          }
          const parsed = extractJson(stdout)
          if (parsed) resolve(parsed)
          else reject(new Error('no JSON in LLM output: ' + stdout.slice(0, 200)))
        }
      )
    })
  }

  /** Give the session a stable, memorable identity (once). */
  nameSession(session: Session): void {
    if (session.name) return
    const ctx = [
      `directory: ${session.cwd}`,
      session.host !== 'local' ? `host: ${session.host}` : '',
      session.firstPrompt ? `first prompt: ${session.firstPrompt.slice(0, 400)}` : '',
      session.lastTail?.lastAssistantText
        ? `latest activity: ${session.lastTail.lastAssistantText.slice(0, 400)}`
        : ''
    ]
      .filter(Boolean)
      .join('\n')

    this.enqueue(async () => {
      const fresh = this.store.getSession(session.key)
      if (!fresh || fresh.name) return
      const out = await this.ask(
        `You name coding-agent sessions so a human juggling 7 terminals instantly knows which is which.\n` +
          `Session context:\n${ctx}\n\n` +
          `Reply with ONLY JSON: {"name": "<2-3 word lowercase name, max 20 chars, specific to the work (not the tool)>", "emoji": "<one emoji capturing it>"}`
      )
      if (typeof out.name === 'string' && out.name.trim()) {
        this.store.nameSession(session.key, out.name.trim().slice(0, 24), String(out.emoji ?? '🤖').slice(0, 4))
      }
    })
  }

  /** Fill in the plain-language recap on a card. */
  recapCard(card: Card, session: Session): void {
    const tail = session.lastTail
    const sourceText = tail?.lastAssistantText
    const ctx = [
      `project: ${session.cwd}`,
      tail?.recentTools?.length ? `recent tools used: ${tail.recentTools.join(', ')}` : '',
      tail?.lastAssistantText ? `Claude's last message:\n${tail.lastAssistantText.slice(0, 1500)}` : '',
      card.kind === 'question' ? `now asking: ${card.title}` : '',
      card.kind === 'permission' ? `now requesting permission: ${card.title}\n${card.detail ?? ''}` : ''
    ]
      .filter(Boolean)
      .join('\n')

    this.enqueue(async () => {
      const fresh = this.store.getCard(card.id)
      if (!fresh || fresh.status !== 'pending') return
      // The card healed with fresher text since this job was queued — a newer
      // recap job is already behind us; don't overwrite it with stale prose.
      if (fresh.tailText && fresh.tailText !== sourceText) return
      const out = await this.ask(
        `Summarize for a busy developer glancing at a notification card. Plain language, no jargon they didn't write themselves.\n${ctx}\n\n` +
          `Reply with ONLY JSON: {"recap": "<1-2 sentences: what the agent just did and what it's waiting on>"}`
      )
      if (typeof out.recap === 'string' && out.recap.trim()) {
        const live = this.store.getCard(card.id)
        if (live?.tailText && live.tailText !== sourceText) return // healed mid-flight
        this.store.setCardRecap(card.id, out.recap.trim().slice(0, 400))
      }
    })
  }

  /** For idle cards: propose likely next prompts as swipe options. */
  suggestNextSteps(card: Card, session: Session): void {
    if (card.kind !== 'idle') return
    const lastText = session.lastTail?.lastAssistantText
    if (!lastText) return

    this.enqueue(async () => {
      const fresh = this.store.getCard(card.id)
      if (!fresh || fresh.status !== 'pending') return
      if (fresh.tailText && fresh.tailText !== lastText) return // healed — newer job queued
      const out = await this.ask(
        `A coding agent finished a turn and is waiting. Based on its last message, propose the 2-3 most likely things its human would say next.\n` +
          `Last message:\n${lastText.slice(0, 1500)}\n\n` +
          `Rules: each suggestion is a short imperative prompt (max 50 chars) the human would actually type, e.g. "run the tests", "commit and push", "yes, do it".\n` +
          `Reply with ONLY JSON: {"suggestions": ["...", "..."]}`
      )
      const suggestions: string[] = Array.isArray(out.suggestions)
        ? out.suggestions.filter((s: any) => typeof s === 'string' && s.trim()).slice(0, 3)
        : []
      if (!suggestions.length) return

      const current = this.store.getCard(card.id)
      if (!current || current.status !== 'pending') return
      if (current.tailText && current.tailText !== lastText) return // healed mid-flight
      const suggested: CardOption[] = suggestions.map((s, i) => ({
        key: `sug${i}`,
        label: s.trim().slice(0, 60),
        action: { type: 'text', text: s.trim() }
      }))
      // Suggestions take the swipe directions; keep the escape hatches after them.
      const keep = current.options.filter((o) => o.key === 'custom' || o.key === 'focus')
      this.store.setCardOptions(card.id, [...suggested, ...keep])
    })
  }
}

function extractJson(text: string): any | null {
  const start = text.indexOf('{')
  if (start < 0) return null
  // Walk to the matching close brace so trailing prose doesn't break parsing.
  let depth = 0
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}') {
      depth--
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1))
        } catch {
          return null
        }
      }
    }
  }
  return null
}
