import { contextBridge, ipcRenderer } from 'electron'

const api = {
  getState: () => ipcRenderer.invoke('get-state'),
  getDebug: () => ipcRenderer.invoke('get-debug'),
  answer: (cardId: string, optionKey: string, typedText?: string) =>
    ipcRenderer.invoke('answer', cardId, optionKey, typedText),
  dismiss: (cardId: string) => ipcRenderer.invoke('dismiss', cardId),
  toggleMute: (sessionKey: string) => ipcRenderer.invoke('toggle-mute', sessionKey),
  focusSession: (sessionKey: string) => ipcRenderer.invoke('focus-session', sessionKey),
  toggleDnd: () => ipcRenderer.invoke('toggle-dnd'),
  hide: () => ipcRenderer.invoke('hide-panel'),
  onState: (cb: (state: any) => void) => {
    const listener = (_e: unknown, state: any): void => cb(state)
    ipcRenderer.on('state', listener)
    return () => ipcRenderer.removeListener('state', listener)
  },
  onDebug: (cb: (events: any[]) => void) => {
    const listener = (_e: unknown, events: any[]): void => cb(events)
    ipcRenderer.on('debug', listener)
    return () => ipcRenderer.removeListener('debug', listener)
  }
}

contextBridge.exposeInMainWorld('clinder', api)

export type ClinderApi = typeof api
