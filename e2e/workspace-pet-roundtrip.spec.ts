import { confirmWebUpload } from './web-upload'
import { execFileSync } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { setMeasurementPrecision } from './measurement-settings'

const server = resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ??
  resolve(dirname(fileURLToPath(import.meta.url)), '../../DicomVisionServer'))
const title = 'DicomVision quantitative PET truth'
const numeric = (page: Page) => page.locator('canvas.viewer-numeric-slice:visible')
const frame = (page: Page) => page.locator('.stack-slice-slider:visible')
const windowMax = (page: Page) => page.getByTestId('pet-range-high')

async function enterAndImport(page: Page, url: string, files: string[]) {
  await page.goto(url)
  await page.locator('.app-initial-locale').getByRole('button', { name: /English/ }).click()
  await page.getByRole('button', { name: 'Upload DICOM', exact: true }).click()
  const [picker] = await Promise.all([page.waitForEvent('filechooser'),
    page.getByRole('button', { name: /^Upload Files/i }).click()])
  await picker.setFiles(files)
  await confirmWebUpload(page)
  await expect(page.locator('.series-list-card')).toHaveText(new RegExp(title), { timeout: 30_000 })
}

async function expectSample(page: Page, sample: RegExp) {
  await page.locator('[data-active-render-surface="true"]:visible').hover()
  await expect(page.locator('.viewer-corner-line:visible').filter({ hasText: sample })).toBeVisible()
}

async function makePetFiles(fixture: string, mode: 'uniform' | 'split' | 'low' = 'uniform') {
  // At acquisition the injected dose is 50 MBq: 5000 Bq/ml * 70000 g / 50 MBq = 7 SUVbw.
  execFileSync(resolve(server, '.venv/bin/python'), ['-c', `
import sys
from pathlib import Path
import numpy as np
from tests.support.dicom_phantoms import write_pet_bqml_series
pixels = np.broadcast_to(np.array([2000, 3000, 5000])[:, None, None], (3, 48, 48)).copy()
if sys.argv[2] == 'split':
    pixels[2, :, :24], pixels[2, :, 24:] = 4000, 6000
elif sys.argv[2] == 'low':
    pixels[2, :, :] = 3
write_pet_bqml_series(Path(sys.argv[1]), pixels, patient_weight_kg=70,
    injected_dose_bq=100_000_000, radionuclide_half_life_s=3600,
    injection_datetime="20260101110000", acquisition_datetime="20260101120000")
`, fixture, mode], { cwd: server })
  return (await readdir(fixture)).sort().map(name => resolve(fixture, name))
}

test('PET measurement precision changes the visible card but not the quantitative CSV', async ({ page, baseURL }, info) => {
  test.skip(info.project.name !== 'pet-roundtrip-chrome', 'Use the isolated numeric PET configuration')
  await enterAndImport(page, baseURL!, await makePetFiles(info.outputPath('low-pet'), 'low'))
  await page.getByText(title, { exact: true }).dblclick()
  await expect(numeric(page)).toHaveAttribute('data-renderer', 'WebGL2')
  await frame(page).press('End')
  await expectSample(page, /X:\d+ Y:\d+ 0\.004 g\/ml/)
  await page.getByTitle('Measure options', {exact:true}).click()
  await page.getByText('Rect', {exact:true}).filter({visible:true}).click()
  const b = (await numeric(page).boundingBox())!
  const [x,y] = [b.x+b.width/2, b.y+b.height/2]
  await page.mouse.move(x-50,y-50)
  await page.mouse.down()
  await page.mouse.move(x+50,y+50,{steps:6})
  await page.mouse.up()
  const mean = page.locator('.w-max:visible .font-mono').filter({hasText:/^Mean/}).locator('span').last()
  const csv = async (name:string) => {
    await page.getByTitle('Export options', {exact:true}).click()
    const [download] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('menuitem', {name:/Current slice measurements \(CSV\)/}).click({position:{x:20,y:20}})])
    const path = info.outputPath(name+'.csv')
    await download.saveAs(path)
    return readFile(path)
  }
  const unit = ' g/ml (SUVbw)'
  await expect(mean).toHaveText('0.0042'+unit)
  const original = await csv('auto')
  const sliceRequests:string[] = []
  page.on('request', req => { if (req.url().endsWith('/view/slice')) sliceRequests.push(req.url()) })
  for (const [places,expected] of [['0','0'],['1','0.0'],['2','0.00'],['3','0.004'],['auto','0.0042']] as const) {
    await setMeasurementPrecision(page, places)
    await expect(mean).toHaveText(expected+unit)
    expect((await csv('precision-'+places)).equals(original)).toBe(true)
  }
  expect(sliceRequests).toEqual([])
  const rawMean=execFileSync(resolve(server,'.venv/bin/python'),['-c',
    'import csv,sys; print(next(row["value"] for row in csv.DictReader(open(sys.argv[1],encoding="utf-8-sig")) if row["quantity"]=="mean"))',
    info.outputPath('auto.csv')], {encoding:'utf8'})
  expect(Number(rawMean)).toBeCloseTo(.0042,12)
})

