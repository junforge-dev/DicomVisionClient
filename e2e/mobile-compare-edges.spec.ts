import { expect, test, type Locator } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

async function checkOverlays(panes: Locator) {
  return panes.evaluateAll(elements => elements.map(pane => {
    const boxes = Array.from(pane.querySelectorAll('.viewer-orientation-label, .viewer-corner-line'))
      .filter(el => el.textContent?.trim() && el.getBoundingClientRect().width && getComputedStyle(el).visibility === 'visible')
      .map(el => {
        const rect = el.getBoundingClientRect()
        const text = document.createRange()
        text.selectNodeContents(el)
        const ink = text.getBoundingClientRect()
        return {
          text: el.textContent!.trim(),
          group: el.closest('.viewer-corner-block'),
          left: Math.max(rect.left, ink.left), top: Math.max(rect.top, ink.top),
          right: Math.min(rect.right, ink.right), bottom: Math.min(rect.bottom, ink.bottom)
        }
      })
    const collisions: string[] = []
    for (const [index, a] of boxes.entries()) {
      for (const b of boxes.slice(index + 1)) {
        if (a.group && a.group === b.group) continue
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
          Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5) {
          collisions.push(a.text + ' / ' + b.text)
        }
      }
    }
    return {
      directions: boxes.filter(box => !box.group).map(box => box.text).sort().join(''),
      corners: new Set(boxes.map(box => box.group).filter(Boolean)).size,
      collisions
    }
  }))
}

test('mobile comparison keeps the selected source and readable edge markers in short panes', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Uses touch input and mobile navigation')
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/m')
  const picker = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await picker).setFiles(fixturePath('e2e-compare-series'))
  await confirmWebUpload(page)
  const image = page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible')
  await expect(image.first()).toBeVisible()
  const openRow = async (name: string) => {
    if (!await page.locator('.mobile-shell__sheet').isVisible()) {
      await page.getByTestId('mobile-title-series-button').tap()
    }
    const row = page.getByTestId('mobile-series-selector').filter({ hasText: name })
    await expect(row).toBeVisible()
    if (await row.getAttribute('aria-expanded') !== 'true') await row.tap()
  }
  // Open both stacks so selecting A for comparison has to reactivate a cached tab.
  const selected: string[] = []
  for (const title of ['Comparison A', 'Comparison B']) {
    await openRow(title)
    await page.getByTestId('mobile-open-stack').tap()
    await expect(page.locator('.mobile-shell__sheet')).toBeHidden()
    await expect(page.locator('.viewer-corner-block--topLeft')).toContainText(title)
    const heading = page.locator('.mobile-shell__title')
    await expect(heading).toHaveText(/^\[\d+\] Synthetic\^Truth · 2D$/)
    selected.push((await heading.innerText()).split(' · ')[0])
    await expect(image.first()).toBeVisible()
  }
  await openRow('Comparison A')
  await page.getByTestId('mobile-open-compare').tap()
  await page.getByTestId('mobile-compare-target').filter({ hasText: 'Comparison B' }).tap()
  await expect(page.locator('.mobile-compare-viewport__pane .viewer-corner-block--topLeft'))
    .toContainText(['Comparison A', 'Comparison B'])
  const headers = page.locator('.mobile-compare-viewport__title')
  expect(new Set(selected).size).toBe(2)
  await expect(headers).toHaveText(selected)
  const panes = page.locator('.mobile-compare-viewport__pane')
  const readable = { directions: 'ALPR', corners: 4, collisions: [] }
  for (const [width, height] of [[320, 568], [568, 320], [320, 480], [512, 512], [390, 844]]) {
    await page.setViewportSize({ width, height })
    await expect(image).toHaveCount(2)
    // A pointer can probe an image in a touch layout. Check the populated
    // readout as well as the permanent markers in the other pane.
    const pane = panes.first()
    const rect = await pane.locator('.viewer-viewport').boundingBox()
    if (!rect) throw new Error('Missing comparison viewport')
    await page.mouse.move(rect.x + rect.width * 0.46, rect.y + rect.height / 2)
    const reading = pane.locator('.viewer-corner-line--coordinates')
    await expect(reading).toHaveText(/X:\s*\d+\s+Y:\s*\d+.*HU/i)
    await expect.poll(() => reading.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await expect.poll(() => checkOverlays(panes), { message: `Compare ${width} × ${height}` })
      .toEqual([readable, readable])
  }
})
