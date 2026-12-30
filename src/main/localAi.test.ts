// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { LocalAiHost, stopOwnedBackend, loadLocalAiSettings, saveLocalAiSettings, assertNotLocalAiSettingsExport, noduleEnvironment } from './localAi'
import { mkdirSync, mkdtempSync, rmSync, statSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'

function fixture() {
  const host = new LocalAiHost()
  const frame = { url: 'http://localhost:5173/' }
  const sender = { mainFrame: frame, isDestroyed: () => false }
  host.registerRenderer(sender, frame.url)
  const event = { sender, senderFrame: frame }
  const access = host.beginOwned('http://127.0.0.1:8100')
  host.markReady(access)
  return { host, frame, sender, event, access }
}

describe('trusted local AI desktop bridge', () => {
  it('represents an owned file renderer as opaque origin without creating credentials', () => {
    const { host, event, sender, frame, access } = fixture()
    frame.url = 'file:///Applications/Test.app/renderer/index.html'
    host.registerRenderer(sender, frame.url)
    const url = access.backendOrigin + '/api/v1/ai/radiomics/probe'
    const headers = {'X-DicomVision-AI-Capability': access.capability}
    expect(host.nativeRequestHeaders(event, url, headers)).toEqual({...headers, Origin:'null'})
    for (const [destination, original] of [[url, {}], [url, {...headers, origin:'https://foreign.test'}],
      [url, {...headers, 'X-DicomVision-AI-Capability':'wrong'}], [url + '/../../../../health', headers],
      ['http://127.0.0.1:8999/api/v1/ai/probe',headers]] as const) {
      expect(host.nativeRequestHeaders(event, destination, original)).toBe(original)
    }
    expect(host.nativeRequestHeaders({...event, senderFrame:{...frame}}, url, headers)).toBe(headers)
    frame.url = 'file:///other.html'
    expect(host.nativeRequestHeaders(event,url,headers)).toBe(headers)
    host.provisionExternal(access.backendOrigin, access.capability)
    frame.url = 'file:///Applications/Test.app/renderer/index.html'
    expect(host.nativeRequestHeaders(event,url,headers)).toBe(headers)
  })
  it('issues 256-bit credentials only for the matching ready backend and rotates them', () => {
    const { host, event, access } = fixture()
    expect(Buffer.from(access.capability, 'hex')).toHaveLength(32)
    expect(host.getSessionAccess(event, access.backendOrigin)).toEqual(access)
    expect(() => host.getSessionAccess(event, 'https://remote.test')).toThrow('local_ai_unavailable')
    host.revoke()
    expect(() => host.getSessionAccess(event, access.backendOrigin)).toThrow()
    const next = host.beginOwned(access.backendOrigin)
    expect(() => host.getSessionAccess(event, access.backendOrigin)).toThrow()
    host.markReady(access)
    expect(() => host.getSessionAccess(event, access.backendOrigin)).toThrow()
    host.markReady(next)
    expect(host.getSessionAccess(event, access.backendOrigin).capability).not.toBe(access.capability)
  })

  it.each(['http://localhost:5173/other', 'http://localhost:5173/?evil=1', 'https://evil.test/',
    'file:///tmp/other.html', 'http://localhost:5173/#javascript:alert(1)'])('rejects document %s', (url) => {
    const { host, frame, event, access } = fixture()
    frame.url = url
    expect(() => host.getSessionAccess(event, access.backendOrigin)).toThrow('local_ai_unavailable')
  })

  it('accepts a safe hash route but rejects subframes, foreign senders and arguments', () => {
    const { host, frame, sender, event, access } = fixture()
    frame.url += '#/workspace/abc'
    expect(host.getSessionAccess(event, access.backendOrigin)).toEqual(access)
    expect(() => host.getSessionAccess({ sender, senderFrame: { ...frame } }, access.backendOrigin)).toThrow()
    expect(() => host.getSessionAccess({ sender: { ...sender }, senderFrame: frame }, access.backendOrigin)).toThrow()
    expect(() => host.getSessionAccess(event, access.backendOrigin, ['/tmp/python'])).toThrow()
  })

  it('does not trust a remote renderer even when configured as the expected document', () => {
    const { host, frame, sender, event, access } = fixture()
    frame.url = 'https://remote.test/'
    host.registerRenderer(sender, frame.url)
    expect(() => host.getSessionAccess(event, access.backendOrigin)).toThrow()
  })

  it('trusts only the exact packaged document, with an optional safe hash route', () => {
    const { host, frame, sender, event, access } = fixture()
    frame.url = 'file:///Applications/DicomVision/renderer/index.html'
    host.registerRenderer(sender, frame.url)
    frame.url += '#/workspace'
    expect(host.getSessionAccess(event, access.backendOrigin)).toEqual(access)
    frame.url = 'file:///Applications/other/index.html#/workspace'
    expect(() => host.getSessionAccess(event, access.backendOrigin)).toThrow()
  })

  it('never invents access for an unowned backend; explicit provisioning is origin-bound', () => {
    const { host, event } = fixture()
    host.revoke()
    expect(() => host.getSessionAccess(event, 'http://127.0.0.1:8100')).toThrow()
    host.provisionExternal('http://127.0.0.1:8100', 'b2'.repeat(32))
    expect(host.getSessionAccess(event, 'http://127.0.0.1:8100').capability).toBe('b2'.repeat(32))
    expect(() => host.getSessionAccess(event, 'http://127.0.0.1:8200')).toThrow()
    expect(() => host.provisionExternal('https://remote.test', 'b2'.repeat(32))).toThrow()
  })

  it('cannot reactivate credentials when asynchronous startup finishes after shutdown', () => {
    const { host, event, access } = fixture()
    host.shutdown()
    host.markReady(access)
    expect(() => host.getSessionAccess(event, access.backendOrigin)).toThrow()
    expect(() => host.provisionExternal(access.backendOrigin, 'b2'.repeat(32))).toThrow()
    expect(() => host.beginOwned(access.backendOrigin)).toThrow()
  })

  it('uses main-owned pickers, persists privately, and waits for the old backend before launch', async () => {
    const { host, event, access } = fixture()
    const order: string[] = []
    let finishStop!: () => void
    const stopping = new Promise<void>((resolve) => { finishStop = resolve })
    const deps = {
      pick: async (kind: string) => { order.push(kind); return kind === 'python' ? '/venv/bin/python' : '/models' },
      stop: async () => { order.push('stop'); await stopping },
      save: (settings: unknown) => { expect(settings).toEqual({ pythonPath: '/venv/bin/python', weightsPath: '/models' }); order.push('save') },
      launch: async () => { order.push('launch') }
    }
    const result = host.configureEnvironment(event, access.backendOrigin, [], deps)
    await vi.waitFor(() => expect(order).toContain('stop'))
    expect(order).not.toContain('launch')
    expect(() => host.getSessionAccess(event, access.backendOrigin)).toThrow()
    finishStop()
    await result
    expect(order).toEqual(['python', 'weights', 'stop', 'save', 'launch'])
  })

  it.each(['navigate', 'reload', 'restart'])('revalidates after picker await: %s', async (race) => {
    const { host, event, frame, sender, access } = fixture()
    const deps = {
      pick: async () => {
        if (race === 'navigate') frame.url = 'http://localhost:5173/other'
        if (race === 'reload') host.rendererNavigated(sender)
        if (race === 'restart') host.beginOwned(access.backendOrigin)
        return '/venv/bin/python'
      },
      stop: vi.fn(), save: vi.fn(), launch: vi.fn()
    }
    await expect(host.configureEnvironment(event, access.backendOrigin, [], deps)).rejects.toThrow('local_ai_unavailable')
    expect(deps.stop).not.toHaveBeenCalled()
    expect(deps.save).not.toHaveBeenCalled()
  })

  it('rejects renderer settings arguments and cannot configure an external backend', async () => {
    const { host, event, access } = fixture()
    const deps = { pick: vi.fn(), stop: vi.fn(), save: vi.fn(), launch: vi.fn() }
    await expect(host.configureEnvironment(event, access.backendOrigin, [{ pythonPath: '/evil' }], deps)).rejects.toThrow()
    host.provisionExternal(access.backendOrigin, 'b2'.repeat(32))
    await expect(host.configureEnvironment(event, access.backendOrigin, [], deps)).rejects.toThrow()
    expect(deps.pick).not.toHaveBeenCalled()
  })

  it('does not relaunch when shutdown fails, and redacts native errors', async () => {
    const { host, event, access } = fixture()
    const deps = { pick: async () => '/private/path', stop: async () => { throw new Error('/private/path') }, save: vi.fn(), launch: vi.fn() }
    await expect(host.configureEnvironment(event, access.backendOrigin, [], deps)).rejects.toThrow(/^local_ai_unavailable$/)
    expect(deps.launch).not.toHaveBeenCalled()
  })

  it('awaits process exit even if kill was already requested', async () => {
    const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, killed: true, kill: vi.fn(() => true) })
    let stopped = false
    const pending = stopOwnedBackend(child, 1000).then(() => { stopped = true })
    await Promise.resolve()
    expect(stopped).toBe(false)
    child.emit('exit', 0)
    await pending
    expect(stopped).toBe(true)
  })

  it('fails closed when process exit is not confirmed', async () => {
    vi.useFakeTimers()
    try {
      const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, killed: false, kill: vi.fn(() => true) })
      const result = expect(stopOwnedBackend(child, 20)).rejects.toThrow('local_ai_backend_stop_failed')
      await vi.advanceTimersByTimeAsync(20)
      await result
      expect(child.listenerCount('exit')).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('does not save or launch after navigation while waiting for old backend exit', async () => {
    const { host, event, frame, access } = fixture()
    const deps = {
      pick: async () => '/private/path',
      stop: async () => { frame.url = 'https://evil.test/' },
      save: vi.fn(), launch: vi.fn()
    }
    await expect(host.configureEnvironment(event, access.backendOrigin, [], deps)).rejects.toThrow()
    expect(deps.save).not.toHaveBeenCalled()
    expect(deps.launch).not.toHaveBeenCalled()
  })

  it('stores only paths in a separate host-private file', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ai-settings-'))
    try {
      expect(loadLocalAiSettings(directory)).toEqual({})
      saveLocalAiSettings(directory, { pythonPath: '/venv/bin/python', weightsPath: '/models' })
      expect(loadLocalAiSettings(directory)).toEqual({ pythonPath: '/venv/bin/python', weightsPath: '/models' })
      saveLocalAiSettings(directory, { radiomicsPythonPath: '/radiomics/venv/bin/python' })
      saveLocalAiSettings(directory, { pythonPath: '/second/bin/python', weightsPath: '/models' })
      expect(loadLocalAiSettings(directory)).toEqual({ pythonPath: '/second/bin/python', weightsPath: '/models',
        radiomicsPythonPath: '/radiomics/venv/bin/python' })
      const path = join(directory, 'local-ai-host.json')
      expect(readFileSync(path, 'utf8')).not.toContain('capability')
      if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600)
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })

  it('does not install or restart on a native confirmation completed after opt-out', async () => {
    const {host,event,access} = fixture()
    const controller = new AbortController()
    const download = vi.fn()
    const deps = {signal:controller.signal, pick:async (_kind: string, check: () => void) => {
      // Opt-out arrives while the first native prompt is open.
      controller.abort()
      check()
      download()
      return '/chosen/python'
    }, stop:vi.fn(), save:vi.fn(), launch:vi.fn()}
    expect(await host.configureEnvironment(event,access.backendOrigin,[],deps)).toBe(false)
    expect(download).not.toHaveBeenCalled()
    expect(deps.stop).not.toHaveBeenCalled()
    expect(deps.save).not.toHaveBeenCalled()
    expect(host.getSessionAccess(event,access.backendOrigin)).toEqual(access)
  })

  it.each([true, false])('only changes radiomics after main-owned confirmation and selection (%s)', async accepted => {
    const { host, event, access } = fixture()
    const deps = { pick: vi.fn(async () => accepted ? '/radio/bin/python' : null), stop: vi.fn(async () => {}),
      save: vi.fn(), launch: vi.fn(async () => {}) }
    expect(await host.configureEnvironment(event, access.backendOrigin, [], deps, 'radiomics')).toBe(accepted)
    expect(deps.pick.mock.calls).toEqual([['radiomics', expect.any(Function)]])
    if (accepted) expect(deps.save).toHaveBeenCalledWith({radiomicsPythonPath: '/radio/bin/python'})
    else {
      expect(deps.stop).not.toHaveBeenCalled()
      expect(host.getSessionAccess(event, access.backendOrigin)).toEqual(access)
    }
  })

  it('activates the generation as one transaction and preserves both settings across unrelated saves', async () => {
    const { host, event, access } = fixture()
    const directory = mkdtempSync(join(tmpdir(),'dv-nodules-'))
    try {
      const generation = join(directory,'AI-tools','nodules','a'.repeat(32))
      const python = join(generation,'venv',process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
      const models = join(generation,'models')
      const order: string[] = []
      const deps = {pick:vi.fn(async () => python),stop:vi.fn(async () => {order.push('stop')}),
        save:(settings: Parameters<typeof saveLocalAiSettings>[1]) => { order.push('save'); saveLocalAiSettings(directory,settings) },
        launch:vi.fn(async () => {order.push('launch')})}
      expect(await host.configureEnvironment(event,access.backendOrigin,[],deps,'nodules')).toBe(true)
      expect(deps.pick.mock.calls).toEqual([['nodules',expect.any(Function)]])
      expect(order).toEqual(['stop','save','launch'])
      saveLocalAiSettings(directory,{pythonPath:'/ordinary/python',radiomicsPythonPath:'/radio/python'})
      const settings = loadLocalAiSettings(directory)
      expect(settings).toMatchObject({nodulePythonPath:python,noduleBundlePath:models})
      expect(noduleEnvironment(settings)).toEqual({DICOMVISION_NODULE_PYTHON:python,DICOMVISION_NODULE_BUNDLE:models})
      expect(noduleEnvironment({...settings,noduleBundlePath:join(directory,'other','models')})).toEqual({})
      expect(noduleEnvironment({})).toEqual({})
      for (const invalid of [{nodulePythonPath:python},{noduleBundlePath:models},
        {nodulePythonPath:python,noduleBundlePath:join(directory,'other','models')}]) {
        writeFileSync(join(directory,'local-ai-host.json'),JSON.stringify({...invalid,radiomicsPythonPath:'/radio/python'}))
        expect(loadLocalAiSettings(directory)).toEqual({radiomicsPythonPath:'/radio/python'})
      }
    } finally { rmSync(directory,{recursive:true,force:true}) }
  })
  it('does not activate nodules on decline, path injection, or an external service', async () => {
    const {host,event,access} = fixture()
    const deps = {pick:vi.fn(async () => null),stop:vi.fn(),save:vi.fn(),launch:vi.fn()}
    expect(await host.configureEnvironment(event,access.backendOrigin,[],deps,'nodules')).toBe(false)
    await expect(host.configureEnvironment(event,access.backendOrigin,['/renderer/path'],deps,'nodules')).rejects.toThrow()
    host.provisionExternal(access.backendOrigin,access.capability)
    await expect(host.configureEnvironment(event,access.backendOrigin,[],deps,'nodules')).rejects.toThrow()
    expect(deps.pick).toHaveBeenCalledTimes(1)
    expect(deps.stop).not.toHaveBeenCalled(); expect(deps.save).not.toHaveBeenCalled()
  })
  it('prevents the ordinary renderer export bridge from overwriting host AI settings', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ai-settings-'))
    try {
      expect(() => assertNotLocalAiSettingsExport(join(directory, 'local-ai-host.json'), directory)).toThrow()
      expect(() => assertNotLocalAiSettingsExport(join(directory, 'local-ai-host.json.tmp'), directory)).toThrow()
      const generation = join(directory, 'AI-tools', 'radiomics', 'generation')
      mkdirSync(generation, { recursive: true })
      expect(() => assertNotLocalAiSettingsExport(join(generation, 'worker.py'), directory)).toThrow()
      expect(() => assertNotLocalAiSettingsExport(join(directory, 'ordinary-export.nrrd'), directory)).not.toThrow()
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })

  it('does not restart or revoke the current study when the verified interpreter is already active', async () => {
    const { host, event, access } = fixture()
    const deps = { pick: vi.fn(async () => '/radio/bin/python'), active: () => true, save: vi.fn(),
      stop: vi.fn(), launch: vi.fn() }
    expect(await host.configureEnvironment(event, access.backendOrigin, [], deps, 'radiomics')).toBe(true)
    expect(deps.stop).not.toHaveBeenCalled()
    expect(host.getSessionAccess(event, access.backendOrigin)).toEqual(access)
  })
})

