import { confirmWebUpload } from './web-upload'
import { fixturePath } from './support/fixturePath'
import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

test('mobile curve requires three controls and finishes on the last double tap', async ({ page, isMobile }) => {
  test.skip(!isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  await page.goto('/m')
  const choose = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await choose).setFiles(fixturePath('e2e-water-series'))
  await confirmWebUpload(page)
  const canvas = page.locator('canvas.viewer-numeric-slice').first()
  await expect(canvas).toBeVisible()
  const close = page.locator('.mobile-shell__sheet-close')
  if (await close.isVisible()) await close.tap()
  await page.getByTestId('mobile-tool-measure').tap()
  await page.getByTestId('mobile-tool-measure-curve').tap()
  const box = (await canvas.boundingBox())!
  const tap = (x:number,y:number) => page.touchscreen.tap(box.x + box.width*x,box.y + box.height*y)
  const records = () => page.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.startsWith('dicomVision.numericMeasurements.'))
    return key ? JSON.parse(localStorage.getItem(key)!).records.map((r: {tool:string;points:unknown[]}) => [r.tool,r.points.length]) : []
  })
  await tap(.32,.43); await tap(.49,.57); await tap(.49,.57)
  expect(await records()).toEqual([])
  await tap(.32,.43); await tap(.49,.57); await tap(.66,.42); await tap(.66,.42)
  await expect.poll(records).toEqual([['curve',3]])
})

