import { confirmWebUpload } from './web-upload'
import { serverPython } from './support/checkoutPaths'
import { fixturePath } from './support/fixturePath'
import { expect, test, type Page } from '@playwright/test'
import { resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import {readFile} from 'node:fs/promises'
import type { RampResponse, RampSourceResponse } from '../src/shared/generated/backendApi'

function checkReference(result: RampResponse) {
  if (!process.env.VOXPLANE_SOURCE) return
  const ref = JSON.parse(execFileSync(serverPython, [
    resolve('e2e/support/voxplane_qa_probe.py'), process.env.VOXPLANE_SOURCE, 'ramp',
    fixturePath('e2e-ramp-series'), JSON.stringify(result)
  ], {encoding:'utf8'}))
  expect(result.profile).toEqual(ref.profile)
  for(const key of ['fwhmMm','thicknessMm'] as const) {
    if(ref[key]===null) expect(result[key]).toBeNull()
    else expect(result[key]).toBeCloseTo(ref[key],3)
  }
}

async function openRamp(page:Page,isMobile:boolean) {
  await page.goto(isMobile ? '/m' : '/')
  if (!isMobile) {
    await page.locator('.app-initial-locale').getByRole('button',{name:/简体中文/}).click()
    await page.getByRole('button',{name:'上传 DICOM',exact:true}).click()
  }
  const chooser = page.waitForEvent('filechooser')
  await (isMobile ? page.getByTestId('mobile-load-local') : page.getByRole('button',{name:/上传文件夹/})).click()
  await (await chooser).setFiles(fixturePath('e2e-ramp-series'))
  await confirmWebUpload(page)
  if (!isMobile) await page.locator('.series-list-card > button').first().dblclick()
  const image = page.locator(process.env.VITE_CLIENT_SLICE_RENDERING === '1'
    ? 'canvas.viewer-numeric-slice:visible' : 'img.viewer-image:visible').first()
  await expect(image).toBeVisible()
  if (isMobile) {
    const close = page.locator('.mobile-shell__sheet-close')
    if (await close.isVisible()) await close.tap()
    await page.getByTestId('mobile-more-button').tap()
    await page.getByTestId('mobile-sheet-tab-qa').tap()
    await page.getByTestId('mobile-qa-tool').filter({hasText:/线斜坡|Wire ramp/i}).tap()
  } else {
    await page.locator('button[aria-expanded][title*="QA"]').first().click()
    await page.getByRole('radio').getByText('线斜坡层厚',{exact:true}).click()
  }
  const layer = page.getByTestId('ramp-draw')
  await expect(layer).toBeVisible()
  return {image,layer}
}

test('saved series results reopen in a fresh session without silent recalculation', async({browser,browserName,page,isMobile},testInfo)=>{
  test.slow() // Two independent reading sessions, report rendering and a PDF export.
  const setup=async(p:Page)=>{
    await openRamp(p,isMobile)
    if(isMobile) {
      await p.getByTestId('mobile-more-button').tap()
      await p.getByTestId('mobile-sheet-tab-qa').tap()
    }
    return p.getByTestId('ramp-result')
  }
  let panel=await setup(page)
  const record=async(truncated=false)=>{
    await panel.getByRole('combobox',{name:/方法|Method/i}).selectOption('gaussian')
    await panel.getByRole('button',{name:/设置选框几何|Set ROI geometry/i}).click()
    if(truncated) {
      const fields=panel.getByTestId('ramp-geometry').getByRole('spinbutton')
      for(const [i,s] of ['54','64','5','4'].entries()) await fields.nth(i).fill(s)
    }
    const response=page.waitForResponse(r=>r.url().endsWith('/qa/ramp/analyze'))
    await panel.getByRole('button',{name:/应用并计算|Apply and calculate/i}).click()
    return await (await response).json() as RampResponse
  }
  const original=await record()
  checkReference(original)
  expect(original.method).toBe('gaussian')
  const records=[original]
  if(!isMobile) {
    const slider=page.getByRole('slider',{name:'切换切片'})
    await slider.press(original.sourceSlice.index===0?'End':'Home')
    await expect(panel.locator('dd')).toHaveCount(0)
    const partial=await record(true)
    checkReference(partial)
    expect(partial.fwhmMm).toBeNull()
    expect(partial.warnings).toContain('missing-crossing')
    records.push(partial)
  }
  const download=page.waitForEvent('download')
  await panel.getByTitle(/保存本序列线斜坡结果|Save series ramp results/i).click()
  const bytes=await readFile((await (await download).path())!)
  const book=JSON.parse(bytes.toString())
  expect(book.frames).toHaveLength(isMobile?1:2)
  expect(bytes.toString()).not.toContain(original.sourceSlice.sopInstanceUid)
  expect(bytes.toString()).not.toContain(original.sourceSlice.seriesId)
  const other=await browser.newContext()
  try {
    const fresh=await other.newPage()
    panel=await setup(fresh)
    let analyses=0
    const sources:Promise<RampSourceResponse>[]=[]
    fresh.on('response',r=>{ if(r.url().endsWith('/qa/ramp/source')) sources.push(r.json()) })
    fresh.on('request',r=>{if(r.url().endsWith('/qa/ramp/analyze')) analyses++})
    const openFile=async(buffer:Buffer)=>{
      const chooser=fresh.waitForEvent('filechooser')
      await panel.getByTitle(/打开线斜坡结果|Open ramp results/i).click()
      await (await chooser).setFiles({name:'wire-ramp.qa.json',mimeType:'application/json',buffer})
    }
    await openFile(bytes)
    const recalc=panel.getByRole('button',{name:/重新计算|Recalculate/i})
    await expect(recalc).toBeVisible()
    await expect(panel.locator('dd').last()).toHaveText(original.thicknessMm!.toFixed(3)+' mm')
    // A previous export bound to samples and geometry lacks the current owner.
    // Check all pages, prompt once and do not lose an edit on cancellation.
    const loaded=await Promise.all(sources)
    expect(loaded).toHaveLength(book.frames.length)
    const prior=JSON.parse(bytes.toString())
    for (const frame of prior.frames) {
      const source=loaded.find(r=>r.sourceSlice.index===frame.index)
      expect(source?.fingerprint).toBe(frame.fingerprint)
      expect(source?.legacyFingerprint).toMatch(/^[a-f0-9]{64}$/)
      expect(source?.legacyFingerprint).not.toBe(frame.fingerprint)
      frame.fingerprint=source!.legacyFingerprint
    }
    const prompts:string[]=[]
    let accept=false
    fresh.on('dialog',dialog=>{
      prompts.push(dialog.message())
      return accept ? dialog.accept() : dialog.dismiss()
    })
    const angle=panel.getByRole('spinbutton')
    await angle.fill('45');await angle.blur()
    const older=Buffer.from(JSON.stringify(prior))
    await openFile(older)
    await expect.poll(()=>prompts.length).toBe(1)
    expect(prompts[0]).toMatch(/患者|patient/i)
    expect(prompts[0]).toMatch(/替换|replace/i)
    await expect(panel.getByTitle(/打开线斜坡结果|Open ramp results/i)).toBeEnabled()
    await expect(angle).toHaveValue('45')
    accept=true
    await openFile(older)
    await expect.poll(()=>prompts.length).toBe(2)
    await expect(angle).toHaveValue(String(original.angleDegrees))
    await expect(recalc).toBeVisible()
    const savedAgain=fresh.waitForEvent('download')
    await panel.getByTitle(/保存本序列线斜坡结果|Save series ramp results/i).click()
    expect(JSON.parse(await readFile((await (await savedAgain).path())!,'utf8'))).toEqual(book)
    const csvEvent=fresh.waitForEvent('download')
    await panel.getByTitle(/导出线斜坡 CSV|Export ramp CSV/i).click()
    const csv=await csvEvent
    const csvPath=testInfo.outputPath('wire-ramp.csv')
    await csv.saveAs(csvPath)
    const bytesCsv=await readFile(csvPath)
    expect([...bytesCsv.subarray(0,3)]).toEqual([239,187,191])
    const rows=JSON.parse(execFileSync(serverPython,['-c',
      'import csv,json,sys; print(json.dumps(list(csv.DictReader(open(sys.argv[1],encoding="utf-8-sig",newline="")))))',csvPath],{encoding:'utf8'}))
    expect(rows).toHaveLength(records.length)
    const include=panel.getByRole('checkbox',{name:/附源切片图|Include source images/i})
    await expect(include).not.toBeChecked()
    await include.check()
    await panel.getByTitle(/预览线斜坡报告|Preview ramp report/i).click()
    const dialog=fresh.getByRole('dialog',{name:/线斜坡报告预览|Ramp report preview/i})
    const frame=dialog.frameLocator('iframe')
    await expect(frame.locator('article')).toHaveCount(records.length)
    await expect(dialog.getByRole('button',{name:/保存 PDF|Save PDF/i})).toBeEnabled()
    for(const r of records){
      const row=rows.find((x:{slice:string})=>Number(x.slice)===r.sourceSlice.index+1)
      expect(row).toMatchObject({requested_method:r.requestedMethod,actual_method:r.method,
        fwhm_mm:String(r.fwhmMm??''),slice_thickness_mm:String(r.thicknessMm??''),origin:'restored',computed_at:r.computedAt})
      const printed=frame.locator('article').filter({hasText:new RegExp('(?:层|Slice) '+row.slice+' · ROI')})
      await expect(printed).toContainText(r.thicknessMm===null?/不可测|Unavailable/:r.thicknessMm.toFixed(3)+' mm')
      await expect(printed).toContainText(r.computedAt)
      const figure=frame.getByRole('figure',{name:new RegExp('(?:层|Slice) '+row.slice+'$')})
      await expect(figure.locator('.box')).toHaveText('ROI '+row.roi)
      const rect=await figure.locator('img').boundingBox()
      const box=await figure.locator('.box').boundingBox()
      expect(rect!.width/rect!.height).toBeCloseTo(.5,2)
      expect(await figure.locator('img').evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBe(129)
      expect(Math.abs(box!.x-rect!.x-(r.pixelBounds[0]+.5)*rect!.width/129)).toBeLessThan(1)
      expect(Math.abs(box!.y-rect!.y-(r.pixelBounds[1]+.5)*rect!.height/129)).toBeLessThan(1.2)
    }
    if(!isMobile) {
      const printable=await other.newPage()
      await printable.setContent((await dialog.locator('iframe').getAttribute('srcdoc'))!)
      await printable.evaluate(()=>document.fonts.ready.then(()=>true))
      await printable.emulateMedia({media:'print'})
      await expect(printable.locator('article').first()).toBeVisible()
      await expect(printable.getByRole('figure').first()).toBeVisible()
      if(browserName==='chromium') {
        const pdf=await printable.pdf({path:testInfo.outputPath('wire-ramp.pdf'),preferCSSPageSize:true})
        expect(pdf.subarray(0,5).toString()).toBe('%PDF-')
      }
      await printable.close()
    }
    await dialog.getByRole('button',{name:/关闭报告预览|Close report preview/i}).click()
    if(!isMobile) {
      await fresh.route('**/qa/ramp/reference',route=>route.request().postDataJSON().sourceSlice.index===original.sourceSlice.index
        ? route.fulfill({status:409,json:{detail:'Changed source'}}) : route.continue())
      await panel.getByTitle(/预览线斜坡报告|Preview ramp report/i).click()
      await expect(frame.locator('article')).toHaveCount(2)
      await expect(frame.locator('figure img')).toHaveCount(1)
      await expect(frame.locator('figure').filter({hasText:/无法核实|could not be verified/i})).toContainText(String(original.sourceSlice.index+1))
      await dialog.getByRole('button',{name:/关闭报告预览|Close report preview/i}).click()
      const slider=fresh.getByRole('slider',{name:'切换切片'})
      await slider.press(original.sourceSlice.index===0?'End':'Home')
      await expect(panel.locator('.historical')).toHaveAttribute('data-slice-index',String(1-original.sourceSlice.index))
      await slider.press(original.sourceSlice.index===0?'Home':'End')
      await expect(panel.locator('.historical')).toHaveAttribute('data-slice-index',String(original.sourceSlice.index))
    }
    await angle.fill('45');await angle.blur()
    book.frames.at(-1).fingerprint='0'.repeat(64)
    await openFile(Buffer.from(JSON.stringify(book)))
    await expect(panel.getByRole('alert')).toContainText(/match|不匹配/)
    expect(prompts).toHaveLength(2)
    await expect(angle).toHaveValue('45')
    await expect(recalc).toBeVisible()
    expect(analyses).toBe(0)
    const next=fresh.waitForResponse(r=>r.url().endsWith('/qa/ramp/analyze'))
    await recalc.click()
    const recomputed=await (await next).json()
    expect(recomputed.profile).toEqual(original.profile)
    expect(recomputed.sourceFingerprint).toBe(original.sourceFingerprint)
    expect(recomputed.computedAt).not.toBe(original.computedAt)
    expect(analyses).toBe(1)
    await expect(recalc).toHaveCount(0)
  } finally {await other.close()}
})

test('physical ROI entry works without a drawn rectangle and invalid edits are atomic', async ({page,isMobile})=>{
  await openRamp(page,isMobile)
  if (isMobile) {
    await page.getByTestId('mobile-more-button').tap()
    await page.getByTestId('mobile-sheet-tab-qa').tap()
  }
  const panel=page.getByTestId('ramp-result')
  const open=panel.getByRole('button',{name:/设置选框几何|Set ROI geometry/i})
  await open.click()
  const fields=panel.getByTestId('ramp-geometry').getByRole('spinbutton')
  const apply=panel.getByRole('button',{name:/应用并计算|Apply and calculate/i})
  await expect(fields.nth(0)).toHaveValue('64')
  await expect(fields.nth(2)).toHaveValue('10')
  let count=0
  page.on('request',r=>{if(r.url().endsWith('/qa/ramp/analyze')) count++})
  for(const [i,s] of ['64.5','61','13.25','5'].entries()) await fields.nth(i).fill(s)
  const pending=page.waitForResponse(r=>r.url().endsWith('/qa/ramp/analyze'))
  await apply.click()
  const r=await (await pending).json()
  expect(r.pixelBounds).toEqual([38,56,91,66])
  expect(r.sampleCount).toBe(54*11)
  checkReference(r)
  await expect(panel.locator('dd').last()).toHaveText(r.thicknessMm.toFixed(3)+' mm')
  await open.click()
  await expect(fields.nth(0)).toHaveValue('64.5')
  await expect(fields.nth(2)).toHaveValue('13.25')
  await fields.nth(2).fill('1000')
  await expect(apply).toBeDisabled()
  await fields.nth(2).fill('1')
  await expect(apply).toBeDisabled()
  await fields.nth(2).fill('12.25')
  const next=page.waitForResponse(resp=>resp.url().endsWith('/qa/ramp/analyze'))
  await apply.click()
  const edited=await (await next).json()
  expect(edited.pixelBounds).toEqual([40,56,89,66])
  expect(edited.sourceSlice).toEqual(r.sourceSlice)
  checkReference(edited)
  await expect(panel.locator('.records option')).toHaveCount(1)
  expect(count).toBe(2)
  if (!isMobile) {
    await open.click()
    await fields.nth(0).fill('40')
    const slider=page.getByRole('slider',{name:'切换切片'})
    await slider.focus()
    await slider.press(r.sourceSlice.index===0?'End':'Home')
    await expect(fields).toHaveCount(0)
    await expect(panel.locator('.records option')).toHaveCount(0)
    await open.click()
    await expect(fields.nth(0)).toHaveValue('64')
    expect(count).toBe(2)
  }
})

test('wire ramp is sampled on its source axes and kept separate from point MTF', async ({page,isMobile}) => {
  const {image,layer}=await openRamp(page,isMobile)
  const box = (await image.boundingBox())!, scale = Math.min(box.width/(129*.25),box.height/(129*.5))
  const point = (sign:number)=>({x:box.x+box.width/2+sign*27*.25*scale,y:box.y+box.height/2+sign*8*.5*scale})
  const a=point(-1), b=point(1)
  const pending = page.waitForResponse(r=>r.url().endsWith('/qa/ramp/analyze'))
  if (isMobile) {
    const cdp=await page.context().newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[a]})
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[b]})
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    await cdp.detach()
  } else {
    await page.mouse.move(a.x,a.y); await page.mouse.down()
    await page.mouse.move(b.x,b.y,{steps:5}); await page.mouse.up()
  }
  const resp=await pending, result=await resp.json()
  expect(resp.status(),JSON.stringify(result)).toBe(200)
  expect(result.spacingMm).toBe(.25)
  checkReference(result)
  expect(result.thicknessMm).toBeCloseTo(1,2)
  if (isMobile) {
    await page.getByTestId('mobile-more-button').tap()
    await page.getByTestId('mobile-sheet-tab-qa').tap()
  }
  const panel=page.getByTestId('ramp-result')
  await expect(panel).toContainText(result.thicknessMm.toFixed(3)+' mm')
  let recalculations = 0
  page.on('request', req => { if (req.url().endsWith('/qa/ramp/analyze')) recalculations++ })
  const angle = panel.getByRole('spinbutton')
  await angle.fill('45')
  await angle.blur()
  await expect(panel.locator('dd').last()).toHaveText(result.fwhmMm.toFixed(3)+' mm')
  expect(recalculations).toBe(0)
  const next=page.waitForResponse(r=>r.url().endsWith('/qa/ramp/analyze'))
  await panel.getByRole('combobox',{name:/方法|Method/i}).selectOption('gaussian')
  const fitted=await (await next).json()
  expect(fitted.pixelBounds).toEqual(result.pixelBounds)
  expect(fitted.method).toBe('gaussian')
  checkReference(fitted)
  expect(fitted.angleDegrees).toBe(45)
  expect(recalculations).toBe(1)
  await expect(panel.locator('[data-ramp-fit]')).toBeVisible()
  await expect(page.locator('[data-mtf-region]')).toHaveCount(0)
  if (isMobile) await page.locator('.mobile-shell__sheet-close').tap()
  else {
    await page.locator('.viewer-toolbar-dock__button[title*="旋转"]').first().click()
    await page.getByRole('menuitem',{name:/顺时针 90/}).first().click()
    if (!(await layer.isVisible())) {
      await page.locator('button[aria-expanded][title*="QA"]').first().click()
      await page.getByRole('radio').getByText('线斜坡层厚',{exact:true}).click()
    }
  }
  const poly = layer.locator('polygon[data-ramp-region]')
  await expect(poly).toHaveCount(1)
  const vertices = () => poly.evaluate((p: SVGPolygonElement) => Array.from(p.points, v => {
    const q=v.matrixTransform(p.getScreenCTM()!)
    return {x:q.x,y:q.y}
  }))
  if (!isMobile) await expect.poll(async () => {
    const [p,q] = await vertices()
    return Math.abs(p.x-q.x)/Math.hypot(p.x-q.x,p.y-q.y)
  }).toBeLessThan(.02)
  if (!isMobile && process.env.VITE_CLIENT_SLICE_RENDERING === '1') {
    await image.evaluate(async el=>{
      // @ts-expect-error Vite module in the running renderer
      const {applyLocalSliceOperation}=await import('/src/rendering/slice/runtime.ts')
      applyLocalSliceOperation({viewId:(el as HTMLElement).dataset.viewId,opType:'transform2d',
        rotationDegrees:37,hor_flip:true,zoom:1.15,x:18,y:-11})
    })
    await expect.poll(async ()=>{
      const [a,b]=await vertices()
      return (b.x-a.x)/Math.hypot(b.x-a.x,b.y-a.y)
    }).toBeCloseTo(-Math.cos(37*Math.PI/180),2)
  }
  const [p0,p1,p2,p3] = await vertices()
  const start = {x:p0.x+1, y:p0.y+1}
  const end = {x:start.x+.13*(p1.x-p0.x)+.16*(p3.x-p0.x), y:start.y+.13*(p1.y-p0.y)+.16*(p3.y-p0.y)}
  const edit=page.waitForResponse(r=>r.url().endsWith('/qa/ramp/analyze'))
  if (isMobile) {
    const touch=await page.context().newCDPSession(page)
    await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[start]})
    await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[end]})
    expect(recalculations).toBe(1)
    await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    await touch.detach()
  } else {
    await page.mouse.click(start.x,start.y)
    await page.mouse.move(start.x,start.y); await page.mouse.down()
    await page.mouse.move(end.x,end.y,{steps:8})
    expect(recalculations).toBe(1)
    await page.mouse.up()
  }
  const updated=await (await edit).json()
  expect(updated.pixelBounds.slice(2)).toEqual(fitted.pixelBounds.slice(2))
  expect(updated.pixelBounds[0]).toBeGreaterThan(fitted.pixelBounds[0])
  expect(updated.pixelBounds[1]).toBeGreaterThan(fitted.pixelBounds[1])
  expect(updated.angleDegrees).toBe(45)
  checkReference(updated)
  expect(recalculations).toBe(2)
  await expect(poly).toHaveCount(1)
  const fixed=(await vertices())[2]
  expect(Math.hypot(fixed.x-p2.x,fixed.y-p2.y)).toBeLessThan(1)
  if (!isMobile) {
    const [a,b,c,d]=await vertices()
    const pressed={x:a.x+.4*(c.x-a.x),y:a.y+.4*(c.y-a.y)}
    const dx=.08*(b.x-a.x)+.14*(d.x-a.x), dy=.08*(b.y-a.y)+.14*(d.y-a.y)
    const move=async()=>{
      await page.mouse.move(pressed.x,pressed.y); await page.mouse.down()
      await page.mouse.move(pressed.x+dx,pressed.y+dy,{steps:6})
    }
    await move()
    await page.keyboard.press('Escape')
    await page.mouse.up()
    expect(await vertices()).toEqual([a,b,c,d])
    expect(recalculations).toBe(2)
    const moving=page.waitForResponse(r=>r.url().endsWith('/qa/ramp/analyze'))
    await move()
    expect(recalculations).toBe(2)
    await page.mouse.up()
    const moved=await (await moving).json()
    expect(moved.sourceSlice).toEqual(result.sourceSlice)
    checkReference(moved)
    const after=await vertices()
    for (const [i,v] of [a,b,c,d].entries()) {
      expect(Math.hypot(after[i].x-v.x-dx,after[i].y-v.y-dy)).toBeLessThan(1.5)
    }
    // A one-pixel profile is invalid: keep the last successfully sampled geometry and readout.
    const invalid=page.waitForResponse(r=>r.url().endsWith('/qa/ramp/analyze'))
    await page.mouse.move(after[0].x,after[0].y); await page.mouse.down()
    await page.mouse.move(after[1].x,after[1].y,{steps:5}); await page.mouse.up()
    expect((await invalid).status()).toBe(422)
    await expect(panel.getByRole('alert')).toBeVisible()
    expect(await vertices()).toEqual(after)
    await expect(panel.locator('dd').last()).toHaveText(moved.thicknessMm.toFixed(3)+' mm')
    expect(recalculations).toBe(4)
  }
})
