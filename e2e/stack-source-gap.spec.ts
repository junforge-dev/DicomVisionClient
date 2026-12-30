import { expect, test } from '@playwright/test'
import { surface } from './png-stack-fixture'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

test('a missing instance identifier cannot relabel the previous bitmap or shift subsequent jumps', async ({ page, isMobile }) => {
  const failures: string[] = []
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    if (typeof payload === 'string' && payload.includes('image_error') && payload.includes('SOPInstanceUID')) {
      failures.push('image_error')
    }
  }))
  page.on('response', response => {
    if (response.status() === 400 && response.url().endsWith('/view/slice')) failures.push('HTTP 400')
  })
  await page.goto(isMobile ? '/m' : '/')
  if (!isMobile) {
    await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
    await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  }
  const chooser = page.waitForEvent('filechooser')
  await (isMobile ? page.getByTestId('mobile-load-local') : page.getByRole('button', { name: /上传文件夹/ })).click()
  await (await chooser).setFiles(fixturePath('e2e-source-gap'))
  await confirmWebUpload(page)
  if (!isMobile) await page.getByText('Source gap', { exact: true }).dblclick()
  const image = surface(page)
  await expect(image).toBeVisible()
  const slider = isMobile ? page.getByTestId('mobile-slice-range') : page.locator('.stack-slice-slider:visible')
  const label = page.locator(isMobile ? '.mobile-shell__slice-copy strong' : '.stack-slice-label + span')
  async function matches(layer: number, gray: number) {
    await expect.poll(() => image.evaluate((source: HTMLImageElement | HTMLCanvasElement) => {
      const c = document.createElement('canvas')
      c.width = c.height = 64
      const ctx = c.getContext('2d')!
      ctx.drawImage(source, 0, 0, 64, 64)
      return ctx.getImageData(32, 32, 1, 1).data[0]
    }).then(actual => Math.abs(actual - gray))).toBeLessThan(3)
    await expect(label).toHaveText(isMobile ? layer + ' / 5' : String(layer))
    await expect(slider).toHaveValue(String(layer))
    await expect(page.getByText(new RegExp('^Im:\\s*' + layer + '\\s*/\\s*5$')).first()).toBeVisible()
  }

  await slider.fill('3')
  await matches(3, 127)
  await slider.fill('4')
  await expect.poll(() => failures.length).toBeGreaterThan(0)
  await matches(3, 127)
  await expect(page.getByText(/SOPInstanceUID/).first()).toBeVisible()
  await slider.fill('5')
  await matches(5, 229)
  if (isMobile) {
    await page.getByTestId('mobile-title-series-button').click()
    await expect(page.getByTestId('mobile-open-mpr')).toHaveCount(0)
    await expect(page.getByTestId('mobile-open-3d')).toHaveCount(0)
  }
})