for (const realSource of [false,true]) test('freeform cancellation and closure: ' +
    (realSource ? 'local CT' : 'two-slice phantom'), async ({page,isMobile}) => {
  const archive = process.env.WATER_QA_REFERENCE_ZIP
  test.skip(isMobile || (realSource && !archive))
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', {name:/简体中文/}).click()
  await page.getByRole('button', {name:'上传 DICOM', exact:true}).click()
  const choose = page.waitForEvent('filechooser')
  await page.getByRole('button', {name:/^上传文件 /}).click()
  const files = ['IM0001.dcm', 'IM0002.dcm'].map(f => fixturePath('e2e-water-series', f))
  const source = realSource
    ? execFileSync('unzip',['-p',archive!,execFileSync('unzip',['-Z1',archive!],{encoding:'utf8'})
      .split('\n').filter(s => s.endsWith('.dcm')).sort()[1]],{maxBuffer:2*1024*1024})
    : await readFile(files[0])
  await (await choose).setFiles(realSource ? {name:'phantom.dcm',mimeType:'application/dicom',buffer:source} : files)
  await confirmWebUpload(page)
  await page.locator('.series-list-card > button').first().dblclick()
  const image = page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image:visible').first()
  await expect(image).toBeVisible()
  const slider = page.getByRole('slider', {name:'切换切片'})
  if (!realSource) {
    await expect(slider).toHaveAttribute('max','2')
    await slider.press('Home')
    await expect(slider).toHaveValue('1')
  }
  await page.getByTitle('测量 选项', {exact:true}).click()
  await page.getByText('自由手绘', {exact:true}).click()
  const box = (await image.boundingBox())!
  const click = (x:number,y:number) => page.mouse.click(box.x+box.width*x,box.y+box.height*y)
  const triangle = async () => { await click(.39,.35); await click(.6,.55); await click(.39,.55) }
  const path = page.locator('svg [data-freeform-controls] path[d$="Z"]').first()
  await triangle()
  await expect(path).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(path).toHaveCount(0)
  await triangle()
  await click(.6,.35) // Crosses the first edge.
  await click(.39,.35)
  await expect(path.locator('..')).toHaveAttribute('data-freeform-controls','3')
  await expect(path).toHaveAttribute('d', /L /)
  const samplePath = () => path.evaluate((p:SVGPathElement) => Array.from({length:64},(_,i) => {
    const q = p.getPointAtLength(p.getTotalLength()*i/64).matrixTransform(p.getScreenCTM()!)
    return [q.x,q.y]
  }))
  if (!realSource) {
    const initial = await samplePath()
    await slider.press('End')
    await expect(path).toHaveCount(0)
    await slider.press('Home')
    await expect(path.locator('..')).toHaveAttribute('data-freeform-controls','3')
    const restored = await samplePath()
    expect(Math.max(...restored.map(([x,y],i)=>Math.hypot(x-initial[i][0],y-initial[i][1])))).toBeLessThan(1)
  }
  const root = process.env.WATER_QA_VOXPLANE_ROOT
  if (root) {
    await expect(path).toHaveAttribute('d', /L /)
    const screenVertices = (await path.getAttribute('d'))!.match(/(?:M|L) /g)!.length
    const controls = process.env.VITE_CLIENT_SLICE_RENDERING === '1' ? await page.evaluate(() => {
      const key = Object.keys(localStorage).find(k => k.startsWith('dicomVision.numericMeasurements.'))!
      const r = JSON.parse(localStorage.getItem(key)!).records[0]
      if (!r.patient || r.freeformMode !== 'smooth') throw Error('Expected smooth patient-space ROI')
      return r.points
    }) : null
    const exports: string[] = []
    for (const format of ['DICOM SR','DICOM GSPS']) {
      const item = page.getByRole('menuitem', {name:format+' 查看说明',exact:true})
      if (!await item.isVisible()) await page.getByTitle('导出 选项',{exact:true}).click()
      const download = page.waitForEvent('download')
      await item.click({position:{x:20,y:20}})
      exports.push((await (await download).path())!)
    }
    execFileSync(resolve(root,'.venv/bin/python'), ['-c', `
import io,json,sys,numpy as np,pydicom
from voxplane.model.image_geometry import ImagePoint
from voxplane.model.measure import MeasurementKind
from voxplane.core.measurement_geometry import roi_metrics
from voxplane.core.freehand_roi import roi_outline
source=pydicom.dcmread(io.BytesIO(sys.stdin.buffer.read()))
sr,gsps=map(pydicom.dcmread,sys.argv[2:4])
row,col=map(float,source.PixelSpacing)
stored=json.loads(sys.argv[1])
graphic=gsps.GraphicAnnotationSequence[0].GraphicObjectSequence[0]
data=np.asarray(graphic.GraphicData).reshape(-1,2)
assert len(data)==int(sys.argv[4])+1 and len(data)>4
assert gsps.ReferencedSeriesSequence[0].ReferencedImageSequence[0].ReferencedSOPInstanceUID==source.SOPInstanceUID
np.testing.assert_array_equal(data[0],data[-1])
if stored:
    xy=(np.array(stored)-np.array(source.ImagePositionPatient)) @ np.array(source.ImageOrientationPatient).reshape(2,3).T/[col,row]
else:
    xy=data[:-1]-.5
controls=[ImagePoint(*p) for p in xy]
pixels=source.pixel_array.astype(float)*float(source.RescaleSlope)+float(source.RescaleIntercept)
m=roi_metrics(controls,MeasurementKind.FREEHAND,pixels,row_spacing=row,column_spacing=col,smooth=bool(stored))
def walk(item):
    yield item
    for child in getattr(item,'ContentSequence',[]): yield from walk(child)
numbers={n.ConceptNameCodeSequence[0].CodeMeaning.lower():float(n.MeasuredValueSequence[0].NumericValue) for n in walk(sr) if n.ValueType=='NUM'}
for key,expected in [('area',m.area_mm2),('sample count',m.pixel_count),('mean',m.mean),('sd',m.std)]:
    np.testing.assert_allclose(numbers[key],expected,rtol=0,atol=1e-6 if stored or key!='area' else 1e-4)
path=roi_outline(controls,bool(stored))
expected=np.array([(p.column+.5,p.row+.5) for p in (*path,path[0])])
for obj in [next(n for n in walk(sr) if n.ValueType=='SCOORD'),gsps.GraphicAnnotationSequence[0].GraphicObjectSequence[0]]:
    assert obj.GraphicType=='POLYLINE'
    np.testing.assert_allclose(np.asarray(obj.GraphicData).reshape(-1,2),expected,rtol=0,atol=4e-5)
`,JSON.stringify(controls),...exports,String(screenVertices)],{cwd:root,input:source,env:{...process.env,PYTHONPATH:'src',PYTHONDONTWRITEBYTECODE:'1'}})
  }
})

