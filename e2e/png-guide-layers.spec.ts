import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Download, type Page } from '@playwright/test'
import { mobileExportMenu, setup, surface } from './png-stack-fixture'

type Frame = { interaction:string|null; at:number; view:string; revision:number; fast:boolean; token:string|null;
  zoom:number; fitZoom:number; scale:{ label:string; lengthNorm:number } }
type Gesture = { interactionId:string; viewId:string; actionType:string; x:number; y:number; canvasHeight:number }
type ZoomTruth = { start:number; fit:number; cssHeight:number; endY:number; expected:number; expectedMM:number; expectedRulerPx:number }
const zoomText=async(p:Page)=>Number((await p.locator('.viewer-corner-line:visible').filter({hasText:/^Zoom:/}).innerText()).match(/[\d.]+/)?.[0])
const labelMM=(s:string)=>Number.parseFloat(s)*(s.endsWith(' cm')?10:1)

const python = join(resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? '../DicomVisionServer'), '.venv/bin/python')
const stage = (p: Page) => p.locator('[data-active-render-surface="true"]:visible').filter({has:p.locator('.viewer-orientation-label')})
const labels = (p: Page) => stage(p).locator('.viewer-orientation-label')
const digest = (b:Buffer) => createHash('sha256').update(b).digest('hex')

test('clockwise Stack rotation keeps patient landmarks and PNG direction letters aligned', async ({page, isMobile}, info) => {
  test.skip(isMobile, 'Tests the desktop toolbar rotation command.')
  await setup(page, false, info, { defaultName: true, landmarks: true })
  await expect(labels(page)).toHaveCount(4)
  const capture = async (name: string) => {
    const guides = await readScreen(page)
    await stage(page).screenshot({ path: info.outputPath(name + '.png'), scale: 'css' })
    return guides
  }
  const before = await capture('before')
  await page.getByTitle('旋转 选项', { exact: true }).click()
  await page.getByRole('menuitem', { name: /^顺时针 90/ }).click()
  await expect(page.locator('.viewer-corner-line:visible').filter({ hasText: /^Rot:/ })).toContainText('90°')
  const after = await capture('after')

  const download = page.waitForEvent('download')
  const response = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/view/export'))
  await page.getByTitle('导出 选项', { exact: true }).click()
  await page.getByRole('menuitem', { name: /^PNG/ }).click()
  const result = await response
  expect(result.status()).toBe(200)
  const numeric = await surface(page).evaluate(el => el.tagName === 'CANVAS')
  const body = result.request().postDataJSON()
  expect(Boolean(body.clientSnapshot)).toBe(numeric)
  expect(Boolean(body.exportFrameToken)).toBe(!numeric)
  await (await download).saveAs(info.outputPath('download.png'))
  expect(digest(readFileSync(info.outputPath('download.png')))).toBe(digest(await result.body()))
  writeFileSync(info.outputPath('screen-guides.json'), JSON.stringify({ numeric, before, after }, null, 2))
  const oracle = fileURLToPath(new URL('./support/png_rotation_landmarks.py', import.meta.url))
  execFileSync(python, ['-B', oracle, info.outputDir], { encoding: 'utf8' })
})

async function settings(p:Page, mobile:boolean, panel:'export'|'ruler') {
  if (mobile) {
    const closeSheet=p.locator('.mobile-shell__sheet-close:visible')
    if(await closeSheet.isVisible()) await closeSheet.click()
    await p.getByTestId('mobile-settings-button').click()
    await p.getByTestId('mobile-settings-nav-'+(panel==='ruler'?'overlays':'dicom-export')).click()
  } else {
    await p.getByRole('button',{name:/打开设置|Open settings/i}).first().click()
    const group=p.getByTestId('settings-group-'+(panel==='ruler'?'display':'export'))
    if(await group.getAttribute('aria-expanded') !== 'true') await group.click()
    await p.getByTestId('settings-section-'+(panel==='ruler'?'displayScaleBar':'dicomExport')).click()
  }
}
async function dismiss(p:Page,m:boolean) {
  await (m?p.getByTestId('mobile-settings-close'):p.getByRole('button',{name:/关闭设置|Close settings/i})).click()
}

