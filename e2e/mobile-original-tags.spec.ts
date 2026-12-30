import { expect, test, type Page } from '@playwright/test'
import { originalSeriesFolder, replaceOriginalSeries } from './support/replaceOriginalSeries'
import { confirmWebUpload } from './web-upload'


async function openOriginal(page: Page) {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/m')
  const chooser = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await chooser).setFiles(originalSeriesFolder)
  const [upload] = await Promise.all([
    page.waitForResponse('**/api/v1/dicom/upload'), confirmWebUpload(page)
  ])
  const series = (await upload.json()).seriesList[0]
  await expect(page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()).toBeVisible()
  const slider = page.getByTestId('mobile-slice-range')
  await expect(slider).toHaveAttribute('max', '16')
  const box = await slider.boundingBox()
  if (!box) throw new Error('Missing original slice picker')
  await slider.tap({ position: { x: box.width / 3, y: box.height / 2 } })
  const current = await slider.inputValue()
  expect(Number(current)).toBeGreaterThan(1)
  expect(Number(current)).toBeLessThan(10)
  await expect(page.locator('.viewer-corner-block--topLeft')).toContainText('Im: ' + current + '/16')
  await page.getByTestId('mobile-more-button').tap()
  await page.getByTestId('mobile-sheet-tab-tag').tap()
  return { series, current: Number(current), action: page.getByTestId('mobile-open-tag'), uploadReq: upload.request() }
}

test('mobile reads the displayed original even when InstanceNumber runs in reverse', async ({ page, isMobile }) => {
  test.skip(!isMobile)
  const { series, current, action } = await openOriginal(page)
  const [reply] = await Promise.all([
    page.waitForResponse('**/api/v1/dicom/tags', { timeout: 5000 }), action.tap()
  ])
  const item = await reply.json()
  const request = reply.request().postDataJSON()
  expect(reply.ok()).toBe(true)
  expect(request.expectedDataVersion).toMatch(/^volume::[0-9a-f]{64}$/)
  expect(item.dataVersion).toBe(series.dataVersion)
  expect(request).toMatchObject({ seriesId: series.seriesId, expectedDataVersion: series.dataVersion })
  expect(item.index).toBe(current - 1)
  expect(item.instanceNumber).toBe(17 - current)
  const tags = page.getByTestId('mobile-tag-view')
  await expect(page.getByTestId('mobile-tag-search')).toBeVisible()
  await page.getByTestId('mobile-tag-search').fill('0020,0013')
  await expect(tags.locator('.mobile-shell__tag-row p')).toHaveText(String(17 - current))
})

test('mobile refuses the same sequence position after another viewer replaces the source', async ({ page, isMobile }) => {
  test.skip(!isMobile)
  const { series, current, action, uploadReq } = await openOriginal(page)
  await replaceOriginalSeries(page, uploadReq, series)
  const [reply] = await Promise.all([
    page.waitForResponse('**/api/v1/dicom/tags', { timeout: 5000 }), action.tap()
  ])
  expect(reply.request().postDataJSON()).toMatchObject({ expectedDataVersion: series.dataVersion, index: current - 1 })
  expect(reply.status()).toBe(409)
  await expect(page.getByTestId('mobile-tag-view').getByRole('alert')).toBeVisible()
  await expect(page.getByTestId('mobile-tag-search')).toHaveCount(0)
  await expect(page.locator('.mobile-shell__tag-row')).toHaveCount(0)
})
