# AGENTS.md

Guidance for coding agents working on clinder — an Electron menu-bar app that
turns "a Claude Code session needs you" moments into swipeable cards and types
the chosen answer back into the right terminal (local iTerm2, or tmux on a
remote box over ssh).

## Commands

```bash
npm run typecheck     # tsc --noEmit — run after any TS change
npm run dev           # hot-reload dev instance
npm run install-app   # build + replace /Applications/Clinder.app + launch
```

`npm run dev` and the installed Clinder.app cannot run together — both bind
127.0.0.1:8787. Quit one first (`osascript -e 'quit app "Clinder"'`).

There is no test suite; verify live against the running hub (see below).

## Layout

- `src/main/` — Electron main process = the hub: HTTP server (`hub/server.ts`),
  card/session store (`hub/store.ts`), hook-event → card mapping
  (`hub/events.ts`), terminal injection (`hub/inject.ts`), Haiku
  naming/recaps/suggestions (`hub/llm.ts`), tray + floating panel.
- `src/renderer/` — React panel: card deck with drag/keyboard, fleet board.
- `hook/clinder-hook.mjs` — single-file script run by Claude Code hooks on
  every event. It is scp'd **verbatim** to remote boxes
  (`~/.clinder/bin/clinder-hook.mjs`), so it must stay zero-dependency,
  Node-stdlib-only. Editing it takes effect locally on the next event, but
  remote boxes keep their old copy until you re-scp it.
- `bin/clinder.mjs` — installer CLI (`install`, `install --remote <host>`,
  `uninstall`, `doctor`).

## Invariants — hard-won, don't regress

- The hook must **never write to stdout** (Claude Code parses hook stdout as
  JSON), always exit 0, and finish within its 3s deadline. A broken hook
  breaks every Claude Code session on the machine.
- The hub's `claude -p` calls set `CLINDER_SILENT=1` and the hook exits
  immediately when it's set. Removing either side loops events forever.
- Installed hook commands use an absolute node path — hooks run under
  `/bin/sh` without nvm's PATH.
- Injection is calibrated against the real Claude Code TUI: a digit selects
  an AskUserQuestion / permission option **immediately, no Enter**
  (`enterAfterDigit` stays `false`); free text + Enter steers an idle session.
- `Stop` can fire before the final assistant message is flushed to the
  transcript. The hook waits for the file to sit still on
  Stop/SubagentStop/Notification, and the hub heals a pending idle card in
  place (via `Card.tailText`) when a later event carries fresher text. Stale
  in-flight LLM jobs must stay discarded (guards in `llm.ts`).
- One pending card per session; ranking question > permission > idle.
  `UserPromptSubmit` clears a session's cards (the user is driving).
  `PermissionRequest` for the `AskUserQuestion` tool is skipped — it would
  clobber the question card.
- ssh to a remote session's box (injection, hook deploys) needs
  `-o ClearAllForwardings=yes` — a second RemoteForward collides with the
  live reverse tunnel — and must resolve the destination through the
  `sshAlias` map in `~/.clinder/config.json` (`store.sshAliasFor`).
- The panel never steals focus: new cards use `showInactive()`; only a user
  gesture may `focus()` it.
- Runtime state lives outside the repo in `~/.clinder/` (`state.json`,
  `config.json`, `token`, `host`). Never commit tokens, host names, or
  anything from that directory; keep README examples generic.

## Live verification

The hub is HTTP on `127.0.0.1:8787`, bearer token in `~/.clinder/token`:
`GET /health`, `GET /state`, `GET /screenshot` (PNG of the visible panel —
the way to QA the UI without screen-recording permission), `POST /events`,
`POST /answer`.

- **Synthetic events**: POST an envelope
  `{v:1, host, user, tmuxPane?, tail:{lastAssistantText}, event:{hook_event_name, session_id, cwd}}`.
  Use a throwaway `cwd` (note: mute rules are `host|cwd` strings in
  `~/.clinder/config.json` — a muted cwd deals no cards) and finish with a
  `SessionEnd` event so the fake session leaves the board.
- **Injection path without touching real sessions**: create a synthetic
  session with `tmuxPane: "%999"` and answer its card — success is the error
  `can't find pane: %999` (proves the ssh + tmux route end-to-end).

## Style

Calm, quiet design language (see README credits): critically-damped springs,
muted palette, no urgency theatrics. Comments state constraints the code
can't show — not narration.
