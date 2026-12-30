import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { readFile, readdir } from 'node:fs/promises'
import { test, expect, type Page } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

test.describe('source changes while opening a 4D view', () => {
  // WebKit can send the request through the service worker before the route
  // sees it. Only this group requires network interception.
  test.use({ serviceWorkers: 'block' })
  test('mobile identifies the visible source until all panes can switch', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'Mobile viewer')
    const { images, play } = await prepare4D(page)
    await page.getByTestId('mobile-open-4d').tap()
    await expect(play).toBeEnabled({ timeout: 12000 })
    await expect(images).toHaveCount(3)
    const phase = page.getByTestId('mobile-four-d-phase-panel').locator('strong')
    const range = page.getByTestId('mobile-four-d-phase-range')
    const corner = page.getByTestId('mobile-mpr-primary').locator('.viewer-corner-block--topLeft')
    const create = '**/api/v1/view/create'
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    await page.context().route(create, async route => {
      await gate
      await route.continue()
    })
    try {
      const box = await range.boundingBox()
      if (!box) throw new Error('No visible phase selector')
      await Promise.all([
        page.waitForRequest(create),
        range.tap({ position: { x: box.width - 4, y: box.height / 2 } })
      ])
      await expect(range).toHaveValue('2')
      await expect(phase).toHaveText('1 / 2')
      await expect(corner).toContainText('4D E2E 0%')
      await expect(page.getByTestId('mobile-phase-message')).toHaveText(/显示 1 · 请求 2|Showing 1 · Requested 2/)
      await expect(page.getByTestId('mobile-mpr-viewport')).toHaveAttribute('inert', '')
      await expect(page.getByTestId('mobile-slice-range')).toBeDisabled()
      await expect(play).toBeDisabled()
      await expect(page.getByTestId('mobile-more-button')).toBeDisabled()
      await expect(range).toBeEnabled()
    } finally {
      release()
    }
    await expect(corner).toContainText('4D E2E 50%', { timeout: 12000 })
    await expect(phase).toHaveText('2 / 2')
    await expect(page.getByTestId('mobile-phase-message')).toHaveCount(0)
    await expect(page.getByTestId('mobile-mpr-viewport')).not.toHaveAttribute('inert', '')
    await expect(play).toBeEnabled()
    await expect(page.getByTestId('mobile-more-button')).toBeEnabled()
    await page.getByTestId('mobile-more-button').tap()
    await page.getByTestId('mobile-sheet-tab-tag').tap()
    const tags = page.getByTestId('mobile-tag-view')
    const readItem = async (action: () => Promise<void>) => {
      const [reply] = await Promise.all([page.waitForResponse('**/api/v1/dicom/tags'), action()])
      const item = await reply.json()
      const request = reply.request().postDataJSON()
      expect(request.expectedDataVersion).toMatch(/^volume::[0-9a-f]{64}$/)
      expect(item.dataVersion).toBe(request.expectedDataVersion)
      expect(item.seriesId).toBe(request.seriesId)
      expect(item.index).toBe(request.index)
      expect(item.total).toBe(16)
      // The phantom was acquired in reverse order. The original DICOM
      // InstanceNumber differs from the one-based position in the series.
      expect(item.instanceNumber).toBe(16 - item.index)
      await expect(tags.locator('.mobile-shell__tag-header span')).toHaveText(
        new RegExp(`^(序列内实例|Series item) ${item.index + 1} / 16$`)
      )
      await page.getByTestId('mobile-tag-search').fill('0008,103E')
      await expect(tags).toContainText('4D E2E 50%')
      return item
    }
    const first = await readItem(() => page.getByTestId('mobile-open-tag').tap())
    // A reconstructed plane isn't an original slice. Start at the first item
    // rather than inheriting a hidden 2D tab's last slice.
    expect(first.index).toBe(0)
    const previous = tags.getByRole('button', { name: /上一实例|Previous series item/ })
    const next = tags.getByRole('button', { name: /下一实例|Next series item/ })
    const adjacent = await readItem(() => (first.index === 0 ? next : previous).tap())
    expect(adjacent.index).toBe(first.index === 0 ? 1 : first.index - 1)
    const back = await readItem(() => (first.index === 0 ? previous : next).tap())
    expect(back.index).toBe(first.index)
    expect(back.seriesId).toBe(first.seriesId)
  })

  test('mobile opens tags in a virtual second phase of one acquisition', async ({ page, isMobile }, info) => {
    test.skip(!isMobile, 'Mobile viewer')
    const folder = info.outputPath('temporal-ct')
    const server = resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? '../DicomVisionServer')
    execFileSync(resolve(server, '.venv/bin/python'), [resolve('e2e/prepare-nodule-4d.py'), folder], { cwd: server })
    const { play, images } = await prepare4D(page, folder, 'Respiratory nodule QA')
    await page.getByTestId('mobile-open-4d').tap()
    await expect(play).toBeEnabled({ timeout: 12000 })
    await expect(images).toHaveCount(3)
    const phase = page.getByTestId('mobile-four-d-phase-panel').locator('strong')
    const range = page.getByTestId('mobile-four-d-phase-range')
    const box = await range.boundingBox()
    if (!box) throw new Error('No visible phase selector')
    await range.tap({ position: { x: box.width - 4, y: box.height / 2 } })
    await expect(phase).toHaveText('2 / 2', { timeout: 12000 })
    await expect(play).toBeEnabled()
    await page.getByTestId('mobile-more-button').tap()
    await page.getByTestId('mobile-sheet-tab-tag').tap()
    const [reply] = await Promise.all([
      page.waitForResponse('**/api/v1/dicom/tags', { timeout: 8000 }),
      page.getByTestId('mobile-open-tag').tap()
    ])
    expect(reply.ok()).toBe(true)
    const request = reply.request().postDataJSON()
    const item = await reply.json()
    expect(request.expectedDataVersion).toMatch(/^volume::[0-9a-f]{64}$/)
    expect(item).toMatchObject({ seriesId: request.seriesId, index: request.index, total: 65, dataVersion: request.expectedDataVersion })
    await page.getByTestId('mobile-tag-search').fill('0020,0100')
    await expect(page.locator('.mobile-shell__tag-row p')).toHaveText('2')
    await expect(page.getByTestId('mobile-tag-phase')).toHaveText(/时相 2|Phase 2/)
    await expect(page.getByTestId('mobile-title-series-button')).not.toContainText(/序列不可用|Series unavailable/)
    const tagName = page.locator('.mobile-shell__tag-row strong')
    await expect(tagName).toHaveText('TemporalPositionIdentifier')
    expect(await tagName.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true)
    await expect(page.getByTestId('mobile-tag-source-notice')).toHaveCount(0)
  })

  for (const stage of ['create', 'setSize'] as const) {
    test(`mobile rechecks the source after a rejected ${stage}`, async ({ page, isMobile }) => {
      test.skip(!isMobile, 'Mobile viewer')
      await checkConflict(page, stage)
    })
  }
})

