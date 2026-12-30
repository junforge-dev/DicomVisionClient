import { expect, test } from '@playwright/test'

test.use({ deviceScaleFactor: 1 })

test('PET: apply the same float32 calibration as the automatic range at its endpoint', async ({ page }) => {
  await page.route('**/pet-calibration', route => route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' }))
  await page.goto('/pet-calibration')
  const checks = await page.evaluate(async () => {
    const { decodeSlice } = await import('/src/rendering/slice/protocol.ts')
    const { drawSlice } = await import('/src/rendering/slice/renderer.ts')
    const { initialDisplay } = await import('/src/rendering/slice/display.ts')
    const canvas = document.querySelector('canvas')!
    const samples = new Float32Array([13999, 14000, 14001])
    // The source and the scale are stored as float32 in PET reconstruction.
    // 14000 Bq/ml maps to the actual limit 14.000000953674316 kBq/ml.
    const frame = decodeSlice({
      protocol: 'slice-v1', byteOrder: 'little', viewId: 'pet', requestId: '', generation: 1,
      frameId: 'mapped', dataVersion: 'one',
      geometry: { width: 3, height: 1, spacing: [1, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: samples.byteLength, unit: 'source', monochrome1: false }],
      metadata: { viewType: 'PET', petInfo: {
        seriesId: 'pt', petUnit: 'kBqml', petWindowMin: 0, petWindowMax: 14.000000953674316,
        pseudocolorPreset: 'hotiron', unitOptions: [{ unit: 'kBqml', available: true, scale: .001, offset: 0 }]
      } }
    }, samples.buffer)
    return [false, true].map(cpu => {
      const display = initialDisplay(frame)
      const backend = drawSlice(frame, display, canvas, 3, 1, cpu)
      const ctx = canvas.getContext('2d')!
      const colors = Array.from(ctx.getImageData(0, 0, 3, 1).data)
      // The center must stay gray even when the upper edge rounds back
      // to that center in the shader's single-precision arithmetic.
      Object.assign(display.layers.image, { scale: 1, center: 14000, width: .0005, preset: 'bw' })
      drawSlice(frame, display, canvas, 3, 1, cpu)
      const middle = ctx.getImageData(1, 0, 1, 1).data[0]
      return { backend, colors, middle }
    })
  })
  const colors = [255, 253, 251, 255, 255, 255, 255, 255, 255, 255, 255, 255]
  expect(checks).toEqual([{ backend: 'WebGL2', colors, middle: 127 }, { backend: 'Canvas2D', colors, middle: 127 }])
})

test('PET: saturated samples use the last lookup entry and full overlay opacity', async ({ page }) => {
  await page.route('**/pet-endpoints', route => route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' }))
  await page.goto('/pet-endpoints')
  const checks = await page.evaluate(async () => {
    const { decodeSlice } = await import('/src/rendering/slice/protocol.ts')
    const { drawSlice } = await import('/src/rendering/slice/renderer.ts')
    const { initialDisplay } = await import('/src/rendering/slice/display.ts')
    const canvas = document.querySelector('canvas')!
    const results = []
    const width = 9, height = 5
    const layer = { key: 'ct', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: width * height * 4, unit: 'HU', monochrome1: false }
    // The first upper limit is a representable float32. The second width
    // exposes a different rounding error in double-precision Canvas2D.
    for (const [low, high] of [[0, 3.1769139766693115], [.75, 1.79], [-3, 17]]) {
      const span = high - low
      const row = [NaN, -Infinity, low - 1, low, low + span / 4, low + span / 2, high - span / 65536, high + 1, Infinity]
      if (low === 0) row[7] = high
      for (const overlay of [false, true]) {
        const pixels = new Float32Array(width * height * (overlay ? 2 : 1))
        for (let y = 0; y < height; y++) pixels.set(row, (overlay ? height + y : y) * width)
        const frame = decodeSlice({
          protocol: 'slice-v1', byteOrder: 'little', viewId: 'pet', requestId: '', generation: 1,
          frameId: String(high) + overlay, dataVersion: 'one',
          geometry: { width, height, spacing: [1, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
          layers: [...(overlay ? [layer] : []), { ...layer, key: overlay ? 'pet' : 'image', unit: 'source', byteOffset: overlay ? layer.byteLength : 0 }],
          metadata: {
            viewType: overlay ? 'FusionOverlayAxial' : 'PET',
            window_info: { ww: 255, wl: 127.5 },
            petInfo: { seriesId: 'pt', petWindowMin: low, petWindowMax: high, pseudocolorPreset: 'bw' }
          }
        }, pixels.buffer)
        const display = initialDisplay(frame)
        display.alpha = 1
        for (const invert of [false, true]) {
          display.layers[overlay ? 'pet' : 'image'].invert = invert
          const gray = invert ? [0, 0, 255, 255, 191, 127, 0, 0, 0] : [0, 0, 0, 0, 63, 127, 254, 255, 0]
          // The overlay uses its gray value as alpha on top of a black CT.
          const expected = gray.map(i => overlay ? Math.round(i * i / 255) : i)
          for (const cpu of [false, true]) {
            const backend = drawSlice(frame, display, canvas, width, height, cpu)
            const rgba = canvas.getContext('2d')!.getImageData(0, 2, width, 1).data
            const actual = gray.map((_, i) => rgba[4 * i])
            results.push({ low, high, overlay, invert, cpu, backend, actual, expected })
          }
        }
      }
    }
    return results
  })
  expect(checks).toHaveLength(24)
  expect(checks.filter(row => row.backend !== (row.cpu ? 'Canvas2D' : 'WebGL2') ||
    row.actual.some((value, i) => value !== row.expected[i]))).toEqual([])
})
