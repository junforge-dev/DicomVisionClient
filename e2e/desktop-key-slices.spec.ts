import { expect, test, type Page } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { originalSeriesFolder, replaceOriginalSeries } from './support/replaceOriginalSeries'
import { confirmWebUpload } from './web-upload'

const identityApi = '**/api/v1/dicom/slice-identity'
const slider = (page: Page) => page.locator('.stack-slice-slider:visible')
const star = (page: Page) => page.locator('.stack-slice-star-button:visible')
const list = (page: Page) => page.getByTestId('series-list-open-all-key-slices')
const entry = (page: Page) => page.locator('.key-slice-dialog:visible .key-slice-dialog__action')

async function upload(page: Page, folder: string) {
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /上传文件夹/ }).click()
  await (await chooser).setFiles(folder)
  const [reply, request] = await Promise.all([
    page.waitForResponse('**/api/v1/dicom/upload'),
    page.waitForRequest('**/api/v1/dicom/upload', { timeout: 10000 }),
    confirmWebUpload(page)
  ])
  expect(request.method()).toBe('POST')
  expect(reply.request()).toBe(request)
  return reply
}

async function open(page: Page, folder = originalSeriesFolder) {
  const reply = await upload(page, folder)
  const series = (await reply.json()).seriesList[0]
  await page.locator('.series-list-card').first().locator('button').first().dblclick()
  await expect(star(page)).toBeEnabled()
  return { series, request: reply.request() }
}

async function mark(page: Page, folder = originalSeriesFolder) {
  const source = await open(page, folder)
  expect(source.series.instanceCount).toBe(16)
  await slider(page).fill('11')
  await expect(page.locator('.stack-slice-label + span:visible')).toHaveText('11')
  await star(page).click()
  await expect(star(page)).toHaveAttribute('aria-pressed', 'true')
  return source
}

async function enterMontage(page: Page, index = 2) {
  await page.locator('.viewer-toolbar-dock__button[title*="序列平铺"]').first().click()
  const tile = page.locator('.montage-view__tile[data-slice-index="' + index + '"]')
  const button = tile.locator('.montage-view__star')
  await expect(button).toBeEnabled()
  return { tile, button }
}

