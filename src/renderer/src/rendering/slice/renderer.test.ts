import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearCanvasSliceBuffers, drawCanvasSlice } from './canvasRenderer'
import { createSliceColorSampler, initialDisplay, palette, type SliceDisplay } from './display'
import { displayMatrix, invertDisplay, project2 } from './geometry'
import { decodeSlice, type SliceFrame, type SliceHeader } from './protocol'
import { SliceTextureCache } from './textureCache'

function frame(mode: 'scalar' | 'rgb' | 'fusion' = 'scalar'): SliceFrame {
  const rgb = mode === 'rgb', fusion = mode === 'fusion'
  const values = rgb ? new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 45, 67, 89, 12, 34, 56, 150, 180, 210])
    : new Float32Array(fusion ? [0, .25, NaN, .5, Infinity, -.1, .2, NaN, .1, .4, .3, .5] : [0, .25, NaN, .5, Infinity, -.1])
  const layer: SliceHeader['layers'][number] = { key: 'image', dtype: rgb ? 'uint8' : 'float32', channels: rgb ? 3 : 1,
    byteOffset: 0, byteLength: rgb ? 18 : 24, unit: null, monochrome1: false }
  return decodeSlice({
    protocol: 'slice-v1', byteOrder: 'little', viewId: 'test', requestId: '', generation: 0, frameId: mode, dataVersion: '1',
    geometry: { width: 3, height: 2, spacing: [.5, 1.2], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
    layers: fusion ? [layer, { ...layer, key: 'pet', byteOffset: 24 }] : [layer],
    metadata: { window_info: { ww: .6, wl: .3 } }
  }, values.buffer)
}

// Apply nearest-cell coverage to PET and keep the reference interpolation
// independent of the production sampler, including CT and RGB neighbors.
function referenceColor(frame: SliceFrame, display: SliceDisplay, x: number, y: number): number[] {
  let color = [0, 0, 0]
  const { width, height } = frame.header.geometry
  if (x < -.5 || y < -.5 || x >= width - .5 || y >= height - .5) return color
  frame.layers.forEach(({ values, descriptor }, layerIndex) => {
    const pixel = (px: number, py: number, channel: number) => values[
      (Math.max(0, Math.min(height - 1, py)) * width + Math.max(0, Math.min(width - 1, px))) * descriptor.channels + channel]
    if (descriptor.key === 'pet' && !Number.isFinite(pixel(Math.floor(x + .5), Math.floor(y + .5), 0))) return
    const sample = Array.from({ length: descriptor.channels }, (_, channel) => {
      if (display.interpolation === 'nearest') return pixel(Math.floor(x + .5), Math.floor(y + .5), channel)
      const ix = Math.floor(x), iy = Math.floor(y), dx = x - ix, dy = y - iy
      const weights = [(1 - dx) * (1 - dy), dx * (1 - dy), (1 - dx) * dy, dx * dy]
      const samples = [pixel(ix, iy, channel), pixel(ix + 1, iy, channel), pixel(ix, iy + 1, channel), pixel(ix + 1, iy + 1, channel)]
      let sum = 0, weight = 0
      samples.forEach((value, index) => {
        if (Number.isFinite(value)) { sum += value * weights[index]; weight += weights[index] }
      })
      // Match the bitmap's validity mask before applying the palette.
      if (descriptor.key !== 'pet' && descriptor.channels === 1 && weight < .99999) return NaN
      return weight > 1e-12 ? sum / weight : NaN
    })
    if (!sample.every(Number.isFinite)) return
    const state = display.layers[descriptor.key]
    let index = Math.floor(Math.max(0, Math.min(1, (sample[0] * state.scale + state.offset - state.center) / Math.max(state.width, 1e-12) + .5)) * 255)
    if (state.invert) index = 255 - index
    const next = descriptor.channels === 3 ? sample : palette(state.preset)[index]
    const alpha = layerIndex === 0 ? 1 : display.alpha * index / 255
    color = next.map((value, channel) => value * alpha + color[channel] * (1 - alpha))
  })
  return color
}

afterEach(() => vi.restoreAllMocks())

