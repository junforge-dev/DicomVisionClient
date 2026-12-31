import { expect, test } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { expectMobilePacs, mobileSourceActions } from './support/mobileSources'
import { confirmWebUpload } from './web-upload'

test('a closed mobile series can be reopened by touch or keyboard after rotation', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Needs mobile touch input')
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/m')
  const picker = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  const fixture = process.env.VITE_CLIENT_SLICE_RENDERING === '1' ? 'e2e-dicom-series' : 'e2e-mpr-series'
  await (await picker).setFiles(fixturePath(fixture))
  await confirmWebUpload(page)
  const image = page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible')
  await expect(image.first()).toBeVisible()
  await page.getByTestId('mobile-close-view-button').tap()
  const selector = page.getByTestId('mobile-series-selector')
  const stack = page.getByTestId('mobile-open-stack')
  await expect(selector).toBeVisible()
  await expect(selector).toHaveAccessibleName(/\S/)
  await expect(selector).toHaveAttribute('aria-expanded', 'false')
  await expect(image).toHaveCount(0)

  for (const [width, height] of [[320, 568], [844, 390], [390, 844]]) {
    await page.setViewportSize({ width, height })
    await expect(selector).toBeInViewport({ ratio: 0.99 })
    const bounds = (await selector.boundingBox())!
    expect(bounds.height).toBeGreaterThanOrEqual(44)
    expect(bounds.x).toBeGreaterThanOrEqual(0)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width)
    // Exercise each input method in both directions. Check the actual focus
    // before sending a key, so the driver cannot silently refocus a button.
    await selector.focus()
    await expect(selector).toBeFocused()
    await page.keyboard.press('Space')
    await expect(selector).toHaveAttribute('aria-expanded', 'true')
    await expect(stack).toBeVisible()
    await page.keyboard.press('Space')
    await expect(selector).toHaveAttribute('aria-expanded', 'false')
    await expect(selector).toBeFocused()
    await expect(stack).toHaveCount(0)
    await selector.tap()
    await expect(selector).toHaveAttribute('aria-expanded', 'true')
    await expect(stack).toBeVisible()
    const title = selector.locator('.mobile-shell__series-title')
    expect(await title.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true)
    await expect(image).toHaveCount(0)
    await selector.tap()
    await expect(selector).toHaveAttribute('aria-expanded', 'false')
    await expect(stack).toHaveCount(0)
    await expect(image).toHaveCount(0)
  }

  await selector.press('Enter')
  await expect(selector).toHaveAttribute('aria-expanded', 'true')
  await expect(stack).toBeInViewport({ ratio: 0.99 })
  await stack.tap()
  await expect(page.locator('.mobile-shell__sheet')).toBeHidden()
  await expect(image.first()).toBeVisible()
  await page.getByTestId('mobile-title-series-button').tap()
  await expect(selector).toHaveAttribute('aria-expanded', 'true')
  await expect(stack).toHaveAttribute('data-active', 'true')
})

test.describe('unavailable server sample', () => {
  // Keep the intercepted POST on the page across reloads, including in WebKit.
  test.use({ serviceWorkers: 'block' })

  test('the mobile home keeps actions reachable after a demo error and remembers the reader language', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'Needs mobile touch input')
    const requests: string[] = []
    page.on('request', request => {
      const path = new URL(request.url()).pathname
      if (request.method() === 'POST' && /\/dicom\/(upload|loadSample)$/.test(path)) requests.push(path)
    })
    let failures = 0
    await page.route('**/dicom/loadSample*', route => {
      if (route.request().method() !== 'POST') return route.continue()
      failures++
      return route.fulfill({ status: 400, json: { detail: 'No sample' } })
    })
    await page.setViewportSize({ width: 320, height: 568 })
    await page.goto('/m')
    const locale = page.getByTestId('mobile-home-locale')
    await expect(locale).toHaveAccessibleName('English')
    await locale.tap()
    const heading = page.getByRole('heading', { name: 'Open images', exact: true })
    await expect(heading).toBeVisible()
    await page.reload()
    await expect(heading).toBeVisible()
    await expect(locale).toHaveAccessibleName('中文')
    expect(requests).toEqual([])
    const actions = page.locator('.mobile-shell__source-actions button')
    await expect(actions).toHaveCount(mobileSourceActions.length)
    await expect(page.getByTestId('mobile-open-pacs')).toHaveCount(expectMobilePacs ? 1 : 0)
    await expect(actions.first()).toHaveClass(/mobile-shell__source-action--primary/)
    await expect(page.locator('.mobile-shell__source-action--primary')).toHaveCount(1)
    for (const [width, height] of [[568, 320], [320, 568]]) {
      await page.setViewportSize({ width, height })
      await expect(actions.last()).toBeInViewport({ ratio: 0.99 })
      await page.evaluate(async () => { await document.fonts.ready })
      const bounds = () => actions.evaluateAll(buttons => buttons.map(el => {
        const { x, y, width, height } = el.getBoundingClientRect()
        return { x, y, width, height }
      }))
      const before = await bounds()
      await page.getByTestId('mobile-load-demo').tap()
      const notice = page.locator('.mobile-shell__toast')
      await expect(notice).toHaveText(/Failed to load demo images/)
      const bar = (await notice.boundingBox())!
      const after = await bounds()
      for (const box of after) {
        expect(box.y + box.height).toBeLessThanOrEqual(bar.y)
        expect(box.height).toBeGreaterThanOrEqual(44)
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(width)
      }
      expect(after).toEqual(before)
      const dismiss = notice.getByRole('button', { name: 'Dismiss message' })
      await expect(dismiss).toBeVisible()
      await dismiss.tap()
      await expect(notice).toBeHidden()
    }
    expect(failures).toBe(2)
    expect(requests).toHaveLength(2)
    await locale.tap()
    await expect(page.getByRole('heading', { name: '打开影像' })).toBeVisible()
  })
})