test('standalone numeric PET Stack restores quantitative display from a downloaded workspace', async ({
  browser, page, baseURL
}, info) => {
  test.skip(info.project.name !== 'pet-roundtrip-chrome', 'Use the isolated numeric PET configuration')
  const files = await makePetFiles(info.outputPath('synthetic-pet'))
  await enterAndImport(page, baseURL!, files)
  await page.getByText(title, { exact: true }).dblclick()
  await expect(numeric(page)).toHaveAttribute('data-renderer', 'WebGL2', { timeout: 30_000 })
  await expect(page.getByRole('radio', { name: 'g/ml (SUVbw)', exact: true })).toBeChecked()
  await expect(frame(page)).toHaveAttribute('max', '3')
  await expect(frame(page)).not.toHaveValue('3')
  await frame(page).press('End')
  await expectSample(page, /X:\d+ Y:\d+ 7\.000 g\/ml/)
  await page.getByRole('radio', { name: 'kBq/ml', exact: true }).click()
  const activity = /X:\d+ Y:\d+ 5\.000 kBq\/ml/
  await expectSample(page, activity)
  await expect(windowMax(page)).toBeEnabled()
  const max = await windowMax(page).inputValue() === '4.25' ? '3.25' : '4.25'
  await windowMax(page).fill(max)
  await windowMax(page).press('Enter')

  const expectSavedDisplay = async (view: Page) => {
    await expect(numeric(view)).toHaveAttribute('data-renderer', 'WebGL2')
    await expect(frame(view)).toHaveValue('3')
    await expect(view.locator('.viewer-corner-line:visible').filter({ hasText: `PET:0.00--${max}kBq/ml` })).toBeVisible()
    await expectSample(view, activity)
  }
  await expectSavedDisplay(page)
  await page.screenshot({ path: info.outputPath('before-save.png') })
  await expect(page.getByTestId('workspace-file-save')).toBeEnabled()
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }),
    page.getByTestId('workspace-file-save').click()])
  const path = info.outputPath('pet.workspace.json')
  await download.saveAs(path)
  const doc = JSON.parse(await readFile(path, 'utf8'))
  expect(doc.tabs).toEqual([expect.objectContaining({ type: 'Stack', index: 2,
    display: expect.objectContaining({ petUnit: 'kBqml', width: Number(max), center: Number(max) / 2 }) })])

  const fresh = await browser.newContext({ viewport: page.viewportSize()! })
  try {
    const target = await fresh.newPage()
    await enterAndImport(target, baseURL!, [...files].reverse())
    await expect(target.getByRole('tab')).toHaveCount(0)
    const [picker] = await Promise.all([target.waitForEvent('filechooser'),
      target.getByTestId('workspace-file-open').click()])
    await picker.setFiles(path)
    await expect(target.getByRole('tab')).toHaveCount(1)
    const intensity = target.getByRole('button', { name: 'PET Intensity options', exact: true })
    await expect(intensity).toBeVisible()
    if (await intensity.getAttribute('aria-expanded') !== 'true') await intensity.click()
    await expect(target.getByRole('radio', { name: 'kBq/ml', exact: true })).toBeChecked()
    await expect(target.getByRole('radio', { name: 'g/ml (SUVbw)', exact: true })).not.toBeChecked()
    await expectSavedDisplay(target)
    await target.screenshot({ path: info.outputPath('after-restore.png') })
    await frame(target).click()
    await expect(target.locator('.viewer-corner-line:visible').filter({ hasText: /^Im: 2\/3$/ })).toBeVisible()
    await expectSample(target, /X:\d+ Y:\d+ 3\.000 kBq\/ml/)
    await frame(target).press('End')
    await expect(target.locator('.viewer-corner-line:visible').filter({ hasText: /^Im: 3\/3$/ })).toBeVisible()
    await expectSavedDisplay(target)
  } finally {
    await fresh.close()
  }
})

