import { app, BrowserWindow, globalShortcut, ipcMain, Tray } from 'electron'
import { Store, loadOrCreateToken } from './hub/store'
import { EventMapper } from './hub/events'
import { startServer } from './hub/server'
import { Injector } from './hub/inject'
import { Llm } from './hub/llm'
import { createPanel, positionTopRight } from './panel'
import { createTray, setTrayBadge } from './tray'
import type { Card, InjectAction } from './hub/types'

const PORT = Number(process.env.CLINDER_PORT ?? 8787)

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  main()
}

function main(): void {
  let panel: BrowserWindow | null = null
  let tray: Tray | null = null

  const store = new Store()
  const injector = new Injector({ enterAfterDigit: false, sshDest: (h) => store.sshAliasFor(h) })
  const llm = new Llm(store)

  const mapper = new EventMapper(
    store,
    (card, session) => {
      llm.nameSession(session)
      llm.recapCard(card, session)
      llm.suggestNextSteps(card, session)

      // Slide in without stealing focus — only when the queue starts, or for
      // things that block a session (questions/permissions). Idle cards pile
      // up quietly behind the badge.
      const pending = store.pendingCards().length
      if (!store.dnd && panel && !panel.isVisible() && (pending === 1 || card.kind !== 'idle')) {
        positionTopRight(panel)
        panel.showInactive()
      }
    },
    (card, session) => {
      // A pending card healed with fresher transcript text: same card, new
      // content — recompute the soft parts quietly, never pop the panel.
      llm.recapCard(card, session)
      llm.suggestNextSteps(card, session)
    }
  )

  const answerCard = async (
    cardId: string,
    optionKey: string,
    typedText?: string
  ): Promise<{ ok: boolean; error?: string }> => {
    const card = store.getCard(cardId)
    if (!card || card.status !== 'pending') return { ok: false, error: 'card is gone' }
    const session = store.getSession(card.sessionKey)
    if (!session || session.ended) return { ok: false, error: 'session ended' }

    const option = card.options.find((o) => o.key === optionKey)
    if (!option) return { ok: false, error: 'unknown option' }

    let action: InjectAction = option.action
    if (action.type === 'text') {
      const text = action.text || typedText || ''
      if (!text.trim()) return { ok: false, error: 'needs-text' } // renderer opens the input box
      action = { type: 'text', text }
    }

    try {
      await injector.inject(session, action)
      if (action.type === 'focus') return { ok: true } // looking ≠ answering; card stays
      store.resolveCard(card.id, labelFor(option, action))
      return { ok: true }
    } catch (err: any) {
      store.setCardError(card.id, err.message)
      return { ok: false, error: err.message }
    }
  }

  const togglePanel = (): void => {
    if (!panel) return
    if (panel.isVisible() && panel.isFocused()) {
      panel.hide()
    } else if (panel.isVisible()) {
      panel.focus() // visible but inactive → grab keyboard
    } else {
      positionTopRight(panel)
      panel.show()
      panel.focus()
    }
  }

  app.whenReady().then(() => {
    app.dock?.hide()

    const token = loadOrCreateToken()
    startServer({
      port: PORT,
      token,
      mapper,
      screenshot: async () => {
        if (!panel || !panel.isVisible()) return null
        const img = await panel.webContents.capturePage()
        return img.toPNG()
      },
      getState: () => store.snapshot(),
      answer: (req) => answerCard(req.cardId, req.optionKey, req.typedText)
    })

    // Installed app: start at login by default, once — the user's later choice
    // (tray menu or System Settings) always wins.
    if (app.isPackaged && !store.loginItemInitialized) {
      app.setLoginItemSettings({ openAtLogin: true })
      store.markLoginItemInitialized()
    }

    panel = createPanel()
    tray = createTray({
      onToggle: togglePanel,
      onDnd: (v) => store.setDnd(v),
      isDnd: () => store.dnd,
      isLoginItem: app.isPackaged ? () => app.getLoginItemSettings().openAtLogin : undefined,
      onLoginItem: app.isPackaged ? (v) => app.setLoginItemSettings({ openAtLogin: v }) : undefined,
      onQuit: () => {
        app.quit()
      }
    })

    store.on('change', (state) => {
      panel?.webContents.send('state', state)
      if (tray) setTrayBadge(tray, store.pendingCards().length, store.dnd)
    })
    store.on('debug', (events) => {
      panel?.webContents.send('debug', events)
    })
    setTrayBadge(tray, store.pendingCards().length, store.dnd)

    globalShortcut.register('Alt+Command+C', togglePanel)

    setInterval(() => store.pruneStale(), 3600_000)
  })

  app.on('second-instance', () => togglePanel())
  app.on('window-all-closed', () => {
    /* menu bar app — stay alive */
  })
  app.on('will-quit', () => globalShortcut.unregisterAll())

  // ---- IPC from the panel ----

  ipcMain.handle('get-state', () => store.snapshot())
  ipcMain.handle('get-debug', () => store.getDebugEvents())
  ipcMain.handle('toggle-dnd', () => {
    store.setDnd(!store.dnd)
    return store.dnd
  })
  ipcMain.handle('hide-panel', () => panel?.hide())
  ipcMain.handle('dismiss', (_e, cardId: string) => store.dismissCard(cardId))
  ipcMain.handle('toggle-mute', (_e, sessionKey: string) => store.toggleMute(sessionKey))

  ipcMain.handle('focus-session', async (_e, sessionKey: string) => {
    const session = store.getSession(sessionKey)
    if (!session) return { ok: false, error: 'session gone' }
    try {
      await injector.focus(session)
      return { ok: true }
    } catch (err: any) {
      return { ok: false, error: err.message }
    }
  })

  ipcMain.handle('answer', (_e, cardId: string, optionKey: string, typedText?: string) =>
    answerCard(cardId, optionKey, typedText)
  )
}

function labelFor(option: Card['options'][number], action: InjectAction): string {
  if (action.type === 'text') return `“${action.text.slice(0, 60)}”`
  return option.label
}
