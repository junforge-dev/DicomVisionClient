import { confirmWebUpload } from './web-upload'
import { serverPython, serverRoot } from './support/checkoutPaths'
import { fixturePath } from './support/fixturePath'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

async function selectGaussian(page:Page) {
  const pending=page.waitForResponse(r=>r.url().endsWith('/view/mtf/analyze'))
  await page.getByRole('combobox',{name:/点源分析方法|Point-source method/}).selectOption('gaussian')
  const response=await pending
  expect(response.status()).toBe(200)
  const data=await response.json()
  expect(data.analysisMethod).toBe('gaussian')
  if(data.actualMethod==='gaussian'){
    const quality=page.getByRole('row').filter({has:page.getByRole('rowheader',{name:'R²',exact:true})})
    for(const [i,q] of data.metrics.fitQuality.entries()) await expect(quality.getByRole('cell').nth(i)).toHaveText(q.toFixed(3))
    const row=page.getByRole('row').filter({has:page.getByRole('rowheader',{name:/拟合 MTF50|Fitted MTF50/})})
    for(const axis of ['W','H']) await expect(row).toContainText(data.metrics['mtf50'+axis].toFixed(3)+' lp/mm')
    await expect(page.getByRole('checkbox',{name:/高斯等效|Gaussian equivalent/})).toHaveCount(0)
    expect(data.curve).toEqual([])
  }else{
    expect(data.actualMethod).toBe('tukey_fft')
    await expect(page.getByRole('status').filter({hasText:/实际方法：Tukey|Actual method: Tukey/})).toBeVisible()
  }
  return data
}

async function checkEquivalent(page:Page, measured:{mtf10W:number;mtf10H:number}, reference?:number[]) {
  let analyses=0
  const count=(r:import('@playwright/test').Request)=>{if(r.url().endsWith('/view/mtf/analyze')) analyses++}
  page.on('request',count)
  const path=page.locator('[data-mtf-curve="W"]:visible')
  const original=await path.getAttribute('d')
  const model=page.getByRole('checkbox',{name:/高斯等效|Gaussian equivalent/})
  const units=page.getByRole('combobox',{name:/频率单位|Frequency unit/})
  await model.check()
  await units.selectOption('lp/cm')
  const row=page.getByRole('row').filter({has:page.getByRole('rowheader',{name:/等效 MTF50|Equivalent MTF50/})})
  for(const [i,f10] of [measured.mtf10W,measured.mtf10H].entries()){
    const f50=10*f10*Math.sqrt(Math.LN2/Math.LN10)
    const cell=row.getByRole('cell').nth(i)
    await expect(cell).toHaveText(f50.toFixed(3)+' lp/cm')
    if(reference) expect(parseFloat(await cell.innerText())/10).toBeCloseTo(reference[i],3)
  }
  await expect(page.locator('[data-mtf-curve="radial"]:visible')).toHaveCount(0)
  await units.selectOption('lp/mm')
  await model.uncheck()
  await expect(path).toHaveAttribute('d',original!)
  expect(analyses).toBe(0)
  page.off('request',count)
}

