import { expect, test } from '@playwright/test'

for (const ratio of [1, 1.25, 1.5, 1.75, 2]) {
  test.describe('pixel center sampling at DPR ' + ratio, () => {
    test.use({ deviceScaleFactor: ratio })
    test('keeps the physical grid aligned through display, cursor sampling and PNG capture', async ({ page }) => {
      await page.route('**/pixel-center', route => route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' }))
      await page.goto('/pixel-center')
      expect(await page.evaluate(() => window.devicePixelRatio)).toBe(ratio)
      const checks = await page.evaluate(async () => {
        const { drawSlice } = await import('/src/rendering/slice/renderer.ts')
        const { acceptSlice, clearSliceViewports, resizeSliceViewport, hoverSlice } = await import('/src/rendering/slice/runtime.ts')
        const { captureNumericExport } = await import('/src/rendering/slice/export.ts')
        const canvas = document.querySelector('canvas')!
        const results = []
        // Odd unused margins put the first or last row exactly on a field boundary.
        // Some output pixel centers also land exactly between two source cells.
        for (const [size, w, h, rotation] of [[128, 196, 259, 0], [64, 81, 108, 90], [128, 267, 341, 270], [72, 144, 85, 0], [63, 144, 285, 270]]) {
          const width = Math.round(w * devicePixelRatio), height = Math.round(h * devicePixelRatio)
          // The CSS rectangle can map to a fractional number of physical pixels.
          // All reference calculations use integer numerators, independent of renderer transforms.
          const span = width * height * Math.min(w, h)
          const denominator = 2 * span
          for (const mode of ['nearest', 'threshold', 'table']) {
            clearSliceViewports()
            const data = Float32Array.from({ length: size * size }, (_, k) =>
              (((k % size + Math.floor(k / size)) % 2) * 2 - 1) * (mode === 'table' ? -1 : 1))
            const view = acceptSlice({
              protocol: 'slice-v1', byteOrder: 'little', viewId: 'grid', requestId: '', generation: 0,
              frameId: String(results.length), dataVersion: 'grid-v1',
              geometry: { width: size, height: size, spacing: [1, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
              layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: data.byteLength, unit: 'HU', monochrome1: false }],
              // A negative lookup-table input selects white. This gives the
              // same ties and edges as the threshold and exercises GPU filtering.
              metadata: { viewType: 'Stack', windowFunction: mode === 'table' ? 'LUT' : 'LINEAR',
                ...(mode === 'table' ? { voiLut: { first: -1, values: [255, 0, 0] } } : {}),
                window_info: { ww: 1, wl: .5 } }
            }, data.buffer)!
            resizeSliceViewport('grid', w, h)
            view.display.transform.rotation = rotation
            view.display.interpolation = mode === 'nearest' ? 'nearest' : 'linear'
            const expected = new Uint8Array(width * height)
            let mismatch = 0, inspected = 0
            for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
              const u = (2 * x + 1 - width) * height * w
              const v = (2 * y + 1 - height) * width * h
              const [a, b] = rotation === 0 ? [u, v] : rotation === 90 ? [v, -u] : [-v, u]
              // Positive at a nearest white cell. At a tie the bilinear checkerboard
              // is exactly zero, which must stay below the binary window threshold.
              const col = (span + a) * size, row = (span + b) * size
              const i = Math.floor(col / denominator), j = Math.floor(row / denominator)
              const valid = i >= 0 && i < size && j >= 0 && j < size
              const tie = (col % denominator === 0 && i > 0) || (row % denominator === 0 && j > 0)
              const white = valid && (i + j) % 2 === 1
              expected[y * width + x] = white && (mode === 'nearest' || !tie) ? 255 : 0
              if (mode === 'nearest' && (tie || x === 0 || y === 0)) {
                const hit = hoverSlice('grid', (x + .5) / width, (y + .5) / height)!
                inspected++
                if (hit.pixelValue !== (valid ? (white ? 1 : -1) : null) ||
                    hit.col !== (valid ? i + 1 : 0) || hit.row !== (valid ? j + 1 : 0)) mismatch++
              }
            }
            const compare = () => {
              const actual = canvas.getContext('2d')!.getImageData(0, 0, width, height).data
              let wrong = 0
              for (let i = 0; i < expected.length; i++) if (actual[i * 4] !== expected[i]) wrong++
              return wrong
            }
            for (const force of [false, true]) {
              const path = drawSlice(view.frame, view.display, canvas, w, h, force)
              if (path !== (force || mode !== 'nearest' ? 'Canvas2D' : 'WebGL2')) throw Error('Unexpected renderer')
              results.push({ size, rotation, mode, path, mismatches: compare() })
            }
            const saved = captureNumericExport('grid', 'png')!
            if (!('imagePng' in saved)) throw Error('Missing capture')
            const image = new Image()
            image.src = 'data:image/png;base64,' + saved.imagePng
            await image.decode()
            if (image.width !== width || image.height !== height) throw Error('Incorrect bitmap size')
            canvas.getContext('2d')!.drawImage(image, 0, 0)
            results.push({ size, rotation, mode, path: 'PNG', mismatches: compare() })
            if (mode === 'nearest') {
              if (inspected === 0) throw Error('No probes')
              results.push({ size, rotation, mode, path: 'cursor', mismatches: mismatch })
            }
          }
        }
        clearSliceViewports()
        return results
      })
      expect(checks).toHaveLength(50)
      expect(checks.filter(check => check.mismatches)).toEqual([])
    })
  })
}

