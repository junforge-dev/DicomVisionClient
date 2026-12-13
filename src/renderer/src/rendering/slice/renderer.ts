import type { SliceFrame } from './protocol'
import { displayMatrix, invertDisplay } from './geometry'
import { palette, type SliceDisplay } from './display'
import { clearCanvasSliceBuffers, drawCanvasSlice } from './canvasRenderer'
import { createSliceTexture, SliceTextureCache } from './textureCache'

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
uniform mat3 screenToPixel;
uniform vec2 viewport;
uniform ivec2 shape;
uniform float dpr;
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
uniform float alpha;
out vec4 outColor;
bool valid(vec3 v) { return !any(isnan(v)) && !any(isinf(v)); }
vec3 sampleAt(sampler2D tex, vec2 p, bool rgb) {
  ivec2 lo=ivec2(floor(p));
  vec2 f=fract(p);
  vec3 sum=vec3(0.), base=vec3(0.); float weights=0.;
  if (!interpolate) return texelFetch(tex,clamp(ivec2(floor(p+.5)),ivec2(0),shape-1),0).rgb*(rgb?255.:1.);
  for(int y=0;y<2;y++) for(int x=0;x<2;x++) {
    float w=(x==0?1.-f.x:f.x)*(y==0?1.-f.y:f.y);
    vec3 v=texelFetch(tex,clamp(lo+ivec2(x,y),ivec2(0),shape-1),0).rgb;
    if(valid(v)) {
      // Interpolate relative to one sample to preserve constant LUT indices exactly.
      if (voi0 == 3 && weights == 0.) base = v;
      sum+=(v-base)*w; weights+=w;
    }
  }
  if(weights<1e-12) return vec3(uintBitsToFloat(0x7fc00000u));
  return (base+sum/weights)*(rgb?255.:1.);
}
float level(float v, vec4 window, int voi, bool inverted) {
  if (voi == 3) {
    int idx = int(clamp(floor(v) - voiRange.x, 0., voiRange.y));
    float gray = round(texelFetch(voiTable, ivec2(idx % 256, idx / 256), 0).r * 255.);
    return inverted ? 255. - gray : gray;
  }
  float delta = v * window.z + window.w - window.y;
  float fraction;
  if (voi == 2) fraction = 1. / (1. + exp(-4. * delta / window.x));
  else if (voi == 1) fraction = window.x <= 1. ? (delta > -.5 ? 1. : 0.) : (delta + .5) / (window.x - 1.) + .5;
  else fraction = delta / max(window.x, 1e-12) + .5;
  return floor(clamp(inverted ? 1. - fraction : fraction, 0., 1.) * 255.);
}
vec3 mapped(vec3 v,sampler2D lut,vec4 window,int voi,bool inverted,bool rgb) {
  return rgb?v/255.:texelFetch(lut,ivec2(int(level(v.r,window,voi,inverted)),0),0).rgb;
}
void main() {
  vec2 screen=vec2(gl_FragCoord.x,viewport.y-gl_FragCoord.y)/dpr;
  vec2 p=(screenToPixel*vec3(screen,1.)).xy;
  if(any(lessThan(p,vec2(-.5))) || any(greaterThanEqual(p,vec2(shape)-.5))) {outColor=vec4(0.,0.,0.,1.);return;}
  vec3 v0=sampleAt(pixels0,p,rgb0);
  vec3 color=valid(v0)?mapped(v0,lut0,window0,voi0,inverted0,rgb0):vec3(0.);
  if(fusion) {
    vec3 v1=sampleAt(pixels1,p,rgb1);
    if(valid(v1)) color=mix(color,mapped(v1,lut1,window1,voi1,inverted1,rgb1),alpha*level(v1.r,window1,voi1,inverted1)/255.);
  }
  outColor=vec4(color,1.);
}`

/** All mounted viewports (including montage tiles) share one GPU context. */
class SharedSliceGpu {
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
  clearTextures(): void {
    this.pixels?.clear()
    for (const texture of this.luts.values()) this.gl?.deleteTexture(texture)
    this.luts.clear()
    if (this.voiTable) this.gl?.deleteTexture(this.voiTable.texture)
    this.voiTable = undefined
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
        'voiTable', 'voiRange', 'voi0', 'voi1', 'inverted0', 'inverted1', 'rgb0', 'rgb1', 'screenToPixel', 'viewport',
        'shape', 'dpr', 'alpha', 'interpolate', 'fusion']) {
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
      const [a,b,c,d,e,f] = invertDisplay(displayMatrix(geometry, display.transform, width, height))
      gl.uniformMatrix3fv(this.uniforms.screenToPixel, false, new Float32Array([a,b,0,c,d,0,e,f,1]))
      gl.uniform2f(this.uniforms.viewport, output.width, output.height)
      gl.uniform2i(this.uniforms.shape, geometry.width, geometry.height)
      gl.uniform1f(this.uniforms.dpr, dpr)
      gl.uniform1f(this.uniforms.alpha, display.alpha)
      gl.uniform1i(this.uniforms.interpolate, Number(display.interpolation === 'linear'))
      gl.uniform1i(this.uniforms.fusion, Number(frame.layers.length === 2))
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
export function clearSliceRendererCache(): void {
  sharedGpu?.clearTextures()
  clearCanvasSliceBuffers()
}

export function drawSlice(frame: SliceFrame, display: SliceDisplay, canvas: HTMLCanvasElement, width: number, height: number, forceCanvas = false): 'WebGL2' | 'Canvas2D' {
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const w = Math.max(1, Math.round(width * dpr)), h = Math.max(1, Math.round(height * dpr))
  if (canvas.width !== w) canvas.width = w
  if (canvas.height !== h) canvas.height = h
  if (!forceCanvas) {
    sharedGpu ??= new SharedSliceGpu()
    if (sharedGpu.draw(frame, display, canvas, width, height, dpr)) return 'WebGL2'
  }
  drawCanvasSlice(frame, display, canvas, width, height, dpr)
  return 'Canvas2D'
}
