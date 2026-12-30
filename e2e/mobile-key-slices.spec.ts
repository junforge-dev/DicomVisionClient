import { expect, test, type Page } from '@playwright/test'
import { originalSeriesFolder, replaceOriginalSeries } from './support/replaceOriginalSeries'
import { confirmWebUpload } from './web-upload'

const identityApi = '**/api/v1/dicom/slice-identity'
const slider = (page: Page) => page.getByTestId('mobile-slice-range')
const star = (page: Page) => page.getByTestId('mobile-toggle-star')
const favorite = (page: Page) => page.getByTestId('mobile-open-favorite-slice')

async function pick(page: Page, fraction: number) {
  const control = slider(page)
  const box = await control.boundingBox()
  if (!box) throw new Error('No visible slice slider')
  await control.tap({ position: { x: box.width * fraction, y: box.height / 2 } })
  const position = Number(await control.inputValue())
  await shown(page, position)
  return position
}

async function shown(page: Page, position: number) {
  await expect(slider(page)).toHaveValue(String(position))
  await expect(page.locator('.viewer-corner-block--topLeft')).toContainText('Im: ' + position + '/16')
  await expect(star(page)).toBeEnabled()
}

async function prepare(page: Page) {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/m')
  const picker = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await picker).setFiles(originalSeriesFolder)
  const [upload] = await Promise.all([
    page.waitForResponse('**/api/v1/dicom/upload'), confirmWebUpload(page)
  ])
  const series = (await upload.json()).seriesList[0]
  expect(series.dataVersion).toMatch(/^volume::[0-9a-f]{64}$/)
  await expect(slider(page)).toHaveAttribute('max', '16')
  await expect(star(page)).toBeEnabled()
  const marked = await pick(page, 0.68)
  await star(page).tap()
  await expect(star(page)).toHaveAttribute('aria-pressed', 'true')
  const current = await pick(page, 0.33)
  expect(current).toBeLessThan(marked)
  await expect(star(page)).toHaveAttribute('aria-pressed', 'false')
  await page.getByTestId('mobile-more-button').tap()
  await page.getByTestId('mobile-sheet-tab-favorites').tap()
  await expect(favorite(page)).toContainText(marked + ' / 16')
  return { current, marked, series, request: upload.request() }
}

test.beforeEach(({ isMobile }) => test.skip(!isMobile))

test('a touch bookmark returns to the same original after rotating the screen', async ({ page }) => {
  const { marked, series } = await prepare(page)
  await page.setViewportSize({ width: 568, height: 320 })
  const [check] = await Promise.all([page.waitForResponse(identityApi), favorite(page).tap()])
  expect(check.ok()).toBe(true)
  expect(check.request().postDataJSON()).toEqual({
    seriesId: series.seriesId, expectedDataVersion: series.dataVersion, index: marked - 1
  })
  const identity = await check.json()
  expect(identity.sopInstanceUid).toBeTruthy()
  expect(identity).toMatchObject({
    seriesId: series.seriesId, dataVersion: series.dataVersion, index: marked - 1, total: 16
  })
  await shown(page, marked)
  await expect(star(page)).toHaveAttribute('aria-pressed', 'true')
  await star(page).tap()
  await expect(star(page)).toHaveAttribute('aria-pressed', 'false')
})

test('a peer removing a slice does not turn a bookmark into a jump to a different original', async ({ page }) => {
  const { current, series, request } = await prepare(page)
  await replaceOriginalSeries(page, request, series)
  const [check] = await Promise.all([page.waitForResponse(identityApi), favorite(page).tap()])
  expect(check.status()).toBe(409)
  await expect(page.locator('.reading-status .notice-text')).toContainText(/无法核对关键切片|Could not verify this key slice/)
  await shown(page, current)
  await expect(star(page)).toHaveAttribute('aria-pressed', 'false')
})

// Only the fault-injection cases need the test router to own every network
// request. Normal reopening and the real peer update above keep the worker.
test.describe('controlled identity responses', () => {
  test.use({ serviceWorkers: 'block' })

  test('dismissing a pending bookmark allows ordinary scrolling without a late jump', async ({ page }) => {
    await prepare(page)
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    await page.route(identityApi, async route => {
      await pending
      await route.continue().catch(() => undefined)
    })
    const cancelled = page.waitForEvent('requestfailed', req => req.url().endsWith('/dicom/slice-identity'))
    await Promise.all([page.waitForRequest(identityApi), favorite(page).tap()])
    let latest: number
    try {
      await page.locator('.mobile-shell__sheet-close').tap()
      latest = await pick(page, 0.15)
    } finally { release() }
    await cancelled
    await shown(page, latest)
    await expect(star(page)).toHaveAttribute('aria-pressed', 'false')
  })

  for (const behavior of ['cancel', 'change plane', 'wrong identity']) {
    test('a delayed bookmark confirmation respects ' + behavior, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 568 })
      await page.goto('/m')
      const picker = page.waitForEvent('filechooser')
      await page.getByTestId('mobile-load-local').tap()
      await (await picker).setFiles(originalSeriesFolder)
      await confirmWebUpload(page)
      await expect(star(page)).toBeEnabled()
      const original = await pick(page, 0.33)
      let release!: () => void
      const pending = new Promise<void>(resolve => { release = resolve })
      let count = 0
      await page.route(identityApi, async route => {
        count++
        const response = await route.fetch()
        const json = await response.json()
        if (behavior === 'wrong identity') json.sopInstanceUid = '2.25.999999999'
        await pending
        await route.fulfill({ response, json })
      })
      const done = page.waitForResponse(identityApi)
      const before = await star(page).boundingBox()
      await star(page).tap()
      let current = original
      try {
        await expect(star(page)).toHaveAttribute('aria-busy', 'true')
        await expect(star(page)).toHaveAccessibleName(/取消|Cancel/)
        expect(await star(page).boundingBox()).toEqual(before)
        await expect(star(page)).toHaveAttribute('aria-pressed', 'false')
        if (behavior === 'cancel') await star(page).tap()
        if (behavior === 'change plane') current = await pick(page, 0.68)
      } finally { release() }
      const check = await done
      expect(check.ok()).toBe(true)
      expect(check.request().postDataJSON().index).toBe(original - 1)
      await expect(star(page)).toHaveAttribute('aria-busy', 'false')
      await expect(star(page)).toHaveAttribute('aria-pressed', 'false')
      expect(await star(page).boundingBox()).toEqual(before)
      if (behavior === 'wrong identity') {
        await expect(page.locator('.reading-status .notice-text')).toContainText(/未添加标记|Mark not added/)
      }
      await shown(page, current)
      await page.getByTestId('mobile-more-button').tap()
      await page.getByTestId('mobile-sheet-tab-favorites').tap()
      if (behavior === 'change plane') {
        expect(current).toBeGreaterThan(original)
        await expect(favorite(page)).toContainText(original + ' / 16')
        await page.getByTestId('mobile-remove-favorite-slice').tap()
      }
      await expect(page.getByTestId('mobile-favorites-empty')).toBeVisible()
      expect(count).toBe(1)
    })
  }
})
