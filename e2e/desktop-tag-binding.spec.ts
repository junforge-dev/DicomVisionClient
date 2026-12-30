import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { serverPython, serverRoot } from './support/checkoutPaths'
import { expect, test, type Page } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

async function enter(page: Page, folder = fixturePath('e2e-four-d-series')) {
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /上传文件夹/ }).click()
  await (await chooser).setFiles(folder)
  await confirmWebUpload(page)
}

async function openTags(page: Page) {
  await enter(page)
  await page.getByText('4D E2E 0%', { exact: true }).first().click()
  await page.getByRole('button', { name: 'DICOM 标签', exact: true }).click()
  await page.locator('.tag-search-field input').fill('InstanceNumber')
  const row = page.locator('.tag-tree-row, .tag-row').filter({ hasText: 'InstanceNumber' })
  const value = row.locator('.tag-tree-row__value, .tag-row__value')
  // The fixture's original InstanceNumber decreases as its series index increases.
  await expect(value).toHaveText('16')
  return { row, value, menu: page.locator('.tag-context-menu__item') }
}

test('a previous tag cannot be copied or edited while another series item is loading', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop context menu')
  const { row, value, menu } = await openTags(page)
  let release!: () => void
  const gate = new Promise<void>(done => { release = done })
  await page.route('**/api/v1/dicom/tags', async route => {
    await gate
    await route.continue()
  })
  const modify = menu.filter({ hasText: '修改标签值' })
  const save = page.getByRole('button', { name: '确认保存', exact: true })
  const attempts: number[] = []
  await page.route('**/api/v1/dicom/modifyTag**', async route => {
    attempts.push(route.request().postDataJSON().index)
    await route.fulfill({ status: 409, json: { detail: 'Simulated refusal' } })
  })
  const requested = page.waitForRequest('**/api/v1/dicom/tags')
  await page.locator('.tag-view-pagination-button').filter({ hasText: /^2$/ }).click()
  try {
    await requested
    await expect(page.locator('.tag-table-shell')).toHaveAttribute('aria-busy', 'true')
    await expect(value).toHaveText('16')
    await row.click({ button: 'right' })
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    await expect.soft(menu).toHaveCount(0, { timeout: 400 })
    // Exercise the regression through submission if this old menu is still actionable.
    if (await modify.isVisible()) {
      await modify.click()
      await expect(page.locator('.tag-edit-target__value')).toContainText('16')
    }
  } finally {
    release()
  }
  await expect(value).toHaveText('15')
  if (await save.isVisible()) {
    await Promise.all([page.waitForRequest('**/api/v1/dicom/modifyTag**'), save.click()])
  }
  expect(attempts).toEqual([])
  await row.click({ button: 'right' })
  await expect(modify).toBeVisible()
  await modify.click()
  await expect(page.locator('.tag-edit-target__value')).toContainText('15')
  await page.getByRole('button', { name: '取消', exact: true }).click()
})

test('failed tag navigation retains the confirmed item and allows an explicit retry', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop tag navigation')
  const { row, value, menu } = await openTags(page)
  const next = page.locator('.tag-view-pagination-button').filter({ hasText: /^2$/ })
  await page.route('**/api/v1/dicom/tags', route => route.fulfill({
    status: 409, json: { detail: '/synthetic/private/secret-instance.dcm' }
  }), { times: 1 })
  await next.click()
  await expect(page.locator('.dicom-tag-view').getByRole('status')).toContainText('DICOM 标签加载失败')
  await expect(page.locator('.tag-page-field input')).toHaveValue('1')
  await expect(page.locator('[aria-current="page"]')).toHaveText('1')
  await expect(value).toHaveText('16')
  await expect(page.locator('body')).not.toContainText('secret-instance.dcm')
  await row.click({ button: 'right' })
  await expect(menu).toHaveCount(0)
  await next.click()
  await expect(value).toHaveText('15')
  await expect(page.locator('.tag-page-field input')).toHaveValue('2')
})