test.use({ deviceScaleFactor: 1 })

test('a magnified integer ramp remains on the correct side of binary and lookup table thresholds', async ({ page }) => {
  await page.route('**/pixel-ramp', route => route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' }))
  await page.goto('/pixel-ramp')
  const results = await page.evaluate(async () => {
    const { drawSlice } = await import('/src/rendering/slice/renderer.ts')
    const { decodeSlice } = await import('/src/rendering/slice/protocol.ts')
    const { initialDisplay } = await import('/src/rendering/slice/display.ts')
    const canvas = document.querySelector('canvas')!
    const rows = []
    const size = 16
    for (const [zoom, baseline, lut] of [3, 7, 13].flatMap(z =>
      [-1024, 0, 1024].flatMap(b => [false, true].map(useLut => [z, b, useLut] as const)))) {
      // One value step per output pixel in both directions. A perfect tie
      // must render black, irrespective of the absolute stored level.
      const middle = (zoom - 1) / 2
      const data = Float32Array.from({ length: size * size }, (_, k) =>
        baseline + zoom * ((k % 2) + (Math.floor(k / size) % 2)))
      const frame = decodeSlice({
        protocol: 'slice-v1', byteOrder: 'little', viewId: 'ramp', requestId: '', generation: 0,
        frameId: 'ramp' + rows.length, dataVersion: 'ramp-v1',
        geometry: { width: size, height: size, spacing: [1, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
        layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: data.byteLength, unit: 'HU', monochrome1: false }],
        metadata: {
          viewType: 'Stack', windowFunction: lut ? 'LUT' : 'LINEAR',
          ...(lut ? { voiLut: { first: baseline, values: Array.from({ length: 2 * zoom + 1 }, (_, i) => 255 * (i % 2)) } } : {}),
          window_info: { ww: 1, wl: baseline + middle + .5 }
        }
      }, data.buffer)
      const display = initialDisplay(frame)
      display.interpolation = 'linear'
      const span = size * zoom
      const ramp = (px: number) => {
        const n = Math.max(0, Math.min(zoom * (size - 1), px - middle)) % (2 * zoom)
        return Math.min(n, 2 * zoom - n)
      }
      for (const fallback of [false, true]) {
        const renderer = drawSlice(frame, display, canvas, span, span, fallback)
        const rgba = canvas.getContext('2d')!.getImageData(0, 0, span, span).data
        let mismatches = 0
        for (let y = 0; y < span; y++) for (let x = 0; x < span; x++) {
          const level = ramp(x) + ramp(y)
          const expected = lut ? 255 * (level % 2) : level > middle ? 255 : 0
          if (rgba[4 * (y * span + x)] !== expected) mismatches++
        }
        rows.push({ zoom, baseline, lut, renderer, mismatches })
      }
    }
    return rows
  })
  expect(new Set(results.map(row => row.renderer))).toEqual(new Set(['Canvas2D']))
  expect(results.filter(row => row.mismatches)).toEqual([])
})
