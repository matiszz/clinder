# clinder 🃏

Tinder for your Claude Code sessions. When any of your agents — local iTerm2
tabs or tmux panes on a remote box — stops and waits for you, a card slides
onto your screen: which session it is (auto-named so you don't have to
remember), what it did in plain language, and what it's waiting on. Swipe or
arrow-key an option and clinder types the answer into the right terminal.
Cards accumulate quietly behind a menu-bar badge instead of interrupting you
seven times.

## How it works

```
 EC2 (tmux) ──ssh -R 8787──▶│                            ┌────────────────┐
   clinder-hook ──POST──────▶│  Hub (in the Electron app) │  Card panel    │
 laptop (iTerm2)            │  127.0.0.1:8787            │  swipe / keys  │
   clinder-hook ──POST──────▶│  cards · naming · recaps   ◀──────────────▶│
                            │  injection: osascript /    └────────────────┘
                            │  tmux send-keys (over ssh)
```

- **Events in**: Claude Code hooks (`Stop`, `PermissionRequest`,
  `PreToolUse:AskUserQuestion`, …) run a tiny zero-dep script that POSTs the
  event + a transcript tail to the hub. Remote boxes reach it through an SSH
  reverse tunnel — no new infra.
- **Answers out**: the hub types into the exact terminal that asked — iTerm2
  scripting locally, `tmux send-keys` (over ssh) remotely. Digits pick menu
  options; free text steers. Clinder never auto-approves anything; it types
  what you chose, like you would.
- **Soft intelligence**: Haiku (via your existing `claude` CLI subscription)
  names each session (`🔌 pluggable-sessions`), recaps every card in 1-2 plain
  sentences, and proposes likely next prompts when a session finishes a turn.

## Setup

```bash
npm install
npm run dev            # starts the menu-bar app + hub
node bin/clinder.mjs install       # wires hooks into ~/.claude/settings.json (backs up first)
node bin/clinder.mjs doctor --send-test
```

Restart any already-running claude sessions to activate their hooks.
First injection triggers a macOS prompt: allow the app to control iTerm2.

### Remote box

```bash
node bin/clinder.mjs install --remote <ssh-alias>
```

then add to `~/.ssh/config` on the laptop:

```
Host <ssh-alias>
  RemoteForward 8787 127.0.0.1:8787
```

Reconnect your ssh sessions and verify from the remote box:
`node ~/.clinder/bin/clinder.mjs doctor --send-test`.

## Using it

| | |
|---|---|
| `←` `→` `↑` | pick the option printed on that edge of the card |
| `↓` / `space` | all options (+ descriptions) |
| `1-9` | pick option n |
| `T` | type a custom steer into the session |
| `D` | skip the card |
| `G` | jump to that terminal |
| `⌥⌘C` | show/hide the panel |

Cards clear themselves if you answer in the terminal directly (the
`UserPromptSubmit` hook tells the hub you're driving). The tray badge counts
what's waiting; DND mode accumulates silently.

## Uninstall

```bash
node bin/clinder.mjs uninstall     # removes hooks (local); same command on the remote box
```

## Credits

The design pass follows [emilkowalski/skills](https://github.com/emilkowalski/skills) `apple-design` (MIT), vendored at `.claude/skills/apple-design/`.
