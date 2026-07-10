#!/usr/bin/env node
// clinder CLI: wires the hook into Claude Code settings, on this machine or
// a remote one, and checks the whole pipe. Zero dependencies — this file is
// scp'd to remote boxes and must run on bare node >= 18.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HOME = os.homedir()
const CLINDER_DIR = path.join(HOME, '.clinder')
const SETTINGS = path.join(HOME, '.claude', 'settings.json')
const PORT = process.env.CLINDER_PORT || '8787'
const HERE = path.dirname(fileURLToPath(import.meta.url))

const HOOK_EVENTS = [
  { event: 'PreToolUse', matcher: 'AskUserQuestion' },
  { event: 'PostToolUse', matcher: 'AskUserQuestion' },
  { event: 'PermissionRequest' },
  { event: 'Stop' },
  { event: 'Notification' },
  { event: 'UserPromptSubmit' },
  { event: 'SessionStart' },
  { event: 'SessionEnd' }
]

const log = (...a) => console.log(...a)
const fail = (msg) => {
  console.error('✗ ' + msg)
  process.exit(1)
}

function arg(flag) {
  const i = process.argv.indexOf(flag)
  return i >= 0 ? process.argv[i + 1] : undefined
}

function ensureToken() {
  fs.mkdirSync(CLINDER_DIR, { recursive: true })
  const tokenFile = path.join(CLINDER_DIR, 'token')
  if (!fs.existsSync(tokenFile)) {
    fs.writeFileSync(tokenFile, crypto.randomBytes(24).toString('hex') + '\n', { mode: 0o600 })
  }
  return fs.readFileSync(tokenFile, 'utf8').trim()
}

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS, 'utf8'))
  } catch {
    return {}
  }
}

function writeSettings(settings) {
  fs.mkdirSync(path.dirname(SETTINGS), { recursive: true })
  if (fs.existsSync(SETTINGS)) {
    const bak = SETTINGS + '.clinder-bak-' + new Date().toISOString().replace(/[:.]/g, '-')
    fs.copyFileSync(SETTINGS, bak)
    log(`  backup: ${bak}`)
  }
  fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2) + '\n')
}

const isClinderGroup = (group) =>
  (group.hooks ?? []).some((h) => (h.command ?? '').includes('clinder-hook'))

function install() {
  const hookPath = path.resolve(arg('--hook') ?? path.join(HERE, '..', 'hook', 'clinder-hook.mjs'))
  if (!fs.existsSync(hookPath)) fail(`hook script not found at ${hookPath}`)
  ensureToken()

  const settings = readSettings()
  settings.hooks = settings.hooks ?? {}
  // Hooks run under /bin/sh with a minimal PATH (no nvm, no homebrew), so the
  // bare word `node` often doesn't resolve — bake in the absolute path of the
  // node that's running this installer.
  const command = `"${process.execPath}" "${hookPath}"`

  for (const { event, matcher } of HOOK_EVENTS) {
    const groups = (settings.hooks[event] ?? []).filter((g) => !isClinderGroup(g))
    const group = { hooks: [{ type: 'command', command, timeout: 10 }] }
    if (matcher) group.matcher = matcher
    groups.push(group)
    settings.hooks[event] = groups
  }

  writeSettings(settings)
  log(`✓ clinder hooks installed in ${SETTINGS}`)
  log(`  hook: ${command}`)
  log('  note: already-running claude sessions pick this up on their next restart')
}

function uninstall() {
  const settings = readSettings()
  if (!settings.hooks) return log('nothing to remove')
  for (const event of Object.keys(settings.hooks)) {
    settings.hooks[event] = settings.hooks[event].filter((g) => !isClinderGroup(g))
    if (!settings.hooks[event].length) delete settings.hooks[event]
  }
  writeSettings(settings)
  log(`✓ clinder hooks removed from ${SETTINGS}`)
}