describe('packaged viewer socket', () => {
  const document = 'file:///Applications/DICOM%20Vision.app/Contents/Resources/app.asar/out/renderer/index.html'
  const url = 'ws://127.0.0.1:8100/socket.io/?EIO=4&transport=websocket'
  const headers = { Origin: 'file://', Upgrade: 'websocket' }
  function reader() {
    const ctx = fixture()
    ctx.frame.url = document
    ctx.host.registerRenderer(ctx.sender, document)
    return ctx
  }

  it('maps a registered file document to its opaque origin only for its own Socket.IO upgrade', () => {
    const { host, event, frame } = reader()
    frame.url += '#/viewer'
    expect(host.nativeSocketHeaders(event, url, headers)).toEqual({ ...headers, Origin: 'null' })
    expect(host.nativeSocketHeaders(event, url + '&sid=aa', { origin: 'file://' })).toEqual({ origin: 'null' })
    expect(headers.Origin).toBe('file://')
  })

  it('never normalizes another origin, a different route, or an unrelated endpoint', () => {
    const { host, event } = reader()
    const unrelated: Record<string, string>[] = [{}, { Origin: 'https://example.test' }, { origin: 'null' }, { ...headers, origin: 'file://' }]
    for (const h of unrelated) {
      expect(host.nativeSocketHeaders(event, url, h)).toBe(h)
    }
    for (const destination of [url.replace('ws:', 'http:'), url.replace('8100', '9100'),
      url.replace('127.0.0.1', 'localhost'), url.replace('127.0.0.1', 'user@127.0.0.1'),
      url.replace('socket.io/', 'other/'), url.replace('websocket', 'polling'),
      url.replace('EIO=4', 'EIO=3'), url + '&transport=polling', url + '&EIO=5', 'not a url']) {
      expect(host.nativeSocketHeaders(event, destination, headers)).toBe(headers)
    }
  })

  it('refuses subframes, changed documents, destroyed windows and unready, replaced or external sessions', () => {
    const { host, event, sender, frame, access } = reader()
    expect(host.nativeSocketHeaders({ ...event, senderFrame: null }, url, headers)).toBe(headers)
    expect(host.nativeSocketHeaders({ ...event, senderFrame: { ...frame } }, url, headers)).toBe(headers)
    for (const changed of [document + '?other', 'file:///other.html', 'http://127.0.0.1:8100/']) {
      frame.url = changed
      expect(host.nativeSocketHeaders(event, url, headers)).toBe(headers)
    }
    frame.url = document
    host.beginOwned(access.backendOrigin)
    expect(host.nativeSocketHeaders(event, url, headers)).toBe(headers)
    host.provisionExternal(access.backendOrigin, access.capability)
    expect(host.nativeSocketHeaders(event, url, headers)).toBe(headers)
    const next = host.beginOwned('http://127.0.0.1:9110')
    host.markReady(next)
    expect(host.nativeSocketHeaders(event, url, headers)).toBe(headers)
    const updated = url.replace('8100', '9110')
    expect(host.nativeSocketHeaders(event, updated, headers).Origin).toBe('null')
    sender.isDestroyed = () => true
    expect(host.nativeSocketHeaders(event, updated, headers)).toBe(headers)
    sender.isDestroyed = () => false
    host.revoke()
    expect(host.nativeSocketHeaders(event, updated, headers)).toBe(headers)
  })
})
