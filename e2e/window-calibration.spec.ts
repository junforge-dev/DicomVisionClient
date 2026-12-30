import { expect, test, type Page } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

async function upload(page: Page, mobile: boolean) {
  await page.goto(mobile ? '/m' : '/')
  if (!mobile) {
    await page.locator('.app-initial-locale').getByRole('button', { name: /English/ }).click()
    await page.getByRole('button', { name: 'Upload DICOM', exact: true }).click()
  }
  const picker = page.waitForEvent('filechooser')
  if (mobile) await page.getByTestId('mobile-load-local').tap()
  else await page.getByRole('button', { name: /Upload Folder/ }).click()
  await (await picker).setFiles(fixturePath('e2e-window-series'))
  await confirmWebUpload(page)
}

async function expectWindows(page: Page, a: string, b: string) {
  await expect(page.locator('.viewer-corner-overlay:visible')).toContainText(['W: ' + a, 'W: ' + b])
}

const lung = '1500 L: -600'
const source = '256 L: 128'
const different = '700 L: 1152'
const compatible = '420 L: 66'

for (const mode of ['Compare', 'Layout']) {
  test(mode + ' links only calibrated windows and restores independent original windows', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Desktop dock')
    await upload(page, false)
    const card = (label: string) => page.locator('.series-list-card').filter({ hasText: label }).first()
    const a = card('Linked A').locator('> button').first()
    const panes = page.locator(mode === 'Layout' ? '.layout-view__slot' : '.compare-stack-pane__body')
    if (mode === 'Layout') {
      await a.dblclick()
      await expect(page.locator('.viewer-corner-overlay:visible')).toContainText('W: ' + source)
      await page.getByTitle('Layout options', { exact: true }).click()
      await page.locator('.layout-preset-button[title="1 x 2"]').click()
      await expect(panes).toHaveCount(2)
      await card('Linked B').dragTo(panes.last())
    } else {
      await a.click({ button: 'right' })
      await page.getByText('Compare', { exact: true }).click()
      await page.locator('.series-compare-dialog__candidate').filter({ hasText: 'Linked B' }).click()
    }
    await expectWindows(page, source, different)
    await panes.first().click()
    await page.getByTitle('Sync options', { exact: true }).click()
    const sync = page.getByRole('checkbox').filter({ hasText: 'Window' }).first()
    if (mode === 'Layout') await sync.press('Space')
    await expect(sync).toBeChecked()
    await page.getByTitle('Window options', { exact: true }).click()
    const preset = page.locator('button:visible').filter({ hasText: /Lung/ }).first()
    const reset = page.getByTestId('viewer-toolbar-dock-window-window-reset')
    await preset.press('Space')
    await expectWindows(page, lung, different)
    await reset.click()
    await expectWindows(page, source, different)
    const layer = page.locator(mode === 'Layout' ? '.layout-view__slice-slider:visible' : '.compare-stack-slider:visible').last()
    await layer.press('Home')
    await expectWindows(page, source, compatible)
    await panes.first().click()
    await preset.press('Space')
    await expectWindows(page, lung, lung)
    const width = page.locator('.viewer-toolbar-dock-panel-content__custom-window-field input').first()
    await expect(width).toHaveValue('1500')
    await width.fill('480')
    await panes.last().click()
    await expect(panes.last().locator('[data-active-viewport="true"]')).toHaveCount(1)
    await expect(width).toHaveValue('1500')
    await reset.click()
    await expectWindows(page, source, compatible)
    await layer.press('End')
    await expectWindows(page, source, different)
    await panes.first().click()
    await preset.press('Space')
    await expectWindows(page, lung, different)
  })
}

test('switching tabs during a window drag preserves both images and allows saving immediately', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop tab strip')
  await upload(page, false)
  const corners = page.locator('.viewer-corner-overlay:visible')
  const open = async (name: string, window: string) => {
    await page.locator('.series-list-card').filter({ hasText: name }).locator('> button').first().dblclick()
    await expect(corners).toContainText('W: ' + window)
  }
  await open('Linked B', different)
  await open('Linked A', source)
  await page.getByTitle('Window options', { exact: true }).click()
  await page.locator('button:visible').filter({ hasText: /Lung/ }).first().press('Space')
  await expect(corners).toContainText('W: ' + lung)
  const box = await page.locator('[data-active-viewport="true"]').first().boundingBox()
  if (!box) throw new Error('No active 2D image')
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 25, y + 20, { steps: 6 })
  const draggedWindow = /(?:W:|WW)\s+1550\s+(?:L:|WL)\s+-640/
  await expect(corners).toContainText(draggedWindow)
  const tabs = page.getByRole('tablist').getByRole('tab')
  await expect(tabs).toHaveCount(2)
  const changeTab = async (name: string) => {
    const tab = tabs.filter({ hasText: name })
    await tab.focus()
    await page.keyboard.press('Enter')
    await expect(tab).toHaveAttribute('aria-selected', 'true')
  }
  await changeTab('Linked B')
  await expect(corners).toContainText('Linked B')
  await page.mouse.up()
  await expect(corners).toContainText('W: ' + different)
  await changeTab('Linked A')
  await expect(corners).toContainText('Linked A')
  await expect(corners).toContainText(draggedWindow)
  if (process.env.VITE_CLIENT_SLICE_RENDERING === '1') {
    const [document] = await Promise.all([
      page.waitForEvent('download'), page.getByTestId('workspace-file-save').click()
    ])
    const data = await document.createReadStream()
    const bytes: Buffer[] = []
    for await (const chunk of data) bytes.push(chunk)
    const saved = JSON.parse(Buffer.concat(bytes).toString('utf-8'))
    expect(saved.tabs).toHaveLength(2)
    expect(saved.tabs[saved.active].display).toMatchObject({ width: 1550, center: -640 })
    expect(saved.tabs[1 - saved.active].display).toMatchObject({ width: 700, center: 1152 })
  }
})

