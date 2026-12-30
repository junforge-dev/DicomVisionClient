import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

test('MPR sidecars retain physical regions and require a matching source or explicit legacy review', async ({page, isMobile}, info) => {
  await page.goto(isMobile ? '/m' : '/')
  if (!isMobile) {
    await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
    await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  }
  const chooser = page.waitForEvent('filechooser')
  await (isMobile ? page.getByTestId('mobile-load-local') : page.getByRole('button', { name: /上传文件夹/ })).click()
  await (await chooser).setFiles(fixturePath('e2e-mpr-sr-series'))
  await confirmWebUpload(page)
  if (isMobile) {
    await page.getByTestId('mobile-title-series-button').click()
    await page.getByTestId('mobile-open-mpr').click()
  } else {
    await page.locator('.series-list-card > button').first().dblclick()
    await page.getByRole('button', { name: 'MPR', exact: true }).click()
  }
  const pane = isMobile ? page.getByTestId('mobile-mpr-primary') : page.locator('[data-viewport-key="mpr-ax"]').first()
  await expect(pane.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()).toBeVisible()
  if (isMobile) {
    await page.getByTestId('mobile-more-button').click()
    await page.getByTestId('mobile-sheet-tab-segmentation').click()
  } else {
    await page.getByTitle('阈值分割 选项', { exact: true }).click()
  }

  const centerWorld = [54.4, -15, 100.2]
  const legacy = {
    kind: 'dicomvision.mpr-segmentation', version: 1,
    items: {
      thresholdRegions: [{
        id: 'test', label: 'threshold', enabled: true, color: '#aa00aa',
        thresholdMode: 'hu', thresholdHu: 42, thresholdPercentile: 80, componentMode: 'all',
        box: {
          centerWorld, rowWorld: [1, 0, 0], colWorld: [0, 1, 0], normalWorld: [0, 0, 1],
          widthMm: 10, heightMm: 8, depthMm: 5, sourceViewport: 'mpr-ax'
        }
      }],
      voiSpheres: [{ id: 'sph', label: 'sphere', enabled: true, centerWorld, radiusMm: 4, color: '#00aaaa' }]
    }
  }
  let reviewed = 0
  page.on('dialog', async dialog => {
    expect(dialog.type()).toBe('confirm')
    expect(dialog.message()).toMatch(/旧版分割文件|older file/i)
    reviewed++
    if (reviewed === 1) await dialog.dismiss()
    else await dialog.accept()
  })
  async function load(payload: object) {
    const file = page.waitForEvent('filechooser', { timeout: 5000 })
    await page.getByTestId('mpr-segmentation-import').click()
    await (await file).setFiles({
      name: 'test.dvsseg.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload))
    })
  }
  const row = page.getByTestId('mpr-threshold-select-test')
  await load(legacy)
  await expect.poll(() => reviewed).toBe(1)
  await expect(row).toHaveCount(0)
  await load(legacy)
  await expect(row).toBeVisible()
  expect(reviewed).toBe(2)
  // The row can appear before the first processing notification. Verify the
  // synthetic region has been sampled on the displayed volume before export.
  const metrics = page.getByTestId('mpr-threshold-metrics-test')
  await expect(metrics.getByText('68.00', { exact: true })).toBeVisible()
  await expect(metrics.getByText('385', { exact: true })).toBeVisible()
  await expect(page.getByTestId('mpr-segmentation-processing')).toHaveCSS('opacity', '0')
  await page.getByTestId('mpr-segmentation-export').click()
  const download = page.waitForEvent('download')
  await page.getByTestId('mpr-segmentation-export-confirm-submit').click()
  const file = info.outputPath('saved.dvsseg.json')
  await (await download).saveAs(file)
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  expect(saved.source.dataVersion).toMatch(/^volume::[a-f0-9]{64}$/)
  expect(saved.source.seriesId).toBeTruthy()
  expect(saved.items.thresholdRegions[0]).toMatchObject({
    componentMode: 'all', thresholdHu: 42, box: { centerWorld }
  })
  expect(saved.items.voiSpheres[0]).toMatchObject({ centerWorld, radiusMm: 4 })
  const duplicate = page.getByTestId('mpr-threshold-select-test-2')
  await load({ ...saved, source: { ...saved.source, dataVersion: 'volume::' + 'f'.repeat(64) } })
  await expect(page.getByText(/无法确认分割文件来源|Cannot verify the segmentation/i).first()).toBeVisible()
  await expect(duplicate).toHaveCount(0)
  await load({ ...saved, source: { ...saved.source, seriesId: 'new-registration' } })
  await expect(duplicate).toBeVisible()
  expect(reviewed).toBe(2)
})
