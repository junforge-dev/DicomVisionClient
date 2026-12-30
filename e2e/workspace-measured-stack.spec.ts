import { confirmWebUpload } from './web-upload'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page, type TestInfo } from '@playwright/test'

const here = dirname(fileURLToPath(import.meta.url))
const server = resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? resolve(here, '../../DicomVisionServer'))
const canvas = (p: Page) => p.locator('canvas.viewer-numeric-slice:visible')
const slider = (p: Page) => p.locator('.stack-slice-slider:visible')
const tabs = (p: Page) => p.getByRole('tablist').getByRole('tab')
const status = (p: Page) => p.getByRole('region', { name: 'Workspace document' }).getByRole('status')
const labels = (p: Page) => p.locator('.w-max:visible').filter({ has: p.locator('.font-mono.whitespace-nowrap') })
type XY = [number, number]

async function enter(p: Page, url: string, files: string[]) {
  expect(await p.context().storageState()).toEqual({ cookies: [], origins: [] })
  await p.goto(url)
  await p.locator('.app-initial-locale').getByRole('button', { name: /English/ }).click()
  await p.getByRole('button', { name: 'Upload DICOM', exact: true }).click()
  const [picker] = await Promise.all([p.waitForEvent('filechooser'), p.getByRole('button', { name: /^Upload Files/i }).click()])
  await picker.setFiles(files)
  await confirmWebUpload(p)
  await expect(p.locator('.series-list-card')).toHaveCount(1, { timeout: 30_000 })
  await expect(tabs(p)).toHaveCount(0)
}

async function preview(p: Page) {
  await p.locator('.series-list-card').getByText('Workspace phantom 2', { exact: true }).click()
  await p.getByRole('button', { name: 'Quick Preview', exact: true }).click()
  await expect(canvas(p)).toHaveAttribute('data-renderer', 'WebGL2', { timeout: 30_000 })
}

async function atFrame(p: Page, frame: number) {
  await expect(slider(p)).toHaveValue(String(frame))
  const corners = p.locator('.viewer-corner-line:visible')
  await expect(corners.filter({ hasText: /^Im:/ })).toHaveText(`Im: ${frame}/7`)
  await expect(corners).toContainText(['Workspace phantom 2', 'Se: 2', 'Synthetic^Truth', 'SYNTHETIC-TRUTH', '2.5mm'])
}

async function navigate(p: Page, frame: number) {
  await slider(p).fill(String(frame))
  await atFrame(p, frame)
}

async function tool(p: Page, name: 'Line' | 'Rect') {
  const menu = p.getByTitle('Measure options', { exact: true })
  if (await menu.getAttribute('aria-expanded') !== 'true') await menu.click()
  await p.getByText(name, { exact: true }).filter({ visible: true }).click()
}

// The phantom is 80x64 pixels with 0.5x1 mm spacing. At unmodified fit,
// convert known source pixel centers into CSS coordinates, not runtime records.
async function screen(p: Page, [x, y]: XY): Promise<XY> {
  const b = (await canvas(p).boundingBox())!
  const pxPerMm = Math.min(b.width / 40, b.height / 64)
  return [b.x + b.width / 2 + (x - 39.5) * 0.5 * pxPerMm,
    b.y + b.height / 2 + (y - 31.5) * pxPerMm]
}

async function drag(p: Page, a: XY, b: XY) {
  await p.mouse.move(...await screen(p, a))
  await p.mouse.down()
  await p.mouse.move(...await screen(p, b), { steps: 8 })
  await p.mouse.up()
}

async function length(p: Page, mm: number) {
  await expect(labels(p)).toHaveCount(1)
  await expect(labels(p)).toHaveText(/^\d+(\.\d+)? mm$/)
  expect(Math.abs(parseFloat(await labels(p).innerText()) - mm)).toBeLessThan(0.2)
}

async function roi(p: Page) {
  await expect(labels(p)).toHaveCount(1)
  // On slice 5: 6*x + 3*y + 45*4 - 280 over x=32..47, y=28..34.
  for (const [key, value] of [['Mean', '230 HU'], ['Min', '176 HU'], ['Max', '284 HU']]) {
    const row = labels(p).locator('.font-mono').filter({ hasText: new RegExp('^' + key) })
    await expect(row.locator('span').last()).toHaveText(value)
  }
}

