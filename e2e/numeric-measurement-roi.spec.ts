import { confirmWebUpload } from './web-upload'
import { fixturePath } from './support/fixturePath'
import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

test('mobile numeric Stack exports a touch-drawn ROI from the active slice', async ({page,isMobile})=>{
  test.skip(!isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  await page.goto('/m')
  const choose=page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').click()
  await (await choose).setFiles(fixturePath('e2e-water-series'))
  await confirmWebUpload(page)
  const canvas=page.locator('canvas.viewer-numeric-slice').first()
  await expect(canvas).toBeVisible()
  const close=page.locator('.mobile-shell__sheet-close')
  if(await close.isVisible()) await close.click()
  await page.getByTestId('mobile-tool-measure').tap()
  await page.getByTestId('mobile-tool-measure-rect').tap()
  const box=(await canvas.boundingBox())!
  const x=box.x+box.width*.45,y=box.y+box.height*.45
  const touch=await page.context().newCDPSession(page)
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]})
  for(let i=1;i<=6;i++) await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+i*5,y:y+i*3}]})
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
  const back=page.getByTestId('mobile-inline-tool-back')
  if(await back.isVisible()) await back.tap()
  await page.getByTestId('mobile-more-button').tap()
  await page.getByTestId('mobile-sheet-tab-export').tap()
  const download=page.waitForEvent('download')
  await page.getByTestId('mobile-export-format').filter({hasText:/CSV/}).tap()
  const result=await download
  expect(result.suggestedFilename()).toBe('slice-measurements.csv')
  const csv=await readFile((await result.path())!,'utf8')
  expect(csv).toMatch(/M001,rect,image,mean,-?[0-9.e+-]+,HU,ok/)
  expect(csv).toMatch(/M001,rect,image,Sample count,[1-9]\d*,1,ok/)
})

test('a numeric ROI handle can be resized through an overlapping measurement label', async ({ page, isMobile }) => {
  test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const choose = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /^上传文件 / }).click()
  await (await choose).setFiles(fixturePath('e2e-water-series', 'IM0001.dcm'))
  await confirmWebUpload(page)
  await page.locator('.series-list-card > button').first().dblclick()
  const canvas = page.locator('canvas.viewer-numeric-slice').first()
  await expect(canvas).toBeVisible()
  await page.getByTitle('测量 选项', { exact: true }).click()
  await page.getByText('矩形', { exact: true }).click()
  const box = (await canvas.boundingBox())!
  async function drag(x: number, y: number, endX: number, endY: number) {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(endX, endY, { steps: 6 })
    await page.mouse.up()
  }
  await drag(box.x + box.width * .32, box.y + box.height * .36,
    box.x + box.width * .52, box.y + box.height * .56)
  const label = page.locator('[data-measurement-label]')
  await expect(label).toBeVisible()
  await page.mouse.click(box.x + box.width * .40, box.y + box.height * .46)
  const handle = page.locator('[data-measurement-handle]').first()
  await expect(handle).toBeVisible()
  const center = () => handle.evaluate(el => {
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  const p = await center()
  const labelBox = (await label.boundingBox())!
  await drag(labelBox.x + labelBox.width / 2, labelBox.y + labelBox.height / 2, p.x, p.y)
  expect(await label.evaluate((el, point) => {
    const r = el.getBoundingClientRect()
    return point.x > r.left && point.x < r.right && point.y > r.top && point.y < r.bottom
  }, p)).toBe(true)
  await drag(p.x, p.y, p.x + 12, p.y + 8)
  await expect.poll(async () => {
    const actual = await center()
    return Math.hypot(actual.x - p.x - 12, actual.y - p.y - 8)
  }).toBeLessThan(1)
})

