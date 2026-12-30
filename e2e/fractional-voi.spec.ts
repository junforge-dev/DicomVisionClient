import { expect, test } from '@playwright/test'

test.use({ deviceScaleFactor: 2 })

test('fractional binary thresholds respect the source ramp when the CSS height rounds to a physical pixel', async ({ page }) => {
  await page.route('**/voi-threshold', route => route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' }))
  await page.goto('/voi-threshold')
  const rows = await page.evaluate(async () => {
    const { drawSlice } = await import('/src/rendering/slice/renderer.ts')
    const { decodeSlice } = await import('/src/rendering/slice/protocol.ts')
    const { initialDisplay } = await import('/src/rendering/slice/display.ts')
    const canvas = document.querySelector('canvas')!
    const checks = []
    const w = 390, h = 413.890625
    for (const [functionName, ww, wl, base] of [
      ['LINEAR', 1, -700.88433, -370],
      ['LINEAR', 1, -700.88427, -370],
      ['LINEAR', 1, -561, -370],
      ['LINEAR', 1, -515.5, -370],
      ['LINEAR', 1, -657, -370],
      ['LINEAR', 1.0003, -700.88433, -370],
      ['LINEAR', 1, 587.99015, 370],
      ['LINEAR_EXACT', 0.0147, -701.3843, -370]
    ] as const) {
      // A 160 x 120 ramp has affine values throughout the interior.
      const pixels = Float32Array.from({ length: 160 * 120 }, (_, k) =>
        base + 4 * (k % 160 - 80) + 2 * (Math.floor(k / 160) - 60))
      const frame = decodeSlice({
        protocol: 'slice-v1', byteOrder: 'little', viewId: 'affine', requestId: '', generation: 0,
        frameId: 'affine' + checks.length, dataVersion: 'v1',
        geometry: { width: 160, height: 120, spacing: [1, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
        layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: pixels.byteLength, unit: 'HU', monochrome1: false }],
        metadata: { viewType: 'Stack', windowFunction: functionName, window_info: { ww, wl } }
      }, pixels.buffer)
      const settings = initialDisplay(frame)
      for (const inverted of [false, true]) for (const force of [false, true]) {
        settings.layers.image.invert = inverted
        const backend = drawSlice(frame, settings, canvas, w, h, force)
        const { width, height } = canvas
        const rgba = canvas.getContext('2d')!.getImageData(0, 0, width, height).data
        let wrong = 0, worst = 0
        for (let y = 0; y < height; y++) {
          const v = 59.5 + (y + .5 - height / 2) * 160 * h / (height * w)
          for (let x = 0; x < width; x++) {
            const u = (x + .5) * 160 / width - .5
            const value = base + 4 * (Math.min(159, Math.max(0, u)) - 80) + 2 * (Math.min(119, Math.max(0, v)) - 60)
            const threshold = functionName === 'LINEAR' ? wl - .5 : wl
            const span = functionName === 'LINEAR' ? ww - 1 : ww
            const continuous = .5 + (inverted ? threshold - value : value - threshold) / span
            const expected = v < -.5 || v >= 119.5 ? 0 : span === 0
              ? ((value > wl - .5) !== inverted ? 255 : 0) : Math.floor(Math.min(1, Math.max(0, continuous)) * 255)
            const index = 4 * (width * y + x)
            const error = Math.abs(rgba[index] - expected)
            if (error || rgba[index + 1] !== expected || rgba[index + 2] !== expected || rgba[index + 3] !== 255) wrong++
            worst = Math.max(worst, error)
          }
        }
        checks.push({ ww, wl, width, height, inverted, force, backend, wrong, worst })
      }
    }
    return checks
  })
  expect(rows).toHaveLength(32)
  expect(rows.filter(row => row.width !== 780 || row.height !== 828 || row.wrong !== 0)).toEqual([])
})

test('zero centre and masked neighbours remain correct even at ordinary window widths', async ({ page }) => {
  await page.route('**/voi-edges', route => route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' }))
  await page.goto('/voi-edges')
  const rows = await page.evaluate(async () => {
    const { drawSlice } = await import('/src/rendering/slice/renderer.ts')
    const { decodeSlice } = await import('/src/rendering/slice/protocol.ts')
    const { initialDisplay } = await import('/src/rendering/slice/display.ts')
    const canvas = document.querySelector('canvas')!
    const result = []
    // Bilinear reference at pixel centres, before windowing. The bitmap
    // renderer keeps non-PET scalar pixels with at least 0.99999 coverage.
    for (const [x, y, neighbours, reference] of [
      [109, 174, [-990, -1005, 1406, 1614], 631 / 6716736],
      [382, 174, [-389, -820, 0, 1336], 185 / 6716736],
      [382, 174, [-389, -820, NaN, 1336], NaN],
      [382, 174, [NaN, NaN, NaN, NaN], NaN],
      [421, 173, [-250, 10, 0, 0], 0],
      [421, 173, [-250, 10, NaN, 0], NaN],
      // y = 10 + 258335 / 258336. The top row contributes even though
      // its small weight rounds to zero on some GPU implementations.
      [538, 177, [-1000, -1000, 0, 0], -1000 / 258336],
      // Ignore rounding-sized gaps only. A lone trace of valid data does not
      // expand tissue into the padding, even for an inverted display.
      [538, 177, [-1000, -1000, 0, NaN], NaN],
      [109, 177, [100, 100, NaN, NaN], NaN],
      [109, 177, [NaN, NaN, 100, 100], 100]
    ] as const) {
      const pixels = new Float32Array(160 * 120).fill(NaN)
      const offset = 160 * 10 + Math.floor((x + .5) * 160 / 780 - .5)
      pixels.set(neighbours.slice(0, 2), offset)
      pixels.set(neighbours.slice(2), offset + 160)
      const frame = decodeSlice({
        protocol: 'slice-v1', byteOrder: 'little', viewId: 'step', requestId: '', generation: 0,
        frameId: 'step' + result.length, dataVersion: 'step',
        geometry: { width: 160, height: 120, spacing: [1, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
        layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: pixels.byteLength, unit: 'HU', monochrome1: false }],
        metadata: { viewType: 'Stack', windowFunction: 'LINEAR', window_info: { ww: 1, wl: .5 } }
      }, pixels.buffer)
      const display = initialDisplay(frame)
      for (const span of [0, .0002, .0147, 1, 4, 2400]) for (const inverted of [false, true]) {
        const linear = span < .0147
        Object.assign(display.layers.image, { center: linear ? .5 : 0, width: linear ? 1 + span : span,
          invert: inverted, windowFunction: linear ? 'LINEAR' : 'LINEAR_EXACT' })
        const backend = drawSlice(frame, display, canvas, 390, 413.890625)
        const actual = canvas.getContext('2d')!.getImageData(x, y, 1, 1).data[0]
        const expected = !Number.isFinite(reference) ? 0 : !span ? ((reference > 0) !== inverted ? 255 : 0)
          : Math.floor(Math.min(1, Math.max(0, .5 + (inverted ? -reference : reference) / span)) * 255)
        result.push({ x, y, inverted, span, backend, actual, expected })
      }
    }
    return result
  })
  expect(rows).toHaveLength(120)
  expect(rows.filter(row => row.actual !== row.expected)).toEqual([])
})

test('a one-level sigmoid shoulder, very narrow phases and their inverted displays match the bitmap', async ({ page }) => {
  await page.route('**/window-curve', route => route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' }))
  await page.goto('/window-curve')
  const readings = await page.evaluate(async () => {
    const { drawSlice } = await import('/src/rendering/slice/renderer.ts')
    const { decodeSlice } = await import('/src/rendering/slice/protocol.ts')
    const { initialDisplay } = await import('/src/rendering/slice/display.ts')
    const canvas = document.querySelector('canvas')!
    const rows = []
    // Reference values are measured on the scalar server path, not generated by the client.
    for (const [fn, ww, wl, inverted, samples] of [
      ['SIGMOID', 4, 0, false, [4, 18, 36, 37]],
      ['SIGMOID', 4, 0, true, [-4, -18, -36, -37]],
      ['LINEAR_EXACT', .0147, 700.00049, false, [699, 700, 700, 701]],
      ['LINEAR_EXACT', .0147, 699.99951, false, [699, 700, 700, 701]]
    ] as const) {
      const data = new Float32Array(samples)
      const frame = decodeSlice({
        protocol: 'slice-v1', byteOrder: 'little', viewId: 'curve', requestId: '', generation: 0,
        frameId: 'curve' + rows.length, dataVersion: 'v1',
        geometry: { width: 4, height: 1, spacing: [1, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
        layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 16, unit: 'HU', monochrome1: inverted }],
        metadata: { viewType: 'Stack', windowFunction: fn, window_info: { ww, wl } }
      }, data.buffer)
      const display = initialDisplay(frame)
      display.interpolation = 'nearest'
      for (const force of [false, true]) {
        const path = drawSlice(frame, display, canvas, 4, 1, force)
        const values = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, 1).data
        rows.push([path, ...[1, 3, 5, 7].map(x => values[4 * x])])
      }
    }
    return rows
  })
  for (const pair of [0, 2]) {
    expect(readings[pair]).toEqual(['WebGL2', 250, 254, 254, 255])
    expect(readings[pair + 1]).toEqual(['Canvas2D', 250, 254, 254, 255])
  }
  for (const offset of [0, 1]) {
    expect(readings[4 + offset]).toEqual(['Canvas2D', 0, 118, 118, 255])
    expect(readings[6 + offset]).toEqual(['Canvas2D', 0, 136, 136, 255])
  }
})

test('fractional display scaling preserves alternating VOI bins across flips and quarter turns', async ({ page }) => {
  await page.route('**/voi-bins', route => route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' }))
  await page.goto('/voi-bins')
  const rows = await page.evaluate(async () => {
    const { drawSlice } = await import('/src/rendering/slice/renderer.ts')
    const { decodeSlice } = await import('/src/rendering/slice/protocol.ts')
    const { initialDisplay } = await import('/src/rendering/slice/display.ts')
    const canvas = document.querySelector('canvas')!
    const size = 13, first = -1024, step = 32, css = 195.25
    const data = Float32Array.from({ length: size * size }, (_, k) =>
      first + step * (k % size + Math.floor(k / size)))
    const frame = decodeSlice({
      protocol: 'slice-v1', byteOrder: 'little', viewId: 'bins', requestId: '', generation: 0,
      frameId: 'bins', dataVersion: 'v1',
      geometry: { width: size, height: size, spacing: [1, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: data.byteLength, unit: 'HU', monochrome1: false }],
      metadata: { viewType: 'Stack', windowFunction: 'LUT', voiLut: {
        first, values: Array.from({ length: 2 * step * (size - 1) + 1 }, (_, n) => 255 * (n % 2))
      } }
    }, data.buffer)
    const display = initialDisplay(frame)
    const results = []
    for (const rotation of [0, 90]) for (const flipX of [false, true]) for (const invert of [false, true]) {
      Object.assign(display.transform, { rotation, flipX })
      display.layers.image.invert = invert
      for (const interpolation of ['linear', 'nearest'] as const) for (const force of [false, true]) {
        display.interpolation = interpolation
        const backend = drawSlice(frame, display, canvas, css, css, force)
        const n = canvas.width
        const rgba = canvas.getContext('2d')!.getImageData(0, 0, n, n).data
        // Keep the affine ramp in integer numerators until the single VOI table lookup.
        const ramp = (i: number) => interpolation === 'nearest'
          ? 2 * n * Math.floor((2 * i + 1) * size / (2 * n))
          : Math.max(0, Math.min(2 * n * (size - 1), (2 * i + 1) * size - n))
        let wrong = 0
        for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
          const u = rotation ? y : x
          const v = rotation ? n - 1 - x : y
          const level = Math.floor(step * (ramp(flipX ? n - 1 - u : u) + ramp(v)) / (2 * n))
          const expected = (level % 2 === 1) !== invert ? 255 : 0
          if (rgba[(x + y * n) * 4] !== expected) wrong++
        }
        results.push({ rotation, flipX, invert, interpolation, force, backend, wrong })
      }
    }
    return results
  })
  expect(rows.filter(row => row.wrong)).toEqual([])
  for (const row of rows) expect(row.backend).toBe(row.force || row.interpolation === 'linear' ? 'Canvas2D' : 'WebGL2')
})
