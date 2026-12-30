import { confirmWebUpload } from './web-upload'
import { fixturePath } from './support/fixturePath'
import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

async function openVolume(page: Page, folder: string) {
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
  await page.getByRole('button', { name: '上传 DICOM', exact: true }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /上传文件夹/ }).click()
  await (await chooser).setFiles(folder)
  await confirmWebUpload(page)
  await page.locator('.series-list-card > button').first().dblclick()
  await expect(page.locator('canvas.viewer-numeric-slice').first()).toBeVisible()
  await page.getByRole('button', { name: 'MPR', exact: true }).click()
  const open = page.getByRole('button', { name: 'CPR', exact: true })
  await expect(open).toBeVisible({ timeout: 5000 })
  await open.click()
  for(const role of ['A','B']) await expect(page.getByRole('combobox',{name:'参考方向 '+role})).toBeVisible()
  return open
}

const fixtures=[
  ['synthetic MR', fixturePath('e2e-mr-series')],
  ...(process.env.CPR_LOCAL_PHANTOM ? [['local phantom', process.env.CPR_LOCAL_PHANTOM]] : [])
]
for (const [label, folder] of fixtures) test('draw, edit and navigate a curved patient path in MPR: '+label, async ({ page, isMobile, browser, baseURL }) => {
  test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  const open=await openVolume(page,folder)
  const source = page.getByTestId('cpr-source'), strip = page.getByTestId('cpr-strip'), section = page.getByTestId('cpr-section')
  const bounds = (await source.boundingBox())!
  const point = (x: number, y: number) => ({x: bounds.width*x, y: bounds.height*y})
  for (const [x,y] of [[.4,.49],[.52,.54]]) await source.click({position: point(x,y)})
  await expect(section).toHaveAttribute('data-revision','2')
  const requests:string[]=[]
  page.on('request',req=>requests.push(new URL(req.url()).pathname))
  const guides=page.getByRole('checkbox',{name:'取样指示'}), guide=page.locator('[data-reference-slot=source]').getByTestId('cpr-reference-guide')
  await expect(guide).toHaveAttribute('data-kind','point')
  await expect(guide).toContainText('取样点')
  await expect(page.getByTestId('cpr-section-guide')).toHaveCount(1)
  await guides.uncheck()
  await expect(guide).toHaveCount(0)
  await expect(page.getByTestId('cpr-section-guide')).toHaveCount(0)
  await guides.check()
  await expect(guide).toHaveAttribute('data-kind','point')
  expect(requests.filter(p=>p.includes('/view/'))).toEqual([])
  let release!:()=>void, intercepted!:()=>void
  const gate=new Promise<void>(resolve=>{release=resolve})
  const started=new Promise<void>(resolve=>{intercepted=resolve})
  await page.route('**/view/cpr/reference',async route=>{intercepted(); await gate; await route.continue()},{times:1})
  const navigated=page.waitForResponse(r=>r.url().endsWith('/view/cpr/reference'))
  await source.hover()
  await page.mouse.wheel(0,100)
  await started
  try {
    await page.mouse.click(bounds.x+bounds.width*.45,bounds.y+bounds.height*.48)
    await expect(strip).toHaveAttribute('data-revision','2')
  } finally { release() }
  const binary=await (await navigated).body()
  const ref=JSON.parse(binary.subarray(4,4+binary.readUInt32LE(0)).toString())
  expect(ref.metadata.cprReference.offset).toBe(1)
  await expect(page.locator('[data-reference-slot=source] output')).toHaveText(
    (2-ref.metadata.cprReference.minOffset)+' / '+(1+ref.metadata.cprReference.maxOffset-ref.metadata.cprReference.minOffset))
  expect(requests.filter(p=>p.endsWith('/view/cpr'))).toEqual([])
  await expect(guide).toHaveAttribute('data-kind','projection')
  await expect(guide.locator('circle').first()).toHaveAttribute('stroke-dasharray','3 2')
  await source.click({position: point(.6,.46)})
  await expect(strip).toHaveAttribute('data-revision', '3')
  await expect(section).toHaveAttribute('data-revision', '3')
  const s = (await strip.boundingBox())!
  const located=page.waitForResponse(r=>r.url().endsWith('/view/cpr/reference') &&
    r.request().postDataJSON().viewId===ref.viewId)
  await strip.click({position: {x: s.width*.52, y: s.height*.5}})
  const navBytes=await (await located).body()
  const locatedRef=JSON.parse(navBytes.subarray(4,4+navBytes.readUInt32LE(0)).toString())
  await expect(section).toHaveAttribute('data-column', /[1-9]\d*/)
  await page.mouse.move(bounds.x + bounds.width*.52, bounds.y + bounds.height*.54)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width*.54, bounds.y + bounds.height*.55)
  await page.mouse.up()
  await expect(strip).toHaveAttribute('data-revision','4')
  await page.getByRole('combobox',{name:'参考方向 A'}).selectOption('1')
  await expect(strip).toHaveAttribute('data-revision','4')
  await expect(section).toHaveAttribute('data-revision','4')
  for (const canvas of [source, strip, section]) {
    const range = await canvas.evaluate((el: HTMLCanvasElement) => {
      const a = el.getContext('2d')!.getImageData(0,0,el.width,el.height).data
      const values = new Set<number>()
      for(let i=0; i<a.length; i+=4) values.add(a[i])
      return values.size
    })
    expect(range).toBeGreaterThan(2)
  }
  if (label==='synthetic MR') await page.screenshot({path:test.info().outputPath('numeric-cpr.png')})
  await page.getByRole('button',{name:'返回 MPR'}).click()
  await expect(open).toBeVisible()
  function stripResponse() {
    return page.waitForResponse(r=>r.url().endsWith('/view/cpr') && r.request().postDataJSON().sectionColumn==null)
      .then(async r=>{
        expect(r.status()).toBe(200)
        const bytes=await r.body()
        return JSON.parse(bytes.subarray(4,4+bytes.readUInt32LE(0)).toString()).metadata.cpr
      })
  }
  const initialGrid=stripResponse()
  await open.click()
  await expect(strip).toHaveAttribute('data-revision','4')
  await expect(section).toHaveAttribute('data-revision','4')
  const initial=await initialGrid, oldColumn=Number(await section.getAttribute('data-column'))
  const angle=page.getByRole('spinbutton',{name:/绕中心线旋转/})
  const rotatedGrid=stripResponse()
  await angle.fill('90'); await angle.press('Tab')
  const rotated=await rotatedGrid
  expect(rotated.centers).toEqual(initial.centers)
  const tangent=initial.centers[1].map((v:number,i:number)=>v-initial.centers[0][i])
  const norm=Math.hypot(...tangent), side=initial.laterals[0]
  for(let i=0;i<3;i++){
    const j=(i+1)%3,k=(i+2)%3
    expect(rotated.laterals[0][i]).toBeCloseTo((tangent[j]*side[k]-tangent[k]*side[j])/norm,7)
  }
  await expect(section).toHaveAttribute('data-revision','5')
  const changedGrid=stripResponse(), step=page.getByRole('spinbutton',{name:/采样步长/})
  await step.fill('0.35'); await step.press('Tab')
  const changed=await changedGrid
  await expect(section).toHaveAttribute('data-revision','6')
  const column=await section.getAttribute('data-column')
  const station=initial.distancesMm[oldColumn], target=changed.distancesMm[Number(column)]
  expect(Math.abs(station-target)).toBeLessThanOrEqual(.175001)
  expect(changed.distancesMm.length).toBe(Math.ceil(initial.distancesMm.at(-1)/.35)+1)
  const beforeRange=requests.length
  await page.locator('summary').filter({hasText:'路径区间'}).click()
  await page.getByRole('button',{name:'标 A',exact:true}).click()
  await expect(page.getByTestId('cpr-interval-length')).toHaveText('0.00 mm')
  await expect(page.getByTestId('cpr-interval-overlay')).toBeAttached()
  await page.getByTitle('清除区间').click()
  await expect(page.getByTestId('cpr-interval-overlay')).toHaveCount(0)
  const a=page.getByRole('spinbutton',{name:'区间起点'})
  await a.fill('0.25'); await a.press('Tab')
  await page.getByRole('button',{name:'标 B',exact:true}).click()
  expect(requests.slice(beforeRange).filter(p=>p.includes('/view/'))).toEqual([])
  const downloaded=page.waitForEvent('download')
  await page.getByTitle('保存 CPR 路径').click()
  const saved=await readFile((await (await downloaded).path())!, 'utf8')
  const book=JSON.parse(saved),doc=book.paths[0]
  expect(doc.points).toHaveLength(3)
  const length=doc.points.slice(1).reduce((sum:number,p:number[],i:number)=>
    sum+Math.hypot(...p.map((v,j)=>v-doc.points[i][j])),0)
  const end=Number(column)*length/Math.ceil(length/.35)
  expect(book.version).toBe(5)
  expect(doc.angleRadians).toBeCloseTo(Math.PI/2,12)
  expect(doc.stepMm).toBe(.35)
  expect(doc.intervalMm[0]).toBe(.25)
  expect(doc.intervalMm[1]).toBeCloseTo(end,6)
  const rangeText=(end-.25).toFixed(2)+' mm'
  await expect(page.getByTestId('cpr-interval-length')).toHaveText(rangeText)
  const normal=ref.geometry.pixelToPatient.slice(0,3).map((r:number[])=>r[2])
  const depth=(p:number[])=>normal.reduce((s:number,n:number,i:number)=>s+n*p[i],0)
  expect(depth(doc.points[1])-depth(doc.points[0])).toBeCloseTo(0,5)
  expect(depth(doc.points[2])-depth(doc.points[0])).toBeCloseTo(ref.metadata.cprReference.spacingMm,5)
  expect(doc.referenceCenters['mpr-ax']).toEqual(locatedRef.metadata.cprReference.centerPatient)
  expect(doc.plane).toBe('mpr-cor')
  expect(doc).not.toHaveProperty('viewId')
  const other=await browser.newContext({baseURL})
  try {
    const fresh=await other.newPage()
    await openVolume(fresh,folder)
    await expect(fresh.getByTestId('cpr-strip')).toHaveCount(0)
    async function openFile(text: string) {
      const chooser=fresh.waitForEvent('filechooser')
      await fresh.getByTitle('打开 CPR 路径').click()
      await (await chooser).setFiles({name:'path.cpr.json',mimeType:'application/json',buffer:Buffer.from(text)})
    }
    const restoredRef=fresh.waitForResponse(r=>r.url().endsWith('/view/cpr/reference') &&
      JSON.stringify(r.request().postDataJSON().anchorPatient)===JSON.stringify(doc.referenceCenters['mpr-cor']))
    await openFile(saved)
    const restoredBytes=await (await restoredRef).body()
    const restoredHeader=JSON.parse(restoredBytes.subarray(4,4+restoredBytes.readUInt32LE(0)).toString())
    const anchor=doc.referenceCenters['mpr-cor'], row=restoredHeader.geometry.patientToPixel[2]
    expect(row[0]*anchor[0]+row[1]*anchor[1]+row[2]*anchor[2]+row[3]).toBeCloseTo(0,6)
    await expect(fresh.getByTestId('cpr-section')).toHaveAttribute('data-column',column!)
    await expect(fresh.getByRole('spinbutton',{name:/绕中心线旋转/})).toHaveValue('90')
    await expect(fresh.getByRole('spinbutton',{name:/采样步长/})).toHaveValue('0.35')
    await expect(fresh.getByTestId('cpr-interval-length')).toHaveText(rangeText)
    await expect(fresh.getByRole('combobox',{name:'参考方向 A'})).toHaveValue('1')
    await openFile(JSON.stringify({...book,source:{...book.source,fingerprint:'wrong'}}))
    await expect(fresh.getByRole('alert')).toContainText('CPR source mismatch')
    await expect(fresh.getByTestId('cpr-strip')).toHaveAttribute('data-revision','6')
    const rename=fresh.getByRole('textbox',{name:'路径名称'})
    await rename.fill('First')
    await rename.press('Tab')
    await fresh.getByTitle('新建路径').click()
    await expect(fresh.getByTestId('cpr-interval-overlay')).toHaveCount(0)
    await expect(fresh.getByTestId('cpr-section')).toHaveCount(0)
    await rename.fill('Second')
    await rename.press('Tab')
    const canvas=fresh.getByTestId('cpr-source'), bounds=(await canvas.boundingBox())!
    for (const x of [.42,.54]) await canvas.click({position:{x:bounds.width*x,y:bounds.height*.52}})
    await expect(fresh.getByTestId('cpr-section')).toBeVisible()
    const width=fresh.getByRole('spinbutton',{name:/宽度/})
    let permitWidth!:()=>void
    const holdWidth=new Promise<void>(r=>{permitWidth=r})
    await fresh.route('**/view/cpr',async route=>{await holdWidth;await route.continue()},{times:1})
    await width.fill('16')
    await width.press('Tab')
    const secondAngle=fresh.getByRole('spinbutton',{name:/绕中心线旋转/})
    try { await secondAngle.fill('-25') } finally { permitWidth() }
    await expect(fresh.getByTestId('cpr-section')).toHaveAttribute('data-revision','3')
    await expect(secondAngle).toHaveValue('-25')
    const crossResponse=()=>fresh.waitForResponse(r=>r.url().endsWith('/view/cpr') && r.request().postDataJSON().sectionColumn!=null)
    const crossHeader=async (response:Awaited<ReturnType<typeof crossResponse>>)=>{
      expect(response.status()).toBe(200)
      const bytes=await response.body()
      return JSON.parse(bytes.subarray(4,4+bytes.readUInt32LE(0)).toString())
    }
    const initialCross=crossResponse()
    await secondAngle.press('Tab')
    await expect(fresh.getByTestId('cpr-section')).toHaveAttribute('data-revision','4')
    const large=await crossHeader(await initialCross)
    expect((large.geometry.width-1)*large.geometry.spacing[0]).toBeCloseTo(40,6)
    const crossField=fresh.getByRole('spinbutton',{name:/横断面视野/})
    const stripImage=()=>fresh.getByTestId('cpr-strip').evaluate(async (el:HTMLCanvasElement)=>{
      const pixels=el.getContext('2d')!.getImageData(0,0,el.width,el.height).data
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',pixels)))
    })
    const originalStrip=await stripImage()
    const fieldRequests:number[]=[]
    fresh.on('request',r=>{if(r.url().endsWith('/view/cpr')) fieldRequests.push(r.postDataJSON().sectionColumn??-1)})
    const narrow=fresh.waitForResponse(r=>r.url().endsWith('/view/cpr') && r.request().postDataJSON().widthMm===12)
    let permitField!:()=>void
    const holdField=new Promise<void>(r=>{permitField=r})
    await fresh.route('**/view/cpr',async route=>{await holdField;await route.continue()},{times:1})
    const startedField=fresh.waitForRequest(r=>r.url().endsWith('/view/cpr') && r.postDataJSON().widthMm===20)
    try {
      await crossField.fill('20'); await crossField.press('Tab'); await startedField
      await crossField.fill('12'); await crossField.press('Tab')
      await expect(fresh.getByTitle('保存 CPR 路径')).toBeDisabled()
      await expect(fresh.getByTestId('cpr-strip')).toHaveAttribute('data-revision','4')
    } finally { permitField() }
    const small=await crossHeader(await narrow)
    await expect(fresh.locator('[data-cpr-guide-end="clipped"]')).toHaveCount(2)
    expect(fieldRequests).toEqual([large.metadata.cpr.sectionColumn,large.metadata.cpr.sectionColumn])
    expect(await stripImage()).toEqual(originalStrip)
    expect(small.metadata.cpr).toEqual(large.metadata.cpr)
    expect((small.geometry.width-1)*small.geometry.spacing[0]).toBeCloseTo(12,6)
    const center=(h:typeof large)=>h.geometry.pixelToPatient.slice(0,3).map((r:number[])=>
      r[3]+(r[0]+r[1])*(h.geometry.width-1)/2)
    center(small).forEach((v:number,i:number)=>expect(v).toBeCloseTo(center(large)[i],6))
    const multiDownload=fresh.waitForEvent('download')
    await fresh.getByTitle('保存 CPR 路径').click()
    const multi=await readFile((await (await multiDownload).path())!,'utf8')
    const group=JSON.parse(multi)
    expect(group.version).toBe(5)
    expect(group.crossWidthMm).toBe(12)
    expect(group.paths[1].angleRadians).toBeCloseTo(-25*Math.PI/180,12)
    expect(group.paths[0].intervalMm).toEqual(doc.intervalMm)
    expect(group.paths[1]).not.toHaveProperty('intervalMm')
    expect(group.paths.map((p:{name:string;widthMm:number})=>[p.name,p.widthMm])).toEqual([['First',40],['Second',16]])
    const upload=page.waitForEvent('filechooser')
    await page.getByTitle('打开 CPR 路径').click()
    await (await upload).setFiles({name:'paths.cpr.json',mimeType:'application/json',buffer:Buffer.from(multi)})
    const select=page.getByRole('combobox',{name:'当前路径'})
    await expect(section).toHaveAttribute('data-path-id',group.selected)
    await expect(angle).toHaveValue('-25')
    await expect(page.getByRole('spinbutton',{name:/横断面视野/})).toHaveValue('12')
    await select.selectOption(doc.pathId)
    await expect(section).toHaveAttribute('data-path-id',doc.pathId)
    await expect(angle).toHaveValue('90')
    await expect(section).toHaveAttribute('data-column','0')
    const delayed=page.waitForRequest(r=>r.url().endsWith('/view/cpr')&&r.postDataJSON().pathId===doc.pathId)
    const lateResult=page.waitForResponse(r=>r.url().endsWith('/view/cpr')&&r.request().postDataJSON().pathId===doc.pathId)
    let unblock!:()=>void
    const wait=new Promise<void>(r=>{unblock=r})
    await page.route('**/view/cpr',async route=>{await wait;await route.continue()},{times:1})
    const w=page.getByRole('spinbutton',{name:/宽度/})
    await w.fill('32'); await w.press('Tab')
    await delayed
    try {
      await select.selectOption(group.selected)
      await expect(section).toHaveAttribute('data-path-id',group.selected)
      await expect(w).toHaveValue('16')
    } finally { unblock() }
    expect(await (await lateResult).finished()).toBeNull()
    await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
    await expect(strip).toHaveAttribute('data-path-id',group.selected)
    await expect(section).toHaveAttribute('data-path-id',group.selected)
    await page.getByRole('button',{name:'返回 MPR'}).click()
    await open.click()
    await expect(section).toHaveAttribute('data-path-id',group.selected)
    await expect(select.locator('option')).toHaveCount(2)
    page.once('dialog',d=>d.accept())
    await page.getByTitle('删除路径').click()
    await expect(select.locator('option')).toHaveCount(1)
    await expect(section).toHaveAttribute('data-path-id',doc.pathId)
    await expect(w).toHaveValue('32')
    await expect(page.getByTestId('cpr-interval-length')).toHaveText(rangeText)
    await page.getByRole('combobox',{name:'投影',exact:true}).selectOption('mean')
    const sectionLines=page.getByTestId('cpr-section-guide')
    await expect(sectionLines).toHaveCount(3)
    const line=async (index:number)=>sectionLines.nth(index).evaluate(el=>['x1','y1','x2','y2'].map(k=>Number(el.getAttribute(k))))
    const [middle,top,bottom]=await Promise.all([line(0),line(1),line(2)])
    expect(bottom[1]-top[1]).toBeCloseTo((middle[2]-middle[0])*2/12,5)
    expect((bottom[1]+top[1])/2).toBeCloseTo(middle[1],5)
    await guides.uncheck()
    await expect(page.getByTestId('cpr-interval-overlay')).toBeAttached()
    await expect(sectionLines).toHaveCount(0)
  } finally { await other.close() }
})

