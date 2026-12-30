import { confirmWebUpload } from './web-upload'
import { fixturePath } from './support/fixturePath'
import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

const server = resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? '../DicomVisionServer')
const phantom = fixturePath('e2e-mpr-sr-series')
const imageSelector = 'canvas.viewer-numeric-slice:visible, img.viewer-image:visible'

async function openStack(page: Page, isMobile: boolean, folder: string) {
  await page.goto(isMobile ? '/m' : '/')
  if (!isMobile) {
    await page.locator('.app-initial-locale').getByRole('button',{name:/简体中文/}).click()
    await page.getByRole('button',{name:'上传 DICOM',exact:true}).click()
  }
  const chooser = page.waitForEvent('filechooser')
  if (isMobile) await page.getByTestId('mobile-load-local').tap()
  else await page.getByRole('button',{name:/上传文件夹/}).click()
  await (await chooser).setFiles(folder)
  await confirmWebUpload(page)
  if (!isMobile) await page.locator('.series-list-card > button').first().dblclick()
  await expect(page.locator(imageSelector).first()).toBeVisible()
}

async function drawCoronalRoi(page: Page, isMobile: boolean, folder: string) {
  await openStack(page, isMobile, folder)
  if (isMobile) {
    if (!await page.getByTestId('mobile-open-mpr').isVisible()) await page.getByTestId('mobile-title-series-button').tap()
    await page.getByTestId('mobile-open-mpr').tap()
    await page.getByTestId('mobile-mpr-plane-mpr-cor').tap()
  } else {
    await page.getByRole('button',{name:'MPR',exact:true}).click()
  }
  const pane = isMobile ? page.getByTestId('mobile-mpr-primary').locator('.viewer-viewport')
    : page.locator('.viewer-viewport[data-viewport-key="mpr-cor"]')
  await expect(pane).toHaveAttribute('data-viewport-key','mpr-cor')
  const image = pane.locator(imageSelector).first()
  await expect(image).toBeVisible()
  await expect(image).toHaveJSProperty('tagName', process.env.VITE_CLIENT_SLICE_RENDERING === '1' ? 'CANVAS' : 'IMG')
  if (isMobile) {
    await page.getByRole('button',{name:'Hide reference images'}).tap()
    await page.getByTestId('mobile-tool-measure').tap()
    await page.getByTestId('mobile-tool-measure-freeform').tap()
  } else {
    await page.getByTitle('测量 选项',{exact:true}).click()
    await page.getByText('自由手绘',{exact:true}).click()
  }
  if (isMobile) {
    // Hiding the reference images resizes the primary plane. The old thumbnail
    // remains visible, but drawing on it would use the wrong patient geometry.
    await expect.poll(() => image.evaluate(node => {
      const bounds = node.getBoundingClientRect()
      if (node instanceof HTMLImageElement) {
        return node.complete && Math.abs(node.naturalWidth - bounds.width) <= 1 &&
          Math.abs(node.naturalHeight - bounds.height) <= 1
      }
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      return node instanceof HTMLCanvasElement && node.width === Math.round(bounds.width * ratio) &&
        node.height === Math.round(bounds.height * ratio)
    })).toBe(true)
  }
  const box = (await image.boundingBox())!
  const click = (x:number,y:number) => isMobile ? page.touchscreen.tap(box.x+x*box.width,box.y+y*box.height)
    : page.mouse.click(box.x+x*box.width,box.y+y*box.height)
  await click(.32,.32); await click(.68,.32); await click(.68,.68)
  await click(.59,.42); await click(.32,.68); await click(.32,.32)
  const path = pane.locator('[data-freeform-controls="5"] path[d*="L "]').first()
  await expect(path).toBeVisible()
  return {pane, path, click}
}