test('one 4D series presents original series item numbers independently of the reconstructed plane', async ({ page, isMobile }, info) => {
  test.skip(isMobile, 'Desktop tags')
  const folder = info.outputPath('single-series')
  execFileSync(serverPython, [resolve('e2e/prepare-nodule-4d.py'), folder], { cwd: serverRoot })
  await enter(page, folder)
  await page.getByText('Respiratory nodule QA', { exact: true }).click({ button: 'right' })
  await page.getByTestId('series-context-4d').click()
  await expect(page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible')).toHaveCount(3)
  await expect(page.getByRole('button', { name: '4D 播放', exact: true })).toBeEnabled()
  const phase = page.getByRole('button', { name: /^选择 4D 第 2 帧/ })
  await phase.click()
  await expect(phase).toHaveAttribute('aria-current', 'true')
  await expect(page.getByRole('button', { name: '4D 播放', exact: true })).toBeEnabled()
  const response = page.waitForResponse('**/api/v1/dicom/tags')
  await page.getByRole('button', { name: '标签', exact: true }).click()
  expect((await response).ok()).toBe(true)
  const tagView = page.locator('.dicom-tag-view')
  await expect(tagView).toContainText('序列内实例 1 / 65')
  const item = tagView.getByRole('button', { name: '序列内实例 65', exact: true })
  await item.click()
  await expect(item).toHaveAttribute('aria-current', 'page')
  await expect(tagView).toContainText('序列内实例 65 / 65')
  await tagView.locator('.tag-search-field input').fill('TemporalPositionIdentifier')
  await expect(tagView.locator('.tag-tree-row__value, .tag-row__value')).toHaveText('2')
  await page.screenshot({ path: info.outputPath('single-series-tag.png') })
})

async function startCopy(page: Page, bulk: boolean) {
  const receipt = page.waitForResponse('**/api/v1/dicom/tags')
  const { row, value, menu } = await openTags(page)
  const tags = await (await receipt).json()
  expect(tags.dataVersion).toMatch(/^volume::[a-f0-9]{64}$/)
  await row.click({ button: 'right' })
  await menu.filter({ hasText: '修改标签值' }).click()
  await page.locator('.tag-edit-field-block input:visible').fill('84')
  await page.locator('.tag-edit-scope-option').nth(bulk ? 1 : 0).click()
  const save = page.getByRole('button', { name: '确认保存', exact: true })
  return { save, value, tags }
}

for (const bulk of [false, true]) {
  const scope = bulk ? 'series' : 'current'
  test(`the ${scope} copy includes the inspected source version and only edits the downloaded data`, async ({ page, isMobile }, info) => {
    test.skip(isMobile, 'Desktop tag editor')
    const { save, value, tags } = await startCopy(page, bulk)
    const receipt = page.waitForResponse('**/api/v1/dicom/modifyTag' + (bulk ? '/jobs' : ''))
    const download = page.waitForEvent('download')
    const artifact = bulk ? page.waitForResponse('**/api/v1/dicom/modifyTag/jobs/*/artifact') : receipt
    await save.click()
    const response = await receipt
    const request = response.request().postDataJSON()
    expect(request).toMatchObject({ expectedDataVersion: tags.dataVersion, index: 0, scope })
    expect(response.ok()).toBe(true)
    if (bulk) expect((await response.json()).dataVersion).toBe(tags.dataVersion)
    expect((await artifact).headers()['x-dicomvision-data-version']).toBe(tags.dataVersion)
    const path = info.outputPath(bulk ? 'series.zip' : 'single.dcm')
    await (await download).saveAs(path)
    const items = execFileSync(serverPython, ['-IB', '-c', `
import io, json, pydicom, sys, zipfile
p = sys.argv[1]
if zipfile.is_zipfile(p):
    with zipfile.ZipFile(p) as z:
        files = [io.BytesIO(z.read(i)) for i in z.infolist() if not i.is_dir()]
else:
    files = [p]
print(json.dumps([int(pydicom.dcmread(f).InstanceNumber) for f in files]))
`, path], { cwd: serverRoot, encoding: 'utf8' })
    expect(JSON.parse(items)).toEqual(Array(bulk ? 16 : 1).fill(84))
    await expect(value).toHaveText('16')
  })

  test(`a mismatched ${scope} artifact cannot be downloaded`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'Desktop tag editor')
    const { save, value } = await startCopy(page, bulk)
    const downloads: string[] = []
    page.on('download', file => downloads.push(file.suggestedFilename()))
    await page.route('**/api/v1/dicom/modifyTag' + (bulk ? '/jobs/*/artifact' : ''), async route => {
      const response = await route.fetch()
      expect(response.ok()).toBe(true)
      await route.fulfill({ response, headers: {
        ...response.headers(), 'x-dicomvision-data-version': 'volume::' + '0'.repeat(64)
      } })
    })
    await save.click()
    if (bulk) await expect(page.getByText('序列标签修改任务失败。', { exact: true }).first()).toBeVisible()
    else await expect(page.locator('.tag-edit-dialog__error')).toContainText('DICOM 标签修改保存失败')
    await expect(value).toHaveText('16')
    expect(downloads).toHaveLength(0)
  })
}

test('returning to a reversed Stack uses the displayed sixth item even if an older Tag tab is open', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop tags')
  await enter(page)
  await page.getByText('4D E2E 50%', { exact: true }).first().dblclick()
  const slider = page.locator('.stack-slice-slider:visible')
  await expect(slider).toHaveAttribute('max', '16')
  await slider.press('Home')
  await expect(slider).toHaveValue('1')
  await expect(slider).not.toHaveAttribute('aria-valuetext', /→/)
  const tags = page.getByRole('button', { name: '标签', exact: true })
  await tags.click()
  await expect(page.locator('.tag-view-meta').first()).toContainText('序列内实例 1 / 16')
  await page.locator('.viewer-tab-item[role=tab]:not(.viewer-tab-item--active)').first().click()
  await expect(slider).toBeVisible()
  await slider.fill('6')
  await expect(slider).toHaveValue('6')
  await expect(slider).not.toHaveAttribute('aria-valuetext', /→/)
  const receipt = page.waitForResponse('**/api/v1/dicom/tags')
  await tags.click()
  const request = (await receipt).request().postDataJSON()
  expect(request.index).toBe(5)
  expect(request.expectedDataVersion).toMatch(/^volume::[0-9a-f]{64}$/)
  await expect(page.locator('.tag-view-meta').first()).toContainText('序列内实例 6 / 16')
  await page.locator('.tag-search-field input').fill('InstanceNumber')
  await expect(page.locator('.tag-tree-row__value, .tag-row__value')).toHaveText('11')
})

test('a verified tag entry cannot be reused after a server change and return', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop tag editor')
  const { row, value, menu } = await openTags(page)
  await row.click({ button: 'right' })
  await menu.filter({ hasText: '修改标签值' }).click()
  const save = page.getByRole('button', { name: '确认保存', exact: true })
  await expect(save).toBeVisible()
  await page.evaluate(async () => {
    const api = await import('/src/services/apiBase.ts')
    const current = api.getApiBaseURL()
    api.setApiBaseURL('http://127.0.0.1:19843/api/v1')
    api.setApiBaseURL(current)
  })
  await expect(save).toBeHidden({ timeout: 1000 })
  await expect(value).toHaveCount(0)
  await expect(page.locator('.dicom-tag-view')).toContainText('工作区已更换')
})
