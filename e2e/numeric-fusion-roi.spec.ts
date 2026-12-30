import { readFile } from 'node:fs/promises'
import { confirmWebUpload } from './web-upload'
import { fixturePath } from './support/fixturePath'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { setMeasurementPrecision } from './measurement-settings'

async function openAndDraw(page: Page, folder: string, pane = 'fusion-overlay-ax', aligned = false) {
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const picker = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /上传文件夹/ }).click()
  await (await picker).setFiles(fixturePath(folder))
  await confirmWebUpload(page)
  await page.getByText('Fusion CT truth', { exact: true }).click({ button: 'right' })
  await page.getByText('PET/CT 融合浏览', { exact: true }).click()
  const stage = page.locator(`.viewer-viewport[data-viewport-key="${pane}"]`)
  const canvas = stage.locator('canvas.viewer-numeric-slice')
  await expect(canvas).toBeVisible()
  await drawRectangle(page, canvas, aligned)
  return { stage, canvas }
}

async function drawRectangle(page: Page, canvas: Locator, aligned = false) {
  await page.getByTitle('测量 选项', { exact: true }).click()
  await page.getByText('矩形', { exact: true }).click()
  const bounds = (await canvas.boundingBox())!
  const point = (x: number, y: number): [number, number] => aligned
    ? [Math.round(bounds.x + bounds.width * x), Math.round(bounds.y + bounds.height * y)]
    : [bounds.x + bounds.width * x, bounds.y + bounds.height * y]
  await page.mouse.move(...point(.48, aligned ? .456 : .45))
  await page.mouse.down()
  await page.mouse.move(...point(.56, aligned ? .544 : .55), { steps: 6 })
  await page.mouse.up()
}

test('fusion rectangle reports both calibrated modalities from the registered plane', async ({ page, isMobile }) => {
  test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  const errors: string[] = []
  page.on('pageerror', err => errors.push(err.message))
  const { stage } = await openAndDraw(page, 'e2e-fusion-series')
  const labelRows = stage.locator('.font-mono.whitespace-nowrap')
  await expect(labelRows.filter({ hasText: /^CT\s*Mean\s*30 HU$/ }).first()).toBeVisible()
  await expect(labelRows.filter({ hasText: /^PET\s*Mean\s*7 / }).first()).toBeVisible()
  await setMeasurementPrecision(page, '2')
  await expect(labelRows.filter({ hasText: /^CT\s*Mean\s*30\.00 HU$/ }).first()).toBeVisible()
  await expect(labelRows.filter({ hasText: /^PET\s*Mean\s*7\.00 / }).first()).toBeVisible()
  await expect(page.locator('.viewer-viewport:not([data-viewport-key="fusion-overlay-ax"]) .font-mono.whitespace-nowrap')
    .filter({ hasText: /(?:CT|PET)\s*Mean/ })).toHaveCount(0)
  const pane = (await stage.boundingBox())!
  for (const span of await labelRows.locator('span').all()) {
    const box = (await span.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(pane.x)
    expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width)
    expect(box.y + box.height).toBeLessThanOrEqual(pane.y + pane.height)
  }
  await page.screenshot({ path: test.info().outputPath('fusion-dual-roi.png') })
  await page.getByTitle('导出 选项', { exact: true }).click()
  await expect(page.getByRole('menuitem', { name: /DICOM (SR|GSPS)/ })).toHaveCount(0)
  const response = page.waitForResponse(r => r.url().endsWith('/view/export'))
  const download = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: 'DICOM SC 查看说明', exact: true }).click({ position: { x: 20, y: 20 } })
  const result = await response
  expect(result.status()).toBe(200)
  expect(result.request().postDataJSON().clientSnapshot.measurements[0].labelLines).toEqual(expect.arrayContaining([
    'CT Mean 30.00 HU', expect.stringMatching(/^PET Mean 7\.00 /)
  ]))
  expect(result.request().postDataJSON().clientSnapshot.measurements[0].quantities).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'CT mean', value: 30, unit: 'HU' }),
    expect.objectContaining({ name: 'PET mean', value: 7 })
  ]))
  await (await download).saveAs(test.info().outputPath('fusion-dual-roi-sc.dcm'))
  await page.getByTitle('导出 选项', { exact: true }).click()
  const csv = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: /当前切片测量 CSV/ }).click()
  const contents = await readFile(await (await csv).path(), 'utf8')
  expect(contents).toContain(',CT mean,30,HU,ok')
  expect(contents).toContain(',PET mean,7,')
  expect(errors).toEqual([])
})

