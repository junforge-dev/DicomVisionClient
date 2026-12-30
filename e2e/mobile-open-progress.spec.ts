import { expect, test } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

test('a 3D frame arriving after Clip was opened keeps the mobile tool and controls', async ({ page, isMobile }) => {
  test.skip(!isMobile)
  await page.goto('/m')
  const choose = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await choose).setFiles(fixturePath('e2e-mpr-sr-series'))
  await confirmWebUpload(page)
  await expect(page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()).toBeVisible()

  await page.getByTestId('mobile-title-series-button').tap()
  let resume!: () => void
  const ready = new Promise<void>(resolve => { resume = resolve })
  const create = '**/api/v1/view/create'
  await page.route(create, async route => {
    await ready
    await route.continue()
  })
  const request = page.waitForRequest(create)
  try {
    await page.getByTestId('mobile-open-3d').tap()
    await request
    await page.getByTestId('mobile-tool-volumeClip').tap()
    await expect(page.getByTestId('mobile-volume-clip-footer')).toBeVisible()
    await page.getByTestId('mobile-tool-volume-clip-outside').tap()
  } finally {
    resume()
  }
  const image = page.locator('img.viewer-image-buffer--active:visible').first()
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true)
  await expect(page.getByTestId('mobile-volume-clip-footer')).toBeVisible()
  await expect(page.getByTestId('mobile-tool-volume-clip-outside')).toHaveClass(/inline-tool--active/)
  await page.getByTestId('mobile-tool-volume-clip-reset').tap()
  await expect(page.getByTestId('mobile-volume-clip-footer')).toBeHidden()
})
