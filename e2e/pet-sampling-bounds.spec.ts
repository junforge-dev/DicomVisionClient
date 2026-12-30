import { expect, test } from '@playwright/test'

test.use({ deviceScaleFactor: 1 })

test('PET: interpolation stops at the original physical edge without clipping the CT', async ({ page }) => {
  await page.route('**/pet-coverage', route => route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' }))
  await page.goto('/pet-coverage')
  const checks = await page.evaluate(async () => {
    const { decodeSlice } = await import('/src/rendering/slice/protocol.ts')
    const { drawSlice } = await import('/src/rendering/slice/renderer.ts')
    const { initialDisplay } = await import('/src/rendering/slice/display.ts')
    const canvas = document.querySelector('canvas')!
    const results = []
    // CT samples are 0.5 mm apart, PET samples 0.25 mm apart. After a
    // 0.5 mm shift the outer PET edge lies at output x=1.75. One extra
    // column is deliberately blank to test the legacy padding mask.
    const pet = Array.from({ length: 77 }, (_, i) => [NaN, NaN, 200, 200, 200, NaN, 200, 200, 200, 200, 200][i % 11])
    for (const overlay of [false, true]) {
      const values = new Float32Array(overlay ? [...Array(77).fill(80), ...pet] : pet)
      const first = { key: 'ct', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 77 * 4, unit: 'HU', monochrome1: false }
      // Draw an old-protocol frame last. The shared GL program must not
      // reuse the previous registration matrix or clip its last column.
      for (const mode of ['aligned', 'oblique', 'legacy']) {
        const pixelToVoxel = mode === 'oblique' ? [[0, 1, 0], [-1, 0, 8], [.5, .5, -3.5]] : [[2, 0, -4], [0, 2, 0], [0, 0, 4]]
        const shape = mode === 'oblique' ? [7, 9, 2] : [17, 13, 9]
        const frame = decodeSlice({
          protocol: 'slice-v1', byteOrder: 'little', viewId: 'pet', requestId: '', generation: 1,
          frameId: mode + overlay, dataVersion: 'one',
          geometry: { width: 11, height: 7, spacing: [.5, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
          layers: [...(overlay ? [first] : []), { ...first, key: 'pet', unit: 'source', byteOffset: overlay ? first.byteLength : 0 }],
          metadata: {
            viewType: overlay ? 'FusionOverlayAxial' : 'FusionPETAxial',
            window_info: { ww: 255, wl: 127.5 },
            petInfo: { seriesId: 'pt', petWindowMin: 0, petWindowMax: 255, pseudocolorPreset: 'bw' },
            ...(mode === 'legacy' ? {} : { petSamplingBounds: { pixelToVoxel, shape } })
          }
        }, values.buffer)
        const display = initialDisplay(frame)
        for (const interpolation of ['linear', 'nearest']) {
          display.interpolation = interpolation
          for (const cpu of [false, true]) {
            const backend = drawSlice(frame, display, canvas, 220, 140, cpu)
            const rgba = canvas.getContext('2d')!.getImageData(0, 0, 220, 140).data
            let wrong = 0, valid = 0
            for (let y = 0; y < 140; y++) for (let x = 0; x < 220; x++) {
              // Independent integer arithmetic, in fortieths of a grid cell.
              const u = 4 * x + 2 - 240, v = 2 * y + 1 - 20
              const inside = u >= -20 && u < 420
              const supported = inside && u >= 60 && (u < 180 || u >= 220) && (
                mode === 'legacy' || (mode === 'aligned' ? u >= 70 && u < 410 && v >= -10 && v < 250
                  : u <= 340 && u > -20 && u + v >= 240 && u + v < 400)
              )
              if (supported) valid++
              const base = overlay && inside ? 80 : 0
              const expected = supported ? (overlay ? 127 : 200) : base
              const i = (y * 220 + x) * 4
              if (rgba[i] !== expected || rgba[i + 1] !== expected || rgba[i + 2] !== expected) wrong++
            }
            results.push({ mode, overlay, interpolation, cpu, backend, valid, wrong })
          }
        }
      }
    }
    return results
  })
  expect(checks).toHaveLength(24)
  expect(checks.filter(check => !check.valid || check.wrong || check.backend !== (check.cpu ? 'Canvas2D' : 'WebGL2'))).toEqual([])
})

test('PET: the outside canvas uses the active low color while missing cells stay black', async ({ page }) => {
  await page.route('**/pet-letterbox', route => route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' }))
  await page.goto('/pet-letterbox')
  const results = await page.evaluate(async () => {
    const { decodeSlice } = await import('/src/rendering/slice/protocol.ts')
    const { initialDisplay } = await import('/src/rendering/slice/display.ts')
    const { drawSlice } = await import('/src/rendering/slice/renderer.ts')
    const canvas = document.querySelector('canvas')!
    const results = []
    for (const masked of [true, false]) {
      const values = new Float32Array(Array(3).fill([0, 0, masked ? NaN : 0, 255, 255]).flat())
      const frame = decodeSlice({
        protocol: 'slice-v1', byteOrder: 'little', viewId: 'pet', requestId: '', generation: 1,
        frameId: 'projection-' + masked, dataVersion: 'one',
        geometry: { width: 5, height: 3, spacing: [1, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
        layers: [{ key: 'pet', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: values.byteLength, unit: 'source', monochrome1: false }],
        metadata: { viewType: 'FusionPETCoronalMip', petInfo: {
          seriesId: 'pt', petWindowMin: 0, petWindowMax: 255, pseudocolorPreset: 'bwinverse'
        } }
      }, values.buffer)
      const display = initialDisplay(frame)
      for (const preset of ['bwinverse', 'rainbow', 'hotiron']) {
        display.layers.pet.preset = preset
        for (const rotation of [0, 90, 31]) {
          display.transform.rotation = rotation
          for (const cpu of [false, true]) {
            const backend = drawSlice(frame, display, canvas, 25, 25, cpu)
            const ctx = canvas.getContext('2d')!
            const read = (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data)
            results.push({ masked, preset, cpu, backend, rotation, corner: read(0, 0),
              middle: read(12, 12), zero: rotation === 90 ? read(12, 7) : read(7, 12) })
          }
        }
      }
    }
    return results
  })
  expect(results).toHaveLength(36)
  for (const result of results) {
    const expected = result.preset === 'bwinverse' ? [255, 255, 255, 255]
      : result.preset === 'rainbow' ? [51, 0, 102, 255] : [0, 0, 0, 255]
    // Rotating across missing cells deliberately uses the high precision path.
    const cpu = result.cpu || (result.masked && result.rotation === 31)
    expect(result).toMatchObject({
      backend: cpu ? 'Canvas2D' : 'WebGL2', corner: expected, zero: expected,
      middle: result.masked ? [0, 0, 0, 255] : expected
    })
  }
})