for (const state of ['idle', 'playing', 'paused'] as const) {
  test(`mobile shows a conflicting ${state} phase source and keeps the independent stack`, async ({ page, isMobile }) => {
    test.skip(!isMobile, 'Mobile viewer')
    await checkConflict(page, state)
  })
}

async function prepare4D(page: Page, folder = fixturePath('e2e-four-d-series'), firstName = '4D E2E 0%') {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/m?source=first#first')
  const chooser = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await chooser).setFiles(folder)
  const upload = page.waitForRequest('**/api/v1/dicom/upload')
  await confirmWebUpload(page)
  const showFirst = async () => {
    if (!await page.locator('.mobile-shell__sheet').isVisible()) {
      await page.getByTestId('mobile-title-series-button').tap()
    }
    const first = page.getByTestId('mobile-series-selector').filter({ hasText: firstName })
    await expect(first).toBeVisible()
    if (await first.getAttribute('aria-expanded') !== 'true') await first.tap()
  }
  const images = page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible')
  await expect(images.first()).toBeVisible()
  await showFirst()
  await page.getByTestId('mobile-open-stack').tap()
  await expect(page.locator('.viewer-corner-block--topLeft')).toContainText(firstName)
  await showFirst()
  const play = page.getByTestId('mobile-four-d-phase-play')
  return { play, upload, images }
}

