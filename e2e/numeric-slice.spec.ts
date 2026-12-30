import { confirmWebUpload } from './web-upload'
import { fixturePath } from './support/fixturePath'
import { expect, test } from '@playwright/test'

test('4D phase changes restore each numeric phase’s own window on new and cached frames', async ({ page, isMobile }) => {
  test.skip(process.env.VITE_CLIENT_SLICE_RENDERING !== '1' || isMobile)
  const navigations: string[] = []
  const errors: string[] = []
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) navigations.push(frame.url())
  })
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'warning' && message.text().includes('[Vue warn]')) errors.push(message.text())
  })
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /上传文件夹/ }).click()
  await (await chooser).setFiles(fixturePath('e2e-four-d-series'))
  await confirmWebUpload(page)
  await page.getByText('4D E2E 0%', { exact: true }).click({ button: 'right' })
  await page.getByText('呼吸相位播放', { exact: true }).click()
  const canvases = page.locator('canvas.viewer-numeric-slice')
  await expect(canvases).toHaveCount(3, { timeout: 15000 })
  const windows = () => canvases.evaluateAll(async (elements: HTMLCanvasElement[]) => {
    const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
    return elements.map(element => structuredClone(getSliceViewport(element.dataset.viewId!)!.display.layers.image))
  })
  const firstId = await canvases.first().getAttribute('data-view-id')
  await page.getByTitle('窗宽窗位 选项', { exact: true }).click()
  const bounds = (await canvases.first().boundingBox())!
  const before = await windows()
  await page.mouse.move(bounds.x + bounds.width * .45, bounds.y + bounds.height * .6)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width * .45 + 35, bounds.y + bounds.height * .6 + 20, { steps: 8 })
  await page.mouse.up()
  const adjusted = await windows()
  expect(adjusted[0]).not.toEqual(before[0])
  for (const phase of [2, 1, 2]) {
    await page.getByRole('button', { name: new RegExp(`^选择 4D 第 ${phase} 帧:`) }).click()
    if (phase === 1) await expect(canvases.first()).toHaveAttribute('data-view-id', firstId!)
    else await expect(canvases.first()).not.toHaveAttribute('data-view-id', firstId!)
    // Both fixture phases declare the same initial window. Only phase one was edited.
    await expect.poll(windows).toEqual(phase === 1 ? adjusted : before)
  }
  await page.getByTitle('4D playback FPS', { exact: true }).click()
  await page.getByRole('radio', { name: 'FPS 10', exact: true }).click()
  await expect(page.getByTitle('4D playback FPS', { exact: true })).toContainText('10')
  await expect(canvases).toHaveCount(3)
  expect(navigations).toHaveLength(1)
  expect(errors).toEqual([])
})

test('cold Compare mount renders both panes and window sync can be disabled', async ({ page, isMobile }) => {
  test.skip(process.env.VITE_CLIENT_SLICE_RENDERING !== '1' || isMobile)
  await page.route('**/CompareStackView.vue*', async route => {
    await new Promise(resolve => setTimeout(resolve, 1500))
    await route.continue()
  })
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /上传文件夹/ }).click()
  await (await chooser).setFiles(fixturePath('e2e-compare-series'))
  await confirmWebUpload(page)
  await page.getByText('Comparison A', { exact: true }).click({ button: 'right' })
  await page.getByText('对比', { exact: true }).click()
  await page.getByText('Comparison B', { exact: true }).last().click()
  const canvases = page.locator('canvas.viewer-numeric-slice')
  await expect(canvases).toHaveCount(2, { timeout: 15000 })
  const windows = () => canvases.evaluateAll(async (elements: HTMLCanvasElement[]) => {
    const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
    return elements.map(element => structuredClone(getSliceViewport(element.dataset.viewId!)!.display.layers.image))
  })
  const bounds = (await canvases.first().boundingBox())!
  const drag = async () => {
    await page.mouse.move(bounds.x + bounds.width * .5, bounds.y + bounds.height * .6)
    await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width * .5 + 30, bounds.y + bounds.height * .6 + 15, { steps: 8 })
    await page.mouse.up()
  }
  const before = await windows()
  await drag()
  const linked = await windows()
  expect(linked[0]).not.toEqual(before[0]); expect(linked[1]).not.toEqual(before[1])
  await page.getByTitle('同步 选项', { exact: true }).click()
  const toggle = page.getByRole('checkbox', { name: /窗宽窗位/ })
  await toggle.click({ position: { x: 20, y: 20 } })
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await page.getByTitle('窗宽窗位 选项', { exact: true }).click()
  await drag()
  const independent = await windows()
  expect(independent[0]).not.toEqual(linked[0]); expect(independent[1]).toEqual(linked[1])
})