// Read displayed DOM geometry and computed colors, not guide-export objects or Vue state.
async function readScreen(p:Page) {
  return stage(p).evaluate(el=>{
    const bounds=el.getBoundingClientRect(), c=document.createElement('canvas').getContext('2d')!
    const rect=(node:Element)=>{
      const a=node.getBoundingClientRect()
      return [a.left-bounds.left,a.top-bounds.top,a.width,a.height]
    }
    const color=(css:string)=>{
      c.fillStyle=css; c.fillRect(0,0,1,1)
      return Array.from(c.getImageData(0,0,1,1).data.slice(0,3))
    }
    const text=(n:Element)=>({text:n.textContent!.trim(),rect:rect(n),rgb:color(getComputedStyle(n).color),
      fontPx:parseFloat(getComputedStyle(n).fontSize)})
    const directions=Array.from(el.querySelectorAll('.viewer-orientation-label')).map(text)
    const ruler=Array.from(el.querySelectorAll('div.relative')).find(n=>n.children.length===12
      && Array.from(n.children).every(child=>getComputedStyle(child).position==='absolute'))
    return {size:[bounds.width,bounds.height], directions, scale:ruler?{
      label:text(ruler.previousElementSibling!),marks:Array.from(ruler.children).map(n=>({
        rect:rect(n),rgb:color(getComputedStyle(n).backgroundColor)}))}:null}
  })
}