for (const [tool, title] of [['RECT','矩形'], ['ELLIPSE','椭圆']]) {
  test(`drawn ${tool} agrees with VoxPlane on the same phantom pixels`, async ({ page, isMobile }) => {
    const archive = process.env.WATER_QA_REFERENCE_ZIP
    const root = process.env.WATER_QA_VOXPLANE_ROOT
    test.skip(isMobile || !archive || !root || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
    const files = execFileSync('unzip', ['-Z1', archive!], { encoding:'utf8' }).split('\n').filter(s => s.endsWith('.dcm')).sort()
    const buffer = execFileSync('unzip', ['-p', archive!, files[1]], { maxBuffer: 2*1024*1024 })
    await page.goto('/')
    await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
    await page.getByRole('button', { name: '上传 DICOM', exact:true }).click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: /^上传文件 / }).click()
    await (await chooser).setFiles({ name:'phantom.dcm', mimeType:'application/dicom', buffer })
    await confirmWebUpload(page)
    await page.locator('.series-list-card > button').first().dblclick()
    const canvas = page.locator('canvas.viewer-numeric-slice').first()
    await expect(canvas).toBeVisible()
    await page.getByTitle('测量 选项', { exact:true }).click()
    await page.getByText(title, { exact:true }).click()
    const box = (await canvas.boundingBox())!
    await page.mouse.move(box.x + box.width*.40, box.y + box.height*.42)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width*.57, box.y + box.height*.54, { steps:7 })
    await page.mouse.up()
    const labels = page.locator('.font-mono.whitespace-nowrap')
    await expect(labels.filter({ hasText:/^Mean/ }).first()).toBeVisible()
    const snapshot = () => canvas.evaluate(async (el: HTMLCanvasElement) => {
      const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
      const { numericExportMeasurements } = await import('/src/rendering/slice/measurements.ts')
      return numericExportMeasurements(getSliceViewport(el.dataset.viewId!)!)[0]
    })
    const m = await snapshot()
    const reference = (outline: number[][]) => JSON.parse(execFileSync(resolve(root!,'.venv/bin/python'), ['-c', `
import io, json, sys, pydicom
from pydicom.pixels import apply_modality_lut
from voxplane.core.measurement_geometry import roi_metrics
from voxplane.model.image_geometry import ImagePoint
from voxplane.model.measure import MeasurementKind
d = pydicom.dcmread(io.BytesIO(sys.stdin.buffer.read()))
xs, ys = zip(*json.loads(sys.argv[2]))
points = [ImagePoint(min(xs),min(ys)),ImagePoint(max(xs),max(ys))]
m = roi_metrics(points, MeasurementKind[sys.argv[1]], apply_modality_lut(d.pixel_array,d),
                row_spacing=float(d.PixelSpacing[0]),column_spacing=float(d.PixelSpacing[1]))
print(json.dumps(dict(Area=m.area_mm2,mean=m.mean,sd=m.std,min=m.minimum,max=m.maximum,**{'Sample count':m.pixel_count})))
`,tool,JSON.stringify(outline)], { cwd:root, env:{ ...process.env, PYTHONPATH:'src', PYTHONDONTWRITEBYTECODE:'1' }, input:buffer, encoding:'utf8' }))
    const truth = reference(m.pixelPoints)
    const quantities = Object.fromEntries(m.quantities.map(q => [q.name,q.value]))
    for (const [key,value] of Object.entries(truth)) expect(quantities[key],key).toBeCloseTo(Number(value), 6)
    await expect(labels.filter({ hasText:/^Mean/ }).first()).toContainText(`${Number(truth.mean.toPrecision(3))} HU`)

    await page.locator('.viewer-toolbar-dock__button[title*="旋转"]').first().click()
    await page.getByRole('menuitem', {name:/顺时针 90/}).first().click()
    await page.getByTitle('测量 选项', { exact:true }).click()
    await page.getByText(title, { exact:true }).click()
    // Inject an oblique display state (the toolbar offers quarter turns). Selection
    // and resizing below always use real pointers and the visible SVG.
    const expected = await canvas.evaluate(async (el: HTMLCanvasElement, outline: number[][]) => {
      const { applyLocalSliceOperation, getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
      const { displayMatrix, project2 } = await import('/src/rendering/slice/geometry.ts')
      const v = getSliceViewport(el.dataset.viewId!)!
      if (Math.abs(v.display.transform.rotation) !== 90) throw Error('Toolbar rotation was not applied')
      applyLocalSliceOperation({viewId:el.dataset.viewId!,opType:'transform2d',rotationDegrees:37,hor_flip:true})
      const xs=outline.map(p=>p[0]), ys=outline.map(p=>p[1])
      const x=Math.min(...xs), X=Math.max(...xs), y=Math.min(...ys), Y=Math.max(...ys)
      const matrix=displayMatrix(v.frame.header.geometry,v.display.transform,v.width,v.height)
      const r=el.getBoundingClientRect()
      return [[x,y],[X,y],[X,Y],[x,Y]].map(([u,w])=>{
        const [px,py]=project2(matrix,[u,w])
        return {x:r.x+px*r.width/v.width,y:r.y+py*r.height/v.height}
      })
    },m.pixelPoints)
    // The SVG can update before the rotated canvas paints. The drawing guard
    // rejects pointerdown until the current frame is actually on screen.
    await expect.poll(() => canvas.evaluate(async (el: HTMLCanvasElement) => {
      const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
      const { getPresentedNumericCorners } = await import('/src/rendering/presentedExportFrame.ts')
      const view = getSliceViewport(el.dataset.viewId!)!
      const { viewId, frameId, dataVersion, metadata } = view.frame.header
      const { rotation, flipX } = view.display.transform
      return rotation === 37 && flipX && view.requestedIndex === metadata.slice_info?.current &&
        getPresentedNumericCorners(viewId, 'single', frameId, dataVersion) !== null
    }), { message: 'Rotated slice and overlays are presented before selecting the ROI' }).toBe(true)
    const shape = page.locator(`svg g[transform^="matrix"] > ${tool==='RECT'?'rect':'ellipse'}[vector-effect]`).first()
    await expect(shape).toBeVisible()
    const screenCorners = () => shape.evaluate((s:SVGGraphicsElement) =>
      [[0,0],[1,0],[1,1],[0,1]].map(([u,v]) => {
        const p=new DOMPoint(u,v).matrixTransform(s.getScreenCTM()!)
        return {x:p.x,y:p.y}
      }))
    const distance = (a:{x:number;y:number},b:{x:number;y:number})=>Math.hypot(a.x-b.x,a.y-b.y)
    const before = await screenCorners()
    before.forEach((p,i)=>expect(distance(p,expected[i])).toBeLessThan(1))
    await page.mouse.click((before[0].x+before[2].x)/2,(before[0].y+before[2].y)/2)
    const handles=page.locator('[data-measurement-handle]')
    await expect(handles).toHaveCount(4)
    const centers = await handles.evaluateAll(nodes => nodes.map(node => {
      const r=node.getBoundingClientRect()
      return {x:r.x+r.width/2,y:r.y+r.height/2}
    }))
    centers.forEach((p,i)=>expect(distance(p,expected[i])).toBeLessThan(1))
    const cursor = before[0]
    await page.mouse.move(cursor.x+2,cursor.y+1)
    await page.mouse.down()
    await page.mouse.move(cursor.x+8,cursor.y+5,{steps:5})
    await page.mouse.up()
    const updated=await screenCorners()
    expect(distance(updated[0],{x:cursor.x+6,y:cursor.y+4})).toBeLessThan(1)
    expect(distance(updated[2],before[2])).toBeLessThan(1)
    const after=await snapshot()
    expect(after.measurementId).toEqual(m.measurementId)
    expect(after.quantities.find(q=>q.name==='Area')!.value).not.toBe(quantities.Area)
    const editedTruth = reference(after.pixelPoints)
    const editedQuantities = Object.fromEntries(after.quantities.map(q=>[q.name,q.value]))
    for (const [key,value] of Object.entries(editedTruth)) expect(editedQuantities[key],key).toBeCloseTo(Number(value),6)
    const downloadFromMenu = async (name:RegExp) => {
      await page.getByTitle('导出 选项', {exact:true}).click()
      const item = page.getByRole('menuitem',{name})
      await expect(item).toBeVisible()
      const download = page.waitForEvent('download')
      await item.click({position:{x:20,y:20}})
      return await download
    }
    const png = await downloadFromMenu(/^PNG/)
    const probes = updated.map((p,i) => {
      const q=updated[(i+1)%4]
      return [((p.x+q.x)/2-box.x)/box.width,((p.y+q.y)/2-box.y)/box.height]
    })
    const hits = execFileSync(resolve(root!,'.venv/bin/python'),['-c',`
from PIL import Image
import sys,json
im=Image.open(sys.argv[1]).convert("RGB")
def on_edge(u,v):
    x,y=round(u*im.width),round(v*im.height)
    return (85,231,255) in im.crop((x-2,y-2,x+3,y+3)).getdata()
print(sum(on_edge(*p) for p in json.loads(sys.argv[2])))
`,(await png.path())!,JSON.stringify(probes)],{encoding:'utf8'})
    expect(Number(hits)).toBeGreaterThanOrEqual(3)

    await page.getByTitle('测量 选项', {exact:true}).click()
    await page.getByText(tool==='RECT'?'椭圆':'矩形',{exact:true}).click()
    await page.mouse.move(box.x+box.width*.20,box.y+box.height*.67)
    await page.mouse.down()
    await page.mouse.move(box.x+box.width*.31,box.y+box.height*.76,{steps:6})
    await page.mouse.up()
    await expect(labels.filter({hasText:/^Mean/})).toHaveCount(2)
    const requests:string[]=[]
    page.on('request',r=>{if (/\/view\/(slice|export)/.test(r.url())) requests.push(r.url())})
    const csv = await downloadFromMenu(/当前切片测量 CSV/)
    expect(csv.suggestedFilename()).toBe('slice-measurements.csv')
    const rows = JSON.parse(execFileSync(resolve(root!,'.venv/bin/python'),['-c',`
import csv,json,sys
with open(sys.argv[1],encoding='utf-8-sig',newline='') as f: print(json.dumps(list(csv.DictReader(f))))
`,(await csv.path())!],{encoding:'utf8'})) as Record<string,string>[]
    expect(new Set(rows.map(r=>r.id))).toEqual(new Set(['M001','M002']))
    for (const [key,value] of Object.entries(editedTruth)) {
      const row = rows.find(r=>r.id==='M001' && r.quantity===key)!
      expect(Number(row.value)).toBeCloseTo(Number(value),6)
      expect(row.tool).toBe(tool.toLowerCase())
      expect(row.status).toBe('ok')
      expect(row.unit).toBe(after.quantities.find(q=>q.name===key)!.unit)
    }
    expect(requests).toEqual([])
  })
}
