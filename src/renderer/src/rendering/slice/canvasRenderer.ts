import { createSliceColorSampler, isPetLayer, MAX_MISSING_WEIGHT, palette, weightedSample, windowIndex, type SliceDisplay } from './display'
import { rasterTransform } from './geometry'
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
  const matrix = rasterTransform(frame.header.geometry, display.transform, width, height, dpr)
  if (drawAlignedPlane(frame, display, rgba, matrix)) {
    context.putImageData(rgba, 0, 0)
    return
  }
  const { a, b, c, d, ox, oy, cx, cy, spanX, spanY } = matrix
  const sample = createSliceColorSampler(frame, display)
  const phase = display.interpolation === 'linear' ? { dx: 0, dy: 0, spanX, spanY } : undefined
  for (let y = 0; y < h; y++) {
    const screenY = y + .5 - oy
    for (let x = 0; x < w; x++) {
      const screenX = x + .5 - ox
      const qx = a * screenX + c * screenY, qy = b * screenX + d * screenY
      const px = qx / spanX + cx, py = qy / spanY + cy
      if (phase) {
        phase.dx = Math.max(0, Math.min(spanX, qx + (cx - Math.floor(px)) * spanX))
        phase.dy = Math.max(0, Math.min(spanY, qy + (cy - Math.floor(py)) * spanY))
      }
      const color = sample(px, py, phase)
      const offset = (y * w + x) * 4
      rgba.data[offset] = color[0]
      rgba.data[offset + 1] = color[1]
      rgba.data[offset + 2] = color[2]
      rgba.data[offset + 3] = 255
    }
  }
  context.putImageData(rgba, 0, 0)
}

// For aligned scalar slices compute the column geometry once, not once per
// scanline. Preserve double precision through interpolation and quantization.
function drawAlignedPlane(
  frame: SliceFrame, display: SliceDisplay, image: ImageData, matrix: ReturnType<typeof rasterTransform>
): boolean {
  if (display.interpolation !== 'linear' || matrix.b !== 0 || matrix.c !== 0 || frame.layers.length !== 1) return false
  const { descriptor, values } = frame.layers[0]
  if (descriptor.channels !== 1 || isPetLayer(frame, descriptor)) return false
  const { width, height } = frame.header.geometry
  const { a, d, ox, oy, cx, cy, spanX, spanY } = matrix
  const w = image.width, h = image.height
  const state = display.layers[descriptor.key]
  const table = frame.header.metadata.voiLut
  const indexed = state.windowFunction === 'LUT'
  const rgba = new Uint32Array(image.data.buffer, image.data.byteOffset, w * h)
  const entries = new Uint32Array(257)
  const bytes = new Uint8ClampedArray(entries.buffer)
  for (let i = 0; i <= 256; i++) bytes[i * 4 + 3] = 255
  const lut = palette(state.preset)
  for (let i = 0; i < 256; i++) bytes.set(lut[i], 4 * i)
  rgba.fill(entries[0]) // Letterbox uses the active palette, entry 256 is reserved for invalid samples.
  const left = new Int32Array(w), right = new Int32Array(w), fraction = new Float64Array(w)
  let first = w, last = -1
  for (let x = 0; x < w; x++) {
    const q = a * (x + .5 - ox), px = q / spanX + cx
    if (px < -.5 || px >= width - .5) continue
    first = Math.min(first, x)
    last = x
    const i = Math.floor(px)
    left[x] = Math.max(0, i)
    right[x] = Math.min(width - 1, i + 1)
    fraction[x] = Math.max(0, Math.min(spanX, q + (cx - i) * spanX))
  }
  const minimum = (1 - MAX_MISSING_WEIGHT) * spanX * spanY
  for (let y = 0; y < h; y++) {
    const q = d * (y + .5 - oy), py = q / spanY + cy
    if (py < -.5 || py >= height - .5) continue
    const j = Math.floor(py)
    const top = Math.max(0, j) * width, bottom = Math.min(height - 1, j + 1) * width
    const dy = Math.max(0, Math.min(spanY, q + (cy - j) * spanY))
    for (let x = first; x <= last; x++) {
      const l = left[x], r = right[x], dx = fraction[x]
      const value = weightedSample(
        values[top + l], values[top + r], values[bottom + l], values[bottom + r],
        (spanX - dx) * (spanY - dy), dx * (spanY - dy), (spanX - dx) * dy, dx * dy,
        minimum, true, indexed
      )
      rgba[y * w + x] = Number.isFinite(value) ? entries[windowIndex(value, state, table)] : entries[256]
    }
  }
  return true
}