for (const [sample, file, cx, cy] of [
  ['helical', process.env.DICOMVISION_MTF_HELICAL_FILE, 597, 605],
  ['head QA', process.env.DICOMVISION_MTF_HEAD_FILE, 507, 411],
] as const) {
  test(`local ${sample} bead compares both methods on the same source pixels`, async ({page, isMobile}) => {
    test.skip(isMobile || !file, 'Optional local 1024 x 1024 QA slice')
    await page.goto('/')
    await page.locator('.app-initial-locale').getByRole('button',{name:/简体中文/}).click()
    await page.getByRole('button',{name:'上传 DICOM',exact:true}).click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button',{name:/^上传文件 /}).click()
    await (await chooser).setFiles(file!)
    await confirmWebUpload(page)
    await page.locator('.series-list-card > button').first().dblclick()
    const image = page.locator(process.env.VITE_CLIENT_SLICE_RENDERING === '1'
      ? 'canvas.viewer-numeric-slice:visible' : 'img.viewer-image:visible').first()
    await expect(image).toBeVisible()
    await page.locator('button[aria-expanded][title*="QA"]').first().click()
    await page.getByRole('radio').filter({hasText:'MTF'}).first().click()
    const b = (await image.boundingBox())!, fit = Math.min(b.width,b.height)/1024
    const corner = (offset:number):[number,number] => [
      b.x+b.width/2+(cx+offset-511.5)*fit, b.y+b.height/2+(cy+offset-511.5)*fit]
    const pending = page.waitForResponse(r=>r.url().endsWith('/view/mtf/analyze'))
    await page.mouse.move(...corner(-32.5))
    await page.mouse.down()
    await page.mouse.move(...corner(32.5),{steps:5})
    await page.mouse.up()
    const response = await pending, data = await response.json()
    expect(response.status()).toBe(200)
    expect(data.analysisMethod).toBe('direct_fft')
    const [first,last] = response.request().postDataJSON().sourceRegion.pixelCorners
    let weightedReference:Record<string,number>|undefined
    let comparisons:Record<string,Record<string,Record<string,number|null>>>|undefined
    let gaussianReference:{actual:string;metrics:Record<string,number>}|undefined
    if (process.env.VOXPLANE_SOURCE) {
      const reference = JSON.parse(execFileSync(serverPython, [
        resolve('e2e/support/voxplane_qa_probe.py'), process.env.VOXPLANE_SOURCE,
        'bead', file!, JSON.stringify([first,last])
      ], {cwd:serverRoot, env:{...process.env,PYTHONPATH:'.'}, encoding:'utf8'}))
      expect(data.metrics.sampleCount).toBe(reference.sampleCount)
      weightedReference=reference.weighted
      comparisons=reference.sensitivity
      gaussianReference={actual:reference.gaussianActual,metrics:reference.gaussian}
      for (const key of ['mtf50W','mtf50H','mtf10W','mtf10H','fwhmW','fwhmH']) {
        expect(data.metrics[key]).toBeCloseTo(reference[key],4)
      }
      await checkEquivalent(page,data.metrics,reference.equivalent50)
    }
    for (const [axis,target] of [[0,cx],[1,cy]]) {
      expect(Math.abs((first[axis]+last[axis])/2-target)).toBeLessThan(2)
      expect(Math.abs(Math.abs(last[axis]-first[axis])-65)).toBeLessThan(3)
    }
    const crossings = (curve:{value:number}[])=>curve.filter((p,i)=>i>0 && curve[i-1].value>.5 && p.value<=.5).length
    if (sample === 'helical') expect(crossings(data.curveW)).toBeGreaterThan(1)
    await expect(page.locator('[data-mtf-curve="W"]:visible')).toHaveCount(1)
    const mtf50 = page.getByRole('row').filter({has:page.getByRole('rowheader',{name:'MTF50',exact:true})})
    for (const axis of ['W','H']) await expect(mtf50).toContainText(data.metrics['mtf50'+axis].toFixed(3)+' lp/mm')
    if (data.qualityWarnings.some((w:{code:string})=>w.code === 'multiple-threshold-crossings')) {
      await expect(page.getByText('曲线多次穿越阈值，标记取首次下降交点。',{exact:true})).toBeVisible()
    }
    const select = page.getByRole('combobox',{name:'点源分析方法'})
    const pendingWeighted=page.waitForResponse(r=>r.url().endsWith('/view/mtf/analyze'))
    await select.selectOption('tukey_fft')
    const weighted=await (await pendingWeighted).json()
    expect(weighted.analysisMethod).toBe('tukey_fft')
    expect(weighted.metrics.sampling.contextPixels).toBeGreaterThan(0)
    for(const [key,value] of Object.entries(weightedReference??{})) expect(weighted.metrics[key]).toBeCloseTo(value,4)
    await expect(mtf50).toContainText(weighted.metrics.mtf50W.toFixed(3)+' lp/mm')
    const panel=page.getByRole('region',{name:'参数敏感性'}), compare=panel.getByRole('button',{name:'比较处理参数'})
    const path=page.locator('[data-mtf-curve="W"]:visible'), originalPath=await path.getAttribute('d')
    await page.route('**/view/mtf/analyze', route=>route.fulfill({status:503,body:'Unavailable'}),{times:1})
    await compare.click()
    await expect(panel.getByRole('status')).toContainText('正式读数未更改')
    await expect(path).toHaveAttribute('d',originalPath!)
    const pendingComparison=page.waitForResponse(r=>r.url().endsWith('/view/mtf/analyze'))
    await compare.click()
    const comparisonResponse=await pendingComparison
    expect(comparisonResponse.request().postDataJSON().sourceRegion).toEqual(response.request().postDataJSON().sourceRegion)
    expect(comparisonResponse.request().postDataJSON().checkStability).toBe(true)
    const variants=(await comparisonResponse.json()).metrics.sensitivity
    await expect(panel.getByRole('table')).toHaveCount(2)
    for(const [i,r] of variants.entries()) for(const [j,axis] of ['w','h'].entries()) {
      for(const [k,metric] of ['mtf50','mtf10'].entries()) {
        const value=r[axis][metric], target=comparisons?.[r.variant]?.[axis]?.[metric]
        if(target!=null) expect(value).toBeCloseTo(target,9)
        else if(comparisons && i>0) expect(value).toBeNull()
        await expect(panel.locator('table').nth(j).locator('tbody tr').nth(i).getByRole('cell').nth(k))
          .toHaveText(value==null?'无交点':value.toFixed(3))
      }
    }
    const extra:string[]=[]
    const onRequest=(req:import('@playwright/test').Request)=>{if(req.url().endsWith('/view/mtf/analyze')) extra.push(req.url())}
    page.on('request',onRequest)
    await panel.getByRole('spinbutton').fill('45')
    await panel.getByRole('spinbutton').press('Tab')
    await checkEquivalent(page,weighted.metrics)
    expect(extra).toEqual([])
    page.off('request',onRequest)
    await page.locator('.mtf-curve-panel-content__warnings:visible summary').click()
    await expect(page.getByText(/^积分范围:/)).toBeVisible()
    const fitted=await selectGaussian(page)
    if(gaussianReference){
      expect(fitted.actualMethod).toBe(gaussianReference.actual)
      for(const [key,value] of Object.entries(gaussianReference.metrics)) expect(fitted.metrics[key]).toBeCloseTo(value,4)
    }
    const previous = page.waitForResponse(r=>r.url().endsWith('/view/mtf/analyze'))
    await select.selectOption('legacy')
    const legacy = await previous, old = await legacy.json()
    expect(old.analysisMethod).toBe('legacy')
    for (const axis of ['W','H']) await expect(mtf50).toContainText(old.metrics['mtf50'+axis].toFixed(3)+' lp/mm')
    expect(legacy.request().postDataJSON().sourceRegion).toEqual(response.request().postDataJSON().sourceRegion)
    if (sample === 'helical') expect(Math.abs(old.metrics.mtf50W-data.metrics.mtf50W)).toBeGreaterThan(.01)
    const next = page.waitForResponse(r=>r.url().endsWith('/view/mtf/analyze'))
    await select.selectOption('direct_fft')
    expect((await (await next).json()).metrics).toEqual(data.metrics)
  })
}