test('numeric Stack renders and local display interactions send no operations', async ({ page, isMobile }) => {
  test.skip(process.env.VITE_CLIENT_SLICE_RENDERING !== '1', 'Requires numeric rendering')
  const errors: string[] = [], operations: string[] = [], sliceRequests: string[] = []
  page.on('request', request => { if (request.url().endsWith('/view/slice')) sliceRequests.push(request.postData() ?? '') })
  page.on('pageerror', error => errors.push(error.message))
  page.on('websocket', socket => socket.on('framesent', event => {
    if (typeof event.payload === 'string' && /view_operation|view_hover|slice_request/.test(event.payload)) operations.push(event.payload)
  }))
  await page.goto(isMobile ? '/m' : '/')
  if (isMobile) {
    await page.getByTestId('mobile-load-demo').click()
    await expect(page.getByTestId('mobile-title-series-button')).toBeVisible({ timeout: 30_000 })
    const close = page.locator('.mobile-shell__sheet-close')
    if (await close.isVisible()) await close.click()
  } else {
    const locale = page.locator('.app-initial-locale')
    await expect(locale).toBeVisible()
    await locale.getByRole('button', { name: /简体中文/ }).click()
    await page.getByRole('button', { name: /加载示例影像|Load Sample/i }).click()
    const preview = page.getByRole('button', { name: /快速浏览|Quick Preview/i })
    await expect(preview).toBeEnabled({ timeout: 30_000 }); await preview.click()
  }
  const canvas = page.locator('canvas.viewer-numeric-slice')
  await expect(canvas).toBeVisible({ timeout: 30_000 })
  await expect(canvas).toHaveAttribute('data-renderer', 'WebGL2', { timeout: 30_000 })
  const pixels = await canvas.evaluate((element: HTMLCanvasElement) => {
    const data = element.getContext('2d')!.getImageData(0,0,element.width,element.height).data
    return data.filter((value, index) => index % 4 !== 3 && value > 10).length
  })
  expect(pixels).toBeGreaterThan(1000)
  const before = operations.length
  const bounds = (await canvas.boundingBox())!
  await page.mouse.move(bounds.x + bounds.width * .45, bounds.y + bounds.height * .5)
  await page.mouse.down(); await page.mouse.move(bounds.x + bounds.width * .6, bounds.y + bounds.height * .6, { steps: 8 }); await page.mouse.up()
  await page.waitForTimeout(300)
  expect(operations.slice(before)).toEqual([])
  const state = () => page.evaluate(async () => {
    const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
    const id = document.querySelector('canvas.viewer-numeric-slice')!.getAttribute('data-view-id')!
    const viewport = getSliceViewport(id)
    return viewport ? { id, index: viewport.frame.header.metadata.slice_info?.current, total: viewport.frame.header.metadata.slice_info?.total, ww: viewport.display.layers.image.width } : null
  })
  // The actual wheel path uses absolute HTTP requests; returning to a cached
  // slice preserves local display state without sending another pixel request.
  if (!isMobile) {
    const original = await state()
    expect(original).not.toBeNull()
    const direction = original!.index === original!.total! - 1 ? -120 : 120
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2); await page.mouse.wheel(0, direction)
    await expect.poll(async () => (await state())?.index).not.toBe(original!.index)
    expect(sliceRequests.length).toBeGreaterThan(0)
    const requests = sliceRequests.length
    await page.mouse.wheel(0, -direction)
    await expect.poll(async () => (await state())?.index).toBe(original!.index)
    expect(sliceRequests.length).toBe(requests)
    expect((await state())?.ww).toBe(original!.ww)
  }
  if (isMobile) {
    const cdp = await page.context().newCDPSession(page)
    const display = () => canvas.evaluate(async (element: HTMLCanvasElement) => {
      const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
      return structuredClone(getSliceViewport(element.dataset.viewId!)!.display)
    })
    for (const tool of ['window', 'pan', 'zoom']) {
      await page.getByTestId(`mobile-tool-${tool}`).click()
      const initial = await display()
      const x = bounds.x + bounds.width * .4, y = bounds.y + bounds.height * .5
      const sent = operations.length, requested = sliceRequests.length
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      for (let step = 1; step <= 10; step++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + step * 4, y: y + step * 2 }] })
        await page.waitForTimeout(25)
      }
      const moving = await display()
      expect(moving).not.toEqual(initial)
      if (tool === 'pan') expect(moving.transform.pan[0] - initial.transform.pan[0]).toBeCloseTo(40, 0)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.waitForTimeout(150)
      expect(await display()).toEqual(moving)
      expect(operations.slice(sent)).toEqual([])
      expect(sliceRequests.length).toBe(requested)
    }
    await cdp.detach()
  } else {
    await page.getByTitle('测量 选项', { exact: true }).click()
    await page.getByText('线段', { exact: true }).click()
    const previous = await state(), sent = operations.length, requested = sliceRequests.length
    await page.mouse.move(bounds.x + bounds.width * .4, bounds.y + bounds.height * .5)
    await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width * .55, bounds.y + bounds.height * .5, { steps: 8 })
    await page.mouse.up()
    const measurements = () => canvas.evaluate(async (element: HTMLCanvasElement) => {
      const { getSliceViewport, slicePresentation } = await import('/src/rendering/slice/runtime.ts')
      return slicePresentation(getSliceViewport(element.dataset.viewId!)!).measurements
    })
    await expect.poll(async () => (await measurements())?.length).toBe(1)
    expect((await measurements())![0].labelLines?.join(' ')).toMatch(/mm/)
    expect((await state())?.ww).toBe(previous?.ww)
    expect(operations.slice(sent)).toEqual([])
    expect(sliceRequests.length).toBe(requested)
    await page.getByTitle('导出 选项', { exact: true }).click()
    const request = page.waitForRequest(r => r.url().endsWith('/view/export'))
    const download = page.waitForEvent('download')
    await page.getByText('PNG', { exact: true }).click()
    const snapshot = (await request).postDataJSON().clientSnapshot
    expect(snapshot.protocol).toBe('slice-v1')
    expect(snapshot.sliceIndex).toBe(previous?.index)
    expect(snapshot.imagePng.length).toBeGreaterThan(100)
    expect(await (await download).failure()).toBeNull()
  }
  expect(errors).toEqual([])
  await page.screenshot({ path: test.info().outputPath(`numeric-stack-${isMobile ? 'mobile' : 'desktop'}.png`) })
  if (isMobile) {
    await page.getByTestId('mobile-title-series-button').click()
    await page.getByTestId('mobile-open-mpr').click()
  } else {
    await page.getByRole('button', { name: 'MPR', exact: true }).first().click()
  }
  for (const key of ['mpr-ax', 'mpr-cor', 'mpr-sag']) {
    const plane = page.locator(`.viewer-viewport[data-viewport-key="${key}"] canvas.viewer-numeric-slice`)
    await expect(plane).toBeVisible({ timeout: 30_000 })
    await expect(plane).toHaveAttribute('data-renderer', 'WebGL2')
    const visibleSamples = await plane.evaluate((element: HTMLCanvasElement) => {
      const data = element.getContext('2d')!.getImageData(0,0,element.width,element.height).data
      return data.filter((value, index) => index % 4 !== 3 && value > 10).length
    })
    expect(visibleSamples).toBeGreaterThan(100)
  }
  const ax = page.locator('.viewer-viewport[data-viewport-key="mpr-ax"] canvas.viewer-numeric-slice')
  const source = () => ax.evaluate(async (element: HTMLCanvasElement) => {
    const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
    return getSliceViewport(element.dataset.viewId!)?.frame.header.frameId
  })
  if (!isMobile) {
    const previous = await source(), bounds = (await ax.boundingBox())!
    await page.mouse.move(bounds.x + bounds.width * .25, bounds.y + bounds.height * .25)
    await page.mouse.wheel(0, 120)
    await expect.poll(source).not.toBe(previous)
    await page.getByTitle('窗宽窗位 选项', { exact: true }).click()
    await page.waitForTimeout(200)
    const sent = operations.length
    await page.mouse.move(bounds.x + bounds.width * .3, bounds.y + bounds.height * .4)
    await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width * .3 + 35, bounds.y + bounds.height * .4 + 20, { steps: 8 })
    await page.mouse.up()
    const windows = await page.locator('canvas.viewer-numeric-slice').evaluateAll(async (elements: HTMLCanvasElement[]) => {
      const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
      return elements.map(element => getSliceViewport(element.dataset.viewId!)!.display.layers.image)
    })
    expect(windows).toHaveLength(3)
    expect(windows[1]).toEqual(windows[0])
    expect(windows[2]).toEqual(windows[0])
    expect(operations.slice(sent)).toEqual([])
  }
  expect(errors).toEqual([])
  await page.screenshot({ path: test.info().outputPath(`numeric-mpr-${isMobile ? 'mobile' : 'desktop'}.png`) })
})

