import { expect, test } from '@playwright/test'

test('the identity window preserves every step of a source ramp in both polarities', async ({ page }) => {
  await page.route('**/gray-ramp', route => route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' }))
  await page.goto('/gray-ramp')
  const results = await page.evaluate(async () => {
    const { drawSlice } = await import('/src/rendering/slice/renderer.ts')
    const { decodeSlice } = await import('/src/rendering/slice/protocol.ts')
    const { initialDisplay } = await import('/src/rendering/slice/display.ts')
    const canvas = document.querySelector('canvas')!
    const checks = []
    const pixels = new Float32Array([...Array.from({ length: 256 }, (_, i) => i), 111.99997, 112.00003])
    const width = pixels.length
    for (const [ww, wl, windowFunction] of [[256, 128, 'LINEAR'], [255, 127.5, 'LINEAR_EXACT']] as const) {
      for (const monochrome1 of [false, true]) {
        const frame = decodeSlice({
          protocol: 'slice-v1', byteOrder: 'little', viewId: 'ramp', requestId: '', generation: 0,
          frameId: String(checks.length), dataVersion: 'v1',
          geometry: { width, height: 1, spacing: [1, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
          layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: pixels.byteLength, unit: 'HU', monochrome1 }],
          metadata: { viewType: 'Stack', windowFunction, window_info: { ww, wl } }
        }, pixels.buffer)
        const settings = initialDisplay(frame)
        settings.interpolation = 'nearest'
        for (const force of [false, true]) {
          const backend = drawSlice(frame, settings, canvas, width, 1, force)
          const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, 1).data
          const errors = pixels.filter((value, i) => {
            const x = Math.floor((i + .5) * canvas.width / width)
            return data[x * 4] !== Math.floor(monochrome1 ? 255 - value : value)
          })
          checks.push({ ww, monochrome1, force, backend, wrong: errors.length, first: errors[0] })
        }
      }
    }
    return checks
  })
  expect(results).toHaveLength(8)
  expect(results.filter(item => item.backend !== (item.force ? 'Canvas2D' : 'WebGL2') || item.wrong)).toEqual([])
})

test('a uniform plane stays uniform on both sides of narrow window thresholds', async ({ page }) => {
  await page.route('**/flat-field', route => route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' }))
  await page.goto('/flat-field')
  const result = await page.evaluate(async () => {
    const { drawSlice } = await import('/src/rendering/slice/renderer.ts')
    const { decodeSlice } = await import('/src/rendering/slice/protocol.ts')
    const { initialDisplay } = await import('/src/rendering/slice/display.ts')
    const canvas = document.querySelector('canvas')!
    const side = 257
    const checks = []
    for (const [value, ww, wl, voi, normal, inverse] of [
      [112, 1, 112.5, 'LINEAR', 0, 255],
      [112, 256, 128, 'LINEAR', 112, 143],
      [-1023, 1, -1023, 'LINEAR', 255, 0],
      [1000.25, .0001, 1000.25, 'LINEAR_EXACT', 127, 127]
    ] as const) {
      for (const monochrome1 of [false, true]) {
        const pixels = new Float32Array(side * side).fill(value)
        const frame = decodeSlice({
          protocol: 'slice-v1', byteOrder: 'little', viewId: 'uniform', requestId: '', generation: 0,
          frameId: String(checks.length), dataVersion: 'v1',
          geometry: { width: side, height: side, spacing: [1, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
          layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: pixels.byteLength, unit: 'HU', monochrome1 }],
          metadata: { viewType: 'Stack', windowFunction: voi, window_info: { ww, wl } }
        }, pixels.buffer)
        const settings = initialDisplay(frame)
        const expected = monochrome1 ? inverse : normal
        for (const force of [false, true]) {
          const backend = drawSlice(frame, settings, canvas, 211, 211, force)
          const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
          let wrong = 0
          for (let i = 0; i < data.length; i += 4) {
            if (data[i] !== expected || data[i + 1] !== expected || data[i + 2] !== expected) wrong++
          }
          checks.push({ value, ww, monochrome1, force, backend, expected, wrong })
        }
      }
    }
    return checks
  })
  expect(result).toHaveLength(16)
  expect(result.filter(item => item.backend !== (item.force ? 'Canvas2D' : 'WebGL2') || item.wrong)).toEqual([])
})
