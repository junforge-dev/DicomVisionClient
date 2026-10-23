import { createSliceColorSampler, type SliceDisplay } from './display'
import { displayMatrix, invertDisplay } from './geometry'
import type { SliceFrame } from './protocol'

let buffers = new WeakMap<HTMLCanvasElement, ImageData>()

export function clearCanvasSliceBuffers(): void {
  buffers = new WeakMap()
}

export function drawCanvasSlice(frame: SliceFrame, display: SliceDisplay, canvas: HTMLCanvasElement, width: number, height: number, dpr: number): void {
  const context = canvas.getContext('2d', { alpha: false })!
  const w = canvas.width, h = canvas.height
  let rgba = buffers.get(canvas)
  if (!rgba || rgba.width !== w || rgba.height !== h) {
    rgba = context.createImageData(w, h)
    buffers.set(canvas, rgba)
  }
  const [a, b, c, d, e, f] = invertDisplay(displayMatrix(frame.header.geometry, display.transform, width, height))
  const sample = createSliceColorSampler(frame, display)
  for (let y = 0; y < h; y++) {
    const screenY = (y + .5) / dpr
    for (let x = 0; x < w; x++) {
      const screenX = (x + .5) / dpr
      const color = sample(a * screenX + c * screenY + e, b * screenX + d * screenY + f)
      const offset = (y * w + x) * 4
      rgba.data[offset] = color[0]
      rgba.data[offset + 1] = color[1]
      rgba.data[offset + 2] = color[2]
      rgba.data[offset + 3] = 255
    }
  }
  context.putImageData(rgba, 0, 0)
}
