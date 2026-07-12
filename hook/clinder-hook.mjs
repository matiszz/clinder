#!/usr/bin/env node
// clinder-hook: forwards Claude Code hook events to the clinder hub.
//
// Design constraints:
//  - zero dependencies, single file (gets scp'd to remote boxes as-is)
//  - NEVER slows or breaks a session: hard 3s deadline, always exits 0,
//    never writes to stdout (Claude Code parses hook stdout as JSON)
//  - enriches the raw event with terminal routing info (iTerm2/tmux ids)
//    and a transcript tail so the hub can recap without filesystem access

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The hub sets CLINDER_SILENT when it shells out to `claude -p` for recaps —
// without this guard those calls would loop back into the hub forever.
if (process.env.CLINDER_SILENT) process.exit(0)

const DEADLINE_MS = 3000
const PORT = process.env.CLINDER_PORT || '8787'
const DEBUG = !!process.env.CLINDER_DEBUG

const die = () => process.exit(0)
setTimeout(die, DEADLINE_MS).unref()

function debug(...args) {
  if (DEBUG) console.error('[clinder-hook]', ...args)
}

function readFileTrim(p) {
  try {
    return fs.readFileSync(p, 'utf8').trim()
  } catch {
    return ''
  }
}

function clinderPath(name) {
  return path.join(os.homedir(), '.clinder', name)
}

async function readStdin() {
  let data = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) data += chunk
  return data
}

// ~/.claude/projects/<slug>/<session_id>.jsonl — slug is cwd with every
// non-alphanumeric collapsed to '-'.
function transcriptPath(event) {
  if (event.transcript_path) return event.transcript_path
  if (!event.cwd || !event.session_id) return null
  const slug = event.cwd.replace(/[^a-zA-Z0-9-]/g, '-')
  return path.join(os.homedir(), '.claude', 'projects', slug, `${event.session_id}.jsonl`)
}

function textFromMessage(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
}

function toolsFromMessage(message) {
  const content = message?.content
  if (!Array.isArray(content)) return []
  return content.filter((b) => b?.type === 'tool_use' && b.name).map((b) => b.name)
}

function extractTail(file) {
  let fd
  try {
    const stat = fs.statSync(file)
    const readFrom = Math.max(0, stat.size - 128 * 1024)
    const buf = Buffer.alloc(stat.size - readFrom)
    fd = fs.openSync(file, 'r')
    fs.readSync(fd, buf, 0, buf.length, readFrom)

    const raw = buf.toString('utf8')
    const lines = raw.split('\n').filter(Boolean)
    if (readFrom > 0) lines.shift() // first line is probably clipped

    let lastAssistantText
    const recentTools = []
    for (let i = lines.length - 1; i >= 0; i--) {
      let entry
      try {
        entry = JSON.parse(lines[i])
      } catch {
        continue
      }
      if (entry.type === 'assistant') {
        if (!lastAssistantText) {
          const text = textFromMessage(entry.message)
          if (text) lastAssistantText = text.slice(-4000)
        }
        for (const t of toolsFromMessage(entry.message)) {
          if (recentTools.length < 8 && !recentTools.includes(t)) recentTools.push(t)
        }
      }
      if (lastAssistantText && recentTools.length >= 8) break
    }

    // First user prompt (from the head of the file) — used for session naming.
    let firstUserPrompt
    const headBuf = Buffer.alloc(Math.min(32 * 1024, stat.size))
    fs.readSync(fd, headBuf, 0, headBuf.length, 0)
    for (const line of headBuf.toString('utf8').split('\n')) {
      try {
        const entry = JSON.parse(line)
        if (entry.type === 'user') {
          const text = textFromMessage(entry.message)
          if (text && !text.startsWith('<')) {
            firstUserPrompt = text.slice(0, 500)
            break
          }
        }
      } catch {
        continue
      }
    }

    return {
      lastAssistantText,
      recentTools,
      firstUserPrompt,
      mtimeMs: stat.mtimeMs,
      // no trailing newline = a line is mid-append right now
      clipped: !raw.endsWith('\n')
    }
  } catch (err) {
    debug('tail failed:', err.message)
    return undefined
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

// Stop can fire while the final assistant message is still being appended to
// the transcript; an immediate read then captures the *previous* message.
// Wait for the file to sit still briefly before trusting the tail.
async function extractTailSettled(file) {
  const deadline = Date.now() + 1000
  let tail = extractTail(file)
  while (Date.now() < deadline) {
    if (tail && !tail.clipped && Date.now() - tail.mtimeMs >= 200) break
    await new Promise((r) => setTimeout(r, 150))
    tail = extractTail(file)
  }
  return tail
}

function detectHost() {
  const fromEnv = process.env.CLINDER_HOST
  if (fromEnv) return fromEnv
  const fromFile = readFileTrim(clinderPath('host'))
  if (fromFile) return fromFile
  // On a remote box without an alias file, fall back to the hostname so the
  // hub at least shows *something*; injection may need the alias to ssh back.
  if (process.env.SSH_CONNECTION || process.env.SSH_CLIENT) return os.hostname()
  return 'local'
}

async function main() {
  const raw = await readStdin()
  let event
  try {
    event = JSON.parse(raw)
  } catch {
    debug('unparseable stdin:', raw.slice(0, 200))
    die()
    return
  }

  const envelope = {
    v: 1,
    host: detectHost(),
    user: os.userInfo().username,
    iterm: process.env.ITERM_SESSION_ID || undefined,
    tmuxPane: process.env.TMUX_PANE || undefined,
    tail: undefined,
    event
  }

  const tp = transcriptPath(event)
  if (tp) {
    // Only end-of-turn events race the final transcript write; blocking
    // prompts (questions/permissions) shouldn't pay the settle latency.
    const name = event.hook_event_name
    const settle = name === 'Stop' || name === 'SubagentStop' || name === 'Notification'
    envelope.tail = settle ? await extractTailSettled(tp) : extractTail(tp)
    if (envelope.tail) delete envelope.tail.clipped
  }

  const token = process.env.CLINDER_TOKEN || readFileTrim(clinderPath('token'))

  try {
    const ctrl = new AbortController()
    setTimeout(() => ctrl.abort(), 1500).unref()
    await fetch(`http://127.0.0.1:${PORT}/events`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`
      },
      body: JSON.stringify(envelope),
      signal: ctrl.signal
    })
  } catch (err) {
    debug('post failed:', err.message) // hub not running / tunnel down — that's fine
  }
  die()
}

main().catch(die)
