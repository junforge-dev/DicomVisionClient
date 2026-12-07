import { afterEach, expect, it, vi } from 'vitest'
import { asFileBlob } from './filePayload'
import { saveFilePayload } from './exporting'

vi.mock('./runtime', () => ({ viewerRuntime: { platform: 'desktop' } }))
afterEach(() => { vi.unstubAllGlobals() })

it('snapshots only the supplied subarray and reuses an existing preview blob', async () => {
  const bytes = Uint8Array.of(10, 20, 30, 40)
  const blob = asFileBlob(bytes.subarray(1, 3), 'image/png')
  const reader = new FileReader()
  const result = new Promise<ArrayBuffer>((resolve, reject) => {
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
  })
  bytes.fill(0)
  reader.readAsArrayBuffer(blob)
  expect([...new Uint8Array(await result)]).toEqual([20, 30])
  expect(asFileBlob(blob, 'image/png')).toBe(blob)
})

it('never starts an Electron write after cancellation while reading a preview', async () => {
  const saveExportFile = vi.fn()
  vi.stubGlobal('viewerApi', { saveExportFile })
  const blob = new Blob()
  let finish!: (bytes: ArrayBuffer) => void
  Object.defineProperty(blob, 'arrayBuffer', { value: () => new Promise<ArrayBuffer>(resolve => { finish = resolve }) })
  const request = new AbortController()
  const action = saveFilePayload({ data: blob, fileName: 'cancelled.png', mimeType: 'image/png',
    preference: { locationMode: 'default' }, signal: request.signal })
  request.abort()
  finish(new ArrayBuffer(2))
  await expect(action).rejects.toHaveProperty('name', 'AbortError')
  expect(saveExportFile).not.toHaveBeenCalled()
})