test('GPU and Canvas paths agree for scalar, RGB, PET fusion and invalid samples', async ({ page }) => {
  test.skip(process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  await page.goto('/')
  const result = await page.evaluate(async () => {
    const { decodeSlice } = await import('/src/rendering/slice/protocol.ts')
    const { initialDisplay } = await import('/src/rendering/slice/display.ts')
    const { drawSlice } = await import('/src/rendering/slice/renderer.ts')
    const errors: number[] = [], renderers: string[] = []
    for (const mode of ['scalar', 'rgb', 'fusion', 'scalar-masked', 'fusion-masked', 'quarter-masked', 'fusion-quarter-masked']) for (const interpolation of ['nearest', 'linear']) {
      const rgb = mode === 'rgb', fusion = mode.startsWith('fusion'), edge = mode.endsWith('masked') ? NaN : .375
      const layer = { key: rgb ? 'image' : 'ct', dtype: rgb ? 'uint8' : 'float32', channels: rgb ? 3 : 1, byteOffset: 0, byteLength: rgb ? 12 : 16, unit: 'HU', monochrome1: !rgb }
      const layers = fusion ? [layer, { ...layer, key: 'pet', byteOffset: 16, unit: 'source', monochrome1: false }] : [layer]
      const binary = rgb ? new Uint8Array([255,0,0, 0,255,0, 0,0,255, 180,180,180]) : new Float32Array(fusion ? [0,.25,.5,edge, .1,.2,edge,.4] : [0,.25,.5,edge])
      const header = { protocol: 'slice-v1', byteOrder: 'little', viewId: 'parity', requestId: '', generation: 0, frameId: mode, dataVersion: '1',
        layers, geometry: { width: 2, height: 2, spacing: [.5,1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
        metadata: { window_info: { ww: .6, wl: .3 } } }
      const frame = decodeSlice(header, binary.buffer), display = initialDisplay(frame)
      display.interpolation = interpolation; display.transform.rotation = mode.includes('quarter') ? 90 : 23; display.transform.flipY = true
      if (fusion) display.layers.pet.preset = 'hotiron'
      const gpu = document.createElement('canvas'), cpu = document.createElement('canvas')
      renderers.push(drawSlice(frame, display, gpu, 61, 73))
      drawSlice(frame, display, cpu, 61, 73, true)
      const a = gpu.getContext('2d')!.getImageData(0,0,gpu.width,gpu.height).data
      const b = cpu.getContext('2d')!.getImageData(0,0,cpu.width,cpu.height).data
      let max = 0
      a.forEach((value, index) => { max = Math.max(max, Math.abs(value-b[index])) })
      errors.push(max)
    }
    return { errors, renderers }
  })
  expect(result.renderers.slice(0, 6)).toEqual(Array(6).fill('WebGL2'))
  // Oblique, masked edges are resolved in double precision. Aligned
  // masked views (including a quarter turn) remain on the GPU.
  expect(result.renderers.slice(6, 10)).toEqual(Array(4).fill('Canvas2D'))
  expect(result.errors.slice(6, 10)).toEqual([0, 0, 0, 0])
  expect(result.renderers.slice(10)).toEqual(Array(4).fill('WebGL2'))
  expect(Math.max(...result.errors)).toBeLessThanOrEqual(3)
})