for(const [label,folder] of fixtures) test('edit a single path on independent references of the same orientation: '+label,async ({page,isMobile})=>{
  test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING!=='1')
  await openVolume(page,folder)
  const refs=['source','secondary'].map(s=>page.getByTestId('cpr-'+s))
  const choice=page.getByRole('combobox',{name:'参考方向 B'})
  await expect(choice).toHaveValue('1')
  await expect(refs[1]).toBeVisible()
  const initialB=page.waitForResponse(r=>r.url().endsWith('/view/cpr/reference'))
  await choice.selectOption('0')
  const initialBytes=await (await initialB).body()
  const initialCenter=JSON.parse(initialBytes.subarray(4,4+initialBytes.readUInt32LE(0)).toString()).metadata.cprReference.centerPatient
  await expect(refs[1]).toBeVisible()
  const posA=page.locator('[data-reference-slot=source] output')
  const posB=page.locator('[data-reference-slot=secondary] output')
  await expect(posB).not.toBeEmpty()
  const beforeB=await posB.innerText()
  const beforeA=await posA.innerText()
  const requests:string[]=[]
  page.on('request',r=>requests.push(new URL(r.url()).pathname))
  const fetched=page.waitForResponse(r=>r.url().endsWith('/view/cpr/reference') && r.request().postDataJSON().offset===1)
  await refs[1].hover();await page.mouse.wheel(0,100)
  const bytes=await (await fetched).body()
  const header=JSON.parse(bytes.subarray(4,4+bytes.readUInt32LE(0)).toString())
  await expect(posB).not.toHaveText(beforeB)
  await expect(posA).toHaveText(beforeA)
  expect(requests.filter(p=>p.includes('/view/cpr'))).toEqual(['/api/v1/view/cpr/reference'])
  for(const [i,canvas] of refs.entries()){
    const b=(await canvas.boundingBox())!
    await canvas.click({position:{x:b.width*(i?.55:.45),y:b.height*.5}})
  }
  await expect(page.getByTestId('cpr-section')).toHaveAttribute('data-revision','2')
  const saved=page.waitForEvent('download')
  await page.getByTitle('保存 CPR 路径').click()
  const path=(await (await saved).path())!,book=JSON.parse(await readFile(path,'utf8')),points=book.paths[0].points
  const depth=(p:number[])=>header.geometry.patientToPixel[2].reduce((n:number,k:number,i:number)=>n+k*(i<3?p[i]:1),0)
  expect(depth(points[1])).toBeCloseTo(0,6)
  expect(depth(points[0])).toBeCloseTo(depth(book.paths[0].referenceCenters['mpr-ax']),6)
  expect(Math.abs(depth(initialCenter))).toBeCloseTo(header.metadata.cprReference.spacingMm,5)
  expect(Math.abs(depth(points[0])-depth(points[1]))).toBeGreaterThan(.01)
  expect(book.secondary).toEqual({plane:'mpr-ax',center:header.metadata.cprReference.centerPatient})
  const otherDepth=await posB.innerText()
  await choice.selectOption('2')
  await expect(refs[1]).toBeVisible()
  await choice.selectOption('0')
  await expect(posB).toHaveText(otherDepth)
  await choice.selectOption('2')
  const picker=page.waitForEvent('filechooser')
  await page.getByTitle('打开 CPR 路径').click()
  await (await picker).setFiles(path)
  await expect(choice).toHaveValue('0')
  await expect(posB).toHaveText(otherDepth)
  await expect(posA).toHaveText(beforeA)
})

