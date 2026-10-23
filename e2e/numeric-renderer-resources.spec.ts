import { expect, test } from '@playwright/test'

test('shared renderer reuses textures, clears workspace resources and restores after GPU loss', async ({ page }) => {
  await page.route('**/renderer-check', route => route.fulfill({
    contentType: 'text/html', body: '<title>Numeric renderer resource check</title>'
  }))
  await page.goto('/renderer-check')
  const result = await page.evaluate(async () => {
    const { decodeSlice } = await import('/src/rendering/slice/protocol.ts')
    const { initialDisplay } = await import('/src/rendering/slice/display.ts')
    const { drawSlice } = await import('/src/rendering/slice/renderer.ts')
    const { clearSliceViewports } = await import('/src/rendering/slice/runtime.ts')
    const canvases: HTMLCanvasElement[] = []
    const originalCreate = document.createElement.bind(document)
    document.createElement = ((name: string, options?: ElementCreationOptions) => {
      const element = originalCreate(name, options)
      if (name === 'canvas') canvases.push(element as HTMLCanvasElement)
      return element
    }) as typeof document.createElement
    const originalUpload = WebGL2RenderingContext.prototype.texImage2D
    let uploads = 0
    WebGL2RenderingContext.prototype.texImage2D = function (...args) {
      uploads++
      return Reflect.apply(originalUpload, this, args)
    } as typeof originalUpload
    const output = document.createElement('canvas')
    document.body.append(output)
    const frames = [0, 1, 2].map(id => decodeSlice({
      protocol: 'slice-v1', byteOrder: 'little', viewId: 'test', requestId: '', generation: 0, frameId: String(id), dataVersion: '1',
      geometry: { width: 2, height: 2, spacing: [.5, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 16, unit: null, monochrome1: false }],
      metadata: { window_info: { ww: .6, wl: .3 } }
    }, new Float32Array([id * .1, .25, .5, NaN]).buffer))
    const displays = frames.map(frame => initialDisplay(frame))
    const draw = (index = 0) => drawSlice(frames[index], displays[index], output, 80, 90)
    const pixels = () => [...output.getContext('2d')!.getImageData(0, 0, output.width, output.height).data]
    const renderers = frames.map((_, index) => draw(index))
    const firstUploads = uploads
    for (let i = 0; i < 12; i++) draw(i % 3)
    const repeatedUploads = uploads - firstUploads
    draw()
    const expected = pixels()
    const gpuCanvas = canvases.find(canvas => canvas !== output)!
    const gl = gpuCanvas.getContext('webgl2')!
    const loseContext = gl.getExtension('WEBGL_lose_context')!
    const nextContextEvent = (name: string) => new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${name}`)), 5000)
      gpuCanvas.addEventListener(name, () => {
        clearTimeout(timeout)
        // Finish event dispatch before asking the browser to restore the context.
        setTimeout(resolve, 0)
      }, { once: true })
    })
    const lost = nextContextEvent('webglcontextlost')
    loseContext.loseContext()
    await lost
    const fallback = draw()
    const fallbackPixels = pixels()
    const restored = nextContextEvent('webglcontextrestored')
    loseContext.restoreContext()
    await restored
    const recovered = draw()
    const recoveredPixels = pixels()
    clearSliceViewports()
    const beforeFresh = uploads
    const afterClear = draw()
    const clearedPixels = pixels()
    document.createElement = originalCreate
    WebGL2RenderingContext.prototype.texImage2D = originalUpload
    return {
      renderers, firstUploads, repeatedUploads, fallback, recovered, afterClear, freshUploads: uploads - beforeFresh,
      fallbackDifference: Math.max(...expected.map((value, index) => Math.abs(value - fallbackPixels[index]))),
      restoredDifference: expected.reduce((max, value, index) => Math.max(max, Math.abs(value - recoveredPixels[index])), 0),
      restoredNonblank: recoveredPixels.some((value, index) => index % 4 !== 3 && value > 0),
      clearedMatches: recoveredPixels.every((value, index) => value === clearedPixels[index]),
      nonblank: expected.some((value, index) => index % 4 !== 3 && value > 0)
    }
  })
  expect(result.renderers).toEqual(['WebGL2', 'WebGL2', 'WebGL2'])
  expect(result.firstUploads).toBe(4)
  expect(result.repeatedUploads).toBe(0)
  expect(result.fallback).toBe('Canvas2D')
  expect(result.fallbackDifference).toBeLessThanOrEqual(3)
  expect(result.recovered).toBe('WebGL2')
  expect(result.afterClear).toBe('WebGL2')
  expect(result.freshUploads).toBe(2)
  // GPU/Canvas round trips may differ by one quantized display level.
  expect(result.restoredDifference).toBeLessThanOrEqual(1)
  expect(result.restoredNonblank).toBe(true)
  expect(result.clearedMatches).toBe(true)
  expect(result.nonblank).toBe(true)
})