async function checkFrameBinding(page: Page, region: Locator, slider: Locator) {
  const original = await slider.inputValue()
  let analyses = 0
  page.on('request', r => { if (r.url().endsWith('/view/mtf/analyze')) analyses++ })
  await slider.press(original === '1' ? 'End' : 'Home')
  await expect(region).toHaveCount(0)
  await slider.press(original === '1' ? 'Home' : 'End')
  await expect(region).toBeVisible()
  expect(analyses).toBe(0)
}

test('point MTF on a CT bead preserves both source-axis frequencies', async ({page, isMobile}) => {
  test.skip(isMobile, 'Desktop QA workspace')
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button',{name:/简体中文/}).click()
  await page.getByRole('button',{name:'上传 DICOM',exact:true}).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button',{name:/上传文件夹/}).click()
  await (await chooser).setFiles(fixturePath('e2e-mtf-series'))
  await confirmWebUpload(page)
  await page.locator('.series-list-card > button').first().dblclick()
  const image = page.locator(process.env.VITE_CLIENT_SLICE_RENDERING === '1'
    ? 'canvas.viewer-numeric-slice:visible' : 'img.viewer-image:visible').first()
  await expect(image).toBeVisible()
  await page.locator('button[aria-expanded][title*="QA"]').first().click()
  await page.getByRole('radio').filter({hasText:'MTF'}).first().click()
  const box = (await image.boundingBox())!
  const response = page.waitForResponse(r => r.url().endsWith('/view/mtf/analyze'))
  await page.mouse.move(box.x+.4*box.width,box.y+.34*box.height)
  await page.mouse.down()
  await page.mouse.move(box.x+.6*box.width,box.y+.66*box.height,{steps:6})
  await page.mouse.up()
  const initial = await response
  const original = initial.request().postDataJSON().sourceRegion
  expect(original?.pixelCorners).toHaveLength(2)
  const result = await initial.json()
  expect(result, JSON.stringify(result.detail)).toHaveProperty('metrics')
  expect(result.metrics.peakValue).toBe(1200)
  expect(result.metrics.mtf50W).toBeCloseTo(.2342,2)
  expect(result.metrics.mtf50H).toBeCloseTo(.0892,2)
  for (const [axis, spacing, frequency50] of [['W',.4,.2342],['H',.7,.0892]] as const) {
    const samples = result['curve'+axis] as {frequency:number,value:number}[]
    expect(samples.at(-1)!.frequency).toBeCloseTo(.5/spacing,5)
    const i = samples.findIndex(p=>p.value <= .5)
    expect(i).toBeGreaterThan(0)
    const a=samples[i-1], b=samples[i]
    expect(a.frequency+(b.frequency-a.frequency)*(.5-a.value)/(b.value-a.value)).toBeCloseTo(frequency50,2)
    await expect(page.locator(`[data-mtf-curve="${axis}"]:visible`)).toHaveCount(1)
  }
  const row = page.getByRole('row').filter({has:page.getByRole('rowheader',{name:'MTF50',exact:true})})
  await expect(row).toContainText(result.metrics.mtf50W.toFixed(3)+' lp/mm')
  await expect(row).toContainText(result.metrics.mtf50H.toFixed(3)+' lp/mm')
  await checkEquivalent(page,result.metrics)
  expect((await selectGaussian(page)).actualMethod).toBe('gaussian')
  const displayed = (await image.boundingBox())!
  expect(displayed.width * .8).toBeGreaterThan(displayed.height * .4 / .7)
  const rejected = page.waitForResponse(r => r.url().endsWith('/view/mtf/analyze'))
  await page.mouse.move(displayed.x+.04*displayed.width,displayed.y+.6*displayed.height)
  await page.mouse.down()
  await page.mouse.move(displayed.x+.08*displayed.width,displayed.y+.7*displayed.height,{steps:4})
  await page.mouse.up()
  expect((await rejected).status()).toBe(422)
  await expect(page.getByText('选框内没有源图像的像素中心。',{exact:true})).toBeVisible()

  const regions = page.locator('polygon[data-mtf-region]:not([data-mtf-region="draft"])')
  const id = await regions.first().getAttribute('data-mtf-region')
  const region = page.locator(`polygon[data-mtf-region="${id}"]`).first()
  const corners = () => region.evaluate((el: SVGPolygonElement) => Array.from(el.points,p=>{
    const q = p.matrixTransform(el.getScreenCTM()!)
    return [q.x,q.y]
  }))
  await page.locator('.viewer-toolbar-dock__button[title*="旋转"]').first().click()
  await page.getByRole('menuitem',{name:/顺时针 90/}).first().click()
  await expect.poll(async () => {
    const [a,b] = await corners()
    return Math.abs(a[0]-b[0])/Math.hypot(a[0]-b[0],a[1]-b[1])
  }).toBeLessThan(.01)
  if (process.env.VITE_CLIENT_SLICE_RENDERING === '1') {
    await image.evaluate(async el=>{
      // @ts-expect-error Vite module in the running renderer
      const {applyLocalSliceOperation} = await import('/src/rendering/slice/runtime.ts')
      applyLocalSliceOperation({viewId:(el as HTMLElement).dataset.viewId,opType:'transform2d',
        rotationDegrees:37,hor_flip:true,zoom:1.2,x:48,y:-27})
    })
    const bounds = (await image.boundingBox())!
    const axes = original.pixelCorners as number[][]
    const x = Math.min(axes[0][0],axes[1][0]), y = Math.min(axes[0][1],axes[1][1])
    const fit = Math.min(bounds.width/(129*.4),bounds.height/(129*.7))*1.2
    const u = -(x-64)*.4*fit, v = (y-64)*.7*fit, angle=37*Math.PI/180
    const expected = [bounds.x+bounds.width/2+48+u*Math.cos(angle)-v*Math.sin(angle),
                      bounds.y+bounds.height/2-27+u*Math.sin(angle)+v*Math.cos(angle)]
    await expect.poll(async () => {
      const [p] = await corners()
      return Math.hypot(p[0]-expected[0],p[1]-expected[1])
    }).toBeLessThan(1)
  }
  await page.locator('button[aria-expanded][title*="QA"]').first().click()
  await page.getByRole('radio').filter({hasText:'MTF'}).first().click()
  const [p0,p1,p2,p3] = await corners()
  await page.mouse.click((p0[0]+p2[0])/2,(p0[1]+p2[1])/2)
  const edited = page.waitForResponse(r=>r.url().endsWith('/view/mtf/analyze'))
  await page.mouse.move(...p0 as [number,number])
  await page.mouse.down()
  await page.mouse.move(p0[0]+.08*(p1[0]-p0[0])+.12*(p3[0]-p0[0]),
                        p0[1]+.08*(p1[1]-p0[1])+.12*(p3[1]-p0[1]),{steps:5})
  await page.mouse.up()
  const updated = await edited, next = updated.request().postDataJSON().sourceRegion
  expect(next.sopInstanceUid).toBe(original.sopInstanceUid)
  const [lo,hi] = next.pixelCorners
  const [oa,ob] = original.pixelCorners
  for (const [axis,fraction] of [[0,.08],[1,.12]]) {
    expect(Math.abs(Math.max(lo[axis],hi[axis])-Math.max(oa[axis],ob[axis]))).toBeLessThan(.01)
    const target = Math.min(oa[axis],ob[axis])+fraction*Math.abs(oa[axis]-ob[axis])
    expect(Math.abs(Math.min(lo[axis],hi[axis])-target)).toBeLessThan(.6)
  }
  const count = (i:number)=>Math.floor(Math.max(lo[i],hi[i]))-Math.ceil(Math.min(lo[i],hi[i]))+1
  const metrics = (await updated.json()).metrics
  expect(metrics.sampleCount).toBe(count(0)*count(1))
  expect(metrics.peakValue).toBe(1200)
  await checkFrameBinding(page, region, page.getByRole('slider',{name:'切换切片'}))
})

