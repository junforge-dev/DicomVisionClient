import { expect, test, type Page } from '@playwright/test'
import { originalSeriesFolder, replaceOriginalSeries } from './support/replaceOriginalSeries'
import { confirmWebUpload } from './web-upload'

const tileAPI = '**/api/v1/dicom/montage/tile?*'
const montage = (page: Page) => page.locator('.montage-view')
const tile = (page: Page) => montage(page).locator('[data-slice-index="2"]')
const star = (page: Page) => tile(page).getByRole('button', { name: 'Mark key slice' })

async function open(page: Page) {
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /English/ }).click()
  await page.getByRole('button', { name: 'Upload DICOM', exact: true }).click()
  const picker = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /Upload Folder/ }).click()
  await (await picker).setFiles(originalSeriesFolder)
  const [upload] = await Promise.all([
    page.waitForResponse('**/api/v1/dicom/upload'), confirmWebUpload(page)
  ])
  const series = (await upload.json()).seriesList[0]
  expect(series.dataVersion).toMatch(/^volume::[0-9a-f]{64}$/)
  await page.locator('.series-list-card').filter({ hasText: '4D E2E 0%' }).dblclick()
  await expect(page.locator('img.viewer-image-buffer--active:visible, canvas.viewer-numeric-slice:visible').first()).toBeVisible()
  const button = page.locator('.viewer-toolbar-dock__button[title*="Series Montage"]').first()
  const enter = async () => {
    await button.click()
    await expect(montage(page)).toBeVisible()
  }
  return { series, uploadReq: upload.request(), enter }
}

test.use({ serviceWorkers: 'block' })

test.beforeEach(async ({ isMobile, page }) => {
  test.skip(isMobile, 'The montage is a desktop layout')
  await page.setViewportSize({ width: 1440, height: 900 })
})

test('a peer replacing the ordered source before the first batch cannot leave a mixed montage', async ({ page }) => {
  const { enter, uploadReq, series } = await open(page)
  let resume!: () => void
  const wait = new Promise<void>(resolve => { resume = resolve })
  let queried = false
  await page.route(tileAPI, async route => {
    queried = true
    await wait
    await route.continue()
  })
  try {
    await enter()
    await expect.poll(() => queried).toBe(true)
    await expect(star(page)).toBeDisabled()
    await replaceOriginalSeries(page, uploadReq, series)
    resume()
    await expect(tile(page).locator('.montage-view__error')).toContainText('Source changed')
    await expect(montage(page).locator('img')).toHaveCount(0)
    await tile(page).press('Enter')
    await expect(montage(page)).toBeVisible()
    await expect(star(page)).toBeDisabled()
  } finally { resume() }
})

test('a server or proxy without source headers requests an update instead of looping on refresh', async ({ page }) => {
  const { enter } = await open(page)
  let requests = 0
  await page.route(tileAPI, route => { requests++; return route.continue() })
  await page.route('**/api/v1/dicom/montage/display-config?*', async route => {
    const response = await route.fetch()
    const headers = response.headers()
    expect(headers['x-dicomvision-data-version']).toBeTruthy()
    delete headers['x-dicomvision-data-version']
    await route.fulfill({ response, headers })
  })
  await enter()
  await expect(page.locator('.montage-view__config-error')).toContainText('Update the server')
  expect(requests).toBe(0)
})

for (const fault of ['missing', 'ordinal', 'corrupt']) {
  test('blocks ' + fault + ' tile output and accepts a verified retry', async ({ page }) => {
    const { enter, series } = await open(page)
    let tileRequests = 0
    await page.route(tileAPI, async route => {
      const index = new URL(route.request().url()).searchParams.get('sliceIndex')
      if (index !== '2') return route.continue()
      // Only the first response is faulty. A background re-fetch would hide Retry.
      tileRequests += 1
      if (tileRequests > 1) return route.continue()
      const response = await route.fetch()
      const headers = response.headers()
      expect(headers['x-dicomvision-data-version']).toBe(series.dataVersion)
      expect(headers['x-dicomvision-slice-index']).toBe(index)
      if (fault === 'missing') delete headers['x-dicomvision-data-version']
      if (fault === 'ordinal') headers['x-dicomvision-slice-index'] = '1'
      if (fault === 'corrupt') {
        delete headers['content-length']
        return route.fulfill({ response, headers, body: 'invalid' })
      }
      return route.fulfill({ response, headers })
    })
    await enter()
    await expect(tile(page).locator('.montage-view__error')).toBeVisible()
    await expect(star(page)).toBeDisabled()
    await expect(tile(page).locator('img')).toHaveCount(0)
    expect(tileRequests).toBe(1)
    await tile(page).getByRole('button', { name: 'Retry' }).click()
    await expect(star(page)).toBeEnabled()
    await expect(tile(page).locator('img')).toBeVisible()
    expect(await tile(page).locator('img').evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(256)
    await expect(montage(page).locator('.montage-view__error')).toHaveCount(0)
    expect(tileRequests).toBe(2)
  })
}
