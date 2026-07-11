import { Menu, Tray, nativeImage } from 'electron'

export interface TrayHandlers {
  onToggle: () => void
  onDnd: (v: boolean) => void
  onQuit: () => void
  isDnd: () => boolean
  isLoginItem?: () => boolean
  onLoginItem?: (v: boolean) => void
}

/**
 * Menu bar presence. The title doubles as the badge: shows how many cards
 * are waiting, so a glance at the menu bar answers "is anything blocked?".
 */
export function createTray(h: TrayHandlers): Tray {
  const tray = new Tray(nativeImage.createEmpty())
  tray.setTitle('🃏')

  const rebuild = (): void => {
    const items: Electron.MenuItemConstructorOptions[] = [
      { label: 'Show / hide panel', click: h.onToggle, accelerator: 'Alt+Cmd+C' },
      {
        label: 'Do not disturb (accumulate quietly)',
        type: 'checkbox',
        checked: h.isDnd(),
        click: (item) => {
          h.onDnd(item.checked)
          rebuild()
        }
      }
    ]
    if (h.isLoginItem && h.onLoginItem) {
      items.push({
        label: 'Start at login',
        type: 'checkbox',
        checked: h.isLoginItem(),
        click: (item) => {
          h.onLoginItem!(item.checked)
          rebuild()
        }
      })
    }
    items.push({ type: 'separator' }, { label: 'Quit Clinder', click: h.onQuit })
    tray.setContextMenu(Menu.buildFromTemplate(items))
  }
  rebuild()

  tray.on('click', h.onToggle)
  return tray
}

export function setTrayBadge(tray: Tray, pending: number, dnd: boolean): void {
  if (pending <= 0) tray.setTitle(dnd ? '🃏💤' : '🃏')
  else tray.setTitle(`🃏 ${pending}`)
}
