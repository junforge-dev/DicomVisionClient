import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { confirmWebUpload } from './web-upload'

test.use({viewport:{width:1440, height:1000}})

test('numeric 4D measurements stay on the source phase when DICOM UIDs and plane geometry repeat', async ({page, isMobile}, info) => {
  test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1', 'Desktop numeric 4D toolbar')
  const server = resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? '../DicomVisionServer')
  const folder = info.outputPath('phase-source')
  execFileSync(join(server, '.venv/bin/python'), [resolve('e2e/prepare-nodule-4d.py'), folder], {cwd: server})
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', {name:/简体中文/}).click()
  await page.getByRole('button', {name:'上传 DICOM', exact:true}).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', {name:/上传文件夹/}).click()
  await (await chooser).setFiles(folder)
  await confirmWebUpload(page)
  await page.getByText('Respiratory nodule QA', {exact:true}).click({button:'right'})
  await page.getByText('呼吸相位播放', {exact:true}).click()

  const stage = page.locator('.viewer-viewport[data-viewport-key="mpr-ax"]:visible')
  const canvas = stage.locator('canvas.viewer-numeric-slice')
  const metric = stage.locator('.font-mono:visible').filter({hasText:/^(Mean|平均|Area|面积)/}).first()
  const read = () => canvas.evaluate(async (el:HTMLCanvasElement) => {
    const {getSliceViewport} = await import('/src/rendering/slice/runtime.ts')
    const {numericExportMeasurements} = await import('/src/rendering/slice/measurements.ts')
    const view = getSliceViewport(el.dataset.viewId!)
    if (!view || !el.dataset.renderer) return null
    const {metadata, geometry, dataVersion} = view.frame.header
    return {
      source:[metadata.studyInstanceUid, metadata.seriesInstanceUid], geometry, dataVersion,
      ids:numericExportMeasurements(view).map(m => m.measurementId)
    }
  })
  const phase = async (n:number) => {
    const button = page.getByRole('button', {name:new RegExp('^选择 4D 第 ' + n + ' 帧:')})
    await button.click()
    await expect(button).toHaveClass(/four-d-phase-button--active/)
    await expect(canvas).toBeVisible()
  }
  await phase(1)
  await expect.poll(async () => (await read())?.ids).toEqual([])
  await page.getByTitle('测量 选项', {exact:true}).click()
  await page.getByRole('radio', {name:'矩形', exact:true}).click({position:{x:20, y:16}})
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + box.width * .42, box.y + box.height * .43)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * .56, box.y + box.height * .55, {steps:6})
  await page.mouse.up()
  await expect(metric).toBeVisible()
  const first = (await read())!
  expect(first.ids).toHaveLength(1)
  expect(first.source.every(Boolean)).toBe(true)

  await phase(2)
  await expect.poll(async () => {
    const second = await read()
    return !!second && second.dataVersion !== first.dataVersion
  }).toBe(true)
  const second = (await read())!
  expect(second.source).toEqual(first.source)
  expect(second.geometry).toEqual(first.geometry)
  expect(second.ids).toEqual([])
  await expect(metric).toBeHidden()

  await phase(1)
  await expect.poll(read).toEqual(first)
  await expect(metric).toBeVisible()
})