for (const touchZoom of [false,true]) test('PNG exports only selected visible direction and scale layers'+
  (touchZoom?' after a mobile zoom':''),async({page,isMobile},info)=>{
  test.skip(touchZoom && !isMobile,'The separate gesture case requires a touch screen.')
  test.setTimeout(90000)
  const zoomFrames:Frame[]=[], gesture:Gesture[]=[]
  let zoomTruth:ZoomTruth|undefined
  if(touchZoom) page.on('websocket',ws=>{
    ws.on('framesent',({payload})=>{
      if(typeof payload!=='string'||!payload.startsWith('42[')||!payload.includes('"view_operation"'))return
      const [event,m]=JSON.parse(payload.slice(2))
      if(event==='view_operation' && m.opType==='zoom') gesture.push(m)
    })
    ws.on('framereceived',({payload})=>{
    if(typeof payload!=='string'||!/^4[25]/.test(payload)||!payload.includes('"image_update"'))return
    const [event,m]=JSON.parse(payload.slice(payload.indexOf('[')))
    if(event==='image_update') zoomFrames.push({interaction:m.interactionId,at:Date.now(),view:m.viewId,
      revision:m.renderRevision,fast:m.fastPreview,token:m.exportFrameToken??null,zoom:m.transform?.zoom,fitZoom:m.transform?.fitZoom,scale:m.scaleBar})
    })
  })
  await setup(page,isMobile,info,{defaultName:true,landmarks:touchZoom})
  await expect(labels(page)).toHaveCount(4)
  await settings(page,isMobile,'ruler')
  const green=page.getByTitle('Green',{exact:true})
  await (isMobile?green.and(page.getByTestId('mobile-settings-scale-color')):green).click()
  await dismiss(page,isMobile)
  await expect.poll(async()=> (await readScreen(page)).scale?.marks[0].rgb).toEqual([34,197,94])
  await switches(true,true,true)
  const before=await labels(page).allTextContents()
  let rulerBeforeZoom
  if(!isMobile) {
    await page.getByTitle('旋转 选项',{exact:true}).click()
    await page.getByRole('menuitem',{name:/^顺时针 90/}).click()
    await expect.poll(()=>labels(page).allTextContents()).not.toEqual(before)
    await expect(page.locator('.viewer-corner-line:visible').filter({hasText:/^Rot:/})).toContainText('90°')
  } else if(touchZoom) {
    const closeLibrary=page.locator('.mobile-shell__sheet-close:visible')
    if(await closeLibrary.isVisible()) await closeLibrary.click()
    await expect.poll(async()=> (await readScreen(page)).scale?.marks.length).toBe(12)
    rulerBeforeZoom=(await readScreen(page)).scale!
    await page.getByTestId('mobile-tool-zoom').click()
    const box=(await stage(page).boundingBox())!
    if(await surface(page).evaluate(el=>el.tagName==='IMG')) {
      const startFrame=zoomFrames.filter(f=>!f.fast && f.token).at(-1)!
      expect(startFrame).toBeDefined()
      // The wire scale and physical ruler use pixels per source pixel.
      // The corner label uses a multiple of the fit for this 96 x 96 phantom.
      const fit=Math.min(Math.round(box.width),Math.round(box.height))/96
      expect(startFrame.fitZoom).toBeCloseTo(fit,9)
      expect(startFrame.zoom).toBeCloseTo(fit,9)
      expect(Math.abs(await zoomText(page)-startFrame.zoom/fit)).toBeLessThanOrEqual(.0051)
      expect(Math.abs(rulerBeforeZoom.marks[0].rect[2]-labelMM(rulerBeforeZoom.label.text)*startFrame.zoom)).toBeLessThanOrEqual(.51)
      // Absolute cumulative gesture contract, not an integration over move events.
      // The phantom has 1 mm square pixels; fit the largest conventional bar.
      const endY=40, expected=startFrame.zoom*Math.exp(-3.2*endY/box.height)
      const expectedMM=[100,50,20,10,5,2,1].find(mm=>mm*expected<=box.width-32)!
      zoomTruth={start:startFrame.zoom,fit,cssHeight:box.height,endY,expected,expectedMM,expectedRulerPx:expectedMM*expected}
    }
    const x=box.x+box.width*.45, y=box.y+box.height*.48
    const touch=await page.context().newCDPSession(page)
    try {
      await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]})
      for(let i=1;i<=8;i++) await touch.send('Input.dispatchTouchEvent',{
        type:'touchMove',touchPoints:[{x:x+3*i,y:y+5*i}]})
      await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    } finally {await touch.detach()}
    const initialWidth=rulerBeforeZoom.marks[0].rect[2]
    await expect.poll(async()=>Math.abs(((await readScreen(page)).scale?.marks[0].rect[2]??initialWidth)-initialWidth)).toBeGreaterThan(2)
  }
  let shown=await readScreen(page)
  const proof=info.outputPath('evidence.json')
  const actions:Record<string,unknown>[]=[]
  const write=()=>writeFileSync(proof,JSON.stringify({before,touchZoom,rulerBeforeZoom,shown,actions,zoomFrames,gesture,zoomTruth},null,2))
  write()
  let posts=0
  const received:Download[]=[]
  page.on('request',r=>{if(r.method()==='POST' && new URL(r.url()).pathname.endsWith('/view/export')) posts++})
  page.on('download',file=>received.push(file))
  async function switches(d:boolean,s:boolean,defaults=false){
    await settings(page,isMobile,'export')
    const toggle=(id:string)=>page.getByTestId((isMobile?'mobile-':'')+'settings-export-png-'+id)
    for(const [id,value] of [['directions',d],['scale',s]] as const){
      const field=toggle(id)
      if(defaults) await expect(field).toBeChecked()
      else if(await field.isChecked()!==value) await field.locator('xpath=ancestor::label[1]').click()
      await expect(field).toBeChecked({checked:value})
    }
    await dismiss(page,isMobile)
  }
  const numeric=await surface(page).evaluate(el=>el.tagName==='CANVAS')
  for(const [name,d,s] of [['both',true,true],['direction',true,false],['scale',false,true],['neither',false,false],
                            ['hidden',true,true]] as const) {
    if(name!=='both') await switches(d,s)
    if(name==='hidden') {
      await settings(page,isMobile,'ruler')
      const enable=isMobile?page.getByTestId('mobile-settings-overlay-scale-enabled'):page.locator('.scale-bar-toggle-control')
      await enable.click()
      await dismiss(page,isMobile)
      await expect.poll(async()=> (await readScreen(page)).scale).toBeNull()
    }
    const preview=name==='both'
    let button
    if(isMobile) {
      const direct=await mobileExportMenu(page)
      button=preview?page.getByTestId('mobile-export-preview-png'):direct
    } else {
      await page.getByTitle('导出 选项',{exact:true}).click()
      button=page.getByRole('menuitem',{name:preview?/^预览 PNG/:/^PNG/})
    }
    const screen=await readScreen(page)
    if(preview) shown=screen
    expect(screen.directions).toEqual(shown.directions)
    expect(screen.scale).toEqual(name==='hidden'?null:shown.scale)
    const postStart=posts,dlStart=received.length
    const resWait=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname.endsWith('/view/export')).catch(()=>null)
    await button.click()
    const response=await resWait
    if(!response){
      const status=(await page.locator('body').innerText()).split('\n').slice(-3).join(' ')
      actions.push({name,status,posts:posts-postStart,downloads:received.length-dlStart});write()
      await page.screenshot({path:info.outputPath('export-failed.png')})
      throw Error(name+': no export response; UI: '+status)
    }
    const body=response.request().postDataJSON(), guides=body.pngGuides
    const ack=response.headers()['x-dicomvision-png-guides']??null
    const entry={name,screen,ack,guides:guides??null,numeric:!!body.clientSnapshot,token:!!body.exportFrameToken,
      status:response.status(),error:response.ok()?null:await response.text()}
    actions.push(entry);write()
    expect(entry.status).toBe(200)
    expect(entry.numeric).toBe(numeric)
    expect(entry.token).toBe(!numeric)
    if(zoomTruth){
      const start=gesture.filter(op=>op.actionType==='start'), end=gesture.filter(op=>op.actionType==='end')
      expect(start).toHaveLength(1);expect(end).toHaveLength(1)
      expect(start[0]).toMatchObject({x:0,y:0})
      expect(end[0]).toMatchObject({interactionId:start[0].interactionId,viewId:body.viewId,x:24,y:zoomTruth.endY,canvasHeight:zoomTruth.cssHeight})
      const related=zoomFrames.filter(f=>f.interaction===end[0].interactionId && f.view===end[0].viewId)
      const final=related.find(f=>f.token===body.exportFrameToken)
      const latest=Math.max(...related.map(f=>f.revision))
      const displayedZoom=await zoomText(page)
      Object.assign(entry,{exportRevision:final?.revision,latestRevision:latest,displayedZoom,finalZoom:final?.zoom})
      write()
      expect(final).toMatchObject({fast:false,revision:latest})
      expect(final!.zoom).toBeCloseTo(zoomTruth.expected,9)
      expect(final!.fitZoom).toBeCloseTo(zoomTruth.fit,9)
      expect(Math.abs(displayedZoom-zoomTruth.expected/zoomTruth.fit)).toBeLessThanOrEqual(.0051)
      expect(labelMM(final!.scale.label)).toBe(zoomTruth.expectedMM)
      expect(final!.scale.lengthNorm*shown.size[0]).toBeCloseTo(zoomTruth.expectedRulerPx,6)
      expect(labelMM(shown.scale!.label.text)).toBe(zoomTruth.expectedMM)
      expect(Math.abs(shown.scale!.marks[0].rect[2]-zoomTruth.expectedRulerPx)).toBeLessThanOrEqual(.51)
    }
    let previewRGBA:string|null=null
    if(preview) {
      const img=page.getByTestId('png-preview-image')
      await expect(img).toBeVisible()
      previewRGBA=await img.evaluate(async(e:HTMLImageElement)=>{
        await e.decode()
        const canvas=document.createElement('canvas');canvas.width=e.naturalWidth;canvas.height=e.naturalHeight
        const ctx=canvas.getContext('2d')!;ctx.drawImage(e,0,0)
        const bytes=await crypto.subtle.digest('SHA-256',ctx.getImageData(0,0,canvas.width,canvas.height).data)
        return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('')
      })
      expect(received).toHaveLength(dlStart)
      await page.getByTestId('png-preview-confirm').click()
    }
    await expect.poll(()=>received.length).toBe(dlStart+1)
    const file=received[dlStart]
    await file.saveAs(info.outputPath(name+'.png'))
    if(preview){
      await expect(page.getByTestId('png-preview-dialog')).not.toBeVisible()
      if(isMobile){
        const sheet=page.locator('.mobile-shell__sheet-close:visible')
        if(await sheet.isVisible()) await sheet.click()
      }
      expect(await readScreen(page)).toEqual(shown)
      await stage(page).screenshot({path:info.outputPath('screen.png'),scale:'css'})
    }
    const sha=digest(readFileSync(info.outputPath(name+'.png')))
    expect(sha).toBe(digest(await response.body()))
    Object.assign(entry,{previewRGBA,sha256:sha,posts:posts-postStart,downloads:received.length-dlStart})
    write()
    expect(posts-postStart).toBe(1)
    expect(ack).toBe((d || (s && name!=='hidden'))?'1':null)
    if(!d && !s) expect(body).not.toHaveProperty('pngGuides')
    expect((guides?.directions??[]).map((x:{text:string})=>x.text).sort()).toEqual(d?shown.directions.map(x=>x.text).sort():[])
    expect(guides?.scale?.label?.text??null).toBe(s && name!=='hidden'?shown.scale!.label.text:null)
    if(s && name!=='hidden') expect(guides.scale.marks).toHaveLength(12)
    if(!numeric && guides) expect(guides.frameToken).toBe(body.exportFrameToken)
  }
  expect(posts).toBe(5);expect(received).toHaveLength(5)
  const oracle=fileURLToPath(new URL('./support/png_guide_pixels.py',import.meta.url))
  execFileSync(python,['-B',oracle,info.outputDir],{encoding:'utf8'})
})
