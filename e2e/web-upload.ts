import { expect, type Page } from '@playwright/test'

/** Accept the intended test upload through the same review step as a reader. */
export async function confirmWebUpload(page: Page, showSeries = false) {
  const review = page.getByTestId('web-upload-review')
  await expect(review).toBeVisible()
  await expect(review.getByTestId('web-upload-origin')).toHaveText(/^https?:\/\/.+/)
  const confirm = review.getByTestId('web-upload-confirm')
  await confirm.click()
  await expect(confirm, 'The single confirmation must leave the approval step').toHaveCount(0)
  await expect(review).toBeHidden({ timeout: 60000 })
  if (showSeries) {
    const series = page.getByTestId('mobile-title-series-button')
    await expect(series).toBeVisible({ timeout: 60000 })
    if (!await page.locator('.mobile-shell__series-title').first().isVisible()) await series.click()
  }
}
