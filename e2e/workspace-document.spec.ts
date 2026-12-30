import { confirmWebUpload } from './web-upload'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

import { observeNumericSources, neighborReference } from './stack-workspace-pixels'

const here = dirname(fileURLToPath(import.meta.url))
const server = resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? resolve(here, '../../DicomVisionServer'))
type Source = { title: string; files: string[]; frameHashes?: string[] }
type Fixture = { sources: [Source, Source]; changed: string }

const tabs = (page: Page) => page.getByRole('tablist').getByRole('tab')
const selected = (page: Page) => page.locator('.series-list-card--selected')
const tag = (page: Page) => page.locator('.dicom-tag-view')

async function enter(page: Page, url: string) {
  await page.goto(url)
  await page.locator('.app-initial-locale').getByRole('button', { name: /English/ }).click()
}

async function importFiles(page: Page, files: string[], expectedSeriesCount: number) {
  await page.getByRole('button', { name: 'Upload DICOM', exact: true }).click()
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: /^Upload Files/i }).click()
  ])
  await chooser.setFiles(files)
  await confirmWebUpload(page)
  await expect(page.locator('.series-list-card')).toHaveCount(expectedSeriesCount, { timeout: 30_000 })
}

async function openTag(page: Page, source: Source, number: number) {
  await page.locator('.series-list-card').getByText(source.title, { exact: true }).click()
  await page.getByRole('button', { name: 'DICOM Tags', exact: true }).click()
  await tag(page).getByRole('navigation').getByRole('button', { name: `Series item ${number}`, exact: true }).click()
  await expectInstance(page, source, number)
}

async function expectInstance(page: Page, source: Source, number: number) {
  const view = tag(page)
  await expect(view.locator('[aria-current="page"]')).toHaveText(String(number))
  await view.locator('.tag-search-field input').fill('ImageComments')
  const marker = source.title.replace('Workspace phantom', 'Phantom')
  await expect(view.getByText(`${marker} instance ${number}`, { exact: true })).toBeVisible()
}

async function openDocument(page: Page, path: string) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByTestId('workspace-file-open').click()
  ])
  expect(await chooser.element().getAttribute('data-testid')).toBe('workspace-file-input')
  await chooser.setFiles(path)
}

for (const launch of ['new window', 'duplicate tab'] as const) {
  test(`workspace isolation: ${launch} can receive its own first image`, async ({ page, context, baseURL, isMobile }, info) => {
    test.skip(isMobile, 'Desktop workspace')
    const { sources: [first, second] }: Fixture = JSON.parse(execFileSync(
      resolve(server, '.venv/bin/python'), [resolve(here, 'prepare-workspace-fixture.py'), info.outputPath('dicom')],
      { cwd: server, encoding: 'utf8' }
    ))
    const id = (p: Page) => p.evaluate(() => sessionStorage.getItem('dicomVision.workspaceId'))
    const image = (p: Page) => p.locator('img.viewer-image-buffer--active:visible, canvas.viewer-numeric-slice:visible').first()
    const show = async (p: Page, source: Source) => {
      await importFiles(p, source.files, 1)
      await expect(p.locator('.series-list-card')).toContainText(source.title)
      await p.locator('.series-list-card > button').first().dblclick()
      await expect(image(p)).toBeVisible()
    }
    await enter(page, baseURL!)
    await show(page, first)
    const original = await id(page)
    expect(original).toBeTruthy()
    let copy: Page
    if (launch === 'new window') {
      const popup = page.waitForEvent('popup')
      await page.evaluate(() => { window.open('/', '_blank') })
      copy = await popup
    } else {
      // A duplicated tab inherits session storage but has no opener.
      copy = await context.newPage()
      await copy.addInitScript(value => sessionStorage.setItem('dicomVision.workspaceId', value), original!)
      await copy.goto(baseURL!)
    }
    await expect(copy.getByRole('button', { name: 'Upload DICOM', exact: true })).toBeVisible()
    await expect.poll(() => id(copy)).not.toBe(original)
    await show(copy, second)
    expect(await id(page)).toBe(original)
    await expect(page.locator('.series-list-card')).toHaveCount(1)
    await expect(page.locator('.series-list-card')).toContainText(first.title)
    await expect(image(page)).toBeVisible()
    await copy.close()
  })
}

