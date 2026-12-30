import { execFileSync } from 'node:child_process'
import { expect, test } from '@playwright/test'
import { serverPython, serverRoot } from './support/checkoutPaths'
import { confirmWebUpload } from './web-upload'

test('scrolling resamples a stationary pointer and retains manual windows only within one unit', async ({ page, isMobile }, info) => {
  const source = info.outputPath('mixed-unit-ct')
  execFileSync(serverPython, ['-c', `
import sys
from pathlib import Path
import numpy as np
from pydicom import dcmread
from tests.support.dicom_phantoms import write_ct_series

planes = np.broadcast_to(np.array([111, 124, 1135], dtype=np.int16)[:, None, None], (3, 48, 64))
for index, path in enumerate(write_ct_series(Path(sys.argv[1]), planes.copy()).paths):
    ds = dcmread(path)
    ds.RescaleSlope, ds.RescaleIntercept = 1, 0
    ds.RescaleType = 'HU' if index < 2 else 'Bq/ml'
    ds.WindowWidth, ds.WindowCenter = (256, 128) if index < 2 else (700, 1152)
    ds.save_as(path, enforce_file_format=True)
`, source], { cwd: serverRoot })

  await page.goto(isMobile ? '/m' : '/')
  if (!isMobile) {
    await page.locator('.app-initial-locale').getByRole('button', { name: /English/ }).click()
    await page.getByRole('button', { name: 'Upload DICOM', exact: true }).click()
  }
  const chooser = page.waitForEvent('filechooser')
  await (isMobile ? page.getByTestId('mobile-load-local') : page.getByRole('button', { name: /Upload Folder/ })).click()
  await (await chooser).setFiles(source)
  await confirmWebUpload(page)
  if (!isMobile) await page.locator('.series-list-card > button').first().dblclick()

  const image = page.locator('img.viewer-image-buffer--active:visible,canvas.viewer-numeric-slice:visible').first()
  const overlay = page.locator('.viewer-corner-overlay:visible').first()
  const slider = isMobile ? page.getByTestId('mobile-slice-range') : page.locator('.stack-slice-slider:visible').first()
  await expect(image).toBeVisible()
  await expect(overlay).toContainText('W: 256 L: 128')
  if (isMobile) await page.getByTestId('mobile-tool-window').click()
  const bounds = (await image.boundingBox())!
  const x = bounds.x + bounds.width * .42, y = bounds.y + bounds.height * .47
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 42, y - 22, { steps: 6 })
  await page.mouse.up()
  await page.mouse.move(x, y)
  await expect(overlay).not.toContainText('W: 256 L: 128')
  await expect(overlay).toContainText(/124(?:\.0+)? HU/)
  const adjusted = (await overlay.innerText()).match(/W: [\d.]+ L: [\d.]+/)?.[0]
  expect(adjusted).toBeTruthy()

  // Leave the pointer in place while navigating, including a cached return.
  await slider.press('Home')
  await expect(overlay).toContainText(/111(?:\.0+)? HU/)
  await expect(overlay).toContainText(adjusted!)
  await slider.press('End')
  await expect(overlay).toContainText(/1135(?:\.0+)? Bq\/ml/)
  await expect(overlay).toContainText('W: 700 L: 1152')
  await slider.press('ArrowLeft')
  await expect(overlay).toContainText(/124(?:\.0+)? HU/)
  await expect(overlay).toContainText('W: 256 L: 128')
  await page.mouse.move(1, 1)
  await slider.press('Home')
  await expect(overlay).toContainText('Im: 1/3')
  await expect(overlay).not.toContainText(/X:\s*\d+\s+Y:/)
})
