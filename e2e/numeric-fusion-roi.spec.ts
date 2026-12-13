import { fixturePath } from './support/fixturePath'
import { expect, test, type Page } from '@playwright/test'
import { setMeasurementPrecision } from './measurement-settings'

async function openAndDraw(page: Page, folder: string) {
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const picker = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /上传文件夹/ }).click()
  await (await picker).setFiles(fixturePath(folder))
  await page.getByText('Fusion CT truth', { exact: true }).click({ button: 'right' })
  await page.getByText('PET/CT 融合浏览', { exact: true }).click()
  const stage = page.locator('.viewer-viewport[data-viewport-key="fusion-overlay-ax"]')
  const canvas = stage.locator('canvas.viewer-numeric-slice')
  await expect(canvas).toBeVisible()
  await page.getByTitle('测量 选项', { exact: true }).click()
  await page.getByText('矩形', { exact: true }).click()
  const bounds = (await canvas.boundingBox())!
  await page.mouse.move(bounds.x + bounds.width * .48, bounds.y + bounds.height * .45)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width * .56, bounds.y + bounds.height * .55, { steps: 6 })
  await page.mouse.up()
  return { stage, canvas }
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
  const response = page.waitForResponse(r => r.url().endsWith('/view/export'))
  const download = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: 'DICOM SR 查看说明', exact: true }).click({ position: { x: 20, y: 20 } })
  const result = await response
  expect(result.status()).toBe(200)
  expect(result.request().postDataJSON().clientSnapshot.measurements[0].labelLines).toEqual(expect.arrayContaining([
    'CT Mean 30.00 HU', expect.stringMatching(/^PET Mean 7\.00 /)
  ]))
  expect(result.request().postDataJSON().clientSnapshot.measurements[0].quantities).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'CT mean', value: 30, unit: 'HU' }),
    expect.objectContaining({ name: 'PET mean', value: 7 })
  ]))
  await (await download).saveAs(test.info().outputPath('fusion-dual-roi-sr.dcm'))
  expect(errors).toEqual([])
})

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
