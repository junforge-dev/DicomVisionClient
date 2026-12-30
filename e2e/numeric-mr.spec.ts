import { confirmWebUpload } from './web-upload'
import { fixturePath } from './support/fixturePath'
import { expect, test } from '@playwright/test'

test('classic MR fractional window is local and MPR uses a shared volume window', async ({ page, isMobile }) => {
  test.skip(process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  const errors: string[] = [], requests: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('websocket', socket => {
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string' && /"(?:image_error|render_error|slice_error)"/.test(payload)) errors.push(payload)
    })
    socket.on('framesent', ({ payload }) => {
      if (typeof payload === 'string' && /"(?:view_operation|slice_request)"/.test(payload)) requests.push(payload)
    })
  })
  await page.goto(isMobile ? '/m' : '/')
  if (!isMobile) {
    await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
    await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  }
  const chooser = page.waitForEvent('filechooser')
  if (isMobile) await page.getByTestId('mobile-load-local').click()
  else await page.getByRole('button', { name: /上传文件夹/ }).click()
  await (await chooser).setFiles(fixturePath('e2e-mr-series'))
  await confirmWebUpload(page)
  if (!isMobile) await page.getByText('DicomVision MR intensity truth', { exact: true }).dblclick()
  const canvases = page.locator('canvas.viewer-numeric-slice')
  await expect(canvases).toHaveCount(1)
  const state = () => canvases.first().evaluate(async (canvas: HTMLCanvasElement) => {
    const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
    const view = getSliceViewport(canvas.dataset.viewId!)!
    return { display: structuredClone(view.display), metadata: view.frame.header.metadata, unit: view.frame.header.layers[0].unit }
  })
  await expect.poll(async () => (await state()).unit).toBe('a.u.')
  expect((await state()).display.layers.image).toMatchObject({ width: .12, center: 0, invert: true })
  expect((await state()).metadata.slice_info?.current).toBe(16)
  if (isMobile) {
    if (!await page.getByTestId('mobile-open-mpr').isVisible()) await page.getByTestId('mobile-title-series-button').click()
    await page.getByTestId('mobile-open-mpr').click()
  } else {
    await page.getByTitle('窗宽窗位 选项', { exact: true }).click()
    const rect = (await canvases.first().boundingBox())!
    requests.length = 0
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
    await page.mouse.down()
    await page.mouse.move(rect.x + rect.width / 2 + 4, rect.y + rect.height / 2 + 2, { steps: 4 })
    await page.mouse.up()
    await expect.poll(async () => (await state()).display.layers.image.width).toBeGreaterThan(.12)
    expect((await state()).display.layers.image.width).toBeLessThan(.13)
    expect(requests).toEqual([])
    await page.getByRole('button', { name: 'MPR', exact: true }).click()
  }
  await expect.poll(async () => (await state()).metadata.viewType).toBe('AX')
  await expect.poll(async () => (await state()).display.layers.image.width).toBeGreaterThan(.01)
  expect((await state()).display.layers.image.width).toBeLessThan(1)
  expect((await state()).display.layers.image.invert).toBe(true)
  expect(errors).toEqual([])
})