for (const version of [3,4]) test(`measured PET v${version} restores ROI geometry and recomputes activity in the saved unit`, async ({
  playwright, page: target, baseURL
}, info) => {
  test.skip(info.project.name !== 'pet-roundtrip-chrome', 'Use the isolated numeric PET configuration')
  const files = await makePetFiles(info.outputPath('synthetic-pet'), 'split')
  const path = info.outputPath('measured-pet.workspace.json')
  const source = await playwright.chromium.launch({ channel: 'chrome', headless: false })
  const author = await source.newPage({ viewport: target.viewportSize()! })
  const errors: string[] = []
  for (const p of [author, target]) p.on('pageerror', e => errors.push(e.message))
  const unitPanel = async (p: Page) => {
    const button = p.getByRole('button', { name: 'PET Intensity options', exact: true })
    if (await button.getAttribute('aria-expanded') !== 'true') await button.click()
  }
  const labels = (p: Page) => p.locator('.w-max:visible').filter({ has: p.locator('.font-mono.whitespace-nowrap') })
  const stats = async (p: Page, unit: string, values: number[]) => {
    await expect(labels(p)).toHaveCount(1)
    for (const [i, name] of ['Min', 'Mean', 'Max', 'SD'].entries()) {
      const row = labels(p).locator('.font-mono').filter({ hasText: new RegExp('^' + name) })
      await expect(row.locator('span').last()).toHaveText(`${values[i]} ${unit}`)
    }
  }
  try {
    await enterAndImport(author, baseURL!, files)
    await author.getByText(title, { exact: true }).dblclick()
    await expect(numeric(author)).toHaveAttribute('data-renderer', 'WebGL2', { timeout: 30_000 })
    await frame(author).press('End')
    await expect(author.locator('.viewer-corner-line:visible').filter({ hasText: /^Im: 3\/3$/ })).toBeVisible()
    await unitPanel(author)
    await expect(author.getByRole('radio', { name: 'g/ml (SUVbw)', exact: true })).toBeChecked()
    await author.getByRole('radio', { name: 'kBq/ml', exact: true }).click()
    await author.getByTitle('Measure options', { exact: true }).click()
    await author.getByText('Rect', { exact: true }).filter({ visible: true }).click()
    // A centered 12x12 ROI on the fitted square image covers 72 voxels of each activity.
    const b = (await numeric(author).boundingBox())!
    const half = Math.min(b.width, b.height) / 8, x = b.x + b.width / 2, y = b.y + b.height / 2
    await author.mouse.move(x - half, y - half)
    await author.mouse.down()
    await author.mouse.move(x + half, y + half, { steps: 8 })
    await author.mouse.up()
    await stats(author, 'kBq/ml', [4, 5, 6, 1])
    if (version === 4) {
      const box = (await labels(author).boundingBox())!
      await author.mouse.move(box.x+4,box.y+4)
      await author.mouse.down()
      await author.mouse.move(box.x-46,box.y-26,{steps:8})
      await author.mouse.up()
      await expect.poll(async()=>Math.abs((await labels(author).boundingBox())!.x-box.x+50)).toBeLessThan(2)
      await stats(author, 'kBq/ml', [4, 5, 6, 1])
    }
    await author.screenshot({ path: info.outputPath('authored-kbqml.png') })
    let prompt: { type: string; message: string } | undefined
    author.once('dialog', async d => { prompt = { type: d.type(), message: d.message() }; await d.accept() })
    const [download] = await Promise.all([author.waitForEvent('download', { timeout: 15_000 }),
      author.getByTestId('workspace-file-save').click()])
    expect(prompt).toEqual({ type: 'confirm', message: expect.stringMatching(/measurement geometry/i) })
    await download.saveAs(path)
  } catch (error) {
    await author.screenshot({ path: info.outputPath('author-failure.png') })
    throw error
  } finally { await source.close() }

  const raw = await readFile(path, 'utf8')
  const doc = JSON.parse(raw)
  const digest = expect.stringMatching(/^[0-9a-f]{64}$/)
  const point = [expect.any(Number), expect.any(Number), expect.any(Number)]
  expect(doc).toMatchObject({ format: 'DicomVisionWorkspace', version, active: 0,
    sources: [{ fingerprint: digest, instanceCount: 3 }],
    tabs: [{ type: 'Stack', index: 2, source: 0, display: { petUnit: 'kBqml' } }] })
  expect(doc.tabs[0].measurements).toEqual([{ id: digest, plane: digest, index: 2, scope: 'image',
    tool: 'rect', patient: true, points: [point, point], roiCorners: [point, point, point, point],
    ...(version===4 ? {labelAnchor:point} : {}) }])
  expect(raw).not.toMatch(/"\d+(?:\.\d+){3,}"|uid"|"(?:metrics|quantities|labelLines|mean|min|max|sd|area|sampleCount)"\s*:/i)

  expect(await target.context().storageState()).toEqual({ cookies: [], origins: [] })
  await enterAndImport(target, baseURL!, [...files].reverse())
  await expect(target.getByRole('tab')).toHaveCount(0)
  const [picker] = await Promise.all([target.waitForEvent('filechooser'), target.getByTestId('workspace-file-open').click()])
  await picker.setFiles(path)
  await expect(target.getByRole('region', { name: 'Workspace document' }).getByRole('status'))
    .toHaveText('Workspace document restored.')
  await expect(numeric(target)).toHaveAttribute('data-renderer', 'WebGL2')
  await expect(frame(target)).toHaveValue('3')
  await unitPanel(target)
  await expect(target.getByRole('radio', { name: 'kBq/ml', exact: true })).toBeChecked()
  await stats(target, 'kBq/ml', [4, 5, 6, 1])
  await target.screenshot({ path: info.outputPath('restored-kbqml.png') })
  await frame(target).fill('2')
  await expectSample(target, /X:\d+ Y:\d+ 3\.000 kBq\/ml/)
  await expect(labels(target)).toHaveCount(0)
  await frame(target).press('End')
  await stats(target, 'kBq/ml', [4, 5, 6, 1])
  await target.getByRole('radio', { name: 'g/ml (SUVbw)', exact: true }).click()
  await stats(target, 'g/ml (SUVbw)', [5.6, 7, 8.4, 1.4])
  await target.screenshot({ path: info.outputPath('restored-switched-suvbw.png') })
  expect(errors).toEqual([])
})
