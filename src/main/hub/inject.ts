import { execFile } from 'node:child_process'
import type { InjectAction, Session } from './types'

const EXEC_TIMEOUT = 8000

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: EXEC_TIMEOUT }, (err, _stdout, stderr) => {
      if (err) {
        // ssh chatters Warnings (known-hosts, forwarding) that aren't the failure
        const reason = (stderr || err.message)
          .split('\n')
          .filter((l) => l.trim() && !l.startsWith('Warning:'))
          .join(' ')
          .slice(0, 300)
        reject(new Error(`${cmd} failed: ${reason || err.message}`))
      } else resolve()
    })
  })
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// ---------- iTerm2 (local sessions outside tmux) ----------

function appleScriptString(s: string): string {
  return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
}

/** $ITERM_SESSION_ID looks like "w0t2p0:UUID" — the UUID is the session's `id`. */
function itermUuid(itermSession: string): string {
  const i = itermSession.indexOf(':')
  return i >= 0 ? itermSession.slice(i + 1) : itermSession
}

function itermScript(uuid: string, body: string): string {
  return `
tell application "iTerm2"
  repeat with w in windows
    repeat with t in tabs of w
      repeat with s in sessions of t
        if id of s is ${appleScriptString(uuid)} then
          ${body}
          return "ok"
        end if
      end repeat
    end repeat
  end repeat
end tell
error "clinder: iTerm2 session not found"`
}

async function itermWrite(uuid: string, text: string, submit: boolean): Promise<void> {
  const body = submit
    ? `tell s to write text ${appleScriptString(text)}`
    : `tell s to write text ${appleScriptString(text)} newline NO`
  await run('osascript', ['-e', itermScript(uuid, body)])
}

async function itermKey(uuid: string, key: 'enter' | 'escape'): Promise<void> {
  const ch = key === 'enter' ? 13 : 27
  await run('osascript', ['-e', itermScript(uuid, `tell s to write text (character id ${ch}) newline NO`)])
}

async function itermFocus(uuid: string): Promise<void> {
  const body = `
          select s
          tell t to select
          select w`
  await run('osascript', ['-e', itermScript(uuid, body)])
  await run('osascript', ['-e', 'tell application "iTerm2" to activate'])
}

// ---------- tmux (local pane, or remote pane over ssh) ----------

function tmuxArgs(pane: string, keyArgs: string[]): string[] {
  return ['send-keys', '-t', pane, ...keyArgs]
}

function shellQuote(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'"
}

async function tmuxSend(session: Session, keyArgs: string[], sshDest: string): Promise<void> {
  const pane = session.tmuxPane!
  if (session.remote) {
    // ssh joins args with spaces and runs them through the remote shell — quote each.
    const remoteCmd = ['tmux', ...tmuxArgs(pane, keyArgs)].map(shellQuote).join(' ')
    await run('ssh', [
      '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=5',
      // the user's config adds the clinder RemoteForward to this host; a
      // second connection would collide with the live tunnel — don't forward
      '-o', 'ClearAllForwardings=yes',
      sshDest,
      remoteCmd
    ])
  } else {
    await run('tmux', tmuxArgs(pane, keyArgs))
  }
}

// ---------- public API ----------

export interface InjectorConfig {
  /** Whether picking a numbered option needs a trailing Enter (calibrated per prompt UI). */
  enterAfterDigit: boolean
  /** Maps an event host name to the ssh destination that actually reaches it. */
  sshDest: (host: string) => string
}

export class Injector {
  constructor(public config: InjectorConfig = { enterAfterDigit: false, sshDest: (h) => h }) {}

  private sshDest(session: Session): string {
    return this.config.sshDest(session.host)
  }

  /** Types the given action into the session's terminal. Throws with a readable message on failure. */
  async inject(session: Session, action: InjectAction): Promise<void> {
    if (action.type === 'focus') return this.focus(session)

    const viaTmux = !!session.tmuxPane && (session.remote || !session.itermSession)
    const viaIterm = !!session.itermSession && !viaTmux

    if (!viaTmux && !viaIterm) {
      throw new Error(
        session.remote
          ? 'remote session has no tmux pane — is it running inside tmux?'
          : 'session has no iTerm2 id or tmux pane — cannot type into it'
      )
    }

    if (action.type === 'key') {
      if (viaTmux) await tmuxSend(session, [action.key === 'enter' ? 'Enter' : 'Escape'], this.sshDest(session))
      else await itermKey(itermUuid(session.itermSession!), action.key)
      return
    }

    if (action.type === 'option') {
      const digit = String(action.index)
      if (viaTmux) {
        const dest = this.sshDest(session)
        await tmuxSend(session, ['-l', '--', digit], dest)
        if (this.config.enterAfterDigit) {
          await sleep(150)
          await tmuxSend(session, ['Enter'], dest)
        }
      } else {
        const uuid = itermUuid(session.itermSession!)
        await itermWrite(uuid, digit, false)
        if (this.config.enterAfterDigit) {
          await sleep(150)
          await itermKey(uuid, 'enter')
        }
      }
      return
    }

    if (action.type === 'text') {
      const text = action.text.replace(/[\r\n]+/g, ' ').trim()
      if (!text) throw new Error('empty text')
      if (viaTmux) {
        const dest = this.sshDest(session)
        await tmuxSend(session, ['-l', '--', text], dest)
        await sleep(200) // let the TUI ingest the burst before submitting
        await tmuxSend(session, ['Enter'], dest)
      } else {
        const uuid = itermUuid(session.itermSession!)
        await itermWrite(uuid, text, false)
        await sleep(200)
        await itermKey(uuid, 'enter')
      }
      return
    }
  }

  /** Brings the session's terminal to the front (or opens an ssh+tmux tab for remote). */
  async focus(session: Session): Promise<void> {
    if (!session.remote && session.itermSession) {
      await itermFocus(itermUuid(session.itermSession))
      return
    }
    if (session.remote && session.tmuxPane) {
      // Open a fresh iTerm2 window attached to the tmux session that owns the pane.
      const pane = session.tmuxPane
      const inner = `S=$(tmux display-message -p -t "${pane}" "#S"); tmux select-window -t "${pane}"; tmux select-pane -t "${pane}"; exec tmux attach -t "$S"`
      const sshCmd = `ssh -t -o ClearAllForwardings=yes ${this.sshDest(session)} ${shellQuote(inner)}`
      const script = `
tell application "iTerm2"
  create window with default profile command ${appleScriptString(sshCmd)}
  activate
end tell`
      await run('osascript', ['-e', script])
      return
    }
    if (session.tmuxPane) {
      // Local tmux: best effort — switch the pane; the user finds the client window.
      await run('tmux', ['switch-client', '-t', session.tmuxPane]).catch(async () => {
        await run('tmux', ['select-window', '-t', session.tmuxPane!])
      })
      return
    }
    throw new Error('no way to focus this session')
  }
}