async function roiSampleCount(p: Page, info: TestInfo) {
  await p.getByTitle('Export options', { exact: true }).click()
  const [csv] = await Promise.all([p.waitForEvent('download'),
    p.getByRole('menuitem', { name: /Current slice measurements \(CSV\)/ }).click({ position: { x: 20, y: 20 } })])
  const path = info.outputPath('restored-roi.csv')
  await csv.saveAs(path)
  const rows: Record<string, string>[] = JSON.parse(execFileSync(resolve(server, '.venv/bin/python'), ['-c',
    'import csv,json,sys; print(json.dumps(list(csv.DictReader(open(sys.argv[1],encoding="utf-8-sig",newline="")))))', path],
  { encoding: 'utf8' }))
  expect(new Set(rows.map(r => r.id))).toEqual(new Set(['M001']))
  for (const [q, value, unit] of [['Sample count', 112, '1'], ['mean', 230, 'HU']] as const) {
    const row = rows.find(r => r.quantity === q)
    expect(row).toMatchObject({ tool: 'rect', roi_layer: 'image', status: 'ok', unit })
    expect(Number(row!.value)).toBeCloseTo(value, 8)
  }
}

async function labelOriginInImage(p: Page): Promise<XY> {
  const b = (await labels(p).boundingBox())!
  const [ox, oy] = await screen(p, [0, 0]), [x, y] = await screen(p, [1, 1])
  return [(b.x - ox) / (x - ox), (b.y - oy) / (y - oy)]
}