for (const mode of ['round trip', 'locate originals', 'changed bytes', 'no sidebar selection'] as const) {
  test(`TAG workspace v1: ${mode}`, async ({ browser, page, baseURL, isMobile }, info) => {
    test.skip(isMobile, 'Desktop TAG workspace')
    test.setTimeout(90_000)
    const { sources: [a, b], changed }: Fixture = JSON.parse(execFileSync(
      resolve(server, '.venv/bin/python'), [resolve(here, 'prepare-workspace-fixture.py'), info.outputPath('dicom')],
      { cwd: server, encoding: 'utf8' }
    ))
    const path = info.outputPath('saved.workspace.json')
    await test.step('Save two ordered TAG views with the first tab active', async () => {
      await enter(page, baseURL!)
      await importFiles(page, b.files, 1)
      await importFiles(page, a.files, 2)
      await expect(page.locator('.series-list-card')).toContainText([a.title, b.title])
      await openTag(page, b, 3)
      await openTag(page, a, 2)
      await tabs(page).first().click()
      await expect(selected(page)).toContainText(b.title)
      await expectInstance(page, b, 3)
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByTestId('workspace-file-save').click()
      ])
      await download.saveAs(path)
      const doc = JSON.parse(await readFile(path, 'utf8'))
      expect(doc).toEqual({
        format: 'DicomVisionWorkspace', version: 1, active: 0, selected: 1,
        sources: [2, 3].map(instanceCount => ({ instanceCount, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) })),
        tabs: [
          { type: 'TAG', source: 1, index: 2 },
          { type: 'TAG', source: 0, index: 1 }
        ]
      })
      if (mode === 'no sidebar selection') await writeFile(path, JSON.stringify({ ...doc, selected: null }))
    })

    // No cookies, storage or open views are carried into the restore session.
    const fresh = await browser.newContext()
    try {
      const target = await fresh.newPage()
      await enter(target, baseURL!)
      if (mode !== 'locate originals') {
        const reversedB = [...b.files].reverse()
        if (mode === 'changed bytes') reversedB[0] = changed
        await importFiles(target, [...a.files].reverse(), 1)
        await importFiles(target, reversedB, 2)
        await expect(target.locator('.series-list-card')).toContainText([b.title, a.title])
        await target.locator('.series-list-card').getByText(a.title, { exact: true }).click()
        await expect(selected(target)).toContainText(a.title)
      }
      await expect(tabs(target)).toHaveCount(0)

      if (mode !== 'changed bytes') {
        await openDocument(target, path)
        if (mode === 'locate originals') {
          await expect(target.getByRole('status').filter({ hasText: 'Original DICOM files are missing' })).toBeVisible()
          await expect(tabs(target)).toHaveCount(0)
          const [picker] = await Promise.all([
            target.waitForEvent('filechooser'),
            target.getByTestId('workspace-file-locate').click()
          ])
          expect(await picker.element().getAttribute('webkitdirectory')).not.toBeNull()
          await picker.setFiles(info.outputPath('dicom/originals'))
          await confirmWebUpload(target)
          await expect(target.locator('.series-list-card')).toHaveCount(2, { timeout: 30_000 })
          await target.getByTestId('workspace-file-retry').click()
        }
        await expect(tabs(target).locator('.viewer-tab-type')).toHaveText([/tag/i, /tag/i])
        await expect(target.locator('.series-list-card')).toContainText([a.title, b.title])
        await expect(tabs(target).first()).toHaveAttribute('aria-selected', 'true')
        if (mode === 'no sidebar selection') await expect(selected(target)).toHaveCount(0)
        else await expect(selected(target)).toContainText(b.title)
        await expectInstance(target, b, 3)
        await target.screenshot({ path: info.outputPath('restored-tag.png'), animations: 'disabled' })
        await tabs(target).nth(1).click()
        await expectInstance(target, a, 2)
      } else {
        const cards = target.locator('.series-list-card')
        const before = await cards.allTextContents()
        await openDocument(target, path)
        await expect(target.getByRole('status').filter({ hasText: 'Original DICOM files are missing' })).toBeVisible()
        await expect(target.getByTestId('workspace-file-retry')).toBeVisible()
        await expect(tabs(target)).toHaveCount(0)
        expect(await cards.allTextContents()).toEqual(before)
        await expect(selected(target)).toContainText(a.title)
        await target.screenshot({ path: info.outputPath('changed-source.png'), animations: 'disabled' })
      }
    } finally {
      await fresh.close()
    }
  })
}

