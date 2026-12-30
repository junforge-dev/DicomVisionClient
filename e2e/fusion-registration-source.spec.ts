import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

type Pair = {
  format: string
  version?: number
  ct: { sourceFingerprint?: string | null }
  pet: { sourceFingerprint?: string | null; unit: string; window: { min: number; max: number } }
  registration: { translateRowMm: number }
}

async function controls(page: Page) {
  const toggle = page.getByTestId('fusion-registration-dock-toggle')
  if (!await toggle.isVisible()) await page.getByTitle('配准 选项', { exact: true }).click()
  if (!await page.getByTestId('fusion-registration-dock-action-load').isVisible()) await toggle.click()
}

async function save(page: Page): Promise<Pair> {
  await controls(page)
  await page.getByTestId('fusion-registration-dock-action-save').click()
  const dialog = page.getByRole('dialog', { name: '保存配准结果' })
  await dialog.getByText('保存为 .br 文件', { exact: true }).click()
  const review = dialog.getByTestId('review-registration')
  await expect(review).toContainText('PET SUVbw 0 – 13.4064')
  await expect(dialog.getByTestId('new-dicom-radio')).toBeDisabled()
  const pending = page.waitForEvent('download')
  const response = page.waitForResponse(r => r.url().endsWith('/fusion/registration/export/artifact') &&
    r.request().method() === 'POST')
  await dialog.getByTestId('save-button').click()
  const file = await pending
  expect(file.suggestedFilename()).toMatch(/\.br$/i)
  const data = JSON.parse(await readFile(await file.path(), 'utf8'))
  const reply = await response
  expect(reply.headers()['x-dicomvision-registration-checked']).toBe('1')
  expect(reply.headers()['x-dicomvision-pet-display-checked']).toBe('1')
  const { expectedPetDisplay, displayedPetSettings } = reply.request().postDataJSON()
  if (displayedPetSettings) expect(reply.headers()['x-dicomvision-local-display-checked']).toBe('1')
  const shown = displayedPetSettings ?? expectedPetDisplay
  expect(shown).toEqual({ petUnit: data.pet.unit, petWindowMin: data.pet.window.min, petWindowMax: data.pet.window.max })
  const { translateRowMm, translateColMm, rotationDegrees } = data.registration
  expect(reply.request().postDataJSON().expectedRegistration).toEqual({ translateRowMm, translateColMm, rotationDegrees })
  if (await dialog.isVisible()) await dialog.getByRole('button', { name: '取消' }).click()
  await page.getByRole('button', { name: '关闭导出提示' }).click()
  return data
}

async function load(page: Page, pair: Pair, accepted: boolean) {
  await controls(page)
  const pending = page.waitForEvent('filechooser')
  await page.getByTestId('fusion-registration-dock-action-load').click()
  await (await pending).setFiles({ name: 'selection.br', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(pair)) })
  const result = accepted ? '配准文件已加载。' : '加载配准文件失败，请确认 CT/PET 序列匹配。'
  await expect(page.getByText(result, { exact: true }).first()).toBeVisible()
}

