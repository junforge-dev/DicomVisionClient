import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'

// On WebKit a folder choice can wait indefinitely for the input event even after
// change opened the review. These flat fixtures exercise the images, not folders.
export async function pickSeriesFiles(page: Page, directory: string, count: number, mobile: boolean) {
  const entries = await readdir(directory, { withFileTypes: true })
  expect(entries).toHaveLength(count)
  expect(entries.every(item => item.isFile() && item.name.endsWith('.dcm'))).toBe(true)
  await pickDicomFiles(page, entries.map(item => join(directory, item.name)).sort(), mobile)
}

// Select exact members for fixtures that also contain a SEG in a second folder.
export async function pickDicomFiles(page: Page, files: string[], mobile: boolean) {
  const picker = page.waitForEvent('filechooser')
  if (mobile) await page.getByTestId('mobile-load-files').tap()
  else await page.getByRole('button', { name: /^上传文件 / }).click()
  await (await picker).setFiles(files)
  const review = page.getByTestId('web-upload-review')
  await expect(review.getByText(new RegExp('^' + files.length + ' (个文件|files)'))).toBeVisible()
}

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