async function checkConflict(page: Page, state: 'create' | 'setSize' | 'idle' | 'playing' | 'paused') {
  // Delay the real backend call, not the result. The source changes after
  // the manifest passed verification, before any phase can be displayed.
  const delayed = state === 'create' || state === 'setSize' ? `**/api/v1/view/${state}` : ''
  let holding = false
  let resume!: () => void
  const gate = new Promise<void>(resolve => { resume = resolve })
  if (delayed) {
    await page.context().route(delayed, async route => {
      if (holding) await gate
      await route.continue()
    })
  }
  const { play, upload, images } = await prepare4D(page)
  if (delayed) {
    holding = true
    await Promise.all([
      page.waitForRequest(delayed, { timeout: 12000 }),
      page.getByTestId('mobile-open-4d').tap()
    ])
  } else {
    await page.getByTestId('mobile-open-4d').tap()
    await expect(play).toBeEnabled({ timeout: 12000 })
    await expect(images).toHaveCount(3, { timeout: 12000 })
    await expect(play).toBeVisible()
    if (state !== 'idle') {
      await play.tap()
      await expect(play).toHaveAttribute('aria-label', /暂停|Pause/, { timeout: 12000 })
      if (state === 'paused') {
        await play.tap()
        await expect(play).toHaveAttribute('aria-label', /播放|Play/)
      }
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
  const [manifest] = await Promise.all([
    page.waitForResponse('**/api/v1/dicom/fourD/phases', { timeout: 12000 }),
    (async () => {
      try {
        const result = await page.request.post(request.url(), {
          headers: { 'X-DicomVision-Workspace-Id': request.headers()['x-dicomvision-workspace-id'] },
          multipart: replacement
        })
        expect(result.status()).toBe(200)
      } finally {
        holding = false
        resume()
      }
      // Playing and paused sessions must stop without any user action.
      if (state === 'idle') await play.tap({ timeout: 6000 })
    })()
  ])
  expect((await manifest.json()).viewCapability.blockedCode).toBe('phase-source-conflict')
  const dialog = page.getByTestId('view-unavailable-dialog')
  await expect(dialog).toContainText(/同一影像标识|same image ID/)
  await expect(dialog.getByTestId('view-unavailable-open-tab')).toHaveAttribute('href', new URL('/m', page.url()).href)
  await expect(dialog.getByTestId('view-unavailable-open-tab')).toHaveAttribute('rel', 'noopener noreferrer')
  for (const [width, height] of [[320, 568], [568, 320], [390, 844], [812, 375]]) {
    await page.setViewportSize({ width, height })
    await page.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect.poll(() => dialog.evaluate(card => {
      const { left, top, right, bottom } = card.getBoundingClientRect()
      const visible = Array.from(card.querySelectorAll('h2, a, button')).every(control => {
        const rect = control.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0 && rect.top >= top - 1 &&
          rect.left >= left - 1 && rect.bottom <= bottom + 1 && rect.right <= right + 1
      })
      return { visible, inside: left >= 0 && top >= 0 && bottom <= innerHeight && right <= innerWidth }
    }), { message: `4D warning at ${width} × ${height}` }).toEqual({ visible: true, inside: true })
  }
  const [fresh] = await Promise.all([
    page.context().waitForEvent('page', { timeout: 8000 }),
    dialog.getByTestId('view-unavailable-open-tab').tap()
  ])
  await expect(fresh.getByTestId('mobile-load-local')).toBeVisible()
  expect(await fresh.evaluate(() => [window.opener, location.search, location.hash, document.referrer])).toEqual([null, '', '', ''])
  await fresh.close()
  await page.getByTestId('view-unavailable-acknowledge').tap()
  await expect(play).toHaveCount(0)
  await expect(images).toHaveCount(1)
  await expect(page.locator('.viewer-corner-block--topLeft')).toContainText('4D E2E 0%')
}