test('registration retains both CT and PET evidence, including null on a legacy side', async ({ page, isMobile }) => {
  test.skip(isMobile)
  test.setTimeout(60_000)
  const sent: Pair[] = []
  const actions: unknown[] = []
  const extraSaves: string[] = []
  page.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string' || !payload.includes('["view_operation",')) return
      const operation = JSON.parse(payload.slice(payload.indexOf('[')))[1]
      if (operation.opType === 'fusionRegistration' && operation.subOpType === 'save') extraSaves.push(operation.viewId)
      if (operation.fusionRegistrationFile) {
        sent.push(operation.fusionRegistrationFile)
        actions.push(operation.actionType)
      }
    })
  })
  const confirmations: string[] = []
  page.on('dialog', async dialog => {
    confirmations.push(dialog.message())
    await dialog.accept()
  })
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const picker = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /上传文件夹/ }).click()
  await (await picker).setFiles(fixturePath('e2e-gradient-fusion'))
  await confirmWebUpload(page)
  await page.getByText('Fusion CT truth', { exact: true }).click({ button: 'right' })
  await page.getByText('PET/CT 融合浏览', { exact: true }).click()
  const pane = page.locator('.viewer-viewport[data-viewport-key="fusion-overlay-ax"]')
  const image = process.env.VITE_CLIENT_SLICE_RENDERING === '1'
    ? 'canvas.viewer-numeric-slice' : 'img.viewer-image-buffer--active'
  await expect(pane.locator(image)).toBeVisible()

  await page.getByTitle('PET 强度范围 选项', { exact: true }).click()
  const upper = page.locator('.viewer-toolbar-dock-panel-content__pet-current-upper-input')
  const before = Number(await upper.inputValue())
  expect(before).toBeCloseTo(22.344, 3)
  await upper.fill(String(before * 0.6))
  await upper.press('Enter')
  await expect(upper).toHaveValue('13.4064')

  const exported = await save(page)
  expect(exported.pet.window.max).toBeCloseTo(13.4064, 5)
  expect(exported).toMatchObject({ format: 'DicomVisionFusionRegistration', version: 2 })
  for (const side of [exported.ct, exported.pet]) expect(side.sourceFingerprint).toMatch(/^[\da-f]{64}$/)
  expect(exported.ct.sourceFingerprint).not.toEqual(exported.pet.sourceFingerprint)
  exported.registration.translateRowMm = 3
  await load(page, exported, true)
  expect((await save(page)).registration.translateRowMm).toBe(3)
  expect(sent).toEqual([exported])
  expect(confirmations).toEqual([])

  const legacy = structuredClone(exported)
  legacy.version = 1
  delete legacy.pet.sourceFingerprint
  delete legacy.ct.sourceFingerprint
  legacy.registration.translateRowMm = 6
  for (const side of ['ct', 'pet'] as const) {
    const incomplete = { ...legacy, [side]: { ...legacy[side], sourceFingerprint: null } }
    await load(page, incomplete, false)
    await expect.poll(() => sent.at(-1)).toEqual(incomplete)
    expect((await save(page)).registration.translateRowMm).toBe(3)
  }
  await load(page, legacy, true)
  expect((await save(page)).registration.translateRowMm).toBe(6)
  expect(actions).toEqual([undefined, undefined, undefined, undefined])
  expect(extraSaves).toEqual([])
  expect(confirmations).toHaveLength(3)
  for (const text of confirmations) expect(text).toContain('旧版配准文件')
})

test('mobile saves the painted PET/CT alignment in this session with an acknowledgement', async ({ page, isMobile }) => {
  test.skip(!isMobile)
  test.setTimeout(40_000)
  const sent: unknown[] = []
  const downloads: string[] = []
  page.on('download', f => downloads.push(f.suggestedFilename()))
  page.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string' || !payload.includes('["view_operation",')) return
      const op = JSON.parse(payload.slice(payload.indexOf('[')))[1]
      if (op.opType === 'fusionRegistration' && op.subOpType === 'save') sent.push(op)
    })
  })
  await page.goto('/m')
  const picker = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await picker).setFiles(fixturePath('e2e-gradient-fusion'))
  await confirmWebUpload(page)
  await page.getByTestId('mobile-open-petct-fusion').first().tap()
  const pane = page.getByTestId('mobile-petct-fusion-primary')
  await expect(pane).toHaveAttribute('data-fusion-pane-key', 'fusion-overlay-ax')
  await expect(pane.locator('canvas.viewer-numeric-slice:visible, img.viewer-image-buffer--active:visible').first()).toBeVisible()
  await page.getByTestId('mobile-tool-fusion').tap()
  await page.getByTestId('mobile-tool-fusionRegistrationToggle').tap()
  const saveButton = page.getByTestId('mobile-tool-fusionRegistrationSave')
  await expect(saveButton).toBeEnabled()
  await saveButton.tap()
  await expect(page.getByText(/配准位置已保存到当前会话|Registration saved in this session/).first()).toBeVisible()
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ expectedRegistration: { translateRowMm: 0, translateColMm: 0, rotationDegrees: 0 } })
  expect(sent[0]).not.toHaveProperty('actionType')
  expect(downloads).toHaveLength(0)
})