for(const [label,folder] of fixtures) test('CPR reading split persists without resampling: '+label,async ({page,isMobile})=>{
  test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING!=='1')
  await page.setViewportSize({width:1600,height:900})
  await openVolume(page,folder)
  const finish=page.getByRole('button',{name:'完成编辑并查看结果'}),back=page.getByRole('button',{name:'返回路径编辑'})
  const divider=page.getByRole('separator',{name:'结果视图分隔条'}),grid=page.locator('.cpr-panes')
  const source=page.getByTestId('cpr-source'),strip=page.getByTestId('cpr-strip'),cross=page.getByTestId('cpr-section')
  await expect(finish).toBeDisabled()
  const b=(await source.boundingBox())!
  for(const [x,y] of [[.42,.48],[.51,.52],[.56,.5]]) await source.click({position:{x:x*b.width,y:y*b.height}})
  await expect(finish).toBeEnabled()
  const sampling:string[]=[]
  page.on('request',r=>{const p=new URL(r.url()).pathname;if(p.endsWith('/view/cpr') || p.endsWith('/view/cpr/reference'))sampling.push(p)})
  await finish.click()
  await expect(source).toBeHidden();await expect(cross).toBeVisible()
  await expect(divider).toHaveAttribute('aria-orientation','vertical')
  const g=(await grid.boundingBox())!,s=(await strip.boundingBox())!
  expect(Math.abs(s.width-(g.width-6)*2/3)).toBeLessThan(2)
  const d=(await divider.boundingBox())!,x=d.x+d.width/2,y=d.y+d.height/2
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x-90,y,{steps:4});await page.mouse.up()
  expect(Math.abs((await strip.boundingBox())!.width-(s.width-90))).toBeLessThan(2)
  const split=await divider.getAttribute('aria-valuenow')
  if(label==='synthetic MR') await grid.screenshot({path:test.info().outputPath('cpr-result-split.png')})
  await cross.dblclick();await expect(strip).toBeHidden();await expect(divider).toBeHidden()
  await cross.dblclick();await expect(divider).toHaveAttribute('aria-valuenow',split!)
  await back.click();await expect(source).toBeVisible();await finish.click()
  await expect(divider).toHaveAttribute('aria-valuenow',split!)
  await divider.press('Home')
  expect((await strip.boundingBox())!.width).toBeCloseTo(Math.min(280,Math.floor((g.width-6)/5)),0)
  await page.setViewportSize({width:1250,height:800})
  await expect(divider).toHaveAttribute('aria-orientation','horizontal')
  await divider.press('End')
  expect((await cross.boundingBox())!.height).toBeCloseTo(100,0)
  await divider.press('ArrowUp')
  const last=await divider.getAttribute('aria-valuenow')
  expect(sampling).toEqual([])
  await cross.hover()
  await page.mouse.wheel(0,90)
  await expect(cross).toHaveAttribute('data-column','1')
  expect(sampling).toEqual(['/api/v1/view/cpr'])
  const download=page.waitForEvent('download')
  await page.getByTitle('保存 CPR 路径').click()
  const path=(await (await download).path())!,file=JSON.parse(await readFile(path,'utf8'))
  expect(file.layout.results).toBe(true)
  expect(file.secondary.center).toEqual(file.paths[0].referenceCenters['mpr-ax'])
  expect(file.paths[0].distanceMm).toBeGreaterThan(0)
  expect(Math.round(file.layout.ratio*100)).toBe(Number(last))
  await page.getByRole('button',{name:'返回 MPR'}).click()
  await page.getByRole('button',{name:'CPR',exact:true}).click()
  await expect(divider).toHaveAttribute('aria-valuenow',last!)
  await back.click()
  const picker=page.waitForEvent('filechooser')
  await page.getByTitle('打开 CPR 路径').click();await (await picker).setFiles(path)
  await expect(divider).toHaveAttribute('aria-valuenow',last!)
  await cross.dblclick()
  const focusDownload=page.waitForEvent('download')
  await page.getByTitle('保存 CPR 路径').click()
  const focusedPath=(await (await focusDownload).path())!
  expect(JSON.parse(await readFile(focusedPath,'utf8')).layout.focus).toBe('section')
  await cross.dblclick()
  const focusPicker=page.waitForEvent('filechooser')
  await page.getByTitle('打开 CPR 路径').click();await (await focusPicker).setFiles(focusedPath)
  await expect(strip).toBeHidden();await expect(cross).toBeVisible()
  await page.getByTitle('新建路径').click()
  await expect(source).toBeVisible();await expect(finish).toBeDisabled()
})

