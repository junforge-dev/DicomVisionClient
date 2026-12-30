import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron'
import type { IpcMainInvokeEvent, OpenDialogOptions } from 'electron'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import { checkPackagedReader, readerLaunchMode } from './startupCheck'
import { externalOrigin, isBackendReady, waitForOwnedBackend } from './backendReadiness'
import { APP_BACKEND_CONFIG, DESKTOP_DEV_BACKEND_ORIGIN, DESKTOP_STARTUP_TIMEOUT_MS, buildHttpOrigin } from '../shared/appConfig'
import { LOCAL_AI_IPC, type ManagedTool } from '../shared/localAi'
import { LocalAiHost, loadLocalAiSettings, noduleEnvironment, saveLocalAiSettings, stopOwnedBackend } from './localAi'
import { saveExportFile, type ExportFilePayload } from './saveExportFile'
import { installManagedTool, matchesInstallCancellation, noduleBundleFor } from './managedRadiomics'
import { installProgressRequest, progressForFrame } from './managedInstallProgress'
import { readPreferenceFile, writePreferenceFile } from './preferenceFile'
import { registerWorkspaceDirectoryPicker } from './workspaceDirectoryPicker'

const DEFAULT_BACKEND_HOST = APP_BACKEND_CONFIG.desktop.devHost
const DEFAULT_BACKEND_PORT = APP_BACKEND_CONFIG.desktop.devPort
const DEFAULT_BACKEND_ORIGIN = DESKTOP_DEV_BACKEND_ORIGIN

type RendererStatusToastTone = 'info' | 'success' | 'warning' | 'error'
type DesktopSourcePickMode = 'files' | 'folder' | 'archive' | 'mixed'

interface RendererStatusToastPayload {
  id: string
  message: string
  tone: RendererStatusToastTone
  detail?: string | null
  durationMs?: number
}

interface BackendStatusPayload {
  error: string | null
  origin: string
  ready: boolean
  starting: boolean
}

const externalBackend = externalOrigin(app.isPackaged, process.env.DICOM_VISION_SERVER_ORIGIN)
let backendOrigin = externalBackend ?? DEFAULT_BACKEND_ORIGIN
let backendProcess: ChildProcessWithoutNullStreams | null = null
let pendingStartupStatusToast: RendererStatusToastPayload | null = null
let pendingOpenFilePaths: string[] = []
let backendReady = false
let backendStarting = false
let backendStartupError: string | null = null
const localAiHost = new LocalAiHost()
let runningPython: string | undefined
let runningWeights: string | undefined
let runningRadiomicsPython: string | undefined
let runningNodulePython: string | undefined, runningNoduleBundle: string | undefined
let managedInstall: { tool: ManagedTool; owner: Electron.WebContents; controller: AbortController } | null = null
let shuttingDown = false
let shutdownComplete = false

const launchMode = readerLaunchMode(
  process.platform === 'darwin' && app.isPackaged, process.argv, process.env,
  app.commandLine.getSwitchValue('user-data-dir')
)
if (launchMode === 'reject') {
  console.error('Incomplete isolated startup check')
  process.exit(2)
}
const verifyStartup = launchMode === 'verify'
const configuredUserDataDir = process.env.DICOM_VISION_USER_DATA_DIR?.trim()
if (configuredUserDataDir) {
  mkdirSync(configuredUserDataDir, { recursive: true })
  app.setPath('userData', configuredUserDataDir)
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  app.quit()
}

function buildBackendOrigin(host: string, port: number): string {
  return buildHttpOrigin(host, port)
}

function resolvePreloadPath(): string {
  const mjsPath = join(__dirname, '../preload/index.mjs')
  if (existsSync(mjsPath)) {
    return mjsPath
  }

  return join(__dirname, '../preload/index.js')
}

