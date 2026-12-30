import type { SliceFrame } from './protocol'

type Pixels = SliceFrame['layers'][number]['values']
interface TextureEntry {
  texture: WebGLTexture
  width: number
  height: number
  channels: number
  bytes: number
}

export function createSliceTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = gl.createTexture()
  if (!texture) throw new Error('Cannot allocate slice texture')
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return texture
}

/** Immutable decoded arrays identify textures across viewports, not texture units. */
export class SliceTextureCache {
  private entries = new Map<Pixels, TextureEntry>()
  private size = 0
  constructor(private gl: WebGL2RenderingContext, readonly limitBytes: number) {}
  get byteLength(): number { return this.size }

  prepare(frame: SliceFrame): WebGLTexture[] {
    const { width, height } = frame.header.geometry
    const needed = new Set(frame.layers.map(layer => layer.values))
    const missing = new Set<Pixels>()
    let incoming = 0
    for (const { values, descriptor } of frame.layers) {
      const entry = this.entries.get(values)
      if (entry && (entry.width !== width || entry.height !== height || entry.channels !== descriptor.channels)) {
        this.remove(values)
      }
      if (!this.entries.has(values) && !missing.has(values)) {
        incoming += width * height * 4
        missing.add(values)
      }
    }
    for (const values of this.entries.keys()) {
      if (this.size + incoming <= this.limitBytes) break
      if (!needed.has(values)) this.remove(values)
    }

    const gl = this.gl
    return frame.layers.map(({ values, descriptor }) => {
      let entry = this.entries.get(values)
      if (!entry) {
        const texture = createSliceTexture(gl)
        const rgb = descriptor.channels === 3
        try {
          gl.texImage2D(gl.TEXTURE_2D, 0, rgb ? gl.RGB8 : gl.R32F, width, height, 0, rgb ? gl.RGB : gl.RED, rgb ? gl.UNSIGNED_BYTE : gl.FLOAT, values)
        } catch (error) {
          gl.deleteTexture(texture)
          throw error
        }
        // RGB8 may occupy four bytes per texel on the GPU.
        entry = { texture, width, height, channels: descriptor.channels, bytes: width * height * 4 }
        this.size += entry.bytes
      }
      this.entries.delete(values)
      this.entries.set(values, entry)
      return entry.texture
    })
  }

  // A single oversized frame may render, but is not retained over the cache budget.
  trim(): void {
    for (const values of this.entries.keys()) {
      if (this.size <= this.limitBytes) break
      this.remove(values)
    }
  }
  retain(frames: readonly SliceFrame[]): void {
    const live = new Set(frames.flatMap(frame => frame.layers.map(layer => layer.values)))
    for (const values of this.entries.keys()) if (!live.has(values)) this.remove(values)
  }
  clear(): void {
    for (const values of this.entries.keys()) this.remove(values)
  }
  private remove(values: Pixels): void {
    const entry = this.entries.get(values)!
    this.gl.deleteTexture(entry.texture)
    this.size -= entry.bytes
    this.entries.delete(values)
  }
}