const canvas = (page: Page) => page.locator('canvas.viewer-numeric-slice:visible')
const slider = (page: Page) => page.locator('.stack-slice-slider:visible')
const overlay = (page: Page, prefix: RegExp) => page.locator('.viewer-corner-line:visible').filter({ hasText: prefix })
const voi = (page: Page) => overlay(page, /^W:\s*-?\d+.*\bL:\s*-?\d+/)
const workspaceStatus = (page: Page) => page.getByRole('region', { name: 'Workspace document' }).getByRole('status')

async function raster(page: Page) {
  return canvas(page).evaluate(async (el: HTMLCanvasElement) => {
    const rgba = el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data
    let colored = 0
    for (let i = 0; i < rgba.length; i += 4) {
      if (Math.abs(rgba[i] - rgba[i + 2]) > 10) colored++
    }
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', rgba.buffer))
    const hash = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
    const rgb = (x: number, y: number) => {
      const i = 4 * (Math.floor(y * el.height) * el.width + Math.floor(x * el.width))
      return Array.from(rgba.subarray(i, i + 3))
    }
    return { width: el.width, height: el.height, colored, hash, samples: [rgb(.5, .5), rgb(.65, .6)] }
  })
}

async function confirmedRaster(page: Page, frame: number, total: number) {
  await expect(slider(page)).toHaveValue(String(frame))
  await expect(overlay(page, /^Im:/)).toHaveText(`Im: ${frame}/${total}`)
  const paint = () => page.evaluate(() => new Promise<void>(done =>
    requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  await paint()
  const result = await raster(page)
  await paint()
  expect(await raster(page), 'Two painted frames must agree before using a reference').toEqual(result)
  expect(result.colored).toBeGreaterThan(1000)
  return result
}

async function dragStack(page: Page, tool: string, dx: number, dy: number) {
  await page.getByTitle(new RegExp(`^${tool}( options)?$`)).click()
  const box = (await canvas(page).boundingBox())!
  const x = box.x + box.width * 0.5, y = box.y + box.height * 0.65
  const before = await raster(page)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 8 })
  await page.mouse.up()
  await expect.poll(() => raster(page), { message: `${tool} changes displayed pixels` }).not.toEqual(before)
}

