import { readdir } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

test('mobile probe reads the painted original and clears on navigation and rotation', async ({ page, isMobile }) => {
  test.skip(!isMobile)
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/m')
  // Playwright can miss WebKit's directory input event even when the review dialog is open.
  const phase = ['e2e-four-d-series', '0']
  const files = (await readdir(fixturePath(...phase))).filter(name => name.endsWith('.dcm')).sort()
  expect(files).toHaveLength(16)
  const picker = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-files').tap()
  await (await picker).setFiles(files.map(name => fixturePath(...phase, name)))
  await confirmWebUpload(page)
  const slider = page.getByTestId('mobile-slice-range')
  const image = page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()
  await expect(slider).toHaveAttribute('max', '16')
  await page.getByTestId('mobile-more-button').tap()
  const tool = page.getByTestId('mobile-tool-probe')
  await expect(tool).toBeInViewport({ ratio: .99 })
  await tool.tap()
  const value = page.getByTestId('mobile-probe-value')
  const marker = page.getByTestId('mobile-probe-point')
  const sample = /X:\s*(\d+)\s+Y:\s*(\d+)\s+(-?[\d.]+)\s+HU/
  const read = async () => {
    const layer = Number(await slider.inputValue())
    await expect(page.locator('.viewer-corner-block--topLeft')).toContainText('Im: ' + layer + '/16')
    const bounds = (await image.boundingBox())!
    await page.touchscreen.tap(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
    await expect(value).toHaveText(sample)
    await expect(marker).toBeVisible()
    await expect(marker).toHaveCSS('pointer-events', 'none')
    const dot = (await marker.boundingBox())!
    expect(Math.abs(dot.x + dot.width / 2 - bounds.x - bounds.width / 2)).toBeLessThanOrEqual(1)
    expect(Math.abs(dot.y + dot.height / 2 - bounds.y - bounds.height / 2)).toBeLessThanOrEqual(1)
    const [x, y, hu] = sample.exec((await value.textContent())!)!.slice(1).map(Number)
    expect(Math.abs(x - 40.5)).toBeLessThanOrEqual(1)
    expect(Math.abs(y - 32.5)).toBeLessThanOrEqual(1)
    // The middle of the 0% phase in prepare-numeric-fixture.py.
    expect(hu).toBe((x - 1) * 3 + (y - 1) * 2 + (layer - 1) * 4 - 200)
    return layer
  }
  const previous = await read()
  const rect = (await slider.boundingBox())!
  await slider.tap({ position: { x: previous > 8 ? 3 : rect.width - 3, y: rect.height / 2 } })
  await expect(value).not.toHaveText(sample)
  await expect(slider).not.toHaveValue(String(previous))
  await expect(marker).toHaveCount(0)
  await read()
  await page.setViewportSize({ width: 568, height: 320 })
  await expect(value).not.toHaveText(sample)
  await expect(marker).toHaveCount(0)
  await page.getByTestId('mobile-probe-exit').tap()
  await expect(value).toHaveCount(0)
})