function resolveAppIconPath(): string | undefined {
  const iconFileNames =
    process.platform === 'win32'
      ? ['icon.ico', 'icon.png']
      : process.platform === 'darwin'
        // Electron's runtime image loader accepts PNG reliably on macOS. The
        // packaged app still uses build/icon.icns through electron-builder.
        ? ['icon.png']
        : ['icon.png', 'icon.ico']
  const directories = [
    join(process.cwd(), 'build'),
    join(app.getAppPath(), 'build'),
    join(process.resourcesPath, 'build'),
    process.resourcesPath
  ]
  const candidates = directories.flatMap((directory) =>
    iconFileNames.map((fileName) => join(directory, fileName))
  )

  return candidates.find((candidate) => existsSync(candidate))
}

function resolveServerLaunchConfig():
  | {
      command: string
      args: string[]
      cwd: string
    }
  | null {
  if (!app.isPackaged) {
    return null
  }

  const serverResourcePath = join(process.resourcesPath, 'server')
  const executableNames =
    process.platform === 'win32'
      ? ['DicomVisionServer.exe']
      : ['DicomVisionServer', 'DicomVisionServer.exe']
  const executablePath = executableNames
    .map((fileName) => join(serverResourcePath, fileName))
    .find((candidate) => existsSync(candidate))

  if (!executablePath) {
    return null
  }

  return {
    command: executablePath,
    args: [],
    cwd: serverResourcePath
  }
}

function resolveBackendLogPath(): string {
  const logDir = join(app.getPath('userData'), 'logs')
  mkdirSync(logDir, { recursive: true })
  return join(logDir, 'backend.log')
}

function resolveUiPreferencesPath(): string {
  const userDataPath = app.getPath('userData')
  const preferredDir = join(userDataPath, 'preferences')

  if (existsSync(preferredDir)) {
    if (statSync(preferredDir).isDirectory()) {
      return join(preferredDir, 'ui-preferences.json')
    }

    const fallbackDir = join(userDataPath, 'preferences-store')
    mkdirSync(fallbackDir, { recursive: true })
    return join(fallbackDir, 'ui-preferences.json')
  }

  mkdirSync(preferredDir, { recursive: true })
  return join(preferredDir, 'ui-preferences.json')
}

function resolveDefaultExportDirectory(): string {
  try {
    return app.getPath('downloads')
  } catch {
    return app.getPath('documents')
  }
}

function resolveBackendStartupFailureMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim()
  }

  return app.isPackaged
    ? 'Failed to start embedded backend service.'
    : 'Desktop dev mode requires a separately running backend service.'
}

function publishRendererStatusToast(payload: RendererStatusToastPayload): void {
  pendingStartupStatusToast = payload
  BrowserWindow.getAllWindows().forEach((window) => {
    if (!window.isDestroyed()) {
      window.webContents.send('viewer:status-toast', payload)
    }
  })
}

function publishBackendOriginChanged(): void {
  BrowserWindow.getAllWindows().forEach((window) => {
    if (!window.isDestroyed()) {
      window.webContents.send('viewer:backend-origin-changed', backendOrigin)
    }
  })
}

function getBackendStatusPayload(): BackendStatusPayload {
  return {
    error: backendStartupError,
    origin: backendOrigin,
    ready: backendReady,
    starting: backendStarting
  }
}

function publishBackendStatusChanged(): void {
  const payload = getBackendStatusPayload()
  BrowserWindow.getAllWindows().forEach((window) => {
    if (!window.isDestroyed()) {
      window.webContents.send('viewer:backend-status-changed', payload)
    }
  })
}

function markBackendReady(): void {
  backendReady = true
  backendStarting = false
  backendStartupError = null
  publishBackendOriginChanged()
  publishBackendStatusChanged()
  flushPendingOpenFilePaths()
}

function getOpenFileArgStartIndex(): number {
  return app.isPackaged ? 1 : 2
}

function collectOpenFileArgs(argv: string[]): string[] {
  return normalizeDroppedDicomPaths(
    argv
      .slice(getOpenFileArgStartIndex())
      .map((argument) => argument.trim())
      .filter((argument) => argument && !argument.startsWith('-'))
  )
}

function enqueueOpenFilePaths(paths: string[]): void {
  const normalizedPaths = normalizeDroppedDicomPaths(paths)
  if (!normalizedPaths.length) {
    return
  }

  const seen = new Set(pendingOpenFilePaths.map((path) => (process.platform === 'win32' ? path.toLowerCase() : path)))
  for (const path of normalizedPaths) {
    const dedupeKey = process.platform === 'win32' ? path.toLowerCase() : path
    if (seen.has(dedupeKey)) {
      continue
    }
    seen.add(dedupeKey)
    pendingOpenFilePaths.push(path)
  }

  flushPendingOpenFilePaths()
}