async function saveMeasured(p: Page, info: TestInfo, movedLabel = false) {
  let confirmation: { type: string; message: string } | undefined
  p.once('dialog', async dialog => {
    confirmation = { type: dialog.type(), message: dialog.message() }
    await dialog.accept()
  })
  const [file] = await Promise.all([p.waitForEvent('download', { timeout: 15_000 }),
    p.getByTestId('workspace-file-save').click().then(() => expect(status(p)).toHaveText('Workspace document saved.'))])
  expect(confirmation).toMatchObject({ type: 'confirm', message: expect.stringMatching(/measurement geometry/i) })
  const path = info.outputPath('measured.workspace.json')
  await file.saveAs(path)
  const raw = await readFile(path, 'utf8')
  const doc = JSON.parse(raw)
  expect(doc).toMatchObject({ format: 'DicomVisionWorkspace', version: movedLabel ? 4 : 3, active: 0,
    tabs: [{ type: 'Stack', source: 0, index: 4 }] })
  const measures = doc.tabs[0].measurements
  expect(measures).toHaveLength(2)
  for (const [tool, index] of [['line', 1], ['rect', 4]] as const) {
    const m = measures.find((item: { tool: string }) => item.tool === tool)
    const digest = expect.stringMatching(/^[a-f0-9]{64}$/)
    const point = [expect.any(Number), expect.any(Number), expect.any(Number)]
    expect(m).toEqual({ id: digest, plane: digest, index, tool, scope: 'image', patient: expect.any(Boolean),
      points: [point, point], ...(tool === 'rect' && m?.roiCorners ? { roiCorners: [point, point, point, point] } : {}),
      ...(tool === 'line' && movedLabel ? {labelAnchor:point} : {}) })
  }
  expect(measures[0].plane).not.toBe(measures[1].plane)
  expect(raw).not.toMatch(/"\d+(?:\.\d+){3,}"|uid"|"(?:quantities|metrics|labelLines|mean|min|max|sd|area|sampleCount|patientName|patientId)"\s*:/i)
  return path
}

async function open(p: Page, path: string) {
  const [picker] = await Promise.all([p.waitForEvent('filechooser'), p.getByTestId('workspace-file-open').click()])
  await picker.setFiles(path)
}

async function setLabelLink(page: Page, enabled: boolean) {
  await page.getByRole('button',{name:/Open Settings/i}).first().click()
  const displayGroup = page.getByTestId('settings-group-display')
  if (await displayGroup.getAttribute('aria-expanded') !== 'true') await displayGroup.click()
  await page.getByTestId('settings-section-displayMeasurement').click()
  await page.getByTestId('settings-link-measurement-label').setChecked(enabled)
  await page.locator('.settings-dialog-header button').click()
}

test('linked ROI card moves the sampled pixels only while linking is enabled', async ({page,baseURL},info)=>{
  test.skip(info.project.name !== 'measured-stack-chrome','Use the isolated numeric Stack configuration')
  const fixture = JSON.parse(execFileSync(resolve(server,'.venv/bin/python'),[
    resolve(here,'prepare-workspace-fixture.py'),info.outputPath('dicom'),'--numeric-stack'
  ],{cwd:server,encoding:'utf8'}))
  const snapshot=async(name:string)=>{
    page.once('dialog',d=>d.accept())
    const [download]=await Promise.all([page.waitForEvent('download'),page.getByTestId('workspace-file-save').click()])
    const path=info.outputPath(name+'.json')
    await download.saveAs(path)
    return JSON.parse(await readFile(path,'utf8')).tabs[0].measurements[0] as {
      id:string;points:number[][];roiCorners:number[][];labelAnchor?:number[]
    }
  }
  const mean=()=>labels(page).locator('.font-mono').filter({hasText:/^Mean/}).locator('span').last()
  await enter(page,baseURL!,fixture.sources[1].files)
  await preview(page);await navigate(page,5);await tool(page,'Rect')
  await drag(page,[31.5,27.5],[47.5,34.5]);await roi(page)
  const original=await snapshot('before')
  await setLabelLink(page, true)
  const [ox,oy]=await screen(page,[0,0]),[x,y]=await screen(page,[4,2])
  const outline=page.locator('.viewer-viewport svg rect[vector-effect="non-scaling-stroke"]:visible').first()
  const moveCard=async(linked:boolean,cancel=false)=>{
    const b=(await labels(page).boundingBox())!
    const start=(await outline.boundingBox())!
    await page.mouse.move(b.x+4,b.y+4);await page.mouse.down()
    await page.mouse.move(b.x+4+x-ox,b.y+4+y-oy,{steps:8})
    await expect.poll(async()=>Math.abs((await outline.boundingBox())!.x-start.x-(linked?x-ox:0))).toBeLessThan(2)
    if(cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect.poll(async()=>Math.abs((await labels(page).boundingBox())!.x-b.x-(cancel?0:x-ox))).toBeLessThan(2)
  }
  await moveCard(true,true)
  expect(await snapshot('cancelled')).toEqual(original)
  await moveCard(true)
  // Phantom activity increases by 6 HU per column and 3 per row.
  await expect(mean()).toHaveText('260 HU')
  const linked=await snapshot('linked')
  expect(linked.id).toBe(original.id)
  for(const k of ['points','roiCorners'] as const) for(const [i,pt] of linked[k].entries()) {
    expect(Math.abs(pt[0]-original[k][i][0]-2)).toBeLessThan(0.15)
    expect(Math.abs(pt[1]-original[k][i][1]-2)).toBeLessThan(0.15)
    expect(pt[2]).toBe(original[k][i][2])
  }
  await setLabelLink(page, false);await moveCard(false)
  await expect(mean()).toHaveText('260 HU')
  const independent=await snapshot('independent')
  expect(independent).toEqual({...linked,labelAnchor:independent.labelAnchor})
  expect(independent.labelAnchor).not.toEqual(linked.labelAnchor)
})

for (const scenario of ['round trip and edit', 'stale noncurrent plane', 'manual label'] as const) {
  test(`measured Stack v${scenario === 'manual label' ? 4 : 3}: ${scenario}`, async ({ playwright, page: target, baseURL }, info) => {
    test.skip(info.project.name !== 'measured-stack-chrome', 'Use the isolated headed Chrome configuration')
    const fixture = JSON.parse(execFileSync(resolve(server, '.venv/bin/python'), [
      resolve(here, 'prepare-workspace-fixture.py'), info.outputPath('dicom'), '--numeric-stack'
    ], { cwd: server, encoding: 'utf8' }))
    const files: string[] = fixture.sources[1].files
    const errors: string[] = []
    const record = (p: Page) => p.on('pageerror', e => errors.push(e.message))
    const source = await playwright.chromium.launch({ channel: 'chrome', headless: false })
    const author = await source.newPage({ viewport: target.viewportSize()! })
    let path: string
    let anchor: XY | undefined
    try {
      record(author)
      await enter(author, baseURL!, files)
      await preview(author)
      await navigate(author, 2)
      await tool(author, 'Line')
      await drag(author, [29.5, 31.5], [49.5, 31.5])
      await length(author, 10)
      if (scenario === 'manual label') {
        await navigate(author, 3); await navigate(author, 2); await length(author, 10)
        const b = (await labels(author).boundingBox())!
        await author.mouse.move(b.x+5, b.y+5)
        await author.mouse.down()
        await author.mouse.move(b.x-55, b.y-35, {steps:8})
        await author.mouse.up()
        await expect.poll(async () => Math.abs((await labels(author).boundingBox())!.x - (b.x-60))).toBeLessThan(2)
        await expect.poll(async () => Math.abs((await labels(author).boundingBox())!.y - (b.y-40))).toBeLessThan(2)
        await length(author, 10)
        anchor = await labelOriginInImage(author)
      }
      await navigate(author, 5)
      await expect(labels(author)).toHaveCount(0)
      await tool(author, 'Rect')
      await drag(author, [31.5, 27.5], [47.5, 34.5])
      await roi(author)
      await author.screenshot({ path: info.outputPath('drawn.png') })
      path = await saveMeasured(author, info, Boolean(anchor))
    } catch (error) {
      await author.screenshot({ path: info.outputPath('author-failure.png') })
      throw error
    } finally {
      await source.close()
    }

    record(target)
    await enter(target, baseURL!, [...files].reverse())
    if (scenario === 'stale noncurrent plane') {
      const doc = JSON.parse(await readFile(path, 'utf8'))
      const measures = doc.tabs[0].measurements
      const line = measures.find((m: { tool: string }) => m.tool === 'line')
      const rect = measures.find((m: { tool: string }) => m.tool === 'rect')
      doc.tabs[0].measurements = [rect, { ...line, plane: rect.plane }]
      const stale = info.outputPath('stale.workspace.json')
      await writeFile(stale, JSON.stringify(doc))
      const selected = target.locator('.series-list-card--selected')
      const selection = await selected.allTextContents()
      const records = () => target.evaluate(() => Object.entries(localStorage)
        .filter(([key]) => key.startsWith('dicomVision.numericMeasurements.')))
      expect(await records()).toEqual([])
      const sampled = new Set<number>()
      target.on('response', response => {
        if (response.ok() && response.url().endsWith('/view/slice'))
          sampled.add(response.request().postDataJSON().sliceIndex)
      })
      await open(target, stale)
      await expect(status(target)).toContainText('could not be matched to its source plane')
      expect(sampled, 'Both real planes reached staging before rejection').toEqual(new Set([4, 1]))
      await expect(tabs(target)).toHaveCount(0)
      expect(await selected.allTextContents()).toEqual(selection)
      expect(await records()).toEqual([])
      await target.screenshot({ path: info.outputPath('rejected-stale-plane.png') })
      await preview(target)
      for (const frame of [2, 5]) {
        await navigate(target, frame)
        await expect(labels(target)).toHaveCount(0)
      }
    } else {
      await open(target, path)
      await expect(status(target)).toHaveText('Workspace document restored.', { timeout: 20_000 })
      await expect(tabs(target)).toHaveCount(1)
      await expect(tabs(target)).toHaveAttribute('aria-selected', 'true')
      await atFrame(target, 5)
      await roi(target)
      await target.screenshot({ path: info.outputPath('restored-roi.png') })
      await roiSampleCount(target, info)
      await navigate(target, 2)
      await length(target, 10)
      if (anchor) {
        const actual = await labelOriginInImage(target)
        expect(Math.abs(actual[0]-anchor[0])).toBeLessThan(0.4)
        expect(Math.abs(actual[1]-anchor[1])).toBeLessThan(0.4)
        const before = (await labels(target).boundingBox())!
        const center = await screen(target,[39.5,31.5])
        for (let turn=1; turn<=4; turn++) {
          await target.getByTitle('Rotate options', {exact:true}).click()
          await target.getByText('CW 90', {exact:true}).click()
          const theta = turn * Math.PI / 2, dx = before.x-center[0], dy = before.y-center[1]
          const expected = [center[0]+dx*Math.cos(theta)-dy*Math.sin(theta),
            center[1]+dx*Math.sin(theta)+dy*Math.cos(theta)]
          await expect.poll(async()=>{
            const box = (await labels(target).boundingBox())!
            return Math.hypot(box.x-expected[0],box.y-expected[1])
          }).toBeLessThan(2)
        }
      }
      await target.screenshot({ path: info.outputPath('restored-noncurrent-line.png') })
      if (anchor) await setLabelLink(target, true)
      await tool(target, 'Line')
      await target.mouse.click(...await screen(target, [39.5, 31.5]))
      await expect(target.getByRole('button', { name: 'Delete measurement' })).toBeVisible()
      await drag(target, [49.5, 31.5], [59.5, 31.5])
      await length(target, 15)
      if (anchor) {
        // Moving one of two endpoints by 10 columns translates the card by 5.
        const actual = await labelOriginInImage(target)
        expect(Math.abs(actual[0]-anchor[0]-5)).toBeLessThan(0.5)
        expect(Math.abs(actual[1]-anchor[1])).toBeLessThan(0.5)
      }
      await navigate(target, 5)
      await roi(target)
      await tool(target, 'Rect')
      await target.mouse.click(...await screen(target, [39.5, 31.5]))
      await target.getByRole('button', { name: 'Delete measurement' }).click()
      await expect(labels(target)).toHaveCount(0)
      await target.locator('.viewer-tab-close-inline').click()
      await expect(tabs(target)).toHaveCount(0)
      await preview(target)
      await navigate(target, 2)
      await length(target, 15)
      await target.screenshot({ path: info.outputPath('reopened-edited-line.png') })
      await navigate(target, 5)
      await expect(labels(target)).toHaveCount(0)
    }
    expect(errors).toEqual([])
  })
}
