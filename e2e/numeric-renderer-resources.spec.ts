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

test('source window functions agree on GPU and Canvas at actual pixel centers', async ({ page }) => {
  await page.route('**/renderer-check', route => route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' }))
  await page.goto('/renderer-check')
  const results = await page.evaluate(async () => {
    const { decodeSlice } = await import('/src/rendering/slice/protocol.ts')
    const { initialDisplay } = await import('/src/rendering/slice/display.ts')
    const { drawSlice } = await import('/src/rendering/slice/renderer.ts')
    const canvas = document.querySelector('canvas')!
    const results = []
    for (const [fn, ww, wl, values] of [['SIGMOID', 4, 0, [-2, 0, 2]], ['LINEAR', 1, 1, [0, 1, 2]]] as const) {
      const frame = decodeSlice({
        protocol: 'slice-v1', byteOrder: 'little', viewId: 'voi', requestId: '', generation: 0, frameId: fn, dataVersion: '1',
        geometry: { width: 3, height: 1, spacing: [1, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
        layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 12, unit: 'HU', monochrome1: false }],
        metadata: { windowFunction: fn, window_info: { ww, wl } }
      }, new Float32Array(values).buffer)
      const display = initialDisplay(frame)
      display.interpolation = 'nearest'
      for (const forceCanvas of [false, true]) {
        const renderer = drawSlice(frame, display, canvas, 3, 1, forceCanvas)
        const rgba = canvas.getContext('2d')!.getImageData(0, Math.floor(canvas.height / 2), canvas.width, 1).data
        const centers = values.map((_, index) => Math.floor((index + 0.5) * canvas.width / values.length))
        results.push([renderer, ...centers.map(x => rgba[x * 4])])
      }
    }
    return results
  })
  expect(results).toEqual([
    ['WebGL2', 30, 127, 224], ['Canvas2D', 30, 127, 224],
    ['WebGL2', 0, 255, 255], ['Canvas2D', 0, 255, 255]
  ])
})

test('Stack VOI tables render the same pixels on WebGL2, Canvas2D and PNG export', async ({ page }) => {
  await page.route('**/renderer-check', route => route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' }))
  await page.goto('/renderer-check')
  const results = await page.evaluate(async () => {
    const { acceptSlice, applyLocalSliceOperation, resizeSliceViewport } = await import('/src/rendering/slice/runtime.ts')
    const { captureNumericExport } = await import('/src/rendering/slice/export.ts')
    const { drawSlice } = await import('/src/rendering/slice/renderer.ts')
    const canvas = document.querySelector('canvas')!
    const viewId = 'voi-table'
    const rows = []
    const full = Array(65536).fill(0)
    full[0] = 3; full[255] = 27; full[256] = 58; full[65535] = 121
    for (const [first, values, pixels, monochrome1] of [
      [0, [0, 1, 4, 16, 255, 255, 255, 255], [0, 1, 2, 3, 4, 5, 6, 7], false],
      [-32768, full, [-40000, -32512.5, -32512, 32767, 40000, NaN], true]
    ] as const) {
      const width = pixels.length
      const view = acceptSlice({
        protocol: 'slice-v1', byteOrder: 'little', viewId, requestId: '', generation: 0, frameId: String(first), dataVersion: '1',
        geometry: { width, height: 1, spacing: [1, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
        layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: width * 4, unit: 'HU', monochrome1 }],
        metadata: { viewType: 'Stack', windowFunction: 'LUT', voiLut: { first, values }, window_info: { ww: 8, wl: 4 } }
      }, new Float32Array(pixels).buffer)!
      resizeSliceViewport(viewId, width * 10, 10)
      view.display.interpolation = 'nearest'
      const read = () => {
        const data = canvas.getContext('2d')!.getImageData(0, Math.floor(canvas.height / 2), canvas.width, 1).data
        return pixels.map((_, i) => data[Math.floor((i + .5) * canvas.width / width) * 4])
      }
      for (const forceCanvas of [false, true]) rows.push([drawSlice(view.frame, view.display, canvas, view.width, view.height, forceCanvas), ...read()])
      const png = captureNumericExport(viewId, 'png')!
      const image = new Image()
      image.src = 'data:image/png;base64,' + png.imagePng
      await image.decode()
      canvas.getContext('2d')!.drawImage(image, 0, 0)
      rows.push([png.display.layers.image.windowFunction, ...read()])
      if (first === 0) {
        applyLocalSliceOperation({ viewId, opType: 'window', ww: 8, wl: 4 })
        rows.push([drawSlice(view.frame, view.display, canvas, view.width, view.height), ...read()])
        applyLocalSliceOperation({ viewId, opType: 'reset', subOpType: 'view' })
        rows.push([drawSlice(view.frame, view.display, canvas, view.width, view.height), ...read()])
      }
    }
    // Magnification must not introduce dark speckles in a uniform integer band.
    const flat = acceptSlice({
      protocol: 'slice-v1', byteOrder: 'little', viewId, requestId: '', generation: 0, frameId: 'flat', dataVersion: '1',
      geometry: { width: 2, height: 2, spacing: [1, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 16, unit: 'HU', monochrome1: false }],
      metadata: { viewType: 'Stack', windowFunction: 'LUT', voiLut: { first: 2, values: [4, 16] } }
    }, new Float32Array([3, 3, 3, 3]).buffer)!
    flat.display.interpolation = 'linear'
    for (const forceCanvas of [false, true]) {
      const renderer = drawSlice(flat.frame, flat.display, canvas, 103, 103, forceCanvas)
      const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
      rows.push([renderer, ...new Set(data.filter((_, i) => i % 4 === 0))])
    }
    return rows
  })
  const standard = [0, 1, 4, 16, 255, 255, 255, 255]
  const inverted = [252, 228, 197, 134, 134, 0]
  expect(results).toEqual([
    ['WebGL2', ...standard], ['Canvas2D', ...standard], ['LUT', ...standard],
    ['WebGL2', 0, 31, 63, 95, 127, 159, 191, 223], ['WebGL2', ...standard],
    ['WebGL2', ...inverted], ['Canvas2D', ...inverted], ['LUT', ...inverted],
    ['WebGL2', 16], ['Canvas2D', 16]
  ])
})