function sourceWithReferenceFault(folder: string, fault: 'mixed' | 'missing') {
  execFileSync(resolve(server,'.venv/bin/python'),['-c',`
import pathlib, shutil, sys
import pydicom
from pydicom.uid import generate_uid
out = pathlib.Path(shutil.copytree(sys.argv[1], sys.argv[2]))
paths = sorted(out.glob('*.dcm'))
mixed = sys.argv[3] == 'mixed'
for path in paths[1:2] if mixed else paths:
    ds = pydicom.dcmread(path)
    if mixed:
        ds.FrameOfReferenceUID = generate_uid()
    else:
        del ds.FrameOfReferenceUID
    ds.save_as(path, enforce_file_format=True)
`,phantom,folder,fault])
}

test('mixed source reference frames prevent MPR opening', async ({page,isMobile},info) => {
  test.skip(isMobile, 'The compatibility dialog is exercised on desktop')
  const folder = info.outputPath('mixed-source')
  sourceWithReferenceFault(folder, 'mixed')
  await openStack(page, false, folder)
  await page.getByRole('button',{name:'MPR',exact:true}).click()
  const dialog = page.getByTestId('view-unavailable-dialog')
  await expect(dialog.getByRole('heading',{name:'无法打开 MPR 视图',exact:true})).toBeVisible()
  await expect(dialog.getByText('序列中的切片参考坐标系不一致。请在 2D 视图中逐张查看。',{exact:true})).toBeVisible()
  await expect(page.locator('.viewer-viewport[data-viewport-key="mpr-cor"]')).toHaveCount(0)
  await dialog.getByRole('button',{name:'知道了',exact:true}).click()
  await expect(page.locator(imageSelector).first()).toBeVisible()
})

test('missing source reference frames allow MPR but prevent patient-space SR download', async ({page,isMobile},info) => {
  test.skip(isMobile, 'The export denial is exercised on desktop')
  const folder = info.outputPath('missing-reference')
  sourceWithReferenceFault(folder, 'missing')
  const {pane,path}=await drawCoronalRoi(page,false,folder)
  await expect(pane.locator('.font-mono:visible').filter({hasText:/^(Area|面积)/})).toBeVisible()
  let downloads=0, requests=0
  page.on('download',()=>downloads++)
  page.on('request',r=>{if(r.url().endsWith('/view/export')) requests++})
  await page.getByTitle('导出 选项',{exact:true}).click()
  // The server also refuses forged requests. A missing reference is now
  // known on the presented frame, before a report can be requested.
  const formats = page.getByRole('menuitem')
  await expect(formats.filter({hasText:'DICOM SC'})).toBeVisible()
  await expect(formats.filter({hasText:/DICOM (SR|GSPS)/})).toHaveCount(0)
  await expect(path).toBeVisible()
  expect(requests).toBe(0)
  expect(downloads).toBe(0)
})

