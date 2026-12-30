import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { fixturePath } from './support/fixturePath'
import { confirmWebUpload } from './web-upload'

test('MPR measurements survive a moved series but not pixel replacement under the same UIDs', async ({browser, baseURL, isMobile}, info) => {
  test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1', 'Desktop numeric MPR')
  const server = resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? '../DicomVisionServer')
  const original = fixturePath('e2e-mpr-sr-series')
  const copy = info.outputPath('moved')
  const changed = info.outputPath('changed')
  execFileSync(join(server, '.venv/bin/python'), ['-c', `
from pathlib import Path
from shutil import copytree
import sys, pydicom
source, moved, changed = map(Path, sys.argv[1:])
copytree(source, moved)
copytree(source, changed)
files = sorted(changed.rglob('*.dcm'), key=lambda f: float(pydicom.dcmread(f).ImagePositionPatient[2]))
assert len(files) == 33
path = files[16]
ds = pydicom.dcmread(path)
raw = path.read_bytes()
assert raw.count(ds.PixelData) == 1
path.write_bytes(raw.replace(ds.PixelData, (ds.pixel_array + 140).tobytes()))
`, original, copy, changed], {cwd:server})

  // New isolated contexts share only the locally persisted measurement records.
  let rows: {name:string; value:string}[] = []
  let id: string | undefined
  for (const folder of [original, copy, changed, original]) {
    const context = await browser.newContext({
      baseURL, storageState: {cookies:[], origins:[{origin:new URL(baseURL!).origin, localStorage:rows}]}
    })
    try {
      const page = await context.newPage()
      await page.goto('/')
      await page.locator('.app-initial-locale').getByRole('button', {name:/简体中文/}).click()
      await page.getByRole('button', {name:'上传 DICOM', exact:true}).click()
      const chooser = page.waitForEvent('filechooser')
      await page.getByRole('button', {name:/上传文件夹/}).click()
      await (await chooser).setFiles(folder)
      await confirmWebUpload(page)
      await page.locator('.series-list-card > button').first().dblclick()
      await page.getByRole('button', {name:'MPR', exact:true}).click()

      const stage = page.locator('.viewer-viewport[data-viewport-key="mpr-ax"]:visible')
      const canvas = stage.locator('canvas.viewer-numeric-slice')
      const mean = stage.locator('.font-mono:visible').filter({hasText:/^Mean/}).first()
      const sample = () => canvas.evaluate(async (el:HTMLCanvasElement) => {
        const {getSliceViewport} = await import('/src/rendering/slice/runtime.ts')
        const {numericExportMeasurements} = await import('/src/rendering/slice/measurements.ts')
        const view = getSliceViewport(el.dataset.viewId!)
        if (!view || !el.dataset.renderer) return null
        const {width, height} = view.frame.header.geometry
        const pixels = view.frame.layers[0].values
        return {value:pixels[Math.floor(height/2)*width + Math.floor(width/2)],
          ids:numericExportMeasurements(view).map(m => m.measurementId)}
      })
      await expect.poll(async () => (await sample())?.value).toBe(folder === changed ? 208 : 68)
      if (!id) {
        await page.getByTitle('测量 选项', {exact:true}).click()
        await page.getByRole('radio', {name:'矩形', exact:true}).click({position:{x:20, y:16}})
        const bounds = (await canvas.boundingBox())!
        await page.mouse.move(bounds.x + .46*bounds.width, bounds.y + .44*bounds.height)
        await page.mouse.down()
        await page.mouse.move(bounds.x + .58*bounds.width, bounds.y + .56*bounds.height, {steps:6})
        await page.mouse.up()
        await expect(mean).toBeVisible()
        id = (await sample())!.ids[0]
        expect(id).toBeTruthy()
      }
      expect((await sample())!.ids).toEqual(folder === changed ? [] : [id])
      if (folder === changed) await expect(mean).toBeHidden()
      else await expect(mean).toBeVisible()
      rows = (await context.storageState()).origins.flatMap(o =>
        o.localStorage.filter(row => row.name.startsWith('dicomVision.numericMeasurements.v1:')))
      expect(rows).toHaveLength(1)
    } finally {
      await context.close()
    }
  }
})
