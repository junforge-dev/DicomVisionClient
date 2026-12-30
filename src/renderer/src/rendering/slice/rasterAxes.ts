import type { rasterTransform } from './geometry'
import { createSliceTexture } from './textureCache'

type Raster = ReturnType<typeof rasterTransform>

// An aligned raster is separable. Derive the two sample indices and both
// weights per column / row in JS double precision. Keeping left and right
// weights independently preserves tiny contributions at masked edges, even
// when the other weight rounds to one in float32.
function writeAxis(
  entries: Float32Array, row: number, length: number, factor: number,
  origin: number, span: number, center: number, size: number
): void {
  for (let i = 0; i < length; i++) {
    const q = factor * (i + .5 - origin)
    const p = q / span + center
    const lo = Math.floor(p)
    const right = Math.max(0, Math.min(span, q + (center - lo) * span))
    const offset = (row + i) * 4
    entries[offset] = lo
    entries[offset + 1] = p < -.5 || p >= size - .5 ? -1 : Math.floor(p + .5)
    entries[offset + 2] = (span - right) / span
    entries[offset + 3] = right / span
  }
}

export class RasterAxes {
  private texture: WebGLTexture
  private previous?: Raster
  constructor(private gl: WebGL2RenderingContext) {
    this.texture = createSliceTexture(gl)
  }
  release(): void {
    this.gl.deleteTexture(this.texture)
  }
  bind(matrix: Raster): void {
    const { gl, previous } = this
    const { a, b, c, d, w, h, ox, oy, cx, cy, spanX, spanY } = matrix
    gl.bindTexture(gl.TEXTURE_2D, this.texture)
    if (previous && previous.a === a && previous.b === b && previous.c === c && previous.d === d &&
        previous.w === w && previous.h === h && previous.ox === ox && previous.oy === oy &&
        previous.cx === cx && previous.cy === cy && previous.spanX === spanX && previous.spanY === spanY) return
    const stride = Math.max(w, h)
    const entries = new Float32Array(8 * stride)
    const swapped = a === 0
    writeAxis(entries, 0, swapped ? h : w, swapped ? c : a, swapped ? oy : ox, spanX, cx, 2 * cx + 1)
    writeAxis(entries, stride, swapped ? w : h, swapped ? b : d, swapped ? ox : oy, spanY, cy, 2 * cy + 1)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, stride, 2, 0, gl.RGBA, gl.FLOAT, entries)
    this.previous = matrix
  }
}