async function doctor() {
  const token = ensureToken()
  let ok = true

  // 1. hooks present?
  const settings = readSettings()
  const installed = Object.values(settings.hooks ?? {}).flat().some(isClinderGroup)
  log(installed ? '✓ hooks installed in ~/.claude/settings.json' : '✗ hooks not installed — run: clinder install')
  ok = ok && installed

  // 2. hub reachable? (on a remote box this exercises the ssh tunnel)
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/health`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000)
    })
    if (res.ok) log(`✓ hub reachable on 127.0.0.1:${PORT}`)
    else if (res.status === 401) {
      log('✗ hub rejected the token — re-run install --remote to sync tokens')
      ok = false
    } else {
      log(`✗ hub answered ${res.status}`)
      ok = false
    }
  } catch {
    log(`✗ hub not reachable on 127.0.0.1:${PORT} — is the clinder app running${process.env.SSH_CONNECTION ? ' and the ssh tunnel up (RemoteForward)' : ''}?`)
    ok = false
  }

  // 3. iTerm2 automation (laptop only)
  if (process.platform === 'darwin') {
    try {
      execFileSync('osascript', ['-e', 'tell application "iTerm2" to version'], { stdio: 'pipe', timeout: 5000 })
      log('✓ iTerm2 scripting works (answers can be typed into local sessions)')
    } catch {
      log('✗ iTerm2 automation blocked — approve “clinder/Electron wants to control iTerm2” in System Settings → Privacy → Automation')
      ok = false
    }
  }

  // 4. send a test card
  if (process.argv.includes('--send-test')) {
    try {
      await fetch(`http://127.0.0.1:${PORT}/events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({
          v: 1,
          host: fs.existsSync(path.join(CLINDER_DIR, 'host'))
            ? fs.readFileSync(path.join(CLINDER_DIR, 'host'), 'utf8').trim()
            : 'local',
          user: os.userInfo().username,
          event: {
            hook_event_name: 'Notification',
            session_id: 'doctor-test',
            cwd: process.cwd(),
            message: 'test card from clinder doctor — swipe me away'
          }
        }),
        signal: AbortSignal.timeout(3000)
      })
      log('✓ test card sent — it should be on screen now')
    } catch (err) {
      log('✗ test card failed: ' + err.message)
      ok = false
    }
  }

  process.exit(ok ? 0 : 1)
}

function ssh(host, cmd) {
  return execFileSync('ssh', ['-o', 'ConnectTimeout=10', host, cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
}

function installRemote(host) {
  ensureToken()
  const hookSrc = path.join(HERE, '..', 'hook', 'clinder-hook.mjs')
  const cliSrc = fileURLToPath(import.meta.url)

  log(`installing on ${host}…`)
  ssh(host, 'mkdir -p ~/.clinder/bin')
  execFileSync('scp', ['-q', hookSrc, cliSrc, `${host}:~/.clinder/bin/`], { stdio: 'inherit' })
  execFileSync('scp', ['-q', path.join(CLINDER_DIR, 'token'), `${host}:~/.clinder/token`], { stdio: 'inherit' })
  ssh(host, `chmod 600 ~/.clinder/token && printf '%s\\n' '${host}' > ~/.clinder/host`)
  const out = ssh(host, 'node ~/.clinder/bin/clinder.mjs install --hook ~/.clinder/bin/clinder-hook.mjs')
  log(out.trim())

  log(`
✓ ${host} is wired up. Last step — give its events a road back to this Mac.

Add to ~/.ssh/config on THIS machine:

  Host ${host}
    RemoteForward ${PORT} 127.0.0.1:${PORT}

Then reconnect your ssh session(s) to ${host}. Every new connection carries
the tunnel; verify from the remote box with:  node ~/.clinder/bin/clinder.mjs doctor --send-test
`)
}

const cmd = process.argv[2]
const remote = arg('--remote')

switch (cmd) {
  case 'install':
    remote ? installRemote(remote) : install()
    break
  case 'uninstall':
    uninstall()
    break
  case 'doctor':
    await doctor()
    break
  default:
    log(`clinder — Tinder for your Claude Code sessions

usage:
  clinder install                  wire hooks into ~/.claude/settings.json
  clinder install --remote <host>  wire up a remote box (ssh alias from ~/.ssh/config)
  clinder doctor [--send-test]     check the pipe end to end
  clinder uninstall                remove the hooks`)
}
