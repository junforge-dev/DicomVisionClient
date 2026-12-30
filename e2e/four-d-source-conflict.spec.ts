import { readFile, readdir } from 'node:fs/promises'
import { test, expect, type Page } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

for (const state of ['idle', 'playing', 'paused'] as const) {
  test(`a conflicting copy retires the ${state} 4D cycle and preserves the independent 2D view`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'Desktop series menu')
    await checkConflict(page, state)
  })
}

async function checkConflict(page: Page, state: 'idle' | 'playing' | 'paused'): Promise<void> {
  await page.goto('/?source=first#first')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /上传文件夹/ }).click()
  await (await chooser).setFiles(fixturePath('e2e-four-d-series'))
  const upload = page.waitForRequest('**/api/v1/dicom/upload')
  await confirmWebUpload(page)
  const first = page.getByText('4D E2E 0%', { exact: true }).first()
  await first.dblclick()
  const images = page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible')
  const active = page.locator('.viewer-tab-item--active[role=tab]')
  await expect(images).toHaveCount(1)
  const stackKey = await active.getAttribute('data-tab-key')
  await first.click({ button: 'right' })
  await page.getByTestId('series-context-4d').click()
  await expect(images).toHaveCount(3, { timeout: 15000 })
  const play = page.getByRole('button', { name: '4D 播放', exact: true })
  const pause = page.getByRole('button', { name: '暂停 4D 播放', exact: true })
  if (state !== 'idle') {
    await play.click()
    await expect(pause).toBeVisible({ timeout: 15000 })
    if (state === 'paused') {
      await pause.click()
      await expect(play).toBeVisible()
    }
  }
  const replacement = new FormData()
  const files = (await readdir(fixturePath('e2e-four-d-series', '1'))).filter(f => f.endsWith('.dcm')).sort()
  for (const name of files) {
    const bytes = await readFile(fixturePath('e2e-four-d-series', '1', name))
    // The phantom ends in uncompressed 16-bit pixels. Keep all UIDs and geometry.
    if (name === files.at(-1)) bytes.fill(0, bytes.length - 64 * 80 * 2)
    replacement.append('files', new Blob([bytes], { type: 'application/dicom' }), name)
    replacement.append('relativePaths', name)
  }
  // Simulate a second importer, without refreshing this page's cached manifest.
  const request = await upload
  const manifest = page.waitForResponse('**/api/v1/dicom/fourD/phases')
  const result = await page.request.post(request.url(), {
    headers: { 'X-DicomVision-Workspace-Id': request.headers()['x-dicomvision-workspace-id'] },
    multipart: replacement
  })
  expect(result.status()).toBe(200)
  // Registered sessions stop via a single socket event. A tab that has never
  // played must revalidate before it can start.
  if (state === 'idle') await play.click()
  expect((await (await manifest).json()).viewCapability.blockedCode).toBe('phase-source-conflict')
  await expect(page.getByTestId('view-unavailable-dialog')).toContainText('同一影像标识')
  await expect(page.getByTestId('view-unavailable-open-tab')).toHaveAttribute('href', new URL('/', page.url()).href)
  await page.getByTestId('view-unavailable-acknowledge').click()
  await expect(page.getByRole('button', { name: /^选择 4D 第/ })).toHaveCount(0)
  await expect(active).toHaveAttribute('data-tab-key', stackKey!)
  await expect(images).toHaveCount(1)
}