function flushPendingOpenFilePaths(): void {
  if (!backendReady || !pendingOpenFilePaths.length) {
    return
  }

  const targetWindow = BrowserWindow.getAllWindows().find((window) => !window.isDestroyed() && !window.webContents.isLoading())
  if (!targetWindow) {
    return
  }

  const paths = pendingOpenFilePaths
  pendingOpenFilePaths = []
  targetWindow.webContents.send('viewer:open-dicom-paths', paths)
}

function focusExistingWindow(): void {
  const targetWindow = BrowserWindow.getAllWindows()[0]
  if (!targetWindow || targetWindow.isDestroyed()) {
    createWindow()
    return
  }

  if (targetWindow.isMinimized()) {
    targetWindow.restore()
  }
  targetWindow.show()
  targetWindow.focus()
}

function getWindowFromIpcEvent(event: IpcMainInvokeEvent): BrowserWindow | undefined {
  return BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined
}

function normalizeDroppedDicomPaths(paths: unknown): string[] {
  if (!Array.isArray(paths)) {
    return []
  }

  const normalizedPaths: string[] = []
  const seen = new Set<string>()
  for (const rawPath of paths) {
    if (typeof rawPath !== 'string') {
      continue
    }

    const candidatePath = rawPath.trim()
    if (!candidatePath) {
      continue
    }

    try {
      const candidateStats = statSync(candidatePath)
      if (!candidateStats.isDirectory() && !candidateStats.isFile()) {
        continue
      }

      const dedupeKey = process.platform === 'win32' ? candidatePath.toLowerCase() : candidatePath
      if (seen.has(dedupeKey)) {
        continue
      }
      seen.add(dedupeKey)
      normalizedPaths.push(candidatePath)
    } catch {
      continue
    }
  }

  return normalizedPaths
}

function normalizeDesktopSourcePickMode(value: unknown): DesktopSourcePickMode {
  return value === 'files' || value === 'folder' || value === 'archive' ? value : 'mixed'
}

function getDicomSourcePickerProperties(mode: DesktopSourcePickMode): OpenDialogOptions['properties'] {
  if (mode === 'files') {
    return ['openFile', 'multiSelections']
  }
  if (mode === 'folder') {
    return ['openFile', 'openDirectory', 'multiSelections']
  }
  if (mode === 'archive') {
    return ['openFile', 'multiSelections']
  }

  return process.platform === 'darwin'
    ? ['openFile', 'openDirectory', 'multiSelections']
    : ['openFile', 'multiSelections']
}

function getDicomSourcePickerTitle(mode: DesktopSourcePickMode): string {
  if (mode === 'files') {
    return 'Select DICOM files'
  }
  if (mode === 'folder') {
    return 'Select DICOM folders or ZIP, 7z, RAR archives'
  }
  if (mode === 'archive') {
    return 'Select ZIP, 7z, or RAR archives'
  }
  return process.platform === 'darwin' ? 'Select DICOM files or folders' : 'Select DICOM files'
}

function pipeBackendLogs(processHandle: ChildProcessWithoutNullStreams): void {
  const logStream = createWriteStream(resolveBackendLogPath(), { flags: 'a' })
  processHandle.stdout.pipe(logStream)
  processHandle.stderr.pipe(logStream)
}

async function findAvailablePort(host: string): Promise<number> {
  const port = await new Promise<number>((resolve, reject) => {
    const probe = createServer()

    probe.once('error', reject)
    probe.listen(0, host, () => {
      const address = probe.address()
      if (!address || typeof address === 'string') {
        probe.close(() => reject(new Error('Failed to resolve an available backend port.')))
        return
      }

      const resolvedPort = address.port
      probe.close((closeError) => {
        if (closeError) {
          reject(closeError)
          return
        }

        resolve(resolvedPort)
      })
    })
  })

  if (!Number.isInteger(port) || port <= 0) {
    throw new Error('Failed to allocate an available backend port.')
  }

  return port
}

