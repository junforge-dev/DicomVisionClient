import { expect, test } from '@playwright/test'

test('numeric measurements survive reopening and export through the visible SR/GSPS controls', async ({ page, isMobile }) => {
  test.skip(!process.env.VITE_CLIENT_SLICE_RENDERING || isMobile)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: /加载示例影像|Load Sample/i }).click()
  await page.getByRole('button', { name: /快速浏览|Quick Preview/i }).click()
  const canvas = page.locator('canvas.viewer-numeric-slice')
  await expect(canvas).toBeVisible()
  await page.getByTitle('测量 选项', { exact: true }).click()
  await page.getByText('线段', { exact: true }).click()
  const bounds = (await canvas.boundingBox())!
  await page.mouse.move(bounds.x + bounds.width * .4, bounds.y + bounds.height * .5)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width * .55, bounds.y + bounds.height * .5, { steps: 6 })
  await page.mouse.up()
  const records = () => canvas.evaluate(async (element: HTMLCanvasElement) => {
    const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
    const { numericExportMeasurements } = await import('/src/rendering/slice/measurements.ts')
    return numericExportMeasurements(getSliceViewport(element.dataset.viewId!)!)
  })
  await expect.poll(async () => (await records()).length).toBe(1)
  const before = await records()
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('dicomVision.numericMeasurements.')))).toBe(true)
  await page.locator('.viewer-tab-close-inline').click()
  await expect(canvas).toHaveCount(0)
  await page.getByText('DicomVision synthetic physical truth', { exact: true }).dblclick()
  await expect(canvas).toBeVisible()
  await expect.poll(records).toEqual(before)
  await page.reload()
  await page.getByRole('button', { name: /加载示例影像|Load Sample/i }).click()
  await page.getByRole('button', { name: /快速浏览|Quick Preview/i }).click()
  await expect(canvas).toBeVisible()
  await expect.poll(records).toEqual(before)
  await page.getByTitle('导出 选项', { exact: true }).click()
  for (const format of ['DICOM SR', 'DICOM GSPS']) {
    const response = page.waitForResponse(r => r.url().endsWith('/view/export'))
    const download = page.waitForEvent('download')
    await page.getByRole('menuitem', { name: `${format} 查看说明`, exact: true }).click({ position: { x: 20, y: 20 } })
    const result = await response
    expect(result.status(), await result.text()).toBe(200)
    expect(result.request().postDataJSON().clientSnapshot.measurements).toEqual(before)
    const file = await download
    expect(await file.failure()).toBeNull()
    await file.saveAs(`test-results/${format.replaceAll(' ', '-')}-numeric.dcm`)
  }
  expect(errors).toEqual([])
  await page.screenshot({ path: 'test-results/numeric-measurement-export.png' })
})