test.describe('Numeric Stack workspace', () => {
  test('mixed TAG and Stack round trip retains visible display through navigation', async ({ browser, page, baseURL, isMobile }, info) => {
    test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1', 'Desktop numeric renderer')
    test.setTimeout(90_000)
    const errors: string[] = []
    const recordError = (error: Error) => errors.push(error.message)
    page.on('pageerror', recordError)
    const originalSources = observeNumericSources(page)
    const { sources: [a, b] }: Fixture = JSON.parse(execFileSync(resolve(server, '.venv/bin/python'),
      [resolve(here, 'prepare-workspace-fixture.py'), info.outputPath('dicom'), '--numeric-stack'],
      { cwd: server, encoding: 'utf8' }))
    await enter(page, baseURL!)
    await importFiles(page, a.files, 1)
    await importFiles(page, b.files, 2)
    await openTag(page, a, 2)
    await page.locator('.series-list-card').getByText(b.title, { exact: true }).click()
    await page.getByRole('button', { name: 'Quick Preview', exact: true }).click()
    await expect(canvas(page)).toHaveAttribute('data-renderer', 'WebGL2', { timeout: 30_000 })
    const initialFrame = Number(await slider(page).inputValue())
    const frame = initialFrame === 1 ? 2 : initialFrame - 1
    const originalPixels = await raster(page)
    await slider(page).fill(String(frame))
    await expect.poll(() => raster(page)).not.toEqual(originalPixels)
    await expect(voi(page)).toBeVisible()
    const initialVoi = await voi(page).innerText()
    await dragStack(page, 'Window', 44, 18)
    await expect(voi(page)).not.toHaveText(initialVoi)
    await dragStack(page, 'Pan', 34, -16)
    await dragStack(page, 'Zoom', 0, -40)
    const unrotated = await raster(page)
    await page.getByTitle('Rotate options', { exact: true }).click()
    await page.getByText('CW 90', { exact: true }).click()
    await expect.poll(() => raster(page)).not.toEqual(unrotated)
    await page.getByTitle('Pseudocolor options', { exact: true }).click()
    await page.getByText('HotIron', { exact: true }).click()
    await expect.poll(async () => (await raster(page)).colored).toBeGreaterThan(1000)
    const saved = await confirmedRaster(page, frame, b.files.length), savedVoi = await voi(page).innerText()
    const savedZoom = await overlay(page, /^Zoom:/).innerText()
    const savedRotation = await overlay(page, /^Rot:/).innerText()
    const frameLabel = `Im: ${frame}/${b.files.length}`
    await expect(overlay(page, /^Im:/)).toHaveText(frameLabel)
    await slider(page).fill(String(initialFrame))
    const neighbor = await confirmedRaster(page, initialFrame, b.files.length)
    expect(neighbor).not.toEqual(saved)
    const reference = await neighborReference(canvas(page), initialFrame)
    await slider(page).fill(String(frame))
    expect(await confirmedRaster(page, frame, b.files.length)).toEqual(saved)
    await slider(page).fill(String(initialFrame))
    expect(await confirmedRaster(page, initialFrame, b.files.length)).toEqual(neighbor)
    await slider(page).fill(String(frame))
    expect(await confirmedRaster(page, frame, b.files.length)).toEqual(saved)
    await page.screenshot({ path: info.outputPath('before-save.png') })
    expect(errors).toEqual([])
    const save = page.getByTestId('workspace-file-save')
    await expect(save, 'A mixed TAG/numeric Stack workspace can be saved').toBeEnabled()
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15_000 }),
      save.click().then(() => expect(workspaceStatus(page)).toHaveText('Workspace document saved.'))
    ])
    const path = info.outputPath('mixed.workspace.json')
    await download.saveAs(path)
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({
      format: 'DicomVisionWorkspace', version: 2, active: 1,
      tabs: [{ type: 'TAG', index: 1 }, { type: 'Stack', display: { preset: 'hotiron' } }]
    })

    const fresh = await browser.newContext({ viewport: page.viewportSize()! })
    try {
      const target = await fresh.newPage()
      target.on('pageerror', recordError)
      const restoredSources = observeNumericSources(target)
      await enter(target, baseURL!)
      await importFiles(target, b.files, 1)
      await importFiles(target, a.files, 2)
      await expect(tabs(target)).toHaveCount(0)
      await openDocument(target, path)
      const expectStack = async () => {
        await expect(tabs(target).nth(1)).toHaveAttribute('aria-selected', 'true')
        await expect(selected(target)).toContainText(b.title)
        await expect(canvas(target)).toHaveAttribute('data-renderer', 'WebGL2')
        await expect(slider(target)).toHaveValue(String(frame))
        await expect(overlay(target, /^Im:/)).toHaveText(frameLabel)
        await expect(voi(target)).toHaveText(savedVoi)
        await expect(overlay(target, /^Zoom:/)).toHaveText(savedZoom)
        await expect(overlay(target, /^Rot:/)).toHaveText(savedRotation)
        await expect.poll(() => raster(target), { message: 'Restored Stack pixels match saved frame, VOI, transform and LUT' }).toEqual(saved)
      }
      await expect(workspaceStatus(target)).toHaveText('Workspace document restored.', { timeout: 15_000 })
      await expect(tabs(target)).toHaveCount(2)
      await expectStack()
      await target.screenshot({ path: info.outputPath('restored-stack.png') })
      await tabs(target).first().click()
      await expect(selected(target)).toContainText(a.title)
      await expectInstance(target, a, 2)
      await tabs(target).nth(1).click()
      await expectStack()
      await slider(target).fill(String(initialFrame))
      const restoredNeighbor = await confirmedRaster(target, initialFrame, b.files.length)
      expect(await neighborReference(canvas(target), initialFrame)).toEqual(reference)
      for (const number of [frame, initialFrame]) {
        const source = originalSources.get(number)
        expect(source?.hash).toBe(b.frameHashes![number - 1])
        expect(source?.sop).toBeTruthy()
        await expect.poll(() => restoredSources.get(number)).toEqual(source)
      }
      await expect(voi(target)).toHaveText(savedVoi)
      await slider(target).fill(String(frame))
      await expectStack()
      await slider(target).fill(String(initialFrame))
      expect(await confirmedRaster(target, initialFrame, b.files.length)).toEqual(restoredNeighbor)
      await slider(target).fill(String(frame))
      await expectStack()
      expect(errors).toEqual([])
    } finally {
      await fresh.close()
    }
  })
})
