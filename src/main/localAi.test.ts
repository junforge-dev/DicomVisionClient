// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { LocalAiHost, stopOwnedBackend, loadLocalAiSettings, saveLocalAiSettings, assertNotLocalAiSettingsExport } from './localAi'
import { mkdtempSync, rmSync, statSync, readFileSync } from 'node:fs'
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
      const path = join(directory, 'local-ai-host.json')
      expect(readFileSync(path, 'utf8')).not.toContain('capability')
      if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600)
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })

  it('prevents the ordinary renderer export bridge from overwriting host AI settings', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ai-settings-'))
    try {
      expect(() => assertNotLocalAiSettingsExport(join(directory, 'local-ai-host.json'), directory)).toThrow()
      expect(() => assertNotLocalAiSettingsExport(join(directory, 'local-ai-host.json.tmp'), directory)).toThrow()
      expect(() => assertNotLocalAiSettingsExport(join(directory, 'ordinary-export.nrrd'), directory)).not.toThrow()
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
})