test('imported GSPS measurements and text follow their referenced source', async ({ page, isMobile }) => {
  test.skip(isMobile)
  const server = resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? '../DicomVisionServer')
  const directory = fixturePath('e2e-water-series')
  const first = resolve(directory, 'IM0001.dcm'), second = resolve(directory, 'IM0002.dcm')
  const gsps = execFileSync(resolve(server, '.venv/bin/python'), ['-c', `
import sys, pydicom
from app.models.viewer import ViewRecord
from app.schemas.view import ViewExportOverlaysPayload
from app.services.dicom_gsps_export_service import build_gsps_dicom_bytes
source = pydicom.dcmread(sys.argv[1])
overlays = ViewExportOverlaysPayload(
    measurements=[
        dict(measurementId="fixture", toolType="polyline", points=[],
             graphicPoints=[[10.5,20.5],[18.5,36.5],[38.5,18.5],[54.5,31.5]], labelLines=["GSPS-REFERENCE"]),
        dict(measurementId="line", toolType="line", points=[],
             graphicPoints=[[100.5,150.5],[200.5,150.5]], labelLines=["GSPS-LENGTH"]),
    ],
    annotations=[dict(annotationId="note", toolType="arrow", points=[],
                      graphicPoints=[[250.5,250.5],[300.5,300.5]], text="GSPS-NOTE")],
)
sys.stdout.buffer.write(build_gsps_dicom_bytes(ViewRecord(view_id="v",series_id="s",view_type="Stack"), overlays, source))
`, first], { cwd: server })
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /^上传文件 / }).click()
  await (await chooser).setFiles([
    { name: 'first.dcm', mimeType: 'application/dicom', buffer: await readFile(first) },
    { name: 'second.dcm', mimeType: 'application/dicom', buffer: await readFile(second) },
    { name: 'path.dcm', mimeType: 'application/dicom', buffer: gsps },
  ])
  await confirmWebUpload(page)
  await page.locator('.series-list-card > button').first().dblclick()
  const slider = page.getByRole('slider', { name: '切换切片' })
  const paths = page.locator('svg polyline[data-presentation-path]')
  const path = paths.first()
  await expect(page.locator('canvas.viewer-numeric-slice:visible, img.viewer-image:visible').first()).toBeVisible()
  await expect(slider).toHaveAttribute('max', '2')
  await slider.press('Home')
  await expect(slider).toHaveValue('1')
  await expect(path).toBeVisible()
  await expect(page.getByText('GSPS-REFERENCE', { exact: true })).toBeVisible()
  await expect(page.getByText('GSPS-LENGTH', { exact: true })).toBeVisible()
  await expect(page.getByText('GSPS-NOTE', { exact: true })).toBeVisible()
  if (process.env.VITE_CLIENT_SLICE_RENDERING === '1') await expect(paths).toHaveCount(2)
  const vertices = await path.getAttribute('points')
  await page.getByTitle('测量 选项', { exact: true }).click()
  await page.getByText('曲线', { exact: true }).click()
  const screen = await path.evaluate((p: SVGPolylineElement) => {
    const point = p.points[1].matrixTransform(p.getScreenCTM()!)
    return { x: point.x, y: point.y }
  })
  await page.mouse.click(screen.x, screen.y)
  await page.keyboard.press('Escape')
  await expect(path).toHaveAttribute('points', vertices!)
  await expect(page.locator('svg[shape-rendering="geometricPrecision"] circle').filter({visible:true})).toHaveCount(0)
  await slider.press('End')
  await expect(slider).toHaveValue('2')
  await expect(path).toHaveCount(0)
  await expect(page.getByText('GSPS-REFERENCE', { exact: true })).toHaveCount(0)
  await expect(page.getByText('GSPS-LENGTH', { exact: true })).toHaveCount(0)
  await expect(page.getByText('GSPS-NOTE', { exact: true })).toHaveCount(0)
  await slider.press('Home')
  await expect(path).toHaveAttribute('points', vertices!)
  await expect(page.getByText('GSPS-NOTE', { exact: true })).toBeVisible()
})

