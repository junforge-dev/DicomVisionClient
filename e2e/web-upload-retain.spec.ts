import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { fixturePath } from './support/fixturePath'

test('retains an identical subset only while the original series is still selected for reuse', async ({ page, isMobile }) => {
  const folder = fixturePath('e2e-water-series')
  const files = (await readdir(folder)).filter(name => name.endsWith('.dcm')).sort().map(name => join(folder, name))
  expect(files).toHaveLength(2)
  const control = page.getByTestId('web-upload-retain')
  const review = page.getByTestId('web-upload-review')
  await page.goto(isMobile ? '/m' : '/')
  if (!isMobile) await page.locator('.app-initial-locale').getByRole('button', { name: /English/ }).click()

  async function choose(first = false) {
    if (isMobile) {
      if (!first && !await page.getByTestId('mobile-series-load-files').isVisible()) {
        await page.getByTestId('mobile-title-series-button').tap()
      }
    } else {
      await page.getByRole('button', { name: 'Upload DICOM', exact: true }).click()
    }
    const [picker] = await Promise.all([
      page.waitForEvent('filechooser'),
      isMobile ? page.getByTestId(first ? 'mobile-load-files' : 'mobile-series-load-files').tap()
        : page.getByRole('button', { name: /^Upload Files/ }).click()
    ])
    await picker.setFiles(first ? files : files.slice(-1))
    await expect(review).toBeVisible()
    if (first) await expect(review.locator('#web-upload-replacement')).toHaveCount(0)
    else await expect(page.getByTestId('web-upload-confirm')).toHaveAccessibleDescription(isMobile ? /替换影像可能关闭相关视图/ : /close related views/)
  }

  async function confirm(expectedCount: number) {
    const [response] = await Promise.all([
      page.waitForResponse('**/api/v1/dicom/upload'),
      page.getByTestId('web-upload-confirm').click()
    ])
    expect(response.status()).toBe(200)
    const result = await response.json()
    expect(result.seriesList).toMatchObject([{ instanceCount: expectedCount }])
    await expect(review).toBeHidden()
    return result.seriesList[0].seriesId
  }

  await choose(true)
  await expect(control).toHaveCount(0)
  const original = await confirm(2)
  if (isMobile) {
    await expect(page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()).toBeVisible()
    await page.setViewportSize({ width: 568, height: 320 })
  } else await expect(page.locator('.series-list-card')).toHaveCount(1)
  await choose()
  await expect(control).toBeChecked()
  await control.uncheck()
  await page.getByTestId('web-upload-cancel').click()
  await expect(review).toBeHidden()
  await choose()
  await expect(control).toBeChecked()
  expect(await confirm(2)).toBe(original)
  await choose()
  await control.uncheck()
  await confirm(1)
})
