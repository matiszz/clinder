import { Menu, Tray, nativeImage } from 'electron'

export interface TrayHandlers {
  onToggle: () => void
  onDnd: (v: boolean) => void
  onQuit: () => void
  isDnd: () => boolean
}

/**
 * Menu bar presence. The title doubles as the badge: shows how many cards
 * are waiting, so a glance at the menu bar answers "is anything blocked?".
 */
export function createTray(h: TrayHandlers): Tray {
  const tray = new Tray(nativeImage.createEmpty())
  tray.setTitle('🃏')

  const rebuild = (): void => {
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Show / hide panel', click: h.onToggle, accelerator: 'Alt+Cmd+C' },
        {
          label: 'Do not disturb (accumulate quietly)',
          type: 'checkbox',
          checked: h.isDnd(),
          click: (item) => {
            h.onDnd(item.checked)
            rebuild()
          }
        },
        { type: 'separator' },
        { label: 'Quit Clinder', click: h.onQuit }
      ])
    )
  }
  rebuild()

  tray.on('click', h.onToggle)
  return tray
}

export function setTrayBadge(tray: Tray, pending: number, dnd: boolean): void {
  if (pending <= 0) tray.setTitle(dnd ? '🃏💤' : '🃏')
  else tray.setTitle(`🃏 ${pending}`)
}