test('coronal freeform SR matches source patient plane and HU', async ({page,isMobile}, info) => {
  const {pane,path,click}=await drawCoronalRoi(page,isMobile,phantom)
  await click(.32,.32)
  const handles = pane.locator('[data-measurement-handle]')
  await expect(handles).toHaveCount(5)
  const label = pane.locator('.font-mono:visible').filter({hasText:/^(Perimeter|周长)\s*\d/})
  await expect(label).toHaveCount(1)
  const perimeter = async () => Number.parseFloat(await label.locator('span').last().innerText())
  const initialPerimeter = await perimeter()
  const corner = (await handles.first().boundingBox())!
  const x = corner.x + corner.width/2, y = corner.y + corner.height/2
  const sample = () => path.evaluate((p:SVGPathElement) => Array.from({length:64},(_,i) => {
    const v = p.getPointAtLength(p.getTotalLength()*i/64).matrixTransform(p.getScreenCTM()!)
    return [v.x,v.y]
  }))
  const before = await sample()
  const touch = isMobile ? await page.context().newCDPSession(page) : null
  const dx = isMobile ? 20 : 7, dy = isMobile ? 12 : 4
  if (touch) {
    await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]})
    for(let i=1;i<=4;i++) await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+dx*i/4,y:y+dy*i/4}]})
  } else {
    await page.mouse.move(x,y); await page.mouse.down()
    await page.mouse.move(x+7,y+4,{steps:4})
  }
  await expect.poll(async () => {
    const [v] = await sample()
    return Math.hypot(v[0]-before[0][0]-dx,v[1]-before[0][1]-dy)
  }).toBeLessThan(1)
  const preview = await sample()
  if (touch) await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
  else await page.mouse.up()
  // The drag preview can precede the recomputed patient-space measurement.
  // Deselect only after the saved contour reports its new perimeter.
  await expect.poll(async () => Math.abs(await perimeter() - initialPerimeter)).toBeGreaterThan(0)
  await expect(handles).toHaveCount(5)
  if (isMobile) await click(.14,.50)
  else await page.keyboard.press('Escape')
  await expect(handles).toHaveCount(0)
  await expect.poll(async () => Math.max(...(await sample()).map(([u,v],i) =>
    Math.hypot(u-preview[i][0],v-preview[i][1])))).toBeLessThan(1)
  const vertices = (await path.getAttribute('d'))!.match(/[ML] /g)!.length
  await expect(label).toHaveCount(1)
  const displayed = await perimeter()
  if (isMobile) {
    await page.touchscreen.tap(preview[0][0],preview[0][1])
    await pane.getByRole('button',{name:'复制测量'}).tap()
    await expect(pane.locator('[data-freeform-controls="5"]')).toHaveCount(2)
    await pane.getByRole('button',{name:'删除测量'}).tap()
    await expect(pane.locator('[data-freeform-controls="5"]')).toHaveCount(1)
    const back = page.getByTestId('mobile-inline-tool-back')
    if (await back.isVisible()) await back.tap()
    await page.getByTestId('mobile-more-button').tap()
    await page.getByTestId('mobile-sheet-tab-export').tap()
  } else await page.getByTitle('导出 选项',{exact:true}).click()
  const formats = isMobile ? page.getByTestId('mobile-export-format') : page.getByRole('menuitem')
  await expect(formats.filter({hasText:'DICOM GSPS'})).toHaveCount(0)
  const sr = formats.filter({hasText:'DICOM SR'})
  await expect(sr).toBeVisible()
  const downloaded = page.waitForEvent('download',{timeout:8000})
  await sr.click({position:{x:20,y:20}})
  const file = info.outputPath('coronal-freeform-sr.dcm')
  await (await downloaded).saveAs(file)
  const result = execFileSync(resolve(server,'.venv/bin/python'),['-c',`
import sys, json, numpy as np, pydicom
from pydicom.sr.codedict import codes
from pydicom.uid import Comprehensive3DSRStorage
source,doc=map(pydicom.dcmread,sys.argv[1:3])
assert doc.SOPClassUID==Comprehensive3DSRStorage
items=doc.ContentSequence[0].ContentSequence
g=next(n for n in items if n.ValueType=='SCOORD3D')
assert g.ReferencedFrameOfReferenceUID==source.FrameOfReferenceUID and g.GraphicType=='POLYLINE'
p=np.asarray(g.GraphicData,dtype=np.float64).reshape(-1,3)
assert len(p)==int(sys.argv[3])+1 and len(p)>4
np.testing.assert_array_equal(p[0],p[-1])
assert np.ptp(p[:,1])<1e-5 and np.ptp(p[:,0])>1 and np.ptp(p[:,2])>1
x,z=p[:,0]-p[0,0],p[:,2]-p[0,2]
area=abs(np.dot(x[:-1],z[1:])-np.dot(z[:-1],x[1:]))/2
row=(p[0,1]-float(source.ImagePositionPatient[1]))/float(source.PixelSpacing[0])
hu=np.interp(row,np.arange(source.Rows),source.pixel_array[:,0])
values={n.ConceptNameCodeSequence[0].CodeMeaning.lower():float(n.MeasuredValueSequence[0].NumericValue)
        for n in items if n.ValueType=='NUM'}
assert values['sample count']>0
np.testing.assert_allclose([values['area'],values['mean'],values['sd']],[area,hu,0],rtol=0,atol=1e-4)
perimeter=sum(np.linalg.norm(np.diff(p,axis=0),axis=1))
rows=[n for n in items if n.ValueType=='NUM' and n.ConceptNameCodeSequence[0].CodeValue==codes.SCT.Perimeter.value
      and n.ConceptNameCodeSequence[0].CodingSchemeDesignator=='SCT']
assert len(rows)==1
measured=rows[0].MeasuredValueSequence[0]
assert (measured.MeasurementUnitsCodeSequence[0].CodingSchemeDesignator,measured.MeasurementUnitsCodeSequence[0].CodeValue)==('UCUM','mm')
np.testing.assert_allclose(float(measured.NumericValue),perimeter,rtol=0,atol=1e-4)
print(json.dumps(dict(outline_mm=perimeter,sr_mm=float(measured.NumericValue),vertices=len(p)-1)))
`,resolve(phantom,'IM0001.dcm'),file,String(vertices)],{encoding:'utf8'})
  const oracle = JSON.parse(result)
  expect(Math.abs(displayed-oracle.outline_mm)).toBeLessThanOrEqual(.0501)
  await info.attach('perimeter-check',{body:JSON.stringify({...oracle,displayed_mm:displayed}),contentType:'application/json'})
})

