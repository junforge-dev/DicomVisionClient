import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspacePaneLoader } from './workspacePaneLoader'
import { preparePaneAssets } from './preparePaneAssets'

function linkTo(name: string): HTMLLinkElement {
  return document.head.querySelector<HTMLLinkElement>(`link[href$="${name}.js"]`)!
}

beforeEach(() => {
  const meta = document.createElement('meta')
  meta.name = 'viewer-pane-assets'
  meta.content = JSON.stringify({
    files: ['assets/view-abcdefgh.js', 'assets/shared-abcdefgh.js', 'assets/dialog-abcdefgh.js'],
    panes: { Mpr: [0, 1], Settings: [2, 1] }
  })
  document.head.appendChild(meta)
})
afterEach(() => {
  document.head.querySelectorAll('meta, link').forEach(el => el.remove())
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('holds the real import on a failed child and retries only that asset', async () => {
  const fetchFile = vi.fn().mockResolvedValue(new Response('export {}', { headers: { 'Content-Type': 'text/javascript' } }))
  vi.stubGlobal('fetch', fetchFile)
  const importer = vi.fn(async () => ({ default: 'pane' }))
  const pane = createWorkspacePaneLoader(importer, () => preparePaneAssets('Mpr'))
  const first = pane.load()
  const entry = linkTo('view-abcdefgh')
  expect(entry.rel).toBe('preload')
  expect(entry.as).toBe('script')
  expect(entry.crossOrigin).toBe('')
  entry.dispatchEvent(new Event('load'))
  linkTo('shared-abcdefgh').dispatchEvent(new Event('error'))
  await first
  expect(pane.state.value).toBe('failed')
  expect(importer).not.toHaveBeenCalled()
  expect(fetchFile).not.toHaveBeenCalled()
  expect(linkTo('shared-abcdefgh')).toBeNull()
  await Promise.all([pane.load(), pane.load()])
  expect(pane.component.value).toBe('pane')
  expect(fetchFile).toHaveBeenCalledTimes(1)
  expect(fetchFile.mock.calls[0][0]).toMatch(/\/assets\/shared-abcdefgh\.js$/)
  expect(importer).toHaveBeenCalledTimes(1)
})

it('shares the preload of two different tools, even when the slower tool is still waiting', async () => {
  const a = preparePaneAssets('Mpr')
  const b = preparePaneAssets('Settings')
  expect(document.head.querySelectorAll('link')).toHaveLength(3)
  linkTo('view-abcdefgh').dispatchEvent(new Event('load'))
  linkTo('dialog-abcdefgh').dispatchEvent(new Event('load'))
  linkTo('shared-abcdefgh').dispatchEvent(new Event('load'))
  await Promise.all([a, b])
  await preparePaneAssets('Settings')
  expect(document.head.querySelectorAll('link')).toHaveLength(3)
})

it('does not import a broken module after an error page, an empty response or another 503', async () => {
  const fetchFile = vi.fn().mockResolvedValueOnce(new Response('<html>', { headers: { 'Content-Type': 'text/html' } }))
    .mockResolvedValueOnce(new Response(null, {status: 204})).mockResolvedValueOnce(new Response('unavailable', {status:503}))
  vi.stubGlobal('fetch', fetchFile)
  const first = preparePaneAssets('Mpr')
  linkTo('view-abcdefgh').dispatchEvent(new Event('error'))
  linkTo('shared-abcdefgh').dispatchEvent(new Event('load'))
  await expect(first).rejects.toThrow()
  for (let n = 0; n < 3; n++) await expect(preparePaneAssets('Mpr')).rejects.toThrow()
  expect(fetchFile).toHaveBeenCalledTimes(3)
})

it('releases an unresponsive preload without entering the module loader', async () => {
  vi.useFakeTimers()
  const first = expect(preparePaneAssets('Mpr')).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(30001)
  await first
  expect(document.head.querySelectorAll('link')).toHaveLength(0)
})

it('reattaches failed CSS at the same cascade position and verifies the actual stylesheet', async () => {
  const meta = document.head.querySelector('meta')!
  meta.content = JSON.stringify({ files: ['assets/tool-abcdefgh.css'], panes: { Mpr: [0] } })
  const fetchFile = vi.fn()
  vi.stubGlobal('fetch', fetchFile)
  const first = preparePaneAssets('Mpr')
  const old = document.head.querySelector('link')!
  old.dispatchEvent(new Event('error'))
  await expect(first).rejects.toThrow()
  expect(old.rel).toBe('stylesheet')
  const other = document.head.appendChild(document.createElement('link'))
  const second = preparePaneAssets('Mpr')
  const next = document.head.querySelector('link')!
  expect(next.nextElementSibling).toBe(other)
  next.dispatchEvent(new Event('load'))
  await expect(second).rejects.toThrow()
  const third = preparePaneAssets('Mpr')
  const restored = document.head.querySelector('link')!
  expect(restored.nextElementSibling).toBe(other)
  Object.defineProperty(restored, 'sheet', { value: {} })
  restored.dispatchEvent(new Event('load'))
  await third
  expect(fetchFile).not.toHaveBeenCalled()
})

it.each([
  ['a rejected dynamic import of the recovered graph', 'Failed to fetch dynamically imported module: ' + location.origin + '/assets/view-abcdefgh.js', 2],
  ['an unrelated URL', 'Failed to fetch dynamically imported module: ' + location.origin + '/assets/dialog-abcdefgh.js', 1],
  ['another origin', 'Failed to fetch dynamically imported module: https://other.invalid/assets/view-abcdefgh.js', 1],
  ['a module evaluation error', 'Cannot read properties of undefined', 1]
] as const)('bounds re-import after a repaired child with %s', async (_, message, count) => {
  const script = () => new Response('export {}', { headers: { 'Content-Type': 'application/javascript' } })
  const fetchFile = vi.fn().mockResolvedValueOnce(new Response('', { status: 503 })).mockImplementation(script)
  vi.stubGlobal('fetch', fetchFile)
  const importer = vi.fn(async () => ({ default: 'pane' })).mockRejectedValueOnce(new TypeError(message))
  const pane = createWorkspacePaneLoader(importer, () => preparePaneAssets('Mpr'))
  const first = pane.load()
  linkTo('view-abcdefgh').dispatchEvent(new Event('load'))
  linkTo('shared-abcdefgh').dispatchEvent(new Event('error'))
  await first
  await pane.load()
  expect(importer).not.toHaveBeenCalled()
  expect(pane.state.value).toBe('failed')
  await pane.load()
  expect(fetchFile).toHaveBeenCalledTimes(2)
  expect(importer).toHaveBeenCalledTimes(count)
  expect(pane.state.value).toBe(count === 2 ? 'loaded' : 'exhausted')
  expect(pane.component.value).toBe(count === 2 ? 'pane' : null)
})

it('does not repeat a clean load and never loops if the repaired module still fails', async () => {
  const message = 'Failed to fetch dynamically imported module: ' + location.origin + '/assets/view-abcdefgh.js'
  const importer = vi.fn().mockRejectedValue(new TypeError(message))
  const fresh = createWorkspacePaneLoader(importer, () => preparePaneAssets('Mpr'))
  const first = fresh.load()
  linkTo('view-abcdefgh').dispatchEvent(new Event('load'))
  linkTo('shared-abcdefgh').dispatchEvent(new Event('load'))
  await first
  expect(importer).toHaveBeenCalledTimes(1)
  expect(fresh.state.value).toBe('failed')

  const child = createWorkspacePaneLoader(importer, () => preparePaneAssets('Settings'))
  const fault = child.load()
  linkTo('dialog-abcdefgh').dispatchEvent(new Event('error'))
  await fault
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('export {}', { headers: { 'Content-Type': 'text/javascript' } })))
  importer.mockRejectedValue(new TypeError('Failed to fetch dynamically imported module: ' + location.origin + '/assets/dialog-abcdefgh.js'))
  await child.load()
  expect(importer).toHaveBeenCalledTimes(3)
  expect(child.state.value).toBe('failed')
})
