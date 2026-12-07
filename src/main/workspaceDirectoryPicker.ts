import { BrowserWindow, dialog, ipcMain } from 'electron'
import { isLocalAiOrigin } from '../shared/localAi'

export function registerWorkspaceDirectoryPicker(getBackendOrigin: () => string): void {
  ipcMain.handle('viewer:choose-workspace-directory', async (event, ...args: unknown[]) => {
    const origin = getBackendOrigin()
    const frame = event.senderFrame
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (args.length || !isLocalAiOrigin(origin) || !owner || owner.isDestroyed() || !frame || frame !== event.sender.mainFrame) {
      throw new Error('Workspace directory picker unavailable')
    }

    const result = await dialog.showOpenDialog(owner, { properties: ['openDirectory'] })
    if (result.canceled || result.filePaths.length !== 1) return null
    if (owner.isDestroyed() || origin !== getBackendOrigin() || frame !== event.sender.mainFrame) {
      throw new Error('Workspace directory selection expired')
    }
    return result.filePaths[0]
  })
}
