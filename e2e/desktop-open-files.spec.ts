import { _electron as electron, expect, test } from '@playwright/test'
import { resolve } from 'node:path'
import { fixturePath } from './support/fixturePath'

// Run against a fresh "npm run build" with DICOM_VISION_E2E_DESKTOP_ROOT=. and --project=web-chrome.
const desktop = process.env.DICOM_VISION_E2E_DESKTOP_ROOT
test.skip(!desktop || process.env.VITE_CLIENT_SLICE_RENDERING !== '1', 'Requires a numeric Electron build.')

test('desktop opens the launch file and accumulates subsequent OS file events in the same Stack', async ({ isMobile }) => {
  test.skip(isMobile, 'Electron desktop only.')
  const folder = fixturePath('e2e-dicom-series')
  const file = (index: number) => resolve(folder, 'IM' + String(index).padStart(4, '0') + '.dcm')
  const app = await electron.launch({
    args: [resolve(desktop!), file(1)],
    env: {
      ...process.env,
      ELECTRON_RENDERER_URL: '',
      DICOM_VISION_SERVER_ORIGIN: 'http://127.0.0.1:' + (process.env.DICOM_VISION_E2E_BACKEND_PORT ?? 18080),
      DICOM_VISION_USER_DATA_DIR: fixturePath('desktop-profile')
    }
  })
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
    async function expectStack(total: number) {
      const series = page.locator('.series-list-card')
      await expect(series).toHaveCount(1)
      await expect(series).toContainText(new RegExp('80x64\\s*\\|\\s*' + total + '(?![0-9])'))
      await expect(page.locator('canvas.viewer-numeric-slice')).toBeVisible()
      await expect(page.locator('.viewer-corner-line').filter({ hasText: new RegExp('^Im:\\s*\\d+\\s*/\\s*' + total + '$') })).toBeVisible()
    }
    await expectStack(1)
    // Keep the first request in transit while the next Finder event arrives.
    await page.route('**/dicom/loadFolder', async route => {
      await new Promise(resolve => setTimeout(resolve, 150))
      await route.continue()
    }, { times: 1 })
    const pending = page.waitForRequest(request => request.url().endsWith('/dicom/loadFolder'))
    await app.evaluate(({ app }, path) => app.emit('open-file', { preventDefault() {} }, path), file(2))
    await pending
    await app.evaluate(({ app }, path) => app.emit('open-file', { preventDefault() {} }, path), file(3))
    await expectStack(3)
    await app.evaluate(({ app }, paths) => {
      app.emit('second-instance', {}, [...process.argv.slice(0, 2), ...paths])
    }, [file(4), file(5)])
    await expectStack(5)
    await app.evaluate(({ app }, path) => app.emit('open-file', { preventDefault() {} }, path), folder)
    await expectStack(32)
    await page.keyboard.press('End')
    await expect(page.locator('.stack-slice-slider')).toHaveValue('32')
    await expect(page.getByText(/^Im:\s*32\s*\/\s*32$/)).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('desktop-stack.png') })
    expect(errors).toEqual([])
  } finally { await app.close() }
})
