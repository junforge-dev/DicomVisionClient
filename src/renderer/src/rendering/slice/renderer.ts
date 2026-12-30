import type { SliceFrame } from './protocol'
import { rasterTransform } from './geometry'
import { isPetLayer, MAX_MISSING_WEIGHT, palette, type SliceDisplay } from './display'
import { clearCanvasSliceBuffers, drawCanvasSlice } from './canvasRenderer'
import { createSliceTexture, SliceTextureCache } from './textureCache'
import { RasterAxes } from './rasterAxes'
import { requiresPreciseWindow } from './windowPrecision'

const vertex = `#version 300 es
in vec2 position;
void main() { gl_Position=vec4(position,0.,1.); }`
const fragment = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D pixels0;
uniform sampler2D pixels1;
uniform sampler2D lut0;
uniform sampler2D lut1;
uniform sampler2D voiTable;
uniform vec2 voiRange;
uniform sampler2D axes;
uniform int axisMode;
uniform mat3 rasterToPixel;
uniform vec2 viewport;
uniform ivec2 shape;
uniform vec4 window0;
uniform vec4 window1;
uniform int voi0;
uniform int voi1;
uniform bool inverted0;
uniform bool inverted1;
uniform bool rgb0;
uniform bool rgb1;
uniform bool interpolate;
uniform bool fusion;
uniform int petLayer;
uniform mat3 petPixelToVoxel;
uniform vec3 petShape;
uniform float alpha;
out vec4 outColor;
bool valid(vec3 v) { return !any(isnan(v)) && !any(isinf(v)); }
vec4 emptySample() { return vec4(uintBitsToFloat(0x7fc00000u)); }
// The fourth component is a weight, not opacity. Defer the scalar
// division until the window function has chosen how to consume it.
vec4 sampleAt(sampler2D tex, vec2 p, ivec2 lo, ivec2 nearIdx, vec4 taps, float minimum, bool rgb, bool pet) {
  if (pet && petShape.x > 0.) {
    vec3 voxel=petPixelToVoxel*vec3(p,1.);
    if (any(lessThan(voxel,vec3(-.5))) || any(greaterThanEqual(voxel,petShape-.5))) return emptySample();
  }
  vec3 sum=vec3(0.); float weights=0.; float missing=0.;
  vec3 first=vec3(0.); bool constantField=!rgb;
  if (!interpolate || pet) {
    vec3 nearest=texelFetch(tex,clamp(nearIdx,ivec2(0),shape-1),0).rgb;
    if (!interpolate || !valid(nearest)) return vec4(nearest*(rgb?255.:1.),1.);
  }
  for(int y=0;y<2;y++) for(int x=0;x<2;x++) {
    float w=taps[x]*taps[2+y];
    vec3 v=texelFetch(tex,clamp(lo+ivec2(x,y),ivec2(0),shape-1),0).rgb;
    if(w>0. && valid(v)) {
      if(weights==0.) first=v;
      else if(any(notEqual(first,v))) constantField=false;
      sum+=v*w; weights+=w;
    } else missing+=w;
  }
  if(weights<=minimum) return emptySample();
  // The separable taps are normalized. Sum the missing taps directly:
  // subtracting the finite sum from 1 loses fine detail near the boundary.
  if(!pet && !rgb && axisMode!=0 && missing>${MAX_MISSING_WEIGHT}) return emptySample();
  // Keep flat fields exact at window thresholds, including next to masked pixels.
  if (constantField) return vec4(first,1.);
  if (rgb) return vec4((sum/weights)*255.,1.);
  return vec4(sum,weights);
}
float level(vec4 value, vec4 window, int voi, bool inverted, bool pet) {
  // A rounded GPU reciprocal can turn 3 into 3.0000002 and emit white
  // at an exact black/white tie. Compare before division, without an epsilon.
  if (voi == 1 && window.x <= 1.) {
    bool above = value.r * window.z > (window.y - .5 - window.w) * value.a;
    return above != inverted ? 255. : 0.;
  }
  float v=value.r/value.a;
  if (voi == 3) {
    int idx = int(clamp(floor(v) - voiRange.x, 0., voiRange.y));
    float gray = round(texelFetch(voiTable, ivec2(idx % 256, idx / 256), 0).r * 255.);
    return inverted ? 255. - gray : gray;
  }
  float delta = v * window.z + window.w - window.y;
  if (voi == 2) {
    float exponent = (inverted ? 4. : -4.) * delta / window.x;
    // 1+exp(x) rounds to 1 at log(2^-53) on the bitmap/Canvas path.
    // A float32 sum reaches this plateau much earlier, changing the last LUT index.
    if (exponent <= ${Math.log(Number.EPSILON / 2)}) return 255.;
    return min(254.,floor(255. / (1. + exp(clamp(exponent,-80.,80.)))));
  }
  float span = voi == 1 ? window.x - 1. : max(window.x, 1e-12);
  float centered = voi == 1 ? delta + .5 : delta;
  float distanceToBlack = span * .5 + (inverted ? -centered : centered);
  // Test saturation before multiplying and dividing the PET span. A rounded
  // quotient can select LUT entry 254 and reduce overlay opacity as well.
  if (pet && voi == 0) {
    float calibrated = v * window.z + window.w;
    float white = window.y + (inverted ? -.5 : .5) * span;
    // A very narrow window can round its endpoint back to the center.
    if (calibrated != window.y && (inverted ? calibrated <= white : calibrated >= white)) return 255.;
  }
  return floor(clamp(distanceToBlack, 0., span) * 255. / span);
}
vec3 mapped(vec4 v,sampler2D lut,vec4 window,int voi,bool inverted,bool rgb,bool pet) {
  return rgb?v.rgb/255.:texelFetch(lut,ivec2(int(level(v,window,voi,inverted,pet)),0),0).rgb;
}
vec4 marginColor() {
  return rgb0 ? vec4(0.,0.,0.,1.) : texelFetch(lut0,ivec2(0),0);
}
void main() {
  vec2 pos=vec2(gl_FragCoord.x,viewport.y-gl_FragCoord.y);
  vec2 p;
  ivec2 lo, nearIdx;
  vec4 taps;
  float minimum=1e-12;
  if(axisMode!=0) {
    ivec2 index=ivec2(axisMode==2 ? pos.yx : pos);
    vec4 x=texelFetch(axes,ivec2(index.x,0),0);
    vec4 y=texelFetch(axes,ivec2(index.y,1),0);
    if(x.y<0. || y.y<0.) {outColor=marginColor();return;}
    lo=ivec2(x.x,y.x);
    nearIdx=ivec2(x.y,y.y);
    p=vec2(x.x+x.w,y.x+y.w);
    taps=vec4(x.zw,y.zw);
  } else {
    vec2 offset=pos-rasterToPixel[2].xy;
    vec2 q=mat2(rasterToPixel)*offset;
    vec2 span=vec2(rasterToPixel[0].z,rasterToPixel[1].z);
    vec2 center=(vec2(shape)-1.)*.5;
    p=q/span+center;
    if(any(lessThan(p,vec2(-.5))) || any(greaterThanEqual(p,vec2(shape)-.5))) {outColor=marginColor();return;}
    lo=ivec2(floor(p));
    nearIdx=ivec2(floor(p+.5));
    vec2 f=clamp(q+(center-floor(p))*span,vec2(0.),span);
    taps=vec4(span.x-f.x,f.x,span.y-f.y,f.y);
    minimum*=span.x*span.y;
  }
  vec4 v0=sampleAt(pixels0,p,lo,nearIdx,taps,minimum,rgb0,petLayer==0);
  vec3 color=valid(v0.rgb)?mapped(v0,lut0,window0,voi0,inverted0,rgb0,petLayer==0):vec3(0.);
  if(fusion) {
    vec4 v1=sampleAt(pixels1,p,lo,nearIdx,taps,minimum,rgb1,petLayer==1);
    if(valid(v1.rgb)) {
      vec3 overlay=mapped(v1,lut1,window1,voi1,inverted1,rgb1,petLayer==1);
      color=mix(color,overlay,alpha*level(v1,window1,voi1,inverted1,petLayer==1)/255.);
    }
  }
  outColor=vec4(color,1.);
}`

/** All mounted viewports (including montage tiles) share one GPU context. */
class SharedSliceGpu {
  private axes?: RasterAxes
  private canvas = document.createElement('canvas')
  private gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true })
  private program: WebGLProgram | null = null
  private pixels: SliceTextureCache | null = null
  private luts = new Map<ReturnType<typeof palette>, WebGLTexture>()
  private voiTable?: { values: readonly number[]; texture: WebGLTexture }
  private uniforms: Record<string, WebGLUniformLocation | null> = {}
  private maxTextureSize = 0
  private buffer: WebGLBuffer | null = null
  private failed = false
  constructor() {
    this.initialize()
    this.canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault(); this.release()
      window.dispatchEvent(new Event('slice-gpu-restored'))
    })
    this.canvas.addEventListener('webglcontextrestored', () => { this.initialize(); window.dispatchEvent(new Event('slice-gpu-restored')) })
  }
  retainFrames(frames: readonly SliceFrame[]): void {
    this.pixels?.retain(frames)
  }
  clearIdleResources(): void {
    this.clearTextures()
    // The preserved drawing buffer can still contain the last image after texture deletion.
    const gl = this.gl
    if (gl && !gl.isContextLost()) {
      gl.clearColor(0, 0, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
    }
  }
  private clearTextures(): void {
    this.pixels?.clear()
    for (const texture of this.luts.values()) this.gl?.deleteTexture(texture)
    this.luts.clear()
    if (this.voiTable) this.gl?.deleteTexture(this.voiTable.texture)
    this.voiTable = undefined
    this.axes?.release()
    this.axes = undefined
  }
  private release(): void {
    this.clearTextures()
    this.pixels = null
    if (this.buffer) this.gl?.deleteBuffer(this.buffer)
    if (this.program) this.gl?.deleteProgram(this.program)
    this.buffer = null
    this.program = null
    this.uniforms = {}
  }
  private initialize(): void {
    const gl = this.gl
    if (!gl) return
    this.release()
    this.failed = false
    try {
      const compile = (type: number, source: string): WebGLShader => {
        const shader = gl.createShader(type)!
        gl.shaderSource(shader, source); gl.compileShader(shader)
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) { const error = gl.getShaderInfoLog(shader); gl.deleteShader(shader); throw new Error(error ?? 'Slice shader compile failed') }
        return shader
      }
      const v = compile(gl.VERTEX_SHADER, vertex), f = compile(gl.FRAGMENT_SHADER, fragment)
      const program = gl.createProgram()!
      gl.attachShader(program, v); gl.attachShader(program, f); gl.linkProgram(program)
      gl.deleteShader(v); gl.deleteShader(f)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { gl.deleteProgram(program); throw new Error('Slice shader link failed') }
      this.program = program
      this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE)
      const mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)
      this.pixels = new SliceTextureCache(gl, (mobile ? 16 : 32) * 1024 * 1024)
      for (const name of ['pixels0', 'pixels1', 'lut0', 'lut1', 'window0', 'window1',
        'axes', 'axisMode', 'voiTable', 'voiRange', 'voi0', 'voi1', 'inverted0', 'inverted1', 'rgb0', 'rgb1', 'rasterToPixel', 'viewport',
        'shape', 'alpha', 'interpolate', 'fusion', 'petLayer', 'petPixelToVoxel', 'petShape']) {
        this.uniforms[name] = gl.getUniformLocation(program, name)
      }
      gl.useProgram(program)
      this.buffer = gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, -1,1, 1,-1, 1,1]), gl.STATIC_DRAW)
      const location = gl.getAttribLocation(program, 'position')
      gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0)
      gl.uniform1i(this.uniforms.pixels0, 0); gl.uniform1i(this.uniforms.pixels1, 1)
      gl.uniform1i(this.uniforms.lut0, 2); gl.uniform1i(this.uniforms.lut1, 3)
    } catch { this.failed = true; this.release() }
  }
  draw(frame: SliceFrame, display: SliceDisplay, output: HTMLCanvasElement, width: number, height: number, dpr: number): boolean {
    const gl = this.gl, program = this.program
    if (!gl || !program || !this.pixels || this.failed || gl.isContextLost()) return false
    if (Math.max(frame.header.geometry.width, frame.header.geometry.height, output.width, output.height) > this.maxTextureSize) return false
    try {
      if (this.canvas.width !== output.width) this.canvas.width = output.width
      if (this.canvas.height !== output.height) this.canvas.height = output.height
      gl.viewport(0, 0, output.width, output.height); gl.useProgram(program)
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
      const geometry = frame.header.geometry
      const textures = this.pixels.prepare(frame)
      // Prepare all LUTs before binding texture units: uploads change the active binding.
      const luts = frame.layers.map(layer => {
        const colors = palette(display.layers[layer.descriptor.key].preset)
        let texture = this.luts.get(colors)
        if (!texture) {
          texture = createSliceTexture(gl)
          this.luts.set(colors, texture)
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, 256, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array(colors.flat()))
        }
        return texture
      })
      const table = display.layers.image?.windowFunction === 'LUT' ? frame.header.metadata.voiLut : undefined
      if (table) {
        // A 256-column R8 texture fits even the 65536-entry DICOM descriptor on WebGL2.
        gl.activeTexture(gl.TEXTURE0 + 4)
        if (this.voiTable?.values !== table.values) {
          const texture = this.voiTable?.texture ?? createSliceTexture(gl)
          this.voiTable = { values: table.values, texture }
          gl.bindTexture(gl.TEXTURE_2D, texture)
          const rows = Math.ceil(table.values.length / 256)
          const bytes = new Uint8Array(rows * 256)
          bytes.set(table.values)
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, rows, 0, gl.RED, gl.UNSIGNED_BYTE, bytes)
        } else gl.bindTexture(gl.TEXTURE_2D, this.voiTable.texture)
        gl.uniform2f(this.uniforms.voiRange, table.first, table.values.length - 1)
      }
      gl.uniform1i(this.uniforms.voiTable, table ? 4 : 0)
      for (let index = 0; index < 2; index++) {
        const layer = frame.layers[index] ?? frame.layers[0]
        const settings = display.layers[layer.descriptor.key]
        gl.activeTexture(gl.TEXTURE0 + index); gl.bindTexture(gl.TEXTURE_2D, textures[index] ?? textures[0])
        gl.activeTexture(gl.TEXTURE0 + 2 + index); gl.bindTexture(gl.TEXTURE_2D, luts[index] ?? luts[0])
        gl.uniform4f(this.uniforms[`window${index}`], settings.width, settings.center, settings.scale, settings.offset)
        gl.uniform1i(this.uniforms[`voi${index}`], table ? 3 : settings.windowFunction === 'SIGMOID' ? 2 : settings.windowFunction === 'LINEAR' ? 1 : 0)
        gl.uniform1i(this.uniforms[`inverted${index}`], Number(settings.invert))
        gl.uniform1i(this.uniforms[`rgb${index}`], Number(layer.descriptor.channels === 3))
      }
      const matrix = rasterTransform(geometry, display.transform, width, height, dpr)
      const { a, b, c, d, ox, oy, spanX, spanY } = matrix
      const aligned = (a === 0 && d === 0) || (b === 0 && c === 0)
      if (aligned) {
        gl.activeTexture(gl.TEXTURE0 + 5)
        this.axes ??= new RasterAxes(gl)
        this.axes.bind(matrix)
      }
      gl.uniform1i(this.uniforms.axes, aligned ? 5 : 0)
      gl.uniform1i(this.uniforms.axisMode, aligned ? (a === 0 ? 2 : 1) : 0)
      // Power-of-two scaling is exact, and bounds the four interpolation weights.
      const sx = 2 ** -Math.ceil(Math.log2(spanX)), sy = 2 ** -Math.ceil(Math.log2(spanY))
      gl.uniformMatrix3fv(this.uniforms.rasterToPixel, false, new Float32Array([
        a * sx, b * sy, spanX * sx, c * sx, d * sy, spanY * sy, ox, oy, 1
      ]))
      gl.uniform2f(this.uniforms.viewport, output.width, output.height)
      gl.uniform2i(this.uniforms.shape, geometry.width, geometry.height)
      gl.uniform1f(this.uniforms.alpha, display.alpha)
      gl.uniform1i(this.uniforms.interpolate, Number(display.interpolation === 'linear'))
      gl.uniform1i(this.uniforms.fusion, Number(frame.layers.length === 2))
      const petLayer = frame.layers.findIndex(layer => isPetLayer(frame, layer.descriptor))
      gl.uniform1i(this.uniforms.petLayer, petLayer)
      if (petLayer >= 0) {
        const bounds = frame.header.metadata.petSamplingBounds
        if (bounds) {
          const [x, y, z] = bounds.pixelToVoxel
          gl.uniformMatrix3fv(this.uniforms.petPixelToVoxel, false, new Float32Array([
            x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]
          ]))
          gl.uniform3f(this.uniforms.petShape, ...bounds.shape)
        } else {
          // The context is shared with other viewports and old servers.
          gl.uniform3f(this.uniforms.petShape, 0, 0, 0)
        }
      }
      gl.drawArrays(gl.TRIANGLES, 0, 6)
      if (gl.getError() !== gl.NO_ERROR) throw new Error('Slice GPU draw failed')
      output.getContext('2d', { alpha: false })!.drawImage(this.canvas, 0, 0)
      return true
    } catch {
      this.failed = true
      this.release()
      return false
    } finally {
      this.pixels?.trim()
    }
  }
}

let sharedGpu: SharedSliceGpu | undefined
export function clearSliceRendererCache(keep: readonly SliceFrame[] = []): void {
  if (keep.length) {
    sharedGpu?.retainFrames(keep)
    return
  }
  sharedGpu?.clearIdleResources()
  clearCanvasSliceBuffers()
}

export function slicePixelRatio(): number {
  return Math.min(window.devicePixelRatio || 1, 2)
}

export function drawSlice(frame: SliceFrame, display: SliceDisplay, canvas: HTMLCanvasElement, width: number, height: number, forceCanvas = false): 'WebGL2' | 'Canvas2D' {
  const dpr = slicePixelRatio()
  const w = Math.max(1, Math.round(width * dpr)), h = Math.max(1, Math.round(height * dpr))
  if (canvas.width !== w) canvas.width = w
  if (canvas.height !== h) canvas.height = h
  if (!forceCanvas && !requiresPreciseWindow(frame, display)) {
    sharedGpu ??= new SharedSliceGpu()
    if (sharedGpu.draw(frame, display, canvas, width, height, dpr)) return 'WebGL2'
  }
  drawCanvasSlice(frame, display, canvas, width, height, dpr)
  return 'Canvas2D'
}
