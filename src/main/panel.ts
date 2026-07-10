import { BrowserWindow, screen, shell } from 'electron'
import path from 'node:path'

export const PANEL_W = 400
export const PANEL_H = 620

/**
 * The floating card panel: frameless, always on top of everything (even
 * fullscreen apps), joins all spaces, and never steals focus when it
 * slides in — you keep typing in your editor.
 */
export function createPanel(): BrowserWindow {
  const win = new BrowserWindow({
    width: PANEL_W,
    height: PANEL_H,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hiddenInMissionControl: true,
    hasShadow: true,
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/index.mjs'),
      sandbox: false
    }
  })

  win.setAlwaysOnTop(true, 'screen-saver')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  positionTopRight(win)

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'))
  }

  return win
}

export function positionTopRight(win: BrowserWindow): void {
  const display = screen.getPrimaryDisplay()
  const { x, y, width } = display.workArea
  win.setPosition(x + width - PANEL_W - 16, y + 12, false)
}