async function resolveEmbeddedBackendPort(): Promise<number> {
  if (!app.isPackaged) {
    return DEFAULT_BACKEND_PORT
  }

  return findAvailablePort(DEFAULT_BACKEND_HOST)
}

async function ensureBackendRunning(forceOwned = false): Promise<void> {
  if (shuttingDown) throw new Error('local_ai_unavailable')
  backendStarting = true
  backendStartupError = null
  publishBackendStatusChanged()

  if (!app.isPackaged) {
    if (await isBackendReady(backendOrigin)) {
      const provisionedOrigin = process.env.DICOM_VISION_LOCAL_AI_BACKEND_ORIGIN
      const provisionedCapability = process.env.DICOM_VISION_LOCAL_AI_CAPABILITY
      if (provisionedOrigin === backendOrigin && provisionedCapability) {
        try { localAiHost.provisionExternal(provisionedOrigin, provisionedCapability) } catch { localAiHost.revoke() }
      }
      markBackendReady()
      return
    }

    backendReady = false
    backendStarting = false
    backendStartupError = `Desktop dev mode requires an external backend service. Start the backend separately and ensure ${backendOrigin} is reachable.`
    publishBackendStatusChanged()
    throw new Error(backendStartupError)
  }

  if (!forceOwned && externalBackend && await isBackendReady(externalBackend)) {
    backendOrigin = externalBackend
    localAiHost.revoke()
    markBackendReady()
    return
  }

  const launchConfig = resolveServerLaunchConfig()
  if (!launchConfig) {
    backendReady = false
    backendStarting = false
    backendStartupError = 'Embedded backend executable was not found.'
    publishBackendStatusChanged()
    return
  }

  const startupAttempts = 3
  const deadline = performance.now() + DESKTOP_STARTUP_TIMEOUT_MS
  let lastError: Error | null = null

  for (let attempt = 1; attempt <= startupAttempts; attempt += 1) {
    if (performance.now() >= deadline) break
    const backendPort = await resolveEmbeddedBackendPort()
    if (shuttingDown) throw new Error('local_ai_unavailable')
    const nextBackendOrigin = buildBackendOrigin(DEFAULT_BACKEND_HOST, backendPort)
    backendOrigin = nextBackendOrigin
    publishBackendOriginChanged()
    publishBackendStatusChanged()

    const aiAccess = localAiHost.beginOwned(nextBackendOrigin)
    const aiSettings = loadLocalAiSettings(app.getPath('userData'))
    runningPython = aiSettings.pythonPath ?? process.env.LOCAL_AI_PYTHON_PATH
    runningWeights = aiSettings.weightsPath ?? process.env.LOCAL_AI_WEIGHTS_PATH
    runningRadiomicsPython = aiSettings.radiomicsPythonPath ?? process.env.DICOMVISION_RADIOMICS_PYTHON
    const noduleEnv = noduleEnvironment(aiSettings)
    runningNodulePython = noduleEnv.DICOMVISION_NODULE_PYTHON ?? process.env.DICOMVISION_NODULE_PYTHON
    runningNoduleBundle = noduleEnv.DICOMVISION_NODULE_BUNDLE ?? process.env.DICOMVISION_NODULE_BUNDLE
    backendProcess = spawn(launchConfig.command, launchConfig.args, {
      cwd: launchConfig.cwd,
      env: {
        ...process.env,
        ...noduleEnv,
        APP_ENV: 'production',
        APP_HOST: DEFAULT_BACKEND_HOST,
        APP_PORT: String(backendPort),
        LOCAL_AI_CAPABILITY: aiAccess.capability,
        LOCAL_AI_ALLOWED_ORIGINS: '[]',
        LOCAL_AI_ALLOW_NULL_ORIGIN: 'true',
        ...(aiSettings.pythonPath ? { LOCAL_AI_PYTHON_PATH: aiSettings.pythonPath } : {}),
        ...(aiSettings.radiomicsPythonPath ? { DICOMVISION_RADIOMICS_PYTHON: aiSettings.radiomicsPythonPath } : {}),
        ...(aiSettings.weightsPath ? { LOCAL_AI_WEIGHTS_PATH: aiSettings.weightsPath } : {})
      },
      stdio: 'pipe',
      windowsHide: true
    })
    const ownedProcess = backendProcess
    ownedProcess.once('exit', () => {
      localAiHost.revoke(aiAccess)
      if (backendProcess === ownedProcess) {
        backendReady = false
        publishBackendStatusChanged()
      }
    })
    ownedProcess.once('error', () => localAiHost.revoke(aiAccess))
    pipeBackendLogs(backendProcess)

    const ready = await waitForOwnedBackend(nextBackendOrigin, ownedProcess, deadline)
    if (ready && backendProcess === ownedProcess && ownedProcess.exitCode === null && ownedProcess.signalCode === null && !shuttingDown) {
      localAiHost.markReady(aiAccess)
      markBackendReady()
      return
    }

    if (shuttingDown || backendProcess !== ownedProcess) throw new Error('local_ai_unavailable')
    const exitCode = ownedProcess.exitCode
    await stopBackendProcess()
    if (shuttingDown) throw new Error('local_ai_unavailable')
    lastError =
      exitCode == null
        ? new Error(`Timed out waiting for backend at ${nextBackendOrigin}`)
        : new Error(`Backend exited before becoming ready. Exit code: ${exitCode}`)
  }

  backendReady = false
  backendStarting = false
  backendStartupError = resolveBackendStartupFailureMessage(lastError ?? new Error('Failed to start embedded backend service.'))
  publishBackendStatusChanged()
  throw lastError ?? new Error('Failed to start embedded backend service.')
}

