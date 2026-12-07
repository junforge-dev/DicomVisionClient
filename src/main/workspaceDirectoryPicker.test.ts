import { beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { registerWorkspaceDirectoryPicker } from './workspaceDirectoryPicker'

const { exposed, handlers, showOpenDialog, owner, invoke } = vi.hoisted(() => ({
  exposed: new Map<string, { chooseWorkspaceDirectoryFromDialog: () => Promise<string | null> }>(),
  handlers: new Map<string, (...args: unknown[]) => Promise<string | null>>(),
  showOpenDialog: vi.fn(), owner: { isDestroyed: () => false }, invoke: vi.fn()
}))
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (key: string, value: never) => exposed.set(key, value) },
  ipcRenderer: { invoke, on: vi.fn() }, webUtils: {},
  ipcMain: { handle: (key: string, fn: (...args: unknown[]) => Promise<string | null>) => handlers.set(key, fn) },
  BrowserWindow: { fromWebContents: () => owner }, dialog: { showOpenDialog }
}))

const frame = {}
const event = { senderFrame: frame, sender: { mainFrame: frame } }
let origin: string

beforeAll(async () => {
  registerWorkspaceDirectoryPicker(() => origin)
  await import('../preload/index')
})
beforeEach(() => {
  origin = 'http://127.0.0.1:8000'
  vi.clearAllMocks()
  invoke.mockImplementation((channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args))
})

it('opens a single native directory dialog with no document path or creation option', async () => {
  const bridge = exposed.get('viewerApi')!
  showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['/selected/study '] })
  expect(await Reflect.apply(bridge.chooseWorkspaceDirectoryFromDialog, bridge, ['/from-document'])).toBe('/selected/study ')
  expect(invoke).toHaveBeenCalledExactlyOnceWith('viewer:choose-workspace-directory')
  expect(showOpenDialog).toHaveBeenCalledExactlyOnceWith(owner, { properties: ['openDirectory'] })
})

it.each([
  { canceled: true, filePaths: ['/ignored'] },
  { canceled: false, filePaths: [] },
  { canceled: false, filePaths: ['/one', '/two'] }
])('does not release canceled or ambiguous results', async result => {
  showOpenDialog.mockResolvedValue(result)
  expect(await exposed.get('viewerApi')!.chooseWorkspaceDirectoryFromDialog()).toBeNull()
})

it('refuses arguments and non-main-frame requests at the IPC boundary', async () => {
  const handle = handlers.get('viewer:choose-workspace-directory')!
  await expect(handle(event, '/from-document')).rejects.toThrow()
  await expect(handle({ ...event, senderFrame: {} })).rejects.toThrow()
  expect(showOpenDialog).not.toHaveBeenCalled()
})

it('checks the main-process backend before showing the dialog and before releasing its result', async () => {
  const pick = exposed.get('viewerApi')!.chooseWorkspaceDirectoryFromDialog
  origin = 'https://remote.example'
  await expect(pick()).rejects.toThrow()
  expect(showOpenDialog).not.toHaveBeenCalled()
  origin = 'http://127.0.0.1:8000'
  showOpenDialog.mockImplementation(async () => {
    origin = 'http://localhost:9000'
    return { canceled: false, filePaths: ['/selected'] }
  })
  await expect(pick()).rejects.toThrow()
})
