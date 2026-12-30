// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { resolve } from 'node:path'
import { checkPackagedReader, readerLaunchMode } from './startupCheck'

afterEach(() => { vi.useRealTimers() })

function reader() {
  return {
    failed: vi.fn(() => false),
    renderer: vi.fn<() => Promise<string | undefined>>().mockResolvedValue('http://127.0.0.1:9191'),
    owned: vi.fn<() => string | null>().mockReturnValue('http://127.0.0.1:9191'),
    finish: vi.fn()
  }
}

it('waits for the first real renderer load and for the owned backend, in either order', async () => {
  vi.useFakeTimers()
  const ui = reader()
  ui.owned.mockReturnValueOnce(null)
  ui.renderer.mockResolvedValueOnce(undefined)
  checkPackagedReader(ui)
  await vi.advanceTimersByTimeAsync(1500)
  expect(ui.finish.mock.calls).toEqual([[true]])
  expect(ui.renderer).toHaveBeenCalledTimes(2)
})

it.each(['not mounted', 'wrong origin', 'backend stopped'])('fails closed for %s and completes once', async kind => {
  vi.useFakeTimers()
  const ui = reader()
  if (kind === 'not mounted') ui.renderer.mockResolvedValue(undefined)
  if (kind === 'wrong origin') ui.renderer.mockResolvedValue('http://127.0.0.1:1234')
  if (kind === 'backend stopped') ui.owned.mockReturnValueOnce('http://127.0.0.1:9191').mockReturnValue(null)
  checkPackagedReader(ui)
  await vi.advanceTimersByTimeAsync(140000)
  expect(ui.finish.mock.calls).toEqual([[false]])
})

it('rejects a hung renderer and ignores its late receipt', async () => {
  vi.useFakeTimers()
  const ui = reader()
  let release!: (value: string) => void
  ui.renderer.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  checkPackagedReader(ui)
  await vi.advanceTimersByTimeAsync(140000)
  release('http://127.0.0.1:9191')
  await vi.advanceTimersByTimeAsync(1000)
  expect(ui.finish.mock.calls).toEqual([[false]])
  expect(ui.renderer).toHaveBeenCalledTimes(1)
})

it('treats a renderer crash as a failed check', async () => {
  vi.useFakeTimers()
  const ui = reader()
  ui.renderer.mockRejectedValue(new Error('renderer gone'))
  checkPackagedReader(ui)
  await vi.advanceTimersByTimeAsync(500)
  expect(ui.finish.mock.calls).toEqual([[false]])
})

it('stops promptly on a terminal backend error', async () => {
  vi.useFakeTimers()
  const ui = reader()
  ui.owned.mockReturnValue(null)
  ui.failed.mockReturnValue(true)
  checkPackagedReader(ui)
  await vi.advanceTimersByTimeAsync(300)
  expect(ui.finish.mock.calls).toEqual([[false]])
  expect(ui.renderer).not.toHaveBeenCalled()
})

const root = resolve('isolated-profile')
const smoke = {
  DICOM_VISION_DESKTOP_SMOKE: '1', DICOM_VISION_USER_DATA_DIR: root,
  HOME: root, CFFIXED_USER_HOME: root
}

it('keeps normal startup and private desktop profiles independent of the Mac verifier', () => {
  expect(readerLaunchMode(true, [], {}, '')).toBe('normal')
  expect(readerLaunchMode(false, ['example.dcm'], { DICOM_VISION_USER_DATA_DIR: root }, root)).toBe('normal')
  expect(readerLaunchMode(true, [], { DICOM_VISION_USER_DATA_DIR: root }, '')).toBe('normal')
})

it('only accepts a packaged Mac check with the same private home and browser profile', () => {
  expect(readerLaunchMode(true, ['--smoke-test'], smoke, root)).toBe('verify')
  expect(readerLaunchMode(false, ['--smoke-test'], smoke, root)).toBe('reject')
  expect(readerLaunchMode(true, [], smoke, root)).toBe('reject')
  expect(readerLaunchMode(true, ['--smoke-test'], {}, '')).toBe('reject')
  expect(readerLaunchMode(true, ['--smoke-test'], smoke, '')).toBe('reject')
  expect(readerLaunchMode(true, ['--smoke-test'], smoke, root + '-other')).toBe('reject')
  for (const key of Object.keys(smoke)) {
    const partial = { ...smoke, [key]: undefined }
    expect(readerLaunchMode(true, ['--smoke-test'], partial, root)).toBe('reject')
  }
  const relative = { ...smoke, DICOM_VISION_USER_DATA_DIR: '.', HOME: '.', CFFIXED_USER_HOME: '.' }
  expect(readerLaunchMode(true, ['--smoke-test'], relative, '.')).toBe('reject')
})