describe('allocation-free canvas sampling', () => {
  it.each(['scalar', 'rgb', 'fusion'] as const)('uses the base %s palette only outside the image', mode => {
    const input = frame(mode), display = initialDisplay(input)
    display.layers.image.preset = 'rainbow'
    if (mode === 'fusion') display.layers.pet.preset = 'bwinverse'
    const margin = mode === 'rgb' ? [0, 0, 0] : [51, 0, 102]
    const sample = createSliceColorSampler(input, display)
    expect(sample(-.51, 0)).toEqual(margin)
    expect(sample(2.5, 0)).toEqual(margin)
    if (mode === 'scalar') expect(sample(2, 0)).toEqual([0, 0, 0]) // An in-frame NaN

    const context = {
      createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: vi.fn()
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 35
    for (const rotation of [0, 90, 23]) {
      display.transform.rotation = rotation
      drawCanvasSlice(input, display, canvas, 35, 35, 1)
      const image = context.putImageData.mock.lastCall![0] as ImageData
      expect([...image.data.slice(0, 4)]).toEqual([...margin, 255])
      if (mode === 'scalar' && rotation === 0) {
        const offset = (8 * 35 + 24) * 4
        expect([...image.data.slice(offset, offset + 4)]).toEqual([0, 0, 0, 255])
      }
    }
  })

  it.each(['scalar', 'rgb', 'fusion'] as const)('preserves %s pixels, interpolation, boundaries and small windows', mode => {
    const input = frame(mode), display = initialDisplay(input)
    for (const interpolation of ['nearest', 'linear'] as const) for (const invert of [false, true]) {
      display.interpolation = interpolation
      display.layers.image.invert = invert
      display.layers.image.scale = -2
      display.layers.image.offset = .12
      display.layers.image.width = .03
      if (mode === 'fusion') display.layers.pet.preset = 'hotiron'
      const sample = createSliceColorSampler(input, display)
      for (const y of [NaN, Infinity, -.51, -.5, -.25, 0, .3, .999, 1, 1.49, 1.5]) {
        for (const x of [NaN, -Infinity, -.51, -.5, -.3, 0, .7, 1, 1.01, 2, 2.499, 2.5]) {
          expect(sample(x, y)).toEqual(referenceColor(input, display, x, y))
        }
      }
    }
  })

  it('reuses each canvas buffer while preserving transform arithmetic, and reallocates on resize', () => {
    const input = frame('fusion'), display = initialDisplay(input)
    display.layers.pet.preset = 'hotiron'
    display.transform = { zoom: 1.3, pan: [2.2, -1.7], rotation: 31, flipX: true, flipY: false }
    const context = {
      createImageData: vi.fn((width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })),
      putImageData: vi.fn()
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D)
    const canvas = document.createElement('canvas')
    canvas.width = 47; canvas.height = 35
    for (const dpr of [1, 2]) {
      drawCanvasSlice(input, display, canvas, 47 / dpr, 35 / dpr, dpr)
      const actual = context.putImageData.mock.lastCall![0] as ImageData
      const inverse = invertDisplay(displayMatrix(input.header.geometry, display.transform, 47 / dpr, 35 / dpr))
      const expected = new Uint8ClampedArray(actual.data.length)
      for (let y = 0; y < 35; y++) for (let x = 0; x < 47; x++) {
        const [px, py] = project2(inverse, [(x + .5) / dpr, (y + .5) / dpr])
        expected.set([...referenceColor(input, display, px, py), 255], (y * 47 + x) * 4)
      }
      expect(actual.data).toEqual(expected)
    }
    expect(context.createImageData).toHaveBeenCalledTimes(1)
    canvas.width = 48
    drawCanvasSlice(input, display, canvas, 48, 35, 1)
    expect(context.createImageData).toHaveBeenCalledTimes(2)
    const other = document.createElement('canvas')
    other.width = 48; other.height = 35
    drawCanvasSlice(input, display, other, 48, 35, 1)
    expect(context.createImageData).toHaveBeenCalledTimes(3)
    clearCanvasSliceBuffers()
    drawCanvasSlice(input, display, other, 48, 35, 1)
    expect(context.createImageData).toHaveBeenCalledTimes(4)
  })

  it('does not scan pixels for a supplied window, but still derives absent windows from finite values', () => {
    const input = frame()
    const scan = vi.spyOn(input.layers[0].values, Symbol.iterator)
    expect(initialDisplay(input).layers.image).toMatchObject({ width: .6, center: .3 })
    expect(scan).not.toHaveBeenCalled()
    input.header.metadata.window_info = undefined
    const display = initialDisplay(input)
    expect(scan).toHaveBeenCalledOnce()
    expect(display.layers.image.width).toBeCloseTo(.6)
    expect(display.layers.image.center).toBeCloseTo(.2)
  })
})