async function stopBackendProcess(revoke = true): Promise<void> {
  if (revoke) localAiHost.revoke()
  backendReady = false
  const processHandle = backendProcess
  if (!processHandle) return
  await stopOwnedBackend(processHandle)
  if (backendProcess === processHandle) backendProcess = null
}

function createWindow(): BrowserWindow {
  const isMacOS = process.platform === 'darwin'
  const win = new BrowserWindow({
    show: !verifyStartup,
    width: 1600,
    height: 960,
    minWidth: 1280,
    minHeight: 800,
    frame: isMacOS,
    ...(isMacOS
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 14, y: 14 }
        }
      : {}),
    autoHideMenuBar: true,
    backgroundColor: '#07111b',
    icon: resolveAppIconPath(),
    webPreferences: {
      preload: resolvePreloadPath(),
      sandbox: false
    }
  })

  win.on('ready-to-show', () => {
    if (!verifyStartup) win.show()
  })

  // did-finish-load can fire while isLoading() still blocks pending file delivery.
  win.webContents.on('did-stop-loading', () => {
    flushPendingOpenFilePaths()
  })

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  const rendererDocument = is.dev && process.env.ELECTRON_RENDERER_URL
    ? process.env.ELECTRON_RENDERER_URL
    : pathToFileURL(join(__dirname, '../renderer/index.html')).href
  localAiHost.registerRenderer(win.webContents, rendererDocument)
  win.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) {
      localAiHost.rendererNavigated(win.webContents)
      if (managedInstall?.owner === win.webContents) managedInstall.controller.abort()
    }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return win
}

app.on('second-instance', (_event, argv) => {
  if (!hasSingleInstanceLock || verifyStartup) {
    return
  }

  focusExistingWindow()
  enqueueOpenFilePaths(collectOpenFileArgs(argv))
})

app.on('open-file', (event, path) => {
  event.preventDefault()
  if (!verifyStartup) enqueueOpenFilePaths([path])
})

