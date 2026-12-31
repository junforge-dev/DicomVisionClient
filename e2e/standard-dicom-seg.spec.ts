import { confirmWebUpload, pickDicomFiles } from './web-upload'
import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const fixture = fileURLToPath(new URL('./fixtures/standard-seg/', import.meta.url))
const serverRoot = process.env.DICOM_VISION_E2E_SERVER_ROOT ?? resolve(fixture, '../../../../DicomVisionServer')

async function showSlice(page: Page, index: number) {
  const control = page.getByTestId('seg-slice')
  await control.focus()
  await control.press('Home')
  for (let k = 0; k < index; k++) await control.press('ArrowRight')
  await expect(page.getByTestId('seg-canvas')).toHaveAttribute('data-slice-index', String(index))
}

async function clickVoxel(page: Page, row: number, column: number, rows = 32, columns = 32) {
  const canvas = page.getByTestId('seg-canvas')
  const box = await canvas.boundingBox()
  if (!box) throw new Error('The SEG canvas is not visible')
  await canvas.click({ position: { x: (column + 0.5) * box.width / columns, y: (row + 0.5) * box.height / rows } })
}

async function openEditor(page: Page, prepare?: () => Promise<void>, folder = fixture) {
  await page.goto('/')
  await page.getByRole('button', { name: /简体中文/ }).click()
  await prepare?.()
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  if (folder === fixture) {
    const sources = Array.from({ length: 5 }, (_, i) => resolve(fixture, 'source', i + '.dcm'))
    await pickDicomFiles(page, [...sources, resolve(fixture, 'seg/source-seg.dcm')], false)
  } else {
    const pick = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: /上传文件夹/ }).click()
    await (await pick).setFiles(folder)
  }
  await confirmWebUpload(page)
  const card = page.locator('.series-list-card').filter({ has: page.locator('.series-modality-chip', { hasText: /^SEG$/ }) })
  await card.locator('button').first().dblclick()
  await expect(page.getByTestId('seg-canvas')).toHaveAttribute('data-slice-index', /\d+/)
}

test('edits an overlapping Slicer SEG and exports both segments on the original CT grid', async ({ page, isMobile }, info) => {
  test.skip(isMobile, 'The native-plane editor opens from the desktop workspace series list.')
  await openEditor(page)

  await showSlice(page, 2)
  await page.getByTestId('seg-erase').click()
  await clickVoxel(page, 13, 16)
  await page.getByTestId('seg-undo').click()
  await page.getByTestId('seg-redo').click()
  await showSlice(page, 0)
  await page.getByTestId('seg-brush').click()
  await clickVoxel(page, 17, 19)

  const download = page.waitForEvent('download')
  await page.getByTestId('seg-export').click()
  const output = info.outputPath('edited.dcm')
  await (await download).saveAs(output)
  execFileSync(resolve(serverRoot, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python'), [
    fileURLToPath(new URL('./support/checkEditedDicomSeg.py', import.meta.url)), fixture, output,
  ])
})

test('pending DICOM SEG export keeps its original directory or browser download', async ({ page, context, isMobile }) => {
  test.skip(isMobile, 'The native-plane editor opens from the desktop workspace series list.')
  async function chooseDirectory(tab: Page, name: string) {
    await tab.evaluate(async name => {
      const root = await navigator.storage.getDirectory()
      const directory = await root.getDirectoryHandle(name, { create: true })
      Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: async () => directory })
    }, name)
    const locale = tab.locator('.app-initial-locale')
    if (await locale.isVisible()) await locale.getByRole('button', { name: /简体中文/ }).click()
    await tab.getByRole('button', { name: /打开设置|Open Settings/ }).first().click()
    const group = tab.getByTestId('settings-group-export')
    if (await group.getAttribute('aria-expanded') !== 'true') await group.click()
    await tab.getByTestId('settings-section-dicomExport').click()
    await tab.getByRole('button', { name: /^(自定义位置|Custom Location)/i }).click()
    await tab.getByRole('button', { name: /^(选择位置|Choose Location)$/i }).click()
    await expect(tab.getByText(name, { exact: true }).first()).toBeVisible()
    await tab.getByRole('button', { name: /关闭设置|Close Settings/i }).click()
  }
  let custom = false
  await openEditor(page, async () => {
    custom = await page.evaluate(() => 'showDirectoryPicker' in window)
    if (test.info().project.name === 'web-chrome') expect(custom).toBe(true)
    if (custom) await chooseDirectory(page, 'original')
  })
  const fallback = custom ? null : page.waitForEvent('download')
  let downloads = 0
  page.on('download', () => downloads++)
  const peer = await context.newPage()
  await peer.goto('/')
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const posted = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/export'))
  await page.route('**/dicom/seg/*/export', async route => {
    const encoded = await route.fetch()
    await held
    await route.fulfill({ response: encoded })
  }, { times: 1 })
  try {
    await page.getByTestId('seg-export').click()
    await posted
    expect(downloads).toBe(0)
    if (custom) await chooseDirectory(peer, 'later')
  } finally { release() }
  if (fallback) {
    const file = await fallback
    expect(file.suggestedFilename()).toBe('segmentation.dcm')
    expect((await readFile((await file.path())!)).toString('ascii', 128, 132)).toBe('DICM')
    expect(downloads).toBe(1)
    return
  }
  await expect(page.getByText(/已保存 DICOM SEG/)).toBeVisible()
  expect(downloads).toBe(0)
  const saved = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    const original = await root.getDirectoryHandle('original')
    const later = await root.getDirectoryHandle('later')
    const file = await (await original.getFileHandle('segmentation.dcm')).getFile()
    return {
      signature: new TextDecoder().decode(await file.slice(128,132).arrayBuffer()),
      inLater: await later.getFileHandle('segmentation.dcm').then(() => true, (e: DOMException) => e.name),
    }
  })
  expect(saved).toEqual({ signature: 'DICM', inLater: 'NotFoundError' })
})


const desktop = process.env.DICOM_VISION_E2E_VOXPLANE_ROOT
if (desktop) {
  test('VoxPlane oblique CT and SEG retain patient space and exactly three edits on reimport', async ({ page, isMobile }, info) => {
    test.skip(isMobile, 'The SEG editor opens from the desktop workspace.')
    const python = resolve(desktop, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python')
    const helper = fileURLToPath(new URL('./support/voxplaneSeg.py', import.meta.url))
    const input = info.outputPath('voxplane-source')
    const invoke = (...args: string[]) => execFileSync(python, ['-IB', helper, desktop, input, ...args], { encoding: 'utf8' })
    invoke()
    await openEditor(page, undefined, input)
    await showSlice(page, 0)
    await page.getByTestId('seg-diameter').selectOption('1')
    await page.getByTestId('seg-brush').click()
    for (const column of [1, 2, 3]) await clickVoxel(page, 0, column, 9, 11)
    await page.getByTestId('seg-undo').click()
    await expect(page.getByTestId('seg-redo')).toBeEnabled()
    await page.getByTestId('seg-redo').click()
    const download = page.waitForEvent('download')
    await page.getByTestId('seg-export').click()
    const output = info.outputPath('modified.dcm')
    await (await download).saveAs(output)
    expect(invoke(output)).toContain('Verified 396 HU values and 396 mask voxels')
  })
}