test('refused COR handle and copy keep only the confirmed remote contour', async ({ page, isMobile }) => {
  test.skip(!isMobile || process.env.VITE_CLIENT_SLICE_RENDERING === '1')
  let reject = false, refused = 0
  await page.routeWebSocket(/\/socket\.io\//, client => {
    const server = client.connectToServer()
    client.onMessage(data => {
      if (reject && typeof data === 'string' && /^42\d+\["view_operation",/.test(data)) {
        const offset = data.indexOf('[')
        const [event, op] = JSON.parse(data.slice(offset))
        if (op.opType === 'measurement' && op.actionType === 'end') {
          expect(op.expectedFrameId).toBeTruthy()
          op.expectedFrameId = 'previous-synthetic-frame'
          return server.send(data.slice(0, offset) + JSON.stringify([event, op]))
        }
      }
      server.send(data)
    })
    server.onMessage(data => {
      if (typeof data === 'string' && /^43\d+\[/.test(data) && data.includes('displayed-frame-changed')) refused++
      client.send(data)
    })
  })
  const { pane, path, click } = await drawCoronalRoi(page, isMobile, phantom)
  const handles = pane.locator('[data-measurement-handle]')
  await click(.32, .32)
  await expect(handles).toHaveCount(5)
  const original = await path.getAttribute('d')
  const box = (await handles.first().boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  const touch = await page.context().newCDPSession(page)
  reject = true
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 20, y: y + 12 }] })
  await expect(path).not.toHaveAttribute('d', original!)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect.poll(() => refused).toBe(1)
  await expect(handles).toHaveCount(0)
  await expect(path).toHaveAttribute('d', original!)
  await click(.32, .32)
  await pane.getByRole('button', { name: '复制测量' }).tap()
  await expect.poll(() => refused).toBe(2)
  await expect(handles).toHaveCount(0)
  await expect(pane.locator('[data-freeform-controls="5"]')).toHaveCount(1)
  await expect(path).toHaveAttribute('d', original!)
})

test('touch actions on a coronal outline commit on activation and allow a cancelled delete', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Touch controls')
  const { pane, click } = await drawCoronalRoi(page, isMobile, phantom)
  await click(.32, .32)
  const shapes = pane.locator('[data-freeform-controls="5"]')
  const copy = pane.getByRole('button', { name: '复制测量' })
  const remove = pane.getByRole('button', { name: '删除测量' })
  await expect(shapes).toHaveCount(1)
  await copy.tap()
  await expect(shapes).toHaveCount(2)

  // Moving off the button before release must not remove a measurement.
  const box = await remove.boundingBox()
  if (!box) throw new Error('Missing outline controls')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x - 60, box.y + box.height + 12)
  await page.mouse.up()
  await expect(shapes).toHaveCount(2)
  await expect(remove).toBeVisible()
  await remove.tap()
  await expect(shapes).toHaveCount(1)
})