function fakeGl() {
  let id = 0
  return {
    createTexture: vi.fn(() => ({ id: ++id })),
    bindTexture: vi.fn(), texParameteri: vi.fn(), texImage2D: vi.fn(), deleteTexture: vi.fn(),
    TEXTURE_2D: 3553, TEXTURE_MIN_FILTER: 10241, TEXTURE_MAG_FILTER: 10240,
    TEXTURE_WRAP_S: 10242, TEXTURE_WRAP_T: 10243, NEAREST: 9728, CLAMP_TO_EDGE: 33071,
    RGB8: 32849, R32F: 33326, RGB: 6407, RED: 6403, UNSIGNED_BYTE: 5121, FLOAT: 5126
  }
}

describe('bounded shared GPU textures', () => {
  it('uploads each immutable layer once across alternating viewports', () => {
    const gl = fakeGl(), cache = new SliceTextureCache(gl as unknown as WebGL2RenderingContext, 72)
    const frames = [frame(), frame(), frame()]
    const textures = frames.map(input => cache.prepare(input)[0])
    for (let i = 0; i < 30; i++) {
      expect(cache.prepare(frames[i % 3])[0]).toBe(textures[i % 3])
      cache.trim()
    }
    expect(gl.texImage2D).toHaveBeenCalledTimes(3)
    expect(cache.byteLength).toBe(72)
    cache.clear()
    expect(cache.byteLength).toBe(0)
    expect(gl.deleteTexture).toHaveBeenCalledTimes(3)
  })

  it('frees inactive planes on close without uploading a surviving peer again', () => {
    const gl = fakeGl(), cache = new SliceTextureCache(gl as unknown as WebGL2RenderingContext, 72)
    const closed = frame(), kept = frame()
    const removedTexture = cache.prepare(closed)[0]
    const keptTexture = cache.prepare(kept)[0]
    cache.retain([kept])
    expect(cache.byteLength).toBe(24)
    expect(gl.deleteTexture).toHaveBeenCalledTimes(1)
    expect(gl.deleteTexture).toHaveBeenCalledWith(removedTexture)
    expect(cache.prepare(kept)[0]).toBe(keptTexture)
    expect(gl.texImage2D).toHaveBeenCalledTimes(2)
    cache.retain([])
    expect(cache.byteLength).toBe(0)
  })

  it('evicts the least recently used texture and protects both layers until a fusion draw completes', () => {
    const gl = fakeGl(), cache = new SliceTextureCache(gl as unknown as WebGL2RenderingContext, 48)
    const a = frame(), b = frame(), c = frame()
    const ta = cache.prepare(a)[0], tb = cache.prepare(b)[0]
    cache.prepare(a); cache.prepare(c)
    expect(gl.deleteTexture).toHaveBeenCalledWith(tb)
    expect(gl.deleteTexture).not.toHaveBeenCalledWith(ta)
    cache.prepare(b)
    expect(gl.texImage2D).toHaveBeenCalledTimes(4)
    const textures = cache.prepare(frame('fusion'))
    expect(cache.byteLength).toBe(48)
    for (const texture of textures) expect(gl.deleteTexture).not.toHaveBeenCalledWith(texture)
  })

  it('renders oversized frames transiently without retaining them over budget', () => {
    const gl = fakeGl(), cache = new SliceTextureCache(gl as unknown as WebGL2RenderingContext, 24)
    const textures = cache.prepare(frame('fusion'))
    expect(gl.deleteTexture).not.toHaveBeenCalled()
    cache.trim()
    expect(cache.byteLength).toBeLessThanOrEqual(24)
    expect(gl.deleteTexture).toHaveBeenCalledWith(textures[0])
  })

  it('invalidates changed dimensions and does not share different arrays with the same frame id', () => {
    const gl = fakeGl(), cache = new SliceTextureCache(gl as unknown as WebGL2RenderingContext, 96)
    const input = frame(), texture = cache.prepare(input)[0]
    input.header.geometry.width = 2; input.header.geometry.height = 3
    expect(cache.prepare(input)[0]).not.toBe(texture)
    expect(gl.deleteTexture).toHaveBeenCalledWith(texture)
    cache.prepare(frame())
    expect(gl.texImage2D).toHaveBeenCalledTimes(3)
  })

  it('budgets RGB conservatively and releases failed uploads', () => {
    const gl = fakeGl(), cache = new SliceTextureCache(gl as unknown as WebGL2RenderingContext, 24)
    cache.prepare(frame('rgb'))
    expect(cache.byteLength).toBe(24)
    gl.texImage2D.mockImplementationOnce(() => { throw new Error('upload failed') })
    expect(() => cache.prepare(frame())).toThrow('upload failed')
    expect(cache.byteLength).toBe(0)
    expect(gl.deleteTexture).toHaveBeenCalledTimes(2)
  })
})