test('open CT curve length and both DICOM paths agree with VoxPlane', async ({ page, browser, isMobile }) => {
  const archive = process.env.WATER_QA_REFERENCE_ZIP
  const root = process.env.WATER_QA_VOXPLANE_ROOT
  test.skip(isMobile || !archive || !root || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  const files = execFileSync('unzip', ['-Z1', archive!], { encoding: 'utf8' }).split('\n').filter(s => s.endsWith('.dcm')).sort()
  const buffer = execFileSync('unzip', ['-p', archive!, files[1]], { maxBuffer: 2 * 1024 * 1024 })
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const choose = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /^上传文件 / }).click()
  await (await choose).setFiles({ name: 'phantom.dcm', mimeType: 'application/dicom', buffer })
  await confirmWebUpload(page)
  await page.locator('.series-list-card > button').first().dblclick()
  const canvas = page.locator('canvas.viewer-numeric-slice').first()
  await expect(canvas).toBeVisible()
  await page.getByTitle('测量 选项', { exact: true }).click()
  await page.getByText('曲线', { exact: true }).click()
  const box = (await canvas.boundingBox())!
  const drawControls = async () => {
    for (const [x, y] of [[.34,.44],[.43,.57],[.51,.41],[.62,.55]])
      await page.mouse.click(box.x + x * box.width, box.y + y * box.height)
  }
  await drawControls()
  const curvePath = page.locator('svg path[d^="M "][d*="C "]').filter({ visible: true })
  await expect(curvePath.first()).toBeVisible({ timeout: 2000 })
  await page.keyboard.press('Escape')
  await expect(curvePath).toHaveCount(0)
  expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('dicomVision.numericMeasurements.')))).toEqual([])
  await drawControls()
  const focus = await page.evaluate(() => document.activeElement?.outerHTML.slice(0,180))
  await page.keyboard.press('Enter')
  const labels = page.locator('.font-mono.whitespace-nowrap').filter({ hasText: /^\d+\.\d mm$/ })
  await expect(labels.first()).toBeVisible()
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some(k => k.startsWith('dicomVision.numericMeasurements.'))),
    { message: 'Enter must persist a finished curve; focused element: ' + focus }).toBe(true)
  const controls = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.startsWith('dicomVision.numericMeasurements.'))!
    const record = JSON.parse(localStorage.getItem(key)!).records[0]
    if (!record.patient || record.tool !== 'curve') throw Error('Expected patient-space curve')
    return record.points
  })
  expect(controls).toHaveLength(4)
  const paths: string[] = []
  for (const format of ['DICOM SR', 'DICOM GSPS']) {
    const item = page.getByRole('menuitem', { name: format + ' 查看说明', exact: true })
    if (!await item.isVisible()) await page.getByTitle('导出 选项', { exact: true }).click()
    const download = page.waitForEvent('download')
    await item.click({ position: { x: 20, y: 20 } })
    paths.push((await (await download).path())!)
  }
  const oracle = execFileSync(resolve(root!, '.venv/bin/python'), ['-c', `
import io, json, sys, numpy as np, pydicom
from voxplane.core.curve_geometry import curve_length_mm, sample_curve
from voxplane.model.image_geometry import ImagePoint
d = pydicom.dcmread(io.BytesIO(sys.stdin.buffer.read()))
row, col = map(float, d.PixelSpacing)
axes = np.array(d.ImageOrientationPatient).reshape(2,3)
xy = (np.array(json.loads(sys.argv[1])) - np.array(d.ImagePositionPatient)) @ axes.T / [col,row]
controls = [ImagePoint(*p) for p in xy]
expected = np.array([(p.column,p.row) for p in sample_curve(controls)]) + .5
length = curve_length_mm(controls,row,col)
sr, gsps = map(pydicom.dcmread, sys.argv[2:])
def contents(item):
    yield item
    for child in getattr(item, 'ContentSequence', []):
        yield from contents(child)
geo = next(n for n in contents(sr) if n.ValueType == 'SCOORD')
number = next(n for n in contents(sr) if n.ValueType == 'NUM' and n.ConceptNameCodeSequence[0].CodeMeaning == 'Length')
value = number.MeasuredValueSequence[0]
assert value.MeasurementUnitsCodeSequence[0].CodeValue == 'mm'
assert abs(float(value.NumericValue) - length) < 1e-6
for obj in (geo, gsps.GraphicAnnotationSequence[0].GraphicObjectSequence[0]):
    assert obj.GraphicType == 'POLYLINE'
    actual = np.array(obj.GraphicData).reshape(-1,2)
    np.testing.assert_allclose(actual, expected, rtol=0, atol=4e-5)
print(f'{length:.1f} mm')
`, JSON.stringify(controls), ...paths], {
    cwd: root, input: buffer, encoding: 'utf8', env: { ...process.env, PYTHONPATH: 'src', PYTHONDONTWRITEBYTECODE: '1' },
  }).trim()
  await expect(labels.first()).toHaveText(oracle)
  const fresh = await browser.newContext({ baseURL: new URL(page.url()).origin })
  try {
    const reopened = await fresh.newPage()
    await reopened.goto('/')
    await reopened.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
    await reopened.getByRole('button', { name: '上传 DICOM', exact: true }).click()
    const pair = reopened.waitForEvent('filechooser')
    await reopened.getByRole('button', { name: /^上传文件 / }).click()
    await (await pair).setFiles([
      { name: 'phantom.dcm', mimeType: 'application/dicom', buffer },
      { name: 'presentation.dcm', mimeType: 'application/dicom', buffer: await readFile(paths[1]) },
    ])
    await confirmWebUpload(reopened)
    await reopened.locator('.series-list-card > button').first().dblclick()
    const path = reopened.locator('svg polyline[data-presentation-path]')
    await expect(path).toBeVisible()
    const vertices = await path.evaluate((p: SVGPolylineElement) => Array.from(p.points, v => [v.x, v.y]))
    expect(vertices).toHaveLength(385)
    expect(vertices[0]).not.toEqual(vertices.at(-1))
    const sourceVertices = JSON.parse(execFileSync(resolve(root!, '.venv/bin/python'), ['-c', `
import json,sys,pydicom
data = pydicom.dcmread(sys.argv[1]).GraphicAnnotationSequence[0].GraphicObjectSequence[0].GraphicData
print(json.dumps([[x-.5,y-.5] for x,y in zip(data[::2],data[1::2])]))
`, paths[1]], { encoding: 'utf8' })) as [number, number][]
    const screenError = () => path.evaluate(async (p: SVGPolylineElement, pixels: [number,number][]) => {
      const { getSliceViewport } = await import('/src/rendering/slice/runtime.ts')
      const { displayMatrix, project2 } = await import('/src/rendering/slice/geometry.ts')
      const canvas = document.querySelector<HTMLCanvasElement>('canvas.viewer-numeric-slice')!
      const v = getSliceViewport(canvas.dataset.viewId!)!
      const matrix = displayMatrix(v.frame.header.geometry, v.display.transform, v.width, v.height)
      const rect = canvas.getBoundingClientRect(), ctm = p.getScreenCTM()!
      return Math.max(...pixels.map((pixel,i) => {
        const [x,y] = project2(matrix,pixel), point = p.points[i].matrixTransform(ctm)
        return Math.hypot(point.x - (rect.x + x * rect.width/v.width), point.y - (rect.y + y * rect.height/v.height))
      }))
    }, sourceVertices)
    expect(await screenError()).toBeLessThan(1)
    await expect(reopened.getByText(oracle, { exact: true }).first()).toBeVisible()
    await reopened.locator('.viewer-toolbar-dock__button[title*="旋转"]').first().click()
    await reopened.getByRole('menuitem', { name: /顺时针 90/ }).first().click()
    await expect.poll(() => path.evaluate((p: SVGPolylineElement) => p.points[0].x)).not.toBe(vertices[0][0])
    expect(await screenError()).toBeLessThan(1)
    await reopened.getByTitle('导出 选项', { exact: true }).click()
    const exported = reopened.waitForEvent('download', { timeout: 5000 })
    await reopened.getByRole('menuitem', { name: 'DICOM GSPS 查看说明', exact: true }).click({ position: { x: 20, y: 20 } })
    const restored = (await (await exported).path())!
    execFileSync(resolve(root!, '.venv/bin/python'), ['-c', `
import sys, pydicom
def geometry(path):
    d = pydicom.dcmread(path)
    item = d.GraphicAnnotationSequence[0]
    g = item.GraphicObjectSequence[0]
    return (item.ReferencedImageSequence[0].ReferencedSOPInstanceUID, g.GraphicType, list(g.GraphicData))
assert geometry(sys.argv[1]) == geometry(sys.argv[2])
`, paths[1], restored])
  } finally {
    await fresh.close()
  }
})
