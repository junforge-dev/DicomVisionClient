import { expect, test, type Page } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

async function announce(page: Page, message: string, durationMs = 0) {
  await page.evaluate(detail => window.dispatchEvent(
    new CustomEvent('dicomvision:status-toast', { detail })
  ), { tone: 'warning', message, durationMs })
}

function layout(page: Page) {
  return page.evaluate(() => {
    const elements = document.querySelectorAll(
      '.mobile-shell__viewer, .mobile-shell__toolbar, .mobile-shell__tool, ' +
      '.mobile-shell__slice-panel input, .mobile-shell__slice-panel button'
    )
    return Array.from(elements, element => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return { x, y, width, height }
    })
  })
}

test('reading notices leave the image, tools and slider usable in either orientation', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Uses touch input and mobile navigation')
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/m')
  const picker = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  const fixture = process.env.VITE_CLIENT_SLICE_RENDERING === '1' ? 'e2e-dicom-series' : 'e2e-mpr-series'
  await (await picker).setFiles(fixturePath(fixture))
  await confirmWebUpload(page)
  const slider = page.getByTestId('mobile-slice-range')
  const notice = page.locator('.mobile-shell__toast')
  const details = page.locator('.reading-status dialog[open]')
  const dismiss = page.locator('.mobile-shell__toast-close')
  const showText = page.locator('.reading-status .notice-text')
  const title = page.getByTestId('mobile-title-series-button')
  await expect(slider).toBeVisible()
  await expect(page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  const value = await slider.inputValue()

  for (const [width, height] of [[320, 568], [568, 320]]) {
    await page.setViewportSize({ width, height })
    await expect.poll(() => page.locator('.mobile-shell__viewer').evaluate(
      e => e.getBoundingClientRect().width === innerWidth
    )).toBe(width < height)
    const before = await layout(page)
    const message = 'This slice could not be loaded. Review the selected series before continuing.'
    await announce(page, message)
    await expect(notice).toHaveText(message)
    expect(await layout(page)).toEqual(before)
    const covered = await page.locator('.mobile-shell__tool, .mobile-shell__slice-panel input, .mobile-shell__slice-panel button')
      .evaluateAll(nodes => nodes.filter(node => {
        const r = node.getBoundingClientRect()
        return r.width && r.height && !node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      }).map(node => node.getAttribute('data-testid')))
    expect(covered).toEqual([])
    await showText.tap()
    await expect(details.locator('p')).toHaveText(message)
    await announce(page, 'New notice')
    await details.getByRole('button').tap()
    await expect(notice).toHaveText('New notice')
    await dismiss.tap()
    await expect(notice).toBeHidden()
    expect(await layout(page)).toEqual(before)
    await expect(slider).toHaveValue(value)
  }

  // The landscape series panel covers the page header.
  await title.tap()
  const sheet = page.locator('.mobile-shell__sheet')
  await expect(sheet).toBeVisible()
  await announce(page, 'Series selection was not changed')
  await expect(sheet.locator('.mobile-shell__toast')).toHaveCount(1)
  await dismiss.tap()
  await expect(sheet).toBeVisible()
  await expect(notice).toBeHidden()
  expect(errors).toEqual([])
})

test('after closing a mobile view, export and recovery notices keep both actions accessible', async ({ page, isMobile }) => {
  test.skip(!isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1', 'Mobile numeric CSV export')
  await page.goto('/m')
  const picker = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await picker).setFiles(fixturePath('e2e-four-d-series', '0'))
  await confirmWebUpload(page)
  const canvas = page.locator('canvas.viewer-numeric-slice').first()
  await expect(canvas).toBeVisible()
  await page.getByTestId('mobile-tool-measure').tap()
  await page.getByTestId('mobile-tool-measure-rect').tap()
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + box.width * .4, box.y + box.height * .45)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * .6, box.y + box.height * .55, { steps: 6 })
  await page.mouse.up()
  await expect(page.locator('[data-measurement-label]:visible')).toHaveCount(1)
  await page.getByTestId('mobile-inline-tool-back').tap()
  await page.getByTestId('mobile-more-button').tap()
  await page.getByTestId('mobile-sheet-tab-export').tap()
  await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('mobile-export-format').filter({ hasText: /CSV/ }).tap()
  ])
  const closeSheet = page.locator('.mobile-shell__sheet-close')
  if (await closeSheet.isVisible()) await closeSheet.tap()
  await page.getByTestId('mobile-close-view-button').tap()
  await expect(page.getByTestId('mobile-series-selector').first()).toBeVisible()
  await closeSheet.tap()
  await announce(page, 'The previous view is no longer available. Reopen it from the series list.')
  const warning = page.locator('.mobile-shell__toast')
  const dismissExport = page.getByRole('button', { name: /关闭导出提示|Close export notification/ })
  await expect(dismissExport).toBeVisible()
  for (const [width, height] of [[320, 568], [568, 320]]) {
    await page.setViewportSize({ width, height })
    const notices = page.locator('.mobile-shell__notices')
    await expect(notices).toBeInViewport({ ratio: .99 })
    const exportBox = (await notices.locator('.mobile-shell__export-notice').boundingBox())!
    const alert = (await warning.boundingBox())!
    expect(alert.x + alert.width <= exportBox.x || alert.y + alert.height <= exportBox.y).toBe(true)
    const blocked = await page.locator('.mobile-shell__source-action, .mobile-shell__notices button')
      .evaluateAll(nodes => nodes.filter(node => {
        const r = node.getBoundingClientRect()
        return !node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      }).map(node => node.getAttribute('data-testid') || node.getAttribute('aria-label')))
    expect(blocked).toEqual([])
  }
  await warning.getByRole('button').tap()
  await expect(warning).toHaveCount(0)
  await dismissExport.tap()
  await expect(dismissExport).toHaveCount(0)
})