for (const pane of ['fusion-ct-ax', 'fusion-pet-ax']) {
  test(`structured measurement report on the single-source ${pane} plane`, async ({ page, isMobile }) => {
    test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
    const { stage } = await openAndDraw(page, 'e2e-fusion-series', pane)
    await expect(stage.locator('.font-mono:visible').filter({ hasText: /Mean/ }).first()).toBeVisible()
    await page.getByTitle('导出 选项', { exact: true }).click()
    const sr = page.getByRole('menuitem', { name: 'DICOM SR 查看说明', exact: true })
    await expect(sr).toBeVisible()
    const [response, file] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/view/export')),
      page.waitForEvent('download'),
      sr.click({ position: { x: 20, y: 20 } })
    ])
    expect(response.status()).toBe(200)
    const records = response.request().postDataJSON().clientSnapshot.measurements
    expect(records).toHaveLength(1)
    expect(records[0].quantities).toContainEqual(expect.objectContaining({
      name: 'mean', value: pane === 'fusion-ct-ax' ? 30 : 7
    }))
    await file.saveAs(test.info().outputPath(pane + '-sr.dcm'))
  })
}

test('registered gradient changes PET but not the CT patient ROI', async ({ page, isMobile }) => {
  test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  const { canvas, stage } = await openAndDraw(page, 'e2e-gradient-fusion')
  const snapshot = () => canvas.evaluate(async (el: HTMLCanvasElement) => {
    const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
    const { numericExportMeasurements } = await import('/src/rendering/slice/measurements.ts')
    const view = getSliceViewport(el.dataset.viewId!)!
    const measurement = numericExportMeasurements(view)[0]
    const quantities = Object.fromEntries((measurement?.quantities ?? []).map(q => [q.name, q.value]))
    return { id: measurement?.measurementId, quantities, matrix: view.frame.header.geometry.pixelToPatient!,
      version: view.frame.header.dataVersion, frameId: view.frame.header.frameId,
      registration: view.frame.header.metadata.fusionInfo!.registration! }
  })
  await expect(stage.locator('.font-mono').filter({ hasText: /^PET\s*Mean/ }).first()).toBeVisible()
  const before = await snapshot()
  await page.getByTitle('配准 选项', { exact: true }).click()
  const toggle = page.getByTestId('fusion-registration-dock-toggle')
  if (!await page.getByTestId('fusion-registration-dock-action-reset').isVisible()) await toggle.click()
  const bounds = (await canvas.boundingBox())!
  await page.mouse.move(bounds.x + bounds.width * .3, bounds.y + bounds.height * .35)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width * .36, bounds.y + bounds.height * .35, { steps: 8 })
  await page.mouse.up()
  await expect.poll(async () => Math.abs((await snapshot()).registration.translateColMm)).toBeGreaterThan(0.5)
  const after = await snapshot()
  expect(after.id).toBe(before.id)
  expect(after.version).toBe(before.version)
  expect(after.frameId).not.toBe(before.frameId)
  expect(after.quantities['CT mean']).toBe(before.quantities['CT mean'])
  expect(after.quantities['CT Sample count']).toBe(before.quantities['CT Sample count'])
  const shift = [0, 1].map(axis => [after.registration.translateColMm, after.registration.translateRowMm]
    .reduce((sum, delta, column) => sum + delta * before.matrix[axis][column] /
      Math.hypot(...before.matrix.slice(0, 3).map(row => row[column])), 0))
  const expected = before.quantities['PET mean'] - (100 * shift[0] + 20 * shift[1]) * .0014
  expect(after.quantities['PET mean']).toBeCloseTo(expected, 4)
  await expect(stage.locator('.font-mono').filter({ hasText: /^PET\s*Mean/ }).first())
    .toContainText(String(Number(expected.toPrecision(3))))
})

async function readAxialRoi(canvas: Locator) {
  return canvas.evaluate(async (el: HTMLCanvasElement) => {
    const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
    const { numericExportMeasurements } = await import('/src/rendering/slice/measurements.ts')
    const { numericExportAnnotations } = await import('/src/rendering/slice/annotations.ts')
    const view = getSliceViewport(el.dataset.viewId!)!
    const h = view.frame.header
    const coordinates = (pixels: ReadonlyArray<readonly number[]>) => pixels.map(([x,y]) =>
      h.geometry.pixelToPatient!.slice(0,3).map(row => row[0]*x + row[1]*y + row[3]))
    const measurement = numericExportMeasurements(view)[0]
    const arrow = numericExportAnnotations(view)[0]
    return {
      id: h.viewId, frame: h.frameId, width: h.geometry.width, measurement,
      roi: measurement && coordinates(measurement.pixelPoints),
      arrow: arrow && coordinates(arrow.pixelPoints)
    }
  })
}

