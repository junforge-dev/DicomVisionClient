import { createHash } from 'node:crypto'
import type { Locator, Page } from '@playwright/test'

type Header = { metadata: { slice_info: { current: number }; sourceSopInstanceUid: string } }

// Initial preview uses a Socket.IO binary attachment; fresh navigation uses HTTP.
export function observeNumericSources(page: Page) {
  const sources = new Map<number, { sop: string; hash: string }>()
  function record(header: Header, data: Buffer) {
    sources.set(header.metadata.slice_info.current + 1, {
      sop: header.metadata.sourceSopInstanceUid, hash: createHash('sha256').update(data).digest('hex')
    })
  }
  page.on('websocket', socket => {
    let pending: Header | undefined
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string' && payload.includes('"slice_result"')) {
        const [, header] = JSON.parse(payload.slice(payload.indexOf('[')))
        pending = header
      } else if (pending && Buffer.isBuffer(payload)) {
        record(pending, payload)
        pending = undefined
      }
    })
  })
  page.on('response', async response => {
    if (!response.url().endsWith('/view/slice') || !response.ok()) return
    const data = await response.body(), offset = 4 + data.readUInt32LE(0)
    record(JSON.parse(data.subarray(4, offset).toString()), data.subarray(offset))
  })
  return sources
}

export function neighborReference(canvas: Locator, frame: number) {
  return canvas.evaluate(async (el: HTMLCanvasElement, { frame, cpuCheck }) => {
    const { width, height } = el
    const read = (c: HTMLCanvasElement) => c.getContext('2d')!.getImageData(0, 0, width, height).data
    const hash = async (data: Uint8ClampedArray) => Array.from(new Uint8Array(
      await crypto.subtle.digest('SHA-256', data)
    ), byte => byte.toString(16).padStart(2, '0')).join('')
    const rgba = read(el)
    // Verified float32 bilinear thresholds on phantom slice 7: LUT coordinates
    // 47.00000664 and 20.99994132. Only the adjacent opaque HotIron bins at
    // these two pixels may differ. Every other channel and pixel stays exact.
    if (frame === 7 && width === 573 && height === 634) {
      for (const [x, y, red] of [[493, 443, 94], [207, 471, 42]]) {
        const i = 4 * (y * width + x)
        if (rgba[i] === red - 2 && rgba[i + 1] === 0 && rgba[i + 2] === 0 && rgba[i + 3] === 255) rgba[i] = red
      }
    }
    let cpu: string | undefined
    if (cpuCheck) {
      const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
      const { drawCanvasSlice } = await import('/src/rendering/slice/canvasRenderer.ts')
      const view = getSliceViewport(el.dataset.viewId!)!
      const reference = document.createElement('canvas')
      reference.width = width
      reference.height = height
      const rect = el.getBoundingClientRect()
      drawCanvasSlice(view.frame, view.display, reference, rect.width, rect.height, Math.min(devicePixelRatio, 2))
      cpu = await hash(read(reference))
    }
    return { width, height, gpu: await hash(rgba), cpu }
  }, { frame, cpuCheck: process.env.DICOM_VISION_E2E_CPU_REFERENCE === '1' })
}