test('phone comparison applies the current calibration after a layer and orientation change', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Mobile comparison')
  await page.setViewportSize({ width: 320, height: 568 })
  await upload(page, true)
  const mobile = (key: string) => page.getByTestId('mobile-' + key)
  const a = mobile('series-selector').filter({ hasText: 'Linked A' }).first()
  await expect(a).toBeVisible()
  if (await a.getAttribute('aria-expanded') !== 'true') await a.tap()
  await mobile('open-compare').tap()
  await mobile('compare-target').filter({ hasText: 'Linked B' }).tap()
  await expectWindows(page, source, different)
  await mobile('more-button').tap()
  await mobile('sheet-tab-compare').tap()
  const windowSync = mobile('compare-sync').filter({ hasText: /verified scales|标定一致/ })
  await expect(windowSync).toBeChecked()
  await page.locator('.mobile-shell__sheet-close').tap()
  const openWindow = async () => {
    if (!await mobile('sheet-tab-window').isVisible()) await mobile('more-button').tap()
    await mobile('sheet-tab-window').tap()
  }
  const apply = async () => {
    await openWindow()
    await mobile('window-preset').first().tap()
  }
  await apply()
  await expectWindows(page, lung, different)
  await openWindow()
  await mobile('window-reset').tap()
  await expectWindows(page, source, different)
  await page.locator('.mobile-shell__sheet-close').tap()
  await page.setViewportSize({ width: 568, height: 320 })
  await mobile('slice-range').press('Home')
  await expectWindows(page, source, compatible)
  await apply()
  await expectWindows(page, lung, lung)
})

test('zoom ticks track the fitted image and reach the full scale range', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop zoom dock')
  await upload(page, false)
  await page.locator('.series-list-card').filter({ hasText: 'Linked A' }).locator('> button').first().dblclick()
  const corners = page.locator('.viewer-corner-overlay:visible')
  await expect(corners).toContainText('W: ' + source)
  await page.getByTitle('Zoom options', { exact: true }).click()
  const dock = page.getByTestId('viewer-toolbar-dock-zoom-control')
  const slider = page.getByTestId('viewer-toolbar-dock-zoom-slider')
  const ruler = page.locator('[data-png-scale]:visible')
  async function pixelsPerMm() {
    if (await ruler.count() !== 1) return 0
    return ruler.evaluate((el) => {
      const label = el.querySelector('[data-png-scale-label]')?.textContent?.trim().toLowerCase() ?? ''
      const mm = Number.parseFloat(label) * (label.endsWith('cm') ? 10 : 1)
      return mm > 0 ? el.getBoundingClientRect().width / mm : 0
    })
  }
  await expect(corners).toContainText(/Zoom:\s*1(?:\.0+)?x/)
  await expect(slider).toHaveValue('1')
  await expect.poll(pixelsPerMm).toBeGreaterThan(0)
  const base = await pixelsPerMm()
  const low = Number(await slider.getAttribute('min'))
  const high = Number(await slider.getAttribute('max'))
  // The bitmap transform stores absolute canvas scale; numeric planes are
  // already fit-relative. Both controls must still reach both wire limits.
  expect(high / low).toBeCloseTo(64 / .01, 6)
  expect(high).toBeGreaterThanOrEqual(4)
  async function checkScale(zoom: number) {
    await expect.poll(async () => Number(await slider.inputValue())).toBeCloseTo(zoom, 6)
    await expect.poll(async () => {
      const text = await corners.textContent()
      return Number(text?.match(/Zoom:\s*([.\d]+)x/)?.[1])
    }).toBeCloseTo(zoom, zoom < .01 ? 4 : 2)
    if (zoom >= .1) {
      await expect.poll(async () => Math.abs((await pixelsPerMm()) / base / zoom - 1)).toBeLessThan(.025)
    }
  }
  for (const zoom of [2, high < 10 ? 4 : 5, 1, 10, 20, 40, 64, 10].filter(zoom => zoom <= high)) {
    await dock.getByRole('radio', { name: zoom + 'x', exact: true }).click()
    await checkScale(zoom)
  }
  await slider.press('End')
  await checkScale(high)
  await slider.press('Home')
  await checkScale(low)
  await dock.getByRole('radio', { name: '1x', exact: true }).click()
  await checkScale(1)
})
