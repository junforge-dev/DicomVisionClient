import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { isLocalAiOrigin, type LocalAiSessionAccess } from '../shared/localAi'

interface Renderer {
  mainFrame: { url: string }
  isDestroyed(): boolean
}
interface InvokeEvent {
  sender: Renderer
  senderFrame: { url: string } | null
}
export interface LocalAiHostSettings { pythonPath?: string; weightsPath?: string }
interface ConfigureDependencies {
  pick(kind: 'python' | 'weights'): Promise<string | null>
  stop(): Promise<void>
  save(settings: LocalAiHostSettings): void
  launch(): Promise<void>
}

function unavailable(): never { throw new Error('local_ai_unavailable') }

function trustedDocument(actual: string, expected: string): boolean {
  try {
    const actualUrl = new URL(actual)
    const expectedUrl = new URL(expected)
    if (expectedUrl.protocol !== 'file:' && !isLocalAiOrigin(expectedUrl.origin)) return false
    if (expectedUrl.protocol === 'file:' && expectedUrl.host) return false
    // Vue hash routing is allowed; different documents/queries are not.
    if (actualUrl.hash && !/^#\/[A-Za-z0-9/_-]*$/.test(actualUrl.hash)) return false
    actualUrl.hash = ''
    expectedUrl.hash = ''
    return actualUrl.href === expectedUrl.href
  } catch { return false }
}

export class LocalAiHost {
  private renderers = new WeakMap<Renderer, { document: string; revision: number }>()
  private session: { access: LocalAiSessionAccess; owned: boolean; ready: boolean } | null = null
  private configuring = false
  private revision = 0
  private closed = false

  registerRenderer(renderer: Renderer, document: string): void {
    this.renderers.set(renderer, { document, revision: 0 })
  }

  rendererNavigated(renderer: Renderer): void {
    const entry = this.renderers.get(renderer)
    if (entry) entry.revision++
  }

  private assertTrusted(event: InvokeEvent, args: unknown[]): number {
    const entry = this.renderers.get(event.sender)
    if (args.length || !entry || event.sender.isDestroyed() || !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame || !trustedDocument(event.senderFrame.url, entry.document)) unavailable()
    return entry.revision
  }

  beginOwned(backendOrigin: string): LocalAiSessionAccess {
    if (this.closed) unavailable()
    this.revoke()
    if (!isLocalAiOrigin(backendOrigin)) unavailable()
    const access = { backendOrigin, capability: randomBytes(32).toString('hex') }
    this.session = { access, owned: true, ready: false }
    return access
  }

  markReady(access: LocalAiSessionAccess): void {
    if (this.session?.access === access) this.session.ready = true
  }

  provisionExternal(backendOrigin: string, capability: string): void {
    if (this.closed) unavailable()
    this.revoke()
    if (!isLocalAiOrigin(backendOrigin) || !/^[a-fA-F0-9]{64}$/.test(capability)) unavailable()
    this.session = { access: { backendOrigin, capability }, owned: false, ready: true }
  }

  revoke(access?: LocalAiSessionAccess): void {
    if (access && this.session?.access !== access) return
    this.session = null
    this.revision++
  }

  shutdown(): void {
    this.closed = true
    this.revoke()
  }

  getSessionAccess(event: InvokeEvent, backendOrigin: string, args: unknown[] = []): LocalAiSessionAccess {
    this.assertTrusted(event, args)
    if (!this.session?.ready || this.session.access.backendOrigin !== backendOrigin) unavailable()
    return { ...this.session.access }
  }

  async configureEnvironment(event: InvokeEvent, origin: string, args: unknown[], deps: ConfigureDependencies): Promise<void> {
    const documentRevision = this.assertTrusted(event, args)
    this.getSessionAccess(event, origin)
    if (!this.session?.owned || this.configuring) unavailable()
    const session = this.session
    const check = (): void => {
      if (this.assertTrusted(event, []) !== documentRevision || this.session !== session) unavailable()
    }
    this.configuring = true
    try {
      const pythonPath = await deps.pick('python')
      check()
      if (pythonPath === null) return
      if (!isAbsolute(pythonPath)) unavailable()
      const weightsPath = await deps.pick('weights')
      check()
      if (weightsPath === null) return
      if (!isAbsolute(weightsPath)) unavailable()
      this.revoke()
      const revision = this.revision
      await deps.stop()
      if (this.assertTrusted(event, []) !== documentRevision || this.revision !== revision || this.session) unavailable()
      deps.save({ pythonPath, weightsPath })
      await deps.launch()
      if (this.assertTrusted(event, []) !== documentRevision) unavailable()
    } catch { unavailable() }
    finally { this.configuring = false }
  }
}

// A killed flag means a signal was sent, not that the process has exited.
export function stopOwnedBackend(
  child: {
    exitCode: number | null; signalCode: string | null; killed: boolean
    kill(): boolean
    once(event: 'exit', listener: () => void): unknown
    removeListener(event: 'exit', listener: () => void): unknown
  },
  timeoutMs = 15000
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const cleanup = (): void => { clearTimeout(timer); child.removeListener('exit', exited) }
    const exited = (): void => { cleanup(); resolve() }
    const timer = setTimeout(() => { cleanup(); reject(new Error('local_ai_backend_stop_failed')) }, timeoutMs)
    child.once('exit', exited)
    try { if (!child.killed) child.kill() } catch { cleanup(); reject(new Error('local_ai_backend_stop_failed')) }
  })
}

export function loadLocalAiSettings(directory: string): LocalAiHostSettings {
  try {
    const value: unknown = JSON.parse(readFileSync(join(directory, 'local-ai-host.json'), 'utf8'))
    if (!value || typeof value !== 'object') return {}
    const settings = value as LocalAiHostSettings
    return {
      ...(typeof settings.pythonPath === 'string' && isAbsolute(settings.pythonPath) ? { pythonPath: settings.pythonPath } : {}),
      ...(typeof settings.weightsPath === 'string' && isAbsolute(settings.weightsPath) ? { weightsPath: settings.weightsPath } : {})
    }
  } catch { return {} }
}

export function saveLocalAiSettings(directory: string, settings: LocalAiHostSettings): void {
  const path = join(directory, 'local-ai-host.json')
  const temporary = path + '.tmp'
  writeFileSync(temporary, JSON.stringify({ pythonPath: settings.pythonPath, weightsPath: settings.weightsPath }), { mode: 0o600 })
  chmodSync(temporary, 0o600)
  renameSync(temporary, path)
}

export function assertNotLocalAiSettingsExport(target: string, directory: string): void {
  const canonical = (path: string): string => {
    const value = existsSync(path) ? realpathSync(path) : join(realpathSync(dirname(path)), basename(path))
    return process.platform === 'linux' ? value : value.toLowerCase()
  }
  const candidate = canonical(target)
  if (['local-ai-host.json', 'local-ai-host.json.tmp'].some((name) => candidate === canonical(join(directory, name)))) unavailable()
}