if (hasSingleInstanceLock) {
app.whenReady().then(() => {
  if (verifyStartup) app.dock?.hide()
  electronApp.setAppUserModelId('com.dicomvision.app')
  if (app.isPackaged) {
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['http://127.0.0.1/*', 'ws://127.0.0.1/*'] }, (details, done) => {
      const headers = details.requestHeaders
      if (details.resourceType === 'webSocket' && details.method === 'GET' && details.webContents && details.frame) {
        return done({ requestHeaders: localAiHost.nativeSocketHeaders(
          { sender: details.webContents, senderFrame: details.frame }, details.url, headers) })
      }
      if (details.resourceType !== 'xhr' || !details.webContents || !details.frame ||
          !['GET', 'POST'].includes(details.method)) return done({requestHeaders: headers})
      return done({requestHeaders: localAiHost.nativeRequestHeaders(
        {sender:details.webContents, senderFrame:details.frame}, details.url, headers)})
    })
  }

  const appIconPath = resolveAppIconPath()
  if (process.platform === 'darwin' && appIconPath) {
    app.dock?.setIcon(appIconPath)
  }

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  ipcMain.handle('viewer:minimize-window', (event) => {
    getWindowFromIpcEvent(event)?.minimize()
  })

  ipcMain.handle('viewer:toggle-window-fullscreen', (event) => {
    const currentWindow = getWindowFromIpcEvent(event)
    if (!currentWindow) {
      return false
    }

    currentWindow.setFullScreen(!currentWindow.isFullScreen())
    return currentWindow.isFullScreen()
  })

  ipcMain.handle('viewer:close-window', (event) => {
    getWindowFromIpcEvent(event)?.close()
  })

  ipcMain.handle('viewer:normalize-dropped-paths', (_event, paths: unknown) => normalizeDroppedDicomPaths(paths))

  ipcMain.handle('viewer:choose-folder', async (event, mode: unknown) => {
    const currentWindow = getWindowFromIpcEvent(event)
    const pickerMode = normalizeDesktopSourcePickMode(mode)
    const dialogOptions: OpenDialogOptions = {
      properties: getDicomSourcePickerProperties(pickerMode),
      title: getDicomSourcePickerTitle(pickerMode)
    }
    const result = currentWindow
      ? await dialog.showOpenDialog(currentWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions)

    if (result.canceled || result.filePaths.length === 0) {
      return null
    }

    return normalizeDroppedDicomPaths(result.filePaths)
  })

  registerWorkspaceDirectoryPicker(() => backendOrigin)

  ipcMain.handle('viewer:choose-export-directory', async (event) => {
    const currentWindow = getWindowFromIpcEvent(event)
    const result = currentWindow
      ? await dialog.showOpenDialog(currentWindow, { properties: ['openDirectory', 'createDirectory'] })
      : await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })

    if (result.canceled || result.filePaths.length === 0) {
      return null
    }

    return result.filePaths[0]
  })

  ipcMain.handle('viewer:get-backend-origin', () => backendOrigin)
  ipcMain.handle(LOCAL_AI_IPC.access, (event, ...args: unknown[]) =>
    localAiHost.getSessionAccess(event, backendOrigin, args))
  const configureTool = (tool: ManagedTool, install = false, progressId?: string) => (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => {
    const frame = event.senderFrame
    let selectedPython: string | null = null
    const controller = new AbortController()
    const abort = () => controller.abort()
    return localAiHost.configureEnvironment(event, backendOrigin, args, {
      signal: controller.signal,
      pick: async (kind, check) => {
        const owner = BrowserWindow.fromWebContents(event.sender)
        if (!owner || owner.isDestroyed()) throw new Error('local_ai_unavailable')
        // Include the native dialogs: a later confirmation cannot revive an
        // installation that the owning document has already cancelled.
        if (!managedInstall) {
          managedInstall = { tool, owner: event.sender, controller }
          event.sender.once('destroyed', abort)
        }
        const zh = app.getLocale().toLowerCase().startsWith('zh')
        let selected: string | null
        if (install && kind === 'weights') {
          if (!selectedPython) throw new Error('local_ai_unavailable')
          selected = join(dirname(dirname(dirname(selectedPython))), 'models')
        } else if (install) {
          const config = resolveServerLaunchConfig()
          if (!config) throw new Error('local_ai_unavailable')
          const name = tool === 'totalseg' ? 'TotalSegmentator (CT fast 297)' : tool === 'nodules' ? 'MONAI (lung nodule detection)' : 'PyRadiomics'
          const disk = tool === 'totalseg' ? 10 : 2
          const answer = await dialog.showMessageBox(owner, { type: 'question', defaultId: 0, cancelId: 0,
            buttons: zh ? ['取消', '安装或验证'] : ['Cancel', 'Install or verify'],
            message: tool === 'nodules' ? (zh ? '安装或验证独立的 MONAI 肺结节检测环境及模型？首次安装需联网下载，至少需要 4 GiB 可用磁盘空间。' :
              'Install or verify the private MONAI lung nodule environment and model bundle? The first installation requires downloads and at least 4 GiB of free disk space.') :
              zh ? `为 DicomVision 安装独立的 ${name} 环境？首次安装需联网下载，至少需要 ${disk} GiB 可用磁盘。` :
              `Install a private ${name} environment for DicomVision? First installation requires downloads and at least ${disk} GiB of free disk space.` })
          if (answer.response !== 1) return null
          check()
          const progress = progressId && frame ? progressForFrame(frame, progressId, check, abort) : undefined
          const userData = app.getPath('userData')
          selected = await installManagedTool(config.command, config.args, join(userData, 'AI-tools'), controller.signal,
            tool, progress, tool === 'totalseg' ? loadLocalAiSettings(userData) : undefined)
        } else {
          const result = await dialog.showOpenDialog(owner, {
            title: kind === 'weights' ? 'Select local AI model directory' : `Select ${kind === 'radiomics' ? 'PyRadiomics' : 'TotalSegmentator'} Python interpreter`,
            properties: kind === 'weights' ? ['openDirectory'] : ['openFile']
          })
          selected = result.canceled ? null : result.filePaths[0] ?? null
        }
        if (!selected || owner.isDestroyed()) return null
        check()
        if (kind === 'python') selectedPython = selected
        const active = kind === 'nodules' ? selected === runningNodulePython && noduleBundleFor(selected) === runningNoduleBundle :
          kind === 'radiomics' ? selected === runningRadiomicsPython : selected === runningWeights && selectedPython === runningPython
        if (kind !== 'python' && !active) {
          const confirmation = await dialog.showMessageBox(owner, { type: 'warning', defaultId: 0, cancelId: 0,
            buttons: zh ? ['取消', '重启本地服务'] : ['Cancel', 'Restart local service'],
            message: zh ? '重启本地服务将关闭所有已打开的影像，未保存的更改会丢失。请先保存工作区并导出所需结果。现在重启吗？' :
              'Restarting the local service closes all open images and discards unsaved changes. Save your workspace and export any results first. Restart now?' })
          if (confirmation.response !== 1) return null
        }
        return selected
      },
      stop: () => stopBackendProcess(false),
      active: settings => tool === 'nodules' ? settings.nodulePythonPath === runningNodulePython && settings.noduleBundlePath === runningNoduleBundle :
        tool === 'radiomics' ? !!settings.radiomicsPythonPath && settings.radiomicsPythonPath === runningRadiomicsPython :
        !!settings.pythonPath && settings.pythonPath === runningPython && settings.weightsPath === runningWeights,
      save: (settings) => saveLocalAiSettings(app.getPath('userData'), settings),
      launch: () => ensureBackendRunning(true)
    }, tool).finally(() => {
      if (managedInstall?.controller === controller) managedInstall = null
      event.sender.removeListener('destroyed', abort)
    })
  }
  ipcMain.handle(LOCAL_AI_IPC.installTotalSeg, configureTool('totalseg', true))
  ipcMain.handle(LOCAL_AI_IPC.installWithProgress, (event, ...args: unknown[]) => {
    const {tool, id} = installProgressRequest(args)
    return configureTool(tool, true, id)(event)
  })
  ipcMain.handle(LOCAL_AI_IPC.configure, configureTool('totalseg'))
  ipcMain.handle(LOCAL_AI_IPC.radiomics, configureTool('radiomics'))
  ipcMain.handle(LOCAL_AI_IPC.installRadiomics, configureTool('radiomics', true))
  ipcMain.handle(LOCAL_AI_IPC.installNodules, configureTool('nodules', true))
  ipcMain.handle(LOCAL_AI_IPC.cancelInstall, (event, ...args: unknown[]) => {
    localAiHost.getSessionAccess(event, backendOrigin)
    if (matchesInstallCancellation(managedInstall?.tool, args) && managedInstall?.owner === event.sender)
      managedInstall.controller.abort()
  })
  ipcMain.handle('viewer:get-backend-status', () => getBackendStatusPayload())
  ipcMain.handle('viewer:get-default-export-directory', () => resolveDefaultExportDirectory())
  ipcMain.handle('viewer:get-startup-status-toast', () => pendingStartupStatusToast)
  ipcMain.handle(
    'viewer:save-export-file',
    (_, payload: ExportFilePayload) => {
      const targetDirectory = payload.directoryPath?.trim() || resolveDefaultExportDirectory()
      return saveExportFile(targetDirectory, payload, app.getPath('userData'))
    }
  )
  ipcMain.handle(
    'viewer:open-export-location',
    async (
      _,
      payload: {
        directoryPath?: string | null
        filePath?: string | null
      }
    ) => {
      const filePath = payload.filePath?.trim()
      if (filePath) {
        shell.showItemInFolder(filePath)
        return true
      }

      const directoryPath = payload.directoryPath?.trim()
      if (!directoryPath) {
        return false
      }

      const result = await shell.openPath(directoryPath)
      return result === ''
    }
  )
  ipcMain.handle(
    'viewer:open-path-in-file-manager',
    async (
      _,
      payload: {
        path?: string | null
      }
    ) => {
      const targetPath = payload.path?.trim()
      if (!targetPath) {
        return false
      }

      try {
        const targetStats = statSync(targetPath)
        if (targetStats.isFile()) {
          shell.showItemInFolder(targetPath)
          return true
        }

        if (targetStats.isDirectory()) {
          const result = await shell.openPath(targetPath)
          return result === ''
        }
      } catch {
        return false
      }

      return false
    }
  )
  ipcMain.handle('viewer:load-ui-preferences', () => readPreferenceFile(resolveUiPreferencesPath()))
  ipcMain.handle('viewer:save-ui-preferences', (_, payload: unknown) => writePreferenceFile(resolveUiPreferencesPath(), payload))

  const mainWindow = createWindow()
  if (verifyStartup) {
    checkPackagedReader({
      failed: () => !!backendStartupError && !backendStarting,
      owned: () => backendReady && backendProcess?.exitCode === null && !backendProcess.signalCode ? backendOrigin : null,
      async renderer() {
        const contents = mainWindow.webContents
        if (contents.isLoading() || !contents.getURL().startsWith('file:')) return
        return contents.executeJavaScript(`
          document.querySelector('#app[data-v-app] .app-main-layout')
            ? window.viewerApi.getBackendStatus().then(s => s.ready && !s.error ? s.origin : undefined)
            : undefined
        `)
      },
      finish(ok) {
        if (ok) {
          app.once('will-quit', () => {
            if (shutdownComplete) {
              writeFileSync(join(app.getPath('userData'), 'reader-startup.ok'), app.getVersion(), { flag: 'wx' })
            }
          })
        }
        app.quit()
      }
    })
  } else {
    enqueueOpenFilePaths(collectOpenFileArgs(process.argv))
  }

  void ensureBackendRunning(verifyStartup)
    .catch((error: unknown) => {
      const message = resolveBackendStartupFailureMessage(error)
      backendReady = false
      backendStarting = false
      backendStartupError = message
      publishBackendStatusChanged()
      const detail = app.isPackaged
        ? `${message} Log: ${resolveBackendLogPath()}`
        : `${message} Backend: ${backendOrigin}`
      publishRendererStatusToast({
        id: 'backend-startup-failed',
        message: app.isPackaged ? 'Backend service failed to start' : 'Backend service is not connected',
        tone: 'warning',
        detail,
        durationMs: 0
      })
    })

  app.on('activate', () => {
    if (!verifyStartup && BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', (event) => {
  if (shutdownComplete) return
  event.preventDefault()
  if (shuttingDown) return
  shuttingDown = true
  managedInstall?.controller.abort()
  localAiHost.shutdown()
  void stopBackendProcess().then(() => { shutdownComplete = true; app.quit() }).catch(() => {
    // Keep ownership when shutdown cannot be confirmed; never launch a replacement.
    shuttingDown = false
  })
})