for(const [label,folder] of fixtures) test('CPR calibrated plane measurements persist on the sampled station: '+label,async ({page,browser,baseURL,isMobile})=>{
  test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING!=='1')
  test.slow()
  await openVolume(page,folder)
  const source=page.getByTestId('cpr-source'),section=page.getByTestId('cpr-section')
  const b=(await source.boundingBox())!
  const tool=page.getByRole('combobox',{name:'CPR 交互工具'})
  const secondary=page.getByTestId('cpr-secondary'),refPane=secondary.locator('..')
  const response=page.waitForResponse(r=>r.url().endsWith('/view/cpr/reference') && r.request().postDataJSON().offset===1)
  await secondary.hover();await page.mouse.wheel(0,90)
  const refBytes=await (await response).body(),refOff=4+refBytes.readUInt32LE(0)
  const refHeader=JSON.parse(refBytes.subarray(4,refOff).toString()),rg=refHeader.geometry
  await tool.selectOption('ellipse')
  const rb=(await secondary.boundingBox())!,fitRef=Math.min(rb.width/(rg.width*rg.spacing[0]),rb.height/(rg.height*rg.spacing[1]))
  const rcx=rb.x+rb.width/2,rcy=rb.y+rb.height/2
  const a=Math.round(rcx-rb.width*.045),c=Math.round(rcx+rb.width*.045),t=Math.round(rcy-rb.height*.05),v=Math.round(rcy+rb.height*.05)
  await stroke(a,t,c,v)
  const ellipse=refPane.locator('[data-cpr-measurement=ellipse]'),expected:number[]=[]
  for(let j=0;j<rg.height;j++)for(let i=0;i<rg.width;i++){
    const px=rcx+(i-(rg.width-1)/2)*fitRef*rg.spacing[0],py=rcy+(j-(rg.height-1)/2)*fitRef*rg.spacing[1]
    if(((2*px-a-c)/(c-a))**2+((2*py-t-v)/(v-t))**2>1)continue
    const n=refBytes.readFloatLE(refOff+4*(j*rg.width+i))
    if(Number.isFinite(n))expected.push(n)
  }
  expect(expected.length).toBeGreaterThan(0)
  await expect(ellipse.locator('tspan').last()).toHaveText('N '+expected.length)
  await expect(source.locator('..').locator('[data-cpr-measurement]')).toHaveCount(0)
  await stroke(c,v,c+10,v+10)
  await expect.poll(async ()=>Number((await ellipse.locator('tspan').last().textContent())?.slice(2))).toBeGreaterThan(expected.length)
  await refPane.getByTitle('删除选中测量').click()
  await expect(ellipse).toHaveCount(0)
  await tool.selectOption('')
  const sampled=page.waitForResponse(r=>r.url().endsWith('/view/cpr') &&
    r.request().postDataJSON().pathRevision===3 && r.request().postDataJSON().sectionColumn===0)
  for(const [x,y] of [[.42,.48],[.51,.52],[.56,.50]]) await source.click({position:{x:x*b.width,y:y*b.height}})
  const bytes=await (await sampled).body(),off=4+bytes.readUInt32LE(0)
  const header=JSON.parse(bytes.subarray(4,off).toString()),g=header.geometry
  await expect(section).toHaveAttribute('data-revision','3')
  await page.getByTitle('完成编辑并查看结果').click()
  await section.dblclick()
  const pane=section.locator('..')
  async function stroke(x:number,y:number,X:number,Y:number){
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(X,Y,{steps:5});await page.mouse.up()
  }
  const reqs:string[]=[]
  page.on('request',r=>reqs.push(r.url()))
  await tool.selectOption('line')
  const box=(await section.boundingBox())!,fit=Math.min(box.width/(g.width*g.spacing[0]),box.height/(g.height*g.spacing[1]))
  const cx=box.x+box.width/2,cy=box.y+box.height/2
  const x=Math.round(cx-5*fit),X=Math.round(cx+5*fit),y=Math.round(cy-4*fit)
  await stroke(x,y,X,y)
  await expect(pane.locator('[data-cpr-measurement=line]')).toContainText(((X-x)/fit).toFixed(1)+' mm')
  await tool.selectOption('rect')
  const left=Math.round(cx-4.37*fit),right=Math.round(cx+4.23*fit),top=Math.round(cy+1.17*fit),bottom=Math.round(cy+5.31*fit)
  await stroke(left,top,right,bottom)
  const values:number[]=[]
  for(let j=0;j<g.height;j++)for(let i=0;i<g.width;i++){
    const sx=cx+(i-(g.width-1)/2)*fit*g.spacing[0],sy=cy+(j-(g.height-1)/2)*fit*g.spacing[1]
    const v=bytes.readFloatLE(off+4*(j*g.width+i))
    if(sx>=left && sx<=right && sy>=top && sy<=bottom && Number.isFinite(v))values.push(v)
  }
  expect(values.length).toBeGreaterThan(1)
  const mean=values.reduce((a,v)=>a+v,0)/values.length
  const roi=pane.locator('[data-cpr-measurement=rect]')
  await expect(roi.locator('tspan').last()).toHaveText('N '+values.length)
  await expect(roi).toContainText('Mean '+Number(mean.toPrecision(3)))
  const sd=Math.sqrt(values.reduce((s,v)=>s+(v-mean)**2,0)/values.length)
  await expect(roi).toContainText('SD '+Number(sd.toPrecision(3)))
  expect(reqs.filter(s=>s.includes('/view/'))).toEqual([])
  const download=page.waitForEvent('download')
  await page.getByTitle('保存 CPR 路径').click()
  const file=(await (await download).path())!
  await page.getByRole('combobox',{name:'PNG 导出范围'}).selectOption('section')
  page.once('dialog',d=>d.accept())
  const png=page.waitForEvent('download')
  await page.getByTitle('导出 CPR PNG').click()
  const savedPng=await png
  if(label==='synthetic MR')await savedPng.saveAs(test.info().outputPath('cpr-measured-mr.png'))
  // Mouse and box coordinates are CSS pixels. The PNG uses the display scale.
  const ratio=await page.evaluate(()=>window.devicePixelRatio)
  const ink=await page.evaluate(async ({data,l,r,row,edge,bottom,top})=>{
    const im=new Image();im.src='data:image/png;base64,'+data;await im.decode()
    const canvas=document.createElement('canvas');canvas.width=im.width;canvas.height=im.height
    const ctx=canvas.getContext('2d')!;ctx.drawImage(im,0,0)
    const pixels=ctx.getImageData(0,0,im.width,im.height).data
    function green(x:number,y:number){const k=(Math.round(y)*im.width+Math.round(x))*4;return pixels[k+1]-pixels[k]>25 && pixels[k+1]-pixels[k+2]>25}
    const near=[-2,-1,0,1,2]
    let line=0,roi=0
    for(let x=l+3;x<r-3;x++)if(near.some(d=>green(x,row+d)))line++
    for(let y=top+3;y<bottom-3;y++)if(near.some(d=>green(edge+d,y)))roi++
    return {width:im.width,height:im.height,line:line/(r-l-6),roi:roi/(bottom-top-6)}
  },{data:(await readFile((await savedPng.path())!)).toString('base64'),
    l:(x-box.x)*ratio,r:(X-box.x)*ratio,row:(y-box.y)*ratio,
    edge:(right-box.x)*ratio,top:(top-box.y)*ratio,bottom:(bottom-box.y)*ratio})
  expect(ink.width).toBe(Math.round(box.width*ratio))
  expect(ink.height).toBe(Math.round(box.height*ratio))
  expect(Math.min(ink.line,ink.roi)).toBeGreaterThan(.85)
  await section.locator('..').hover()
  await page.mouse.wheel(0,80);await expect(section).toHaveAttribute('data-column','1')
  await expect(roi).toHaveCount(0)
  await page.mouse.wheel(0,-80);await expect(section).toHaveAttribute('data-column','0')
  await expect(roi).toContainText('N '+values.length)
  const storage=await page.context().storageState()
  for(const origin of storage.origins) origin.localStorage=origin.localStorage.filter(x=>x.name.startsWith('dicomVision.numericMeasurements.'))
  const ctx=await browser.newContext({baseURL,storageState:storage})
  try{
    const fresh=await ctx.newPage()
    await openVolume(fresh,folder)
    const chooser=fresh.waitForEvent('filechooser')
    await fresh.getByTitle('打开 CPR 路径').click();await (await chooser).setFiles(file)
    await expect(fresh.locator('[data-cpr-measurement=rect]')).toContainText('N '+values.length)
    await expect(fresh.locator('[data-cpr-measurement=line]')).toContainText(((X-x)/fit).toFixed(1)+' mm')
    await expect(fresh.getByTestId('cpr-strip')).toBeHidden()
    const angle=fresh.getByRole('spinbutton',{name:'绕中心线旋转 (°)'})
    await angle.fill('30');await angle.press('Enter')
    const current=fresh.getByTestId('cpr-section')
    await expect(current).toHaveAttribute('data-revision','4')
    await expect(fresh.locator('[data-cpr-measurement=rect]')).toHaveCount(0)
    const history=fresh.getByRole('combobox',{name:'横断面测量历史'})
    await history.selectOption({index:1})
    await expect(current).toHaveAttribute('data-revision','3')
    await expect(fresh.locator('[data-cpr-measurement=rect]')).toContainText('N '+values.length)
    await expect(fresh.getByTitle('导出 CPR PNG')).toBeDisabled()
    const sampledWhileMarking:string[]=[]
    const onRequest=(r:import('@playwright/test').Request)=>{if(r.url().includes('/view/cpr'))sampledWhileMarking.push(r.url())}
    fresh.on('request',onRequest)
    await fresh.locator('.cpr-range summary').click()
    const end=fresh.getByRole('spinbutton',{name:'区间终点'})
    await end.fill('1');await end.press('Tab')
    await expect(end).toHaveValue('1')
    await fresh.getByTitle('撤销路径编辑').click()
    await expect(end).toHaveValue('0')
    await expect(fresh.getByTestId('cpr-interval-length')).toHaveText('—')
    await fresh.getByTitle('重做路径编辑').click()
    await expect(end).toHaveValue('1')
    await expect(current).toHaveAttribute('data-revision','3')
    expect(sampledWhileMarking).toEqual([])
    fresh.off('request',onRequest)
    await fresh.locator('.cpr-range summary').click()
    const picking=fresh.waitForEvent('download')
    await fresh.getByTitle('保存 CPR 路径').click()
    const historicalFile=(await (await picking).path())!
    const doc=JSON.parse(await readFile(historicalFile,'utf8'))
    expect(doc.version).toBe(6)
    expect(doc.history.section).toBe(await history.inputValue())
    const transfer=fresh.waitForEvent('download')
    fresh.once('dialog',d=>d.accept())
    await fresh.getByTitle('保存含测量的 CPR 工作区').click()
    const portable=(await (await transfer).path())!
    const blank=await browser.newContext({baseURL})
    try{
      const target=await blank.newPage()
      await openVolume(target,folder)
      const upload=target.waitForEvent('filechooser')
      await target.getByTitle('打开 CPR 路径').click();await (await upload).setFiles(portable)
      await expect(target.getByRole('combobox',{name:'横断面测量历史'})).toHaveValue(doc.history.section)
      await expect(target.locator('[data-cpr-measurement=rect]')).toContainText('Mean '+Number(mean.toPrecision(3)))
      await expect(target.locator('[data-cpr-measurement=rect]')).toContainText('N '+values.length)
      await expect(target.locator('[data-cpr-measurement=line]')).toContainText(((X-x)/fit).toFixed(1)+' mm')
      await target.getByRole('combobox',{name:'横断面测量历史'}).selectOption('')
      await expect(target.getByTestId('cpr-section')).toHaveAttribute('data-revision','4')
    }finally{await blank.close()}
    await fresh.getByRole('button',{name:'返回 MPR'}).click()
    await fresh.getByRole('button',{name:'CPR',exact:true}).click()
    await expect(current).toHaveAttribute('data-revision','3')
    await expect(history).toHaveValue(doc.history.section)
    await expect(fresh.locator('[data-cpr-measurement=rect]')).toContainText('N '+values.length)
    await history.selectOption('')
    await angle.fill('50');await angle.press('Enter')
    await expect(current).toHaveAttribute('data-revision','5')
    const missing=JSON.parse(doc.history.section)
    missing[0]='0'.repeat(64)
    const badFile={name:'missing.cpr.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({...doc,history:{section:JSON.stringify(missing)}}))}
    for(const input of [badFile,historicalFile]){
      const chooser=fresh.waitForEvent('filechooser')
      await fresh.getByTitle('打开 CPR 路径').click();await (await chooser).setFiles(input)
      if(input===badFile){
        await expect(fresh.getByRole('alert')).toContainText('本机找不到')
        await expect(current).toHaveAttribute('data-revision','5')
        await expect(angle).toHaveValue('50')
      }
    }
    await expect(history).toHaveValue(doc.history.section)
    await expect(current).toHaveAttribute('data-revision','3')
    await expect(fresh.locator('[data-cpr-measurement=rect]')).toContainText('N '+values.length)
    await expect(fresh.getByTitle('撤销路径编辑')).toBeDisabled()
    await expect(fresh.getByTitle('重做路径编辑')).toBeDisabled()
    await history.selectOption('')
    await expect(current).toHaveAttribute('data-revision','4')
    await expect(angle).toHaveValue('30')
    await expect(fresh.locator('[data-cpr-measurement=rect]')).toHaveCount(0)
    let release!:()=>void
    const hold=new Promise<void>(resolve=>{release=resolve})
    await fresh.route('**/view/cpr',async route=>{
      await hold
      await route.continue()
    },{times:1})
    const late=fresh.waitForResponse(r=>r.url().endsWith('/view/cpr'))
    await history.selectOption({index:1})
    try{await history.selectOption('')}finally{release()}
    await (await late).finished()
    await expect(current).toHaveAttribute('data-revision','4')
    await fresh.route('**/view/cpr',async route=>{
      const res=await route.fetch(),body=await res.body(),off=4+body.readUInt32LE(0)
      const h=JSON.parse(body.subarray(4,off).toString())
      h.metadata.cprPixelFingerprint='0'.repeat(64)
      const json=Buffer.from(JSON.stringify(h)),n=Buffer.alloc(4)
      n.writeUInt32LE(json.length)
      await route.fulfill({response:res,body:Buffer.concat([n,json,body.subarray(off)])})
    },{times:1})
    await history.selectOption({index:1})
    await expect(fresh.getByRole('alert')).toContainText('历史横断面的像素或几何不匹配')
    await expect(current).toHaveAttribute('data-revision','4')
  } finally {await ctx.close()}
})