test('touch-created MTF is bound to the acquired source frame', async ({page, isMobile}) => {
  test.skip(!isMobile, 'Mobile QA workspace')
  await page.goto('/m')
  const chooser = page.waitForEvent('filechooser')
  await page.getByTestId('mobile-load-local').tap()
  await (await chooser).setFiles(fixturePath('e2e-mtf-series'))
  await confirmWebUpload(page)
  const image = page.locator(process.env.VITE_CLIENT_SLICE_RENDERING === '1'
    ? 'canvas.viewer-numeric-slice:visible' : 'img.viewer-image:visible').first()
  await expect(image).toBeVisible()
  const close = page.locator('.mobile-shell__sheet-close')
  if (await close.isVisible()) await close.tap()
  await page.getByTestId('mobile-more-button').tap()
  await page.getByTestId('mobile-sheet-tab-qa').tap()
  await page.getByTestId('mobile-qa-tool').filter({hasText:'MTF'}).tap()
  const box = (await image.boundingBox())!
  const response = page.waitForResponse(r => r.url().endsWith('/view/mtf/analyze'))
  const touch = await page.context().newCDPSession(page)
  for (const [type, fraction] of [['touchStart',.42],['touchMove',.5],['touchMove',.58]] as const) {
    await touch.send('Input.dispatchTouchEvent',{type,touchPoints:[
      {x:box.x+fraction*box.width,y:box.y+fraction*box.height}
    ]})
  }
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
  await touch.detach()
  const result = await response
  expect(result.request().postDataJSON().sourceRegion?.pixelCorners).toHaveLength(2)
  const {metrics} = await result.json()
  expect(metrics.peakValue).toBe(1200)
  const region = page.locator('polygon[data-mtf-region]:not([data-mtf-region="draft"])')
  await expect(region).toBeVisible()
  const originalRegion = await region.getAttribute('data-mtf-region')
  await page.getByRole('button', { name: /复制 MTF ROI|Copy MTF ROI/ }).tap()
  await expect(region).toHaveCount(2)
  await page.getByRole('button', { name: /删除 MTF ROI|Delete MTF ROI/ }).tap()
  await expect(region).toHaveCount(1)
  await expect(region).toHaveAttribute('data-mtf-region', originalRegion!)
  await page.getByTestId('mobile-more-button').tap()
  await page.getByTestId('mobile-sheet-tab-qa').tap()
  await page.getByRole('button',{name:/查看 MTF 曲线|View MTF curve/}).tap()
  for (const axis of ['W','H']) await expect(page.locator(`[data-mtf-curve="${axis}"]`)).toBeVisible()
  const row = page.getByRole('row').filter({has:page.getByRole('rowheader',{name:'MTF50',exact:true})})
  await expect(row).toContainText(metrics.mtf50W.toFixed(3)+' lp/mm')
  await expect(row).toContainText(metrics.mtf50H.toFixed(3)+' lp/mm')
  await checkEquivalent(page,metrics)
  expect((await selectGaussian(page)).actualMethod).toBe('gaussian')
  const weightedPending=page.waitForResponse(r=>r.url().endsWith('/view/mtf/analyze'))
  await page.getByRole('combobox',{name:/点源分析方法|Point-source method/}).selectOption('tukey_fft')
  const weighted=await (await weightedPending).json()
  expect(weighted.analysisMethod).toBe('tukey_fft')
  await expect(row).toContainText(weighted.metrics.mtf50W.toFixed(3)+' lp/mm')
  await page.getByRole('button',{name:/比较处理参数|Compare processing parameters/}).tap()
  await expect(page.locator('.mtf-sensitivity:visible table')).toHaveCount(2)
  const recalc = page.waitForResponse(r=>r.url().endsWith('/view/mtf/analyze'))
  await page.getByRole('combobox',{name:/点源分析方法|Point-source method/}).selectOption('legacy')
  const legacy = await recalc
  expect(legacy.request().postDataJSON().sourceRegion).toEqual(result.request().postDataJSON().sourceRegion)
  expect((await legacy.json()).analysisMethod).toBe('legacy')
  await page.getByRole('button',{name:/关闭 MTF 曲线|Close MTF curve/}).tap()
  await checkFrameBinding(page, region, page.getByTestId('mobile-slice-range'))
})
