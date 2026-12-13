import { fixturePath } from './support/fixturePath'
import { expect, test } from '@playwright/test'

test('PET import and repeated segmentation edits retain valid patient sampling', async ({ page, isMobile }) => {
  test.skip(process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('websocket', socket => socket.on('framereceived', event => {
    if (typeof event.payload === 'string' && /"(?:image_error|render_error|slice_error)"/.test(event.payload)) {
      errors.push(event.payload)
    }
  }))
  await page.goto(isMobile ? '/m' : '/')
  if (!isMobile) await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  if (!isMobile) await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  if (isMobile) await page.getByTestId('mobile-load-local').click()
  else await page.getByRole('button', { name: /上传文件夹/ }).click()
  await (await chooser).setFiles(fixturePath('e2e-pet-series'))
  if (!isMobile) await page.getByText('DicomVision quantitative PET truth', { exact: true }).dblclick()
  const canvases = page.locator('canvas.viewer-numeric-slice')
  await expect(canvases).toHaveCount(1)
  const state = () => canvases.first().evaluate(async (element: HTMLCanvasElement) => {
    const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
    const view = getSliceViewport(element.dataset.viewId!)!
    return { display: structuredClone(view.display), metadata: structuredClone(view.frame.header.metadata) }
  })
  await expect.poll(async () => (await state()).display.petUnit).toBe('SUVbw')
  expect((await state()).metadata.viewType).toBe('PET')
  expect((await state()).display.layers.image.preset).toBe('hotiron')
  if (isMobile) {
    expect(errors).toEqual([])
    return
  }
  await page.getByRole('button', { name: 'MPR', exact: true }).click()
  await expect(canvases).toHaveCount(3)
  await page.getByTitle('阈值分割 选项', { exact: true }).click()
  const bounds = (await canvases.first().boundingBox())!
  await page.mouse.move(bounds.x + bounds.width * .35, bounds.y + bounds.height * .35)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width * .65, bounds.y + bounds.height * .65, { steps: 12 })
  await page.mouse.up()
  const region = async () => (await state()).metadata.mprSegmentationConfig?.thresholdRegions[0]
  await expect.poll(async () => (await region())?.stats?.status).toBe('ready')
  const samplingRevision = (await state()).metadata.mprSamplingRevision
  for (const percent of [7, 8]) {
    await page.locator('input[type="number"]').first().fill(String(percent))
    await page.locator('input[type="number"]').first().press('Tab')
    await expect.poll(async () => (await region())?.thresholdPercentMax).toBe(percent)
    await expect.poll(async () => (await region())?.stats?.status).toBe('ready')
    expect((await region())?.stats?.sampleCount).toBeGreaterThan(0)
    expect((await state()).metadata.mprSamplingRevision).toBe(samplingRevision)
    await expect.poll(async () => (await state()).metadata.mprSegmentationOverlay?.regions[0]?.contourWorldPoints?.length ?? 0).toBeGreaterThan(0)
    if (percent === 7) {
      await page.locator('.viewer-tab-item').filter({ hasText: 'STACK' }).click()
      await page.locator('.viewer-tab-item').filter({ hasText: 'MPR' }).click()
      await page.getByTitle('阈值分割 选项', { exact: true }).click()
      await page.getByText('7.0% 区域最大摄取值', { exact: false }).click()
    }
  }
  expect(errors).toEqual([])
})