for(const [label,folder] of fixtures) test('CPR references recall measured planes independently: '+label,async({page,isMobile,baseURL,browser})=>{
  test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING!=='1')
  await openVolume(page,folder)
  await page.getByRole('combobox',{name:'CPR 交互工具'}).selectOption('rect')
  const saved=new Map<string,string[]>()
  for(const [role,letter] of [['source','A'],['secondary','B']]){
    const slot=page.locator('[data-reference-slot="'+role+'"]')
    const canvas=page.getByTestId('cpr-'+role),box=(await canvas.boundingBox())!
    const x=box.x+box.width*.46,y=box.y+box.height*.46
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+box.width*.08,y+box.height*.08,{steps:4});await page.mouse.up()
    const values=slot.locator('[data-cpr-measurement=rect] tspan')
    await expect(values.last()).toHaveText(/^N [1-9]/)
    const old=await values.allTextContents()
    saved.set(role,old)
    const plane=slot.getByRole('combobox',{name:'参考方向 '+letter})
    await plane.selectOption('2')
    await expect(values).toHaveCount(0)
    const history=slot.getByRole('combobox',{name:'参考测量历史 '+letter})
    await history.selectOption({index:1})
    await expect(values).toHaveText(old)
    await expect(slot.getByRole('status')).toHaveText('历史参考面 · 只读')
    await expect(slot.locator('[data-cpr-edit-handles]')).toHaveCount(0)
    await history.selectOption('')
    await expect(values).toHaveCount(0)
    await expect(plane).toHaveValue('2')
  }
  const storage=await page.context().storageState()
  for(const origin of storage.origins)origin.localStorage=origin.localStorage.filter(x=>x.name.startsWith('dicomVision.numericMeasurements.'))
  const ctx=await browser.newContext({baseURL,storageState:storage})
  try{
    const fresh=await ctx.newPage();await openVolume(fresh,folder)
    for(const [role,letter] of [['source','A'],['secondary','B']]){
      const slot=fresh.locator('[data-reference-slot="'+role+'"]')
      const plane=slot.getByRole('combobox',{name:'参考方向 '+letter})
      await plane.selectOption('2')
      await expect(slot.locator('[data-cpr-measurement]')).toHaveCount(0)
      const history=slot.getByRole('combobox',{name:'参考测量历史 '+letter})
      await history.selectOption({index:1})
      await expect(slot.locator('[data-cpr-measurement=rect] tspan')).toHaveText(saved.get(role)!)
    }
    // Releasing B must not release or overwrite the independently restored A.
    await fresh.getByRole('button',{name:'返回 MPR'}).click()
    await fresh.getByRole('button',{name:'CPR',exact:true}).click()
    for(const role of ['source','secondary']){
      const slot=fresh.locator('[data-reference-slot="'+role+'"]')
      await expect(slot.getByRole('status')).toHaveText('历史参考面 · 只读')
      await expect(slot.locator('[data-cpr-measurement=rect] tspan')).toHaveText(saved.get(role)!)
    }
    await fresh.getByRole('combobox',{name:'参考测量历史 B'}).selectOption('')
    await expect(fresh.locator('[data-reference-slot=secondary] [data-cpr-measurement]')).toHaveCount(0)
    await expect(fresh.locator('[data-reference-slot=source] [data-cpr-measurement=rect] tspan')).toHaveText(saved.get('source')!)
    const secondary=fresh.getByTestId('cpr-secondary'),box=(await secondary.boundingBox())!
    for(const [x,y] of [[.45,.46],[.5,.51],[.54,.5]])await secondary.click({position:{x:x*box.width,y:y*box.height}})
    await expect(fresh.getByTestId('cpr-section')).toHaveAttribute('data-revision','3')
    await fresh.getByRole('combobox',{name:'参考测量历史 B'}).selectOption({index:1})
    const downloading=fresh.waitForEvent('download')
    await fresh.getByTitle('保存 CPR 路径').click()
    const file=(await (await downloading).path())!
    const doc=JSON.parse(await readFile(file,'utf8'))
    expect(Object.keys(doc.history).sort()).toEqual(['secondary','source'])
    const transfer=fresh.waitForEvent('download')
    fresh.once('dialog',d=>d.accept())
    await fresh.getByTitle('保存含测量的 CPR 工作区').click()
    const portable=(await (await transfer).path())!
    const bundle=JSON.parse(await readFile(portable,'utf8'))
    expect(JSON.stringify(bundle)).not.toMatch(/"(frameId|viewId|dataVersion|metrics|pixels|seriesId)"\s*:/)
    const blank=await browser.newContext({baseURL})
    try{
      const target=await blank.newPage();await openVolume(target,folder)
      for(const invalid of [true,false,false]){
        const input=target.waitForEvent('filechooser')
        await target.getByTitle('打开 CPR 路径').click()
        const modified=structuredClone(bundle)
        modified.planes[1].vectors[0].points[0][0]+=10000
        await (await input).setFiles(invalid?{name:'invalid.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(modified))}:portable)
        if(invalid){
          await expect(target.getByRole('alert')).toContainText('outside its sampled plane')
          expect(await target.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('dicomVision.numericMeasurements.')))).toEqual([])
        }else{
          for(const role of ['source','secondary']){
            const slot=target.locator('[data-reference-slot="'+role+'"]')
            await expect(slot.getByRole('status')).toHaveText('历史参考面 · 只读')
            await expect(slot.locator('[data-cpr-measurement=rect] tspan')).toHaveText(saved.get(role)!)
          }
        }
      }
    }finally{await blank.close()}
    for(const role of ['A','B'])await fresh.getByRole('combobox',{name:'参考测量历史 '+role}).selectOption('')
    const uploading=fresh.waitForEvent('filechooser')
    await fresh.getByTitle('打开 CPR 路径').click();await (await uploading).setFiles(file)
    for(const role of ['source','secondary']){
      const slot=fresh.locator('[data-reference-slot="'+role+'"]')
      await expect(slot.getByRole('status')).toHaveText('历史参考面 · 只读')
      await expect(slot.locator('[data-cpr-measurement=rect] tspan')).toHaveText(saved.get(role)!)
    }
  }finally{await ctx.close()}
})

