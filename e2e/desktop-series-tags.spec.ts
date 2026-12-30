import { expect, test, type Page } from '@playwright/test'
import type { SeriesSummary } from '../src/shared/generated/backendApi'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

async function upload(page: Page, fixture = 'e2e-four-d-series'): Promise<SeriesSummary[]> {
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /上传文件夹/ }).click()
  await (await chooser).setFiles(fixturePath(fixture))
  const response = page.waitForResponse('**/api/v1/dicom/upload')
  await confirmWebUpload(page)
  return (await (await response).json()).seriesList
}

const tag = (page: Page) => page.getByRole('button', { name: '标签', exact: true })
const pixels = 'canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible'

async function checkTags(page: Page, series: SeriesSummary) {
  const [result] = await Promise.all([
    page.waitForResponse('**/api/v1/dicom/tags', { timeout: 8000 }),
    tag(page).click()
  ])
  expect(result.ok()).toBe(true)
  const description = page.locator('.tag-tree-row, .tag-row')
    .filter({ hasText: 'SeriesDescription' }).locator('.tag-tree-row__value, .tag-row__value')
  await description.scrollIntoViewIfNeeded({ timeout: 5000 })
  await page.screenshot({ path: test.info().outputPath('active-tags.png') })
  expect(result.request().postDataJSON().seriesId).toBe(series.seriesId)
  expect((await result.json()).seriesId).toBe(series.seriesId)
  await expect(description).toHaveText(series.seriesDescription!)
}

test('4D Tags waits for the requested phase and opens the displayed source', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop toolbar')
  const series = await upload(page)
  await page.getByText('4D E2E 0%', { exact: true }).first().click({ button: 'right' })
  await page.getByTestId('series-context-4d').click()
  await expect(page.locator(pixels)).toHaveCount(3)
  await expect(tag(page)).toBeEnabled()
  let release!: () => void
  const held = new Promise<void>(done => { release = done })
  await page.route('**/view/create', async route => {
    await held
    await route.continue()
  })
  const request = page.waitForRequest('**/view/create')
  const phase = page.getByRole('button', { name: /^选择 4D 第 2 帧/ })
  await phase.click()
  try {
    await request
    await expect.soft(tag(page)).toBeDisabled({ timeout: 1000 })
  } finally {
    release()
  }
  await expect(phase).toHaveAttribute('aria-current', 'true')
  await expect(page.getByRole('button', { name: '4D 播放', exact: true })).toBeEnabled()
  await expect(page.locator('.viewer-viewport[data-viewport-key^="mpr-"]:visible').filter({ hasText: '4D E2E 50%' })).toHaveCount(3)
  await checkTags(page, series.find(row => row.seriesDescription === '4D E2E 50%')!)
})

test('Compare Tags follows the active second pane', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop toolbar')
  const series = await upload(page)
  await page.getByText('4D E2E 0%', { exact: true }).first().click({ button: 'right' })
  await page.getByText('对比', { exact: true }).click()
  await page.locator('.series-compare-dialog__candidate').filter({ hasText: '4D E2E 50%' }).click()
  const pane = page.locator('.viewer-viewport[data-viewport-key="compare-b"]')
  await expect(pane.locator(pixels)).toBeVisible()
  await pane.click()
  await checkTags(page, series.find(row => row.seriesDescription === '4D E2E 50%')!)
})

for (const viewport of ['fusion-pet-ax', 'fusion-pet-cor-mip']) {
  test(`Fusion Tags follows the selected ${viewport} pane`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'Desktop toolbar')
    const series = await upload(page, 'e2e-gradient-fusion')
    await page.getByText('Fusion CT truth', { exact: true }).click({ button: 'right' })
    await page.getByTestId('series-context-petctfusion').click()
    const pane = page.locator(`.viewer-viewport[data-viewport-key="${viewport}"]`)
    await expect(pane.locator(pixels)).toBeVisible()
    const bounds = (await pane.boundingBox())!
    await pane.click({ position: { x: bounds.width * 0.36, y: bounds.height * 0.38 } })
    await expect(pane).toHaveAttribute('data-active-viewport', 'true')
    await checkTags(page, series.find(row => row.modality === 'PT')!)
  })
}
