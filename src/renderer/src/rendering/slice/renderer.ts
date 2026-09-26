import type { SliceFrame } from './protocol'
import { displayMatrix, invertDisplay, project2 } from './geometry'
import { colorAt, palette, type SliceDisplay } from './display'

const vertex = `#version 300 es
in vec2 position;
void main() { gl_Position=vec4(position,0.,1.); }`
const fragment = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D pixels0;
uniform sampler2D pixels1;
uniform sampler2D lut0;
uniform sampler2D lut1;
uniform mat3 screenToPixel;
uniform vec2 viewport;
uniform ivec2 shape;
uniform float dpr;
uniform vec4 window0;
uniform vec4 window1;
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
  vec3 sum=vec3(0.); float weights=0.;
  if (!interpolate) return texelFetch(tex,clamp(ivec2(floor(p+.5)),ivec2(0),shape-1),0).rgb*(rgb?255.:1.);
  for(int y=0;y<2;y++) for(int x=0;x<2;x++) {
    float w=(x==0?1.-f.x:f.x)*(y==0?1.-f.y:f.y);
    vec3 v=texelFetch(tex,clamp(lo+ivec2(x,y),ivec2(0),shape-1),0).rgb;
    if(valid(v)) { sum+=v*w; weights+=w; }
  }
  if(weights<1e-12) return vec3(uintBitsToFloat(0x7fc00000u));
  return sum/weights*(rgb?255.:1.);
}
float level(float v, vec4 window, bool inverted) {
  float index=floor(clamp((v*window.z+window.w-window.y)/max(window.x,1e-12)+.5,0.,1.)*255.);
  return inverted?255.-index:index;
}
vec3 mapped(vec3 v,sampler2D lut,vec4 window,bool inverted,bool rgb) {
  return rgb?v/255.:texelFetch(lut,ivec2(int(level(v.r,window,inverted)),0),0).rgb;
}
void main() {
  vec2 screen=vec2(gl_FragCoord.x,viewport.y-gl_FragCoord.y)/dpr;
  vec2 p=(screenToPixel*vec3(screen,1.)).xy;
  if(any(lessThan(p,vec2(-.5))) || any(greaterThanEqual(p,vec2(shape)-.5))) {outColor=vec4(0.,0.,0.,1.);return;}
  vec3 v0=sampleAt(pixels0,p,rgb0);
  vec3 color=valid(v0)?mapped(v0,lut0,window0,inverted0,rgb0):vec3(0.);
  if(fusion) {
    vec3 v1=sampleAt(pixels1,p,rgb1);
    if(valid(v1)) color=mix(color,mapped(v1,lut1,window1,inverted1,rgb1),alpha*level(v1.r,window1,inverted1)/255.);
  }
  outColor=vec4(color,1.);
}`

/** All mounted viewports (including montage tiles) share one GPU context. */
class SharedSliceGpu {
  private canvas = document.createElement('canvas')
  private gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true })
  private program: WebGLProgram | null = null
  private textures: WebGLTexture[] = []
  private arrays: Array<ArrayBufferView | undefined> = []
  private lutNames: string[] = []
  private buffer: WebGLBuffer | null = null
  private failed = false
  constructor() {
    this.initialize()
    this.canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault(); this.program = null
      window.dispatchEvent(new Event('slice-gpu-restored'))
    })
    this.canvas.addEventListener('webglcontextrestored', () => { this.initialize(); window.dispatchEvent(new Event('slice-gpu-restored')) })
  }
  private initialize(): void {
    const gl = this.gl
    if (!gl) return
    this.arrays = []; this.lutNames = []; this.failed = false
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
      gl.useProgram(program)
      this.buffer = gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, -1,1, 1,-1, 1,1]), gl.STATIC_DRAW)
      const location = gl.getAttribLocation(program, 'position')
      gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0)
      this.textures = Array.from({ length: 4 }, () => gl.createTexture()!)
      this.textures.forEach((texture, index) => {
        gl.activeTexture(gl.TEXTURE0 + index); gl.bindTexture(gl.TEXTURE_2D, texture)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      })
      gl.uniform1i(gl.getUniformLocation(program, 'pixels0'), 0); gl.uniform1i(gl.getUniformLocation(program, 'pixels1'), 1)
      gl.uniform1i(gl.getUniformLocation(program, 'lut0'), 2); gl.uniform1i(gl.getUniformLocation(program, 'lut1'), 3)
    } catch { this.failed = true; this.program = null }
  }
  draw(frame: SliceFrame, display: SliceDisplay, output: HTMLCanvasElement, width: number, height: number, dpr: number): boolean {
    const gl = this.gl, program = this.program
    if (!gl || !program || this.failed || gl.isContextLost()) return false
    if (Math.max(frame.header.geometry.width, frame.header.geometry.height, output.width, output.height) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return false
    if (this.canvas.width !== output.width) this.canvas.width = output.width
    if (this.canvas.height !== output.height) this.canvas.height = output.height
    gl.viewport(0, 0, output.width, output.height); gl.useProgram(program)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    const geometry = frame.header.geometry
    for (let index = 0; index < 2; index++) {
      const layer = frame.layers[index] ?? frame.layers[0]
      const settings = display.layers[layer.descriptor.key]
      gl.activeTexture(gl.TEXTURE0 + index); gl.bindTexture(gl.TEXTURE_2D, this.textures[index])
      if (this.arrays[index] !== layer.values) {
        const rgb = layer.descriptor.channels === 3
        gl.texImage2D(gl.TEXTURE_2D, 0, rgb ? gl.RGB8 : gl.R32F, geometry.width, geometry.height, 0, rgb ? gl.RGB : gl.RED, rgb ? gl.UNSIGNED_BYTE : gl.FLOAT, layer.values)
        this.arrays[index] = layer.values
      }
      gl.activeTexture(gl.TEXTURE0 + 2 + index); gl.bindTexture(gl.TEXTURE_2D, this.textures[2 + index])
      if (this.lutNames[index] !== settings.preset) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, 256, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array(palette(settings.preset).flat()))
        this.lutNames[index] = settings.preset
      }
      gl.uniform4f(gl.getUniformLocation(program, `window${index}`), settings.width, settings.center, settings.scale, settings.offset)
      gl.uniform1i(gl.getUniformLocation(program, `inverted${index}`), Number(settings.invert))
      gl.uniform1i(gl.getUniformLocation(program, `rgb${index}`), Number(layer.descriptor.channels === 3))
    }
    const [a,b,c,d,e,f] = invertDisplay(displayMatrix(geometry, display.transform, width, height))
    gl.uniformMatrix3fv(gl.getUniformLocation(program, 'screenToPixel'), false, new Float32Array([a,b,0,c,d,0,e,f,1]))
    gl.uniform2f(gl.getUniformLocation(program, 'viewport'), output.width, output.height)
    gl.uniform2i(gl.getUniformLocation(program, 'shape'), geometry.width, geometry.height)
    gl.uniform1f(gl.getUniformLocation(program, 'dpr'), dpr)
    gl.uniform1f(gl.getUniformLocation(program, 'alpha'), display.alpha)
    gl.uniform1i(gl.getUniformLocation(program, 'interpolate'), Number(display.interpolation === 'linear'))
    gl.uniform1i(gl.getUniformLocation(program, 'fusion'), Number(frame.layers.length === 2))
    gl.drawArrays(gl.TRIANGLES, 0, 6)
    if (gl.getError() !== gl.NO_ERROR) { this.failed = true; return false }
    output.getContext('2d', { alpha: false })!.drawImage(this.canvas, 0, 0)
    return true
  }
}

let sharedGpu: SharedSliceGpu | undefined
export function drawSlice(frame: SliceFrame, display: SliceDisplay, canvas: HTMLCanvasElement, width: number, height: number, forceCanvas = false): 'WebGL2' | 'Canvas2D' {
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const w = Math.max(1, Math.round(width * dpr)), h = Math.max(1, Math.round(height * dpr))
  if (canvas.width !== w) canvas.width = w
  if (canvas.height !== h) canvas.height = h
  if (!forceCanvas) {
    sharedGpu ??= new SharedSliceGpu()
    if (sharedGpu.draw(frame, display, canvas, width, height, dpr)) return 'WebGL2'
  }
  const context = canvas.getContext('2d', { alpha: false })!
  const rgba = context.createImageData(w, h)
  const inverse = invertDisplay(displayMatrix(frame.header.geometry, display.transform, width, height))
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const pixel = project2(inverse, [(x + .5) / dpr, (y + .5) / dpr])
    const color = colorAt(frame, display, pixel[0], pixel[1]), offset = (y * w + x) * 4
    rgba.data[offset] = color[0]; rgba.data[offset + 1] = color[1]; rgba.data[offset + 2] = color[2]; rgba.data[offset + 3] = 255
  }
  context.putImageData(rgba, 0, 0)
  return 'Canvas2D'
}