for(const [label,folder] of fixtures)test('CPR path editing history restores the original measured geometry: '+label,async({page,isMobile})=>{
  test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING!=='1')
  await openVolume(page,folder)
  const undo=page.getByTitle('撤销路径编辑'),redo=page.getByTitle('重做路径编辑')
  await expect(undo).toBeDisabled()
  const src=page.getByTestId('cpr-source'),cross=page.getByTestId('cpr-section'),box=(await src.boundingBox())!
  const controls=src.locator('..').locator('svg > circle')
  for(const [x,y] of [[.42,.49],[.50,.53],[.59,.47]])await src.click({position:{x:x*box.width,y:y*box.height}})
  await expect(cross).toHaveAttribute('data-revision','3')
  const original=await controls.evaluateAll(els=>els.map(n=>[n.getAttribute('cx'),n.getAttribute('cy')]))
  const tool=page.getByRole('combobox',{name:'CPR 交互工具'})
  await tool.selectOption('line')
  const cb=(await cross.boundingBox())!,line=cross.locator('..').locator('[data-cpr-measurement=line] tspan')
  await page.mouse.move(cb.x+cb.width*.47,cb.y+cb.height*.48);await page.mouse.down()
  await page.mouse.move(cb.x+cb.width*.54,cb.y+cb.height*.5);await page.mouse.up()
  await expect(line).toContainText('mm')
  const length=(await line.textContent())!
  await tool.selectOption('')
  const [x,y]=original[1].map(Number)
  await page.mouse.move(box.x+x+2,box.y+y-2);await page.mouse.down()
  await page.mouse.move(box.x+x+19,box.y+y+15,{steps:3})
  await page.keyboard.press('Escape');await page.mouse.up()
  await expect(cross).toHaveAttribute('data-revision','3')
  await expect(line).toHaveText(length)
  await page.mouse.move(box.x+x,box.y+y);await page.mouse.down()
  await page.mouse.move(box.x+x+23,box.y+y+17,{steps:8});await page.mouse.up()
  await expect(cross).not.toHaveAttribute('data-revision','3')
  await expect(line).toHaveCount(0)
  const changed=await cross.getAttribute('data-revision')
  await page.keyboard.press('Control+z')
  await expect(cross).toHaveAttribute('data-revision','3')
  await expect(line).toHaveText(length)
  expect(await controls.evaluateAll(els=>els.map(n=>[n.getAttribute('cx'),n.getAttribute('cy')]))).toEqual(original)
  await undo.press('Control+Shift+z')
  await expect(cross).toHaveAttribute('data-revision',changed!)
  await redo.press('Control+z')
  await expect(line).toHaveText(length)
  page.once('dialog',d=>d.accept())
  await page.getByTitle('删除路径').click()
  await expect(cross).toHaveCount(0)
  await expect(redo).toBeDisabled()
  await undo.click()
  await expect(line).toHaveText(length)
  await page.getByTitle('移除末点').click()
  await expect(controls).toHaveCount(2)
  await expect(redo).toBeDisabled()
  await expect.poll(async()=>Number(await cross.getAttribute('data-revision'))).toBeGreaterThan(Number(changed))
  await page.getByRole('button',{name:'返回 MPR'}).click()
  await page.getByRole('button',{name:'CPR',exact:true}).click()
  await undo.click()
  await expect(line).toHaveText(length)
  let release!:()=>void
  const held=new Promise<void>(resolve=>{release=resolve})
  const started=page.waitForRequest(r=>r.url().endsWith('/view/cpr') && r.method()==='POST')
  await page.route('**/view/cpr',async r=>{await held;await r.continue()},{times:1})
  const angle=page.getByRole('spinbutton',{name:'绕中心线旋转 (°)'})
  await angle.fill('18');await angle.press('Enter')
  const req=await started
  try{
    await undo.click()
    await expect(line).toHaveText(length)
  }finally{release()}
  const late=await req.response();await late?.finished()
  await expect(cross).toHaveAttribute('data-revision','3')
  await expect(angle).toHaveValue('0')
  await expect(line).toHaveText(length)
})

