import { expect, test, type Page } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

const fixture = () => fixturePath(process.env.VITE_CLIENT_SLICE_RENDERING === '1' ? 'e2e-dicom-series' : 'e2e-mpr-series')
const workspace = (page: Page) => page.evaluate(() => sessionStorage.getItem('dicomVision.workspaceId'))
const image = (page: Page) => page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible')

// Hold the answer from a duplicated tab until the reader has done some work.
// The presence channel, owner rotation, socket, picker and upload here are real.
test.beforeEach(async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Mobile workspace lifetime')
  await page.addInitScript(() => {
    const peer = new BroadcastChannel('dicomvision-workspace-presence')
    peer.onmessage = ({ data }) => {
      if (data.type !== 'probe') return
      window.addEventListener('test-duplicate-reply', () => {
        peer.postMessage({
          type: 'conflict', workspaceId: data.workspaceId,
          targetInstanceId: data.instanceId, instanceId: 'other-window'
        })
        peer.close()
      }, { once: true })
      document.documentElement.dataset.testPeer = 'waiting'
    }
  })
  await page.goto('/m')
  await expect(page.getByTestId('mobile-load-local')).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-test-peer', 'waiting')
})

async function handoff(page: Page) {
  const before = await workspace(page)
  expect(before).toBeTruthy()
  await page.evaluate(() => window.dispatchEvent(new Event('test-duplicate-reply')))
  await expect.poll(() => workspace(page)).not.toBe(before)
  expect(await workspace(page)).toBeTruthy()
}

async function choose(page: Page) {
  const picker = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  return await picker
}

async function showStudy(page: Page) {
  const picker = await choose(page)
  await picker.setFiles(fixture())
  await confirmWebUpload(page)
  await expect(image(page).first()).toBeVisible()
}

for (const step of ['picker', 'confirmation']) {
  test('workspace changes during mobile upload ' + step, async ({ page }) => {
    const sent: string[] = []
    page.on('request', req => {
      if (req.method() === 'POST' && req.url().includes('/dicom/upload')) {
        sent.push(req.headers()['x-dicomvision-workspace-id'])
      }
    })
    const review = page.getByTestId('web-upload-review')
    const picker = await choose(page)
    if (step === 'confirmation') {
      await picker.setFiles(fixture())
      await expect(review).toBeVisible()
    }
    await handoff(page)
    if (step === 'picker') await picker.setFiles(fixture())
    await expect(page.getByTestId('mobile-load-local')).toBeEnabled()
    await expect(review).toHaveCount(0)
    expect(sent).toEqual([])
    await showStudy(page)
    expect(sent).toEqual([await workspace(page)])
  })
}

test('workspace changes while mobile history is visible', async ({ page }) => {
  await showStudy(page)
  const history = page.getByTestId('mobile-history-record')
  const showHistory = async () => {
    await page.getByTestId('mobile-title-series-button').tap()
    await page.getByTestId('mobile-sheet-tab-history').tap()
    await expect(history.first()).toBeVisible()
  }
  await showHistory()
  await expect(history).toHaveCount(1)
  await handoff(page)
  await expect(image(page)).toHaveCount(0)
  await expect(page.locator('.mobile-shell__sheet')).toBeHidden()
  await expect(page.getByTestId('mobile-load-local')).toBeInViewport()
  await showStudy(page)
  await showHistory()
  await expect(history).toHaveCount(1)
  await expect(page.getByTestId('mobile-open-history-record')).toBeEnabled()
})