test.describe('desktop key slice source', () => {
  test.use({ serviceWorkers: 'block' })
  test.beforeEach(({ isMobile }) => test.skip(isMobile))

  test('checks the source of the clicked comparison pane without blocking its peer', async ({ page }) => {
    const reply = await upload(page, fixturePath('e2e-compare-series'))
    const rows = (await reply.json()).seriesList as Array<{ seriesId: string; seriesDescription: string }>
    const second = rows.find(row => row.seriesDescription === 'Comparison B')
    expect(second).toBeTruthy()
    await page.getByRole('button', { name: /^Comparison A/ }).first().click({ button: 'right' })
    await page.getByText('对比', { exact: true }).click()
    await page.locator('.series-compare-dialog__candidate').filter({ hasText: 'Comparison B' }).click()
    const buttons = page.locator('.compare-stack-pane__star-button')
    await expect(buttons).toHaveCount(2)
    await expect(buttons.first()).toBeEnabled()
    await expect(buttons.last()).toBeEnabled()
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    await page.route(identityApi, async route => {
      if (route.request().postDataJSON().seriesId === second?.seriesId) await hold
      await route.continue()
    })
    try {
      const [request] = await Promise.all([page.waitForRequest(identityApi), buttons.last().click()])
      expect(request.postDataJSON().seriesId).toBe(second?.seriesId)
      await expect(buttons.last()).toHaveAttribute('aria-busy', 'true')
      await expect(buttons.first()).not.toHaveAttribute('aria-busy', 'true')
      await buttons.first().click()
      await expect(buttons.first()).toHaveAttribute('aria-pressed', 'true')
      await expect(buttons.last()).toHaveAttribute('aria-pressed', 'false')
    } finally { release() }
    await expect(buttons.last()).toHaveAttribute('aria-pressed', 'true')
  })

  for (const kind of ['ambiguous reference', 'different SOP']) {
    test('keeps the original unmarked on ' + kind, async ({ page }) => {
      await open(page)
      await page.route(identityApi, async route => {
        if (kind === 'ambiguous reference') return route.fulfill({ status: 409, json: {} })
        const response = await route.fetch()
        const identity = await response.json()
        await route.fulfill({ response, json: { ...identity, sopInstanceUid: identity.sopInstanceUid + '.2' } })
      })
      await star(page).click()
      await expect(page.getByText(/未添加标记，无法核对原片/)).toBeVisible()
      await expect(star(page)).toHaveAttribute('aria-pressed', 'false')
      await expect(list(page)).toHaveCount(0)
    })
  }

  test('marks only the clicked original while scrolling and allows offline removal', async ({ page }) => {
    await open(page)
    await slider(page).fill('11')
    await expect(page.locator('.stack-slice-label + span:visible')).toHaveText('11')
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    let requests = 0
    await page.route(identityApi, async route => {
      if (++requests > 1) return route.abort()
      await hold
      await route.continue()
    })
    try {
      const [request] = await Promise.all([page.waitForRequest(identityApi), star(page).press('Enter')])
      expect(request.postDataJSON().index).toBe(10)
      await expect(star(page)).toHaveAttribute('aria-busy', 'true')
      await expect(star(page)).toHaveAccessibleName(/正在核对原片/)
      await expect(star(page)).toBeFocused()
      await slider(page).fill('8')
      await expect(page.locator('.stack-slice-label + span:visible')).toHaveText('8')
      await expect(star(page)).not.toHaveAttribute('aria-busy', 'true')
    } finally { release() }
    await expect(list(page)).toBeVisible()
    await expect(star(page)).toHaveAttribute('aria-pressed', 'false')
    await slider(page).fill('11')
    await expect(star(page)).toHaveAttribute('aria-pressed', 'true')
    await star(page).press('Space')
    await expect(star(page)).toHaveAttribute('aria-pressed', 'false')
    await expect(list(page)).toHaveCount(0)
    expect(requests).toBe(1)
  })

  test('checks a montage mark once, keeps keyboard focus, and can remove it offline', async ({ page }) => {
    await open(page)
    const { tile, button } = await enterMontage(page)
    let queries = 0
    await page.route(identityApi, route => ++queries === 1 ? route.continue() : route.abort())
    await button.press('Enter')
    await expect(button).toHaveAccessibleName('取消关键切片')
    await expect(button).toBeFocused()
    await expect(tile).toBeVisible()
    await button.press('Space')
    await expect(button).toHaveAccessibleName('标记关键切片')
    await expect(list(page)).toHaveCount(0)
    expect(queries).toBe(1)
  })

  for (const action of ['toggle again', 'switch tabs']) {
    test('drops a delayed montage add after ' + action, async ({ page }) => {
      await open(page)
      const { button } = await enterMontage(page)
      let release!: () => void
      const hold = new Promise<void>(resolve => { release = resolve })
      await page.route(identityApi, async route => {
        await hold
        await route.continue()
      })
      const reply = page.waitForResponse(identityApi)
      try {
        await Promise.all([page.waitForRequest(identityApi), button.press('Enter')])
        await expect(button).toHaveAttribute('aria-busy', 'true')
        await expect(button).toHaveAccessibleName(/正在核对原片/)
        await expect(button).toBeFocused()
        if (action === 'toggle again') await button.press('Space')
        else {
          const tabs = page.locator('.viewer-tab-item')
          await tabs.first().click()
          await expect(button).not.toBeVisible()
          await tabs.last().click()
        }
      } finally { release() }
      await (await reply).finished()
      await expect(button).toBeEnabled()
      await expect(button).not.toHaveAttribute('aria-busy', 'true')
      await expect(button).toHaveAccessibleName('标记关键切片')
      await expect(list(page)).toHaveCount(0)
    })
  }

  test('a viewable montage image missing its SOP cannot leave an unusable mark', async ({ page }) => {
    const { series, request } = await open(page, fixturePath('e2e-source-gap'))
    const workspace = request.headers()['x-dicomvision-workspace-id']
    expect(series.instanceCount).toBe(5)
    // Resolve the fourth file's display order independently of the viewer orientation.
    const probe = await page.request.post(request.url().replace(/upload$/, 'slice-identity'), {
      data: { seriesId: series.seriesId, index: 3, expectedDataVersion: series.dataVersion },
      headers: { 'X-DicomVision-Workspace-Id': workspace }
    })
    const index = probe.status() === 409 ? 3 : 1
    const { tile, button } = await enterMontage(page, index)
    const [rejected] = await Promise.all([page.waitForResponse(identityApi), button.click()])
    expect(rejected.status()).toBe(409)
    await expect(page.getByText(/未添加标记，无法核对原片/)).toBeVisible()
    await expect(tile.locator('img')).toBeVisible()
    await expect(button).toHaveAccessibleName('标记关键切片')
    await expect(list(page)).toHaveCount(0)
  })

  for (const kind of ['Stack', 'PET']) {
    test('reopens the same verified ' + kind + ' layer after closing the tab', async ({ page }) => {
      const { series } = await mark(page, kind === 'PET' ? fixturePath('e2e-pet-series') : originalSeriesFolder)
      await page.locator('.viewer-tab-close-inline').click()
      await expect(slider(page)).toHaveCount(0)
      await list(page).click()
      const [check] = await Promise.all([page.waitForResponse(identityApi), entry(page).click()])
      expect(check.ok()).toBeTruthy()
      expect(check.request().postDataJSON()).toEqual({
        seriesId: series.seriesId, index: 10, expectedDataVersion: series.dataVersion
      })
      const identity = await check.json()
      expect(identity.sopInstanceUid).toBeTruthy()
      expect(identity).toMatchObject({ seriesId: series.seriesId, index: 10, total: 16, dataVersion: series.dataVersion })
      await expect(slider(page)).toHaveValue('11')
      await expect(star(page)).toHaveAttribute('aria-pressed', 'true')
    })
  }

  test('keeps the current image when another viewer changes the registration behind an open list', async ({ page }) => {
    const { series, request } = await mark(page)
    await slider(page).fill('7')
    await expect(star(page)).toHaveAttribute('aria-pressed', 'false')
    await list(page).click()
    await replaceOriginalSeries(page, request, series)
    const [check] = await Promise.all([page.waitForResponse(identityApi), entry(page).click()])
    expect(check.status()).toBe(409)
    await expect(page.getByText(/无法核对关键切片的原片/)).toBeVisible()
    await expect(slider(page)).toHaveValue('7')
    await expect(star(page)).toHaveAttribute('aria-pressed', 'false')
  })

  test('a slider change cancels an in-flight jump', async ({ page }) => {
    await mark(page)
    await slider(page).fill('7')
    await list(page).click()
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    await page.route(identityApi, async route => {
      await hold
      await route.continue().catch(() => undefined)
    })
    const cancelled = page.waitForEvent('requestfailed', req => req.url().endsWith('/dicom/slice-identity'))
    await Promise.all([page.waitForRequest(identityApi), entry(page).click()])
    try {
      await slider(page).fill('9')
      await expect(page.locator('.stack-slice-label + span:visible')).toHaveText('9')
    } finally {
      release()
    }
    await cancelled
    await expect(slider(page)).toHaveValue('9')
    await expect(star(page)).toHaveAttribute('aria-pressed', 'false')
  })
})