test.describe('CPR result PNG',()=>{
  if(process.env.CPR_TEST_DPR==='2') test.use({deviceScaleFactor:2})
  for(const [label,folder] of fixtures) test('captures current results: '+label,async ({page,isMobile})=>{
    test.skip(isMobile || process.env.VITE_CLIENT_SLICE_RENDERING!=='1')
    await openVolume(page,folder)
    const source=page.getByTestId('cpr-source'),section=page.getByTestId('cpr-section')
    const png=page.getByRole('button',{name:'导出 CPR PNG'})
    await expect(png).toBeDisabled()
    const box=(await source.boundingBox())!
    for(const [x,y] of [[.42,.48],[.51,.52],[.56,.50]]) await source.click({position:{x:x*box.width,y:y*box.height}})
    await expect(section).toHaveAttribute('data-revision','3')
    const exportScope=page.getByRole('combobox',{name:'PNG 导出范围'})
    const strip=page.getByTestId('cpr-strip'),mid=(await strip.boundingBox())!
    await strip.click({position:{x:mid.width/2,y:mid.height/2}})
    await expect(section).toHaveAttribute('data-column',/[1-9]\d*/)
    await expect(png).toBeEnabled()
    let pngDownloads=0
    page.on('download',()=>pngDownloads++)
    const normal=async (risk:string)=>page.route('**/view/cpr/export-check',r=>r.fulfill({
      json:{dataVersion:r.request().postDataJSON().dataVersion,pixelRisk:risk}}),{times:1})
    await normal('declaredRisk')
    await png.click()
    await expect(page.getByRole('alert')).toContainText('身份风险')
    expect(pngDownloads).toBe(0)
    // Changing scope while header checks are running must invalidate the original capture.
    let finishCheck!:()=>void
    const holdCheck=new Promise<void>(r=>{finishCheck=r})
    await page.route('**/view/cpr/export-check',async route=>{
      await holdCheck;await route.fulfill({json:{dataVersion:route.request().postDataJSON().dataVersion,pixelRisk:'noDeclaredRisk'}})
    },{times:1})
    const started=page.waitForRequest(r=>r.url().endsWith('/view/cpr/export-check'))
    await png.click(); await started
    try { await exportScope.selectOption('section') } finally {finishCheck()}
    await expect(png).toBeEnabled()
    expect(pngDownloads).toBe(0)
    await normal('unmarked')
    page.once('dialog',dialog=>dialog.dismiss())
    await png.click()
    await expect(png).toBeEnabled()
    expect(pngDownloads).toBe(0)
    page.on('dialog',dialog=>dialog.accept())
    for(const mode of ['strip','section','combined','reading','focused']){
      const scope=mode==='reading'||mode==='focused'?'combined':mode
      if(mode==='reading'){
        await page.getByTitle('完成编辑并查看结果').click()
        const divider=page.getByRole('separator',{name:'结果视图分隔条'})
        const before=pngDownloads
        let release!:()=>void
        const wait=new Promise<void>(r=>{release=r})
        await page.route('**/view/cpr/export-check',async route=>{
          await wait;await route.fulfill({json:{dataVersion:route.request().postDataJSON().dataVersion,pixelRisk:'noDeclaredRisk'}})
        },{times:1})
        const started=page.waitForRequest(r=>r.url().endsWith('/view/cpr/export-check'))
        await png.click();await started
        try{await divider.press('ArrowUp');await divider.press('ArrowDown')}finally{release()}
        await expect(png).toBeEnabled()
        expect(pngDownloads).toBe(before)
        await divider.press('ArrowUp')
      }
      if(mode==='focused') await section.dblclick()
      await exportScope.selectOption(scope)
      const target=scope==='combined'?page.locator('.cpr-panes'):page.getByTestId('cpr-'+scope)
      const size=(await target.boundingBox())!, ratio=await page.evaluate(()=>devicePixelRatio)
      // Move keyboard focus off the separator. WebKit draws its focus ring
      // over the adjacent image, and that UI is not part of the exported SVG.
      await exportScope.focus()
      const screenshot=await page.screenshot({animations:'disabled'})
      const roles=mode==='focused'?['section']:mode==='reading'?['strip','section']:scope==='combined'?['source','secondary','strip','section']:[scope]
      const regions=await Promise.all(roles.map(async role=>{
        const b=(await page.getByTestId('cpr-'+role).boundingBox())!
        return {role,x:(b.x-size.x)*ratio,y:(b.y-size.y)*ratio,w:b.width*ratio,h:b.height*ratio}
      }))
      const check=page.waitForResponse(r=>r.url().endsWith('/view/cpr/export-check'))
      const download=page.waitForEvent('download')
      await png.click()
      expect((await (await check).json()).pixelRisk).toMatch(/^(unmarked|noDeclaredRisk)$/)
      const file=await download
      expect(file.suggestedFilename()).toBe('cpr-'+scope+'.png')
      const bytes=await readFile((await file.path())!)
      expect(bytes.readUInt32BE(16)).toBe(Math.round(size.width*ratio))
      expect(bytes.readUInt32BE(20)).toBe(Math.round(size.height*ratio))
      const counts=await page.evaluate(async ({screen,png,regions,origin})=>{
        async function decode(base64:string){
          const im=new Image();im.src='data:image/png;base64,'+base64;await im.decode()
          const canvas=document.createElement('canvas');canvas.width=im.width;canvas.height=im.height
          const ctx=canvas.getContext('2d')!;ctx.drawImage(im,0,0)
          return ctx.getImageData(0,0,im.width,im.height)
        }
        const [a,b]=await Promise.all([decode(screen),decode(png)])
        return regions.map(({role,x,y,w,h})=>{
          let error2=0,blocks=0,lights=0,darks=0,guides=0,matched=0,exportGuides=0,reverse=0
          const guide=(d:Uint8ClampedArray,k:number,threshold=50)=>d[k+1]-d[k]>threshold ? 1 : d[k+1]-d[k+2]>threshold ? 2 : 0
          const close=(im:ImageData,k:number,color:number)=>{
            for(let v=-1;v<=1;v++) for(let u=-1;u<=1;u++)
              if(guide(im.data,k+4*(u+v*im.width),25)===color) return true
            return false
          }
          // Block luminance tolerates subpixel compositor antialiasing. Check colored
          // guidance separately in both directions, to catch absent or extra strokes.
          for(let j=Math.ceil(y)+2;j+4<Math.min(a.height-origin.y,b.height,y+h)-2;j+=4)
            for(let i=Math.ceil(x)+2;i+4<Math.min(a.width-origin.x,b.width,x+w)-2;i+=4){
              let delta=0
              for(let v=0;v<4;v++) for(let u=0;u<4;u++){
                const k=((origin.y+j+v)*a.width+origin.x+i+u)*4,m=((j+v)*b.width+i+u)*4
                delta+=a.data[k+1]-b.data[m+1]
                if(a.data[k+1]>32) lights++;else darks++
                const g=guide(a.data,k),h=guide(b.data,m)
                if(g){guides++;if(close(b,m,g)) matched++}
                if(h){exportGuides++;if(close(a,k,h)) reverse++}
              }
              blocks++;error2+=(delta/16)**2
            }
          return {role,lights,darks,rms:Math.sqrt(error2/blocks),guides,matched,exportGuides,reverse}
        })
      },{screen:screenshot.toString('base64'),png:bytes.toString('base64'),regions,
        origin:{x:Math.round(size.x*ratio),y:Math.round(size.y*ratio)}})
      for(const c of counts){
        const label=JSON.stringify(c)
        expect(Math.min(c.lights,c.darks),label).toBeGreaterThan(100)
        expect(c.rms,label).toBeLessThan(9)
        expect(Math.min(c.guides,c.exportGuides),label).toBeGreaterThan(10)
        expect(Math.min(c.matched/c.guides,c.reverse/c.exportGuides),label).toBeGreaterThan(.98)
      }
      const chunks=[]
      for(let off=8;off<bytes.length;off+=12+bytes.readUInt32BE(off)) chunks.push(bytes.toString('ascii',off+4,off+8))
      expect(chunks).not.toEqual(expect.arrayContaining(['tEXt']))
      expect(chunks.some(k=>['tEXt','zTXt','iTXt','eXIf'].includes(k))).toBe(false)
    }
  })
})
