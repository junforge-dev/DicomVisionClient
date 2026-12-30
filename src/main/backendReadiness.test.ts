// @vitest-environment node
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DESKTOP_DEV_BACKEND_ORIGIN, DESKTOP_STARTUP_TIMEOUT_MS } from '../shared/appConfig'
import { externalOrigin, isBackendReady, waitForOwnedBackend } from './backendReadiness'

const origin = 'http://127.0.0.1:18800'
const service = () => Object.assign(new EventEmitter(), { exitCode: null, signalCode: null }) as unknown as ChildProcess
const health = () => Response.json({ status: 'ok' })
function stalled() {
  return vi.fn(async (_url: string, { signal }: RequestInit) => new Promise<Response>((_, reject) => {
    signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
  }))
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

it('never selects a development listener for an installed app without an explicit endpoint', () => {
  expect(externalOrigin(true)).toBeUndefined()
  expect(externalOrigin(true, ' ')).toBeUndefined()
  expect(externalOrigin(false)).toBe(DESKTOP_DEV_BACKEND_ORIGIN)
  for (const packaged of [true, false]) expect(externalOrigin(packaged, '  ' + origin)).toBe(origin)
})

it('rejects HTML, failed health, unexpected JSON, redirects and stalled responses', async () => {
  const fetcher = stalled()
    .mockResolvedValueOnce(new Response('<html></html>'))
    .mockResolvedValueOnce(Response.json({ status: 'ok' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ status: 'starting' }))
    .mockResolvedValueOnce(Response.redirect('http://localhost/'))
  vi.stubGlobal('fetch', fetcher)
  for (let i = 0; i < 4; i++) expect(await isBackendReady(origin)).toBe(false)
  const pending = isBackendReady(origin)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(await pending).toBe(false)
  for (const [url, options] of fetcher.mock.calls) {
    expect(url).toBe(origin + '/health')
    expect(options.redirect).toBe('error')
  }
  expect(vi.getTimerCount()).toBe(0)
})

it('waits for a slow first launch while the original process remains alive', async () => {
  const child = service()
  let listening = false
  vi.stubGlobal('fetch', vi.fn(async () => {
    if (!listening) throw new Error('starting')
    return health()
  }))
  const ready = waitForOwnedBackend(origin, child, performance.now() + DESKTOP_STARTUP_TIMEOUT_MS)
  await vi.advanceTimersByTimeAsync(56_400)
  listening = true
  await vi.advanceTimersByTimeAsync(400)
  expect(await ready).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
  expect(child.eventNames()).toEqual([])
})

it.each(['exit', 'error'] as const)('cancels a pending health probe on process %s', async event => {
  const child = service()
  const fetcher = stalled()
  vi.stubGlobal('fetch', fetcher)
  const ready = waitForOwnedBackend(origin, child, performance.now() + DESKTOP_STARTUP_TIMEOUT_MS)
  child.emit(event)
  expect(await ready).toBe(false)
  expect(fetcher.mock.calls[0][1].signal?.aborted).toBe(true)
  expect(child.eventNames()).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})

it('stops even mid-probe at a shared deadline', async () => {
  const child = service()
  const fetcher = stalled()
  vi.stubGlobal('fetch', fetcher)
  const ready = waitForOwnedBackend(origin, child, performance.now() + 75)
  await vi.advanceTimersByTimeAsync(75)
  expect(await ready).toBe(false)
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
  expect(child.eventNames()).toEqual([])
})

it('will not accept readiness from another listener after the child exits', async () => {
  const child = service()
  vi.stubGlobal('fetch', vi.fn(async () => { child.emit('exit'); return health() }))
  expect(await waitForOwnedBackend(origin, child, performance.now() + 1_000)).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})