// The gradient fixture has voxel centres at (2*x, 2*y) mm, intensity 30+x+y HU.
// Browser pointer rounding can put two nominally identical gestures on opposite
// sides of a voxel centre. Derive the truth from each actual patient rectangle.
function checkAxialGradient(frame: Awaited<ReturnType<typeof readAxialRoi>>, prefix = '') {
  const [[x0, y0], , [x1, y1]] = frame.roi
  const hu: number[] = []
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    if (x0 < x * 2 && x * 2 < x1 && y0 < y * 2 && y * 2 < y1) hu.push(30 + x + y)
  }
  expect(hu.length).toBeGreaterThan(0)
  const mean = hu.reduce((sum, value) => sum + value, 0) / hu.length
  const stats = Object.fromEntries(frame.measurement.quantities.map(q => [q.name, q.value]))
  expect(stats[prefix + 'mean']).toBeCloseTo(mean, 9)
  expect(stats[prefix + 'min']).toBe(Math.min(...hu))
  expect(stats[prefix + 'max']).toBe(Math.max(...hu))
  expect(stats[prefix + 'Sample count']).toBe(hu.length)
  return { mean, count: hu.length }
}

test('aligned CT and fusion rectangles have identical LPS coordinates and 16 voxels averaging 78 HU', async ({ page, isMobile }) => {
  test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  // Make the two pane origins differ by an integer number of CSS pixels.
  await page.setViewportSize({ width: 1280, height: 721 })
  const { canvas } = await openAndDraw(page, 'e2e-gradient-fusion', 'fusion-ct-ax', true)
  const overlay = page.locator('[data-viewport-key="fusion-overlay-ax"] canvas.viewer-numeric-slice')
  await drawRectangle(page, overlay, true)
  const ct = await readAxialRoi(canvas)
  const fusion = await readAxialRoi(overlay)
  expect(ct.roi).toEqual(fusion.roi)
  expect(checkAxialGradient(ct)).toEqual({ mean: 78, count: 16 })
  expect(checkAxialGradient(fusion, 'CT ')).toEqual({ mean: 78, count: 16 })
})

test('expanded registration keeps the CT arrow and exports the same patient ROI from the selected pane', async ({ page, isMobile }) => {
  test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  const { canvas, stage } = await openAndDraw(page, 'e2e-gradient-fusion', 'fusion-ct-ax')
  const snapshot = () => readAxialRoi(canvas)
  await page.getByTitle('标注 选项', { exact: true }).click()
  const rect = (await canvas.boundingBox())!
  await page.mouse.move(rect.x + rect.width * .22, rect.y + rect.height * .23)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * .42, rect.y + rect.height * .32, { steps: 6 })
  await page.mouse.up()
  const input = stage.locator('[data-annotation-ui-root] input:visible')
  await input.fill('CT marker')
  await input.press('Enter')
  const overlay = page.locator('[data-viewport-key="fusion-overlay-ax"] canvas.viewer-numeric-slice')
  await drawRectangle(page, overlay)
  const label = stage.getByText('CT marker', { exact: true })
  await expect(label).toBeVisible()
  const before = await snapshot()
  expect(before.arrow).toHaveLength(2)
  expect(before.roi).toHaveLength(5)
  const truth = checkAxialGradient(before)
  await page.getByTitle('配准 选项', { exact: true }).click()
  if (!await page.getByTestId('fusion-registration-dock-action-reset').isVisible()) {
    await page.getByTestId('fusion-registration-dock-toggle').click()
  }
  const box = (await overlay.boundingBox())!
  // Translation by 2 mm in the synthetic 96 mm field grows the CT grid on both sides.
  await page.mouse.move(box.x + box.width * .3, box.y + box.height * .35)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * (.3 + 2 / 96), box.y + box.height * .35)
  await page.mouse.up()
  await expect.poll(async () => (await snapshot()).width).toBeGreaterThan(before.width)
  await expect(label).toBeVisible()
  const meanLine = stage.locator('.font-mono').filter({ hasText: /^Mean/ }).first()
  await expect(meanLine).toBeVisible()
  await expect(meanLine).toHaveText(new RegExp('^Mean\\s*' + String(truth.mean).replace('.', '\\.') + '\\s*HU$'))
  const after = await snapshot()
  expect(checkAxialGradient(after)).toEqual(truth)
  expect(after.frame).not.toBe(before.frame)
  expect(after.arrow).toEqual(before.arrow)
  expect(after.roi).toEqual(before.roi)
  expect(after.measurement.measurementId).toBe(before.measurement.measurementId)
  await page.getByTitle('导出 选项', { exact: true }).click()
  await expect(page.getByRole('menuitem', { name: /DICOM SR/ })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'CT Axial', exact: true }).click()
  const [response, file] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/view/export')),
    page.waitForEvent('download'),
    page.getByRole('menuitem', { name: /DICOM SR/ }).click({ position: { x: 20, y: 20 } })
  ])
  expect(response.status()).toBe(200)
  const payload = response.request().postDataJSON()
  expect(payload.viewId).toBe(after.id)
  expect(payload.clientSnapshot.frameId).toBe(after.frame)
  expect(payload.clientSnapshot.measurements).toEqual([after.measurement])
  await file.saveAs(test.info().outputPath('registered-ct-sr.dcm'))
})
