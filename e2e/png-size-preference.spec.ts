import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { mobileExportMenu, setup, surface } from './png-stack-fixture'

type Raster = { width:number; height:number; boxes:number[][] }
type Saved = Raster & { rgba:string; field:string }
declare global { interface Window { pngSizeQaBlobId(url:string):number|undefined } }
const python=join(resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? '../DicomVisionServer'),'.venv/bin/python')
const select=(p:Page,m:boolean)=>p.getByTestId((m?'mobile-':'')+'settings-png-size-preset')
const input=(p:Page,m:boolean)=>p.getByTestId((m?'mobile-':'')+'settings-png-custom-long-edge')
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')

async function openSettings(p:Page,m:boolean) {
  if (m) {
    const sheetClose=p.locator('.mobile-shell__sheet-close:visible')
    if (await sheetClose.isVisible()) await sheetClose.click()
    await p.getByTestId('mobile-settings-button').click()
    await p.getByTestId('mobile-settings-nav-dicom-export').click()
  } else {
    await p.getByRole('button',{name:/打开设置|Open settings/i}).first().click()
    const group=p.getByTestId('settings-group-export')
    if (await group.getAttribute('aria-expanded')!=='true') await group.click()
    await p.getByTestId('settings-section-dicomExport').click()
  }
  await expect(select(p,m)).toBeVisible()
}

async function closeSettings(p:Page,m:boolean) {
  await (m?p.getByTestId('mobile-settings-close'):p.getByRole('button',{name:/关闭设置|Close settings/i})).click()
}

// Measure the actual canvas backing store or decoded <img> before any export request.
async function viewport(p:Page) {
  return surface(p).evaluate((el:HTMLCanvasElement|HTMLImageElement)=>{
    const width=el instanceof HTMLImageElement?el.naturalWidth:el.width
    const height=el instanceof HTMLImageElement?el.naturalHeight:el.height
    const c=document.createElement('canvas'); c.width=width; c.height=height
    const ctx=c.getContext('2d')!; ctx.drawImage(el,0,0)
    const pixels=ctx.getImageData(0,0,width,height).data
    const boxes=[[width,height,0,0],[width,height,0,0]]
    for(let y=Math.ceil(height*.15);y<height*.85;y++) for(let x=Math.ceil(width*.1);x<width*.9;x++) {
      const i=(y*width+x)*4
      if(pixels[i]<230 || pixels[i]!==pixels[i+1] || pixels[i]!==pixels[i+2]) continue
      const b=boxes[Number(x>=width/2)]
      b[0]=Math.min(b[0],x); b[1]=Math.min(b[1],y); b[2]=Math.max(b[2],x+1); b[3]=Math.max(b[3],y+1)
    }
    return {width,height,boxes,tag:el.tagName,css:[el.clientWidth,el.clientHeight],dpr:devicePixelRatio}
  })
}

function readSaved(bytes:Buffer):Saved {
  return JSON.parse(execFileSync(python,['-B','-c',`
import hashlib,io,json,sys
import numpy as np
from PIL import Image
with Image.open(io.BytesIO(sys.stdin.buffer.read())) as im:
    assert im.format=='PNG'
    w,h=im.size
    rgba=np.asarray(im.convert('RGBA'))
    r,g,b=rgba[:,:,:3].transpose(2,0,1)
    mask=(r>=230)&(r==g)&(r==b)
    boxes=[]
    for x0,x1 in [(int(np.ceil(.1*w)),int(np.ceil(w/2))), (int(np.ceil(w/2)),int(np.ceil(.9*w)))]:
        y0,y1=int(np.ceil(.15*h)),int(np.ceil(.85*h))
        y,x=np.where(mask[y0:y1,x0:x1])
        assert x.size, 'missing interior CT marker'
        boxes.append([int(x.min()+x0),int(y.min()+y0),int(x.max()+x0+1),int(y.max()+y0+1)])
    digest=lambda raster:hashlib.sha256(raster.tobytes()).hexdigest()
    print(json.dumps(dict(width=w,height=h,boxes=boxes,rgba=digest(rgba),field=digest(rgba[h//4:3*h//4,w//8:7*w//8]))))
`],{input:bytes,encoding:'utf8'}))
}

test('PNG size preference persists across shells and scales the actual Stack',async({page,context,isMobile},info)=>{
  test.setTimeout(90000)
  await page.addInitScript(()=>{
    const ids=new WeakMap<Blob,number>(), urls=new Map<string,number>()
    const create=URL.createObjectURL
    let next=0
    URL.createObjectURL=function(object: Blob|MediaSource) {
      const url=create.call(this,object)
      if(object instanceof Blob && object.type==='image/png') {
        if(!ids.has(object)) ids.set(object,++next)
        urls.set(url,ids.get(object)!)
      }
      return url
    }
    window.pngSizeQaBlobId=url=>urls.get(url)
  })
  await setup(page,isMobile,info,{defaultName:true,landmarks:true})
  const native=await viewport(page)
  const chosen=isMobile?'custom':'hd', edge=isMobile?601:1920
  // The two synthetic markers have deliberately different positions and aspect ratios.
  for(const [l,t,r,b] of native.boxes) {expect(r-l).toBeGreaterThan(4);expect(b-t).toBeGreaterThan(4)}
  expect(native.boxes[0][1]).toBeLessThan(native.boxes[1][1])
  const requests:{format:string;hasEdge:boolean;edge:number|null;numeric:boolean;legacy:boolean}[]=[]
  let downloads=0
  page.on('download',()=>downloads++)
  page.on('request',r=>{
    if(r.method()!=='POST'||!new URL(r.url()).pathname.endsWith('/view/export')) return
    const payload=r.postDataJSON()
    requests.push({format:payload.exportFormat,hasEdge:Object.hasOwn(payload,'pngLongEdge'),edge:payload.pngLongEdge??null,
      numeric:!!payload.clientSnapshot?.imagePng,legacy:!!payload.exportFrameToken})
  })
  const evidence:object[]=[]
  const persistChecks:object[]=[]
  async function save(stem:string,preview:boolean,px:number|null) {
    const previous=requests.length, previousDownloads=downloads
    const shown=await viewport(page)
    expect(shown).toEqual(native)
    let button
    if(isMobile) {
      const direct=await mobileExportMenu(page)
      button=preview?page.getByTestId('mobile-export-preview-png'):direct
    } else {
      await page.getByTitle('导出 选项',{exact:true}).click()
      button=page.getByRole('menuitem',{name:preview?/^预览 PNG/:/^PNG/})
    }
    const completed=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname.endsWith('/view/export'))
    const received=page.waitForEvent('download')
    await button.click()
    const res=await completed
    expect(res.status()).toBe(200)
    const responseBytes=await res.body()
    let displayed, previewBlobId:number|undefined
    if(preview) {
      const dialog=page.getByTestId('png-preview-dialog')
      const image=dialog.getByTestId('png-preview-image')
      await expect(image).toBeVisible()
      previewBlobId=await image.evaluate((el:HTMLImageElement)=>window.pngSizeQaBlobId(el.currentSrc))
      displayed=await image.evaluate(async(el:HTMLImageElement)=>{
        await el.decode()
        const width=el.naturalWidth,height=el.naturalHeight
        const c=document.createElement('canvas'); c.width=width;c.height=height
        const ctx=c.getContext('2d')!;ctx.drawImage(el,0,0)
        const hash=await crypto.subtle.digest('SHA-256',ctx.getImageData(0,0,width,height).data)
        return {width,height,rgba:Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('')}
      })
      await expect(dialog.getByTestId('png-preview-dimensions')).toContainText(`${displayed.width} × ${displayed.height}`)
      expect(downloads).toBe(previousDownloads)
      await dialog.screenshot({path:info.outputPath(stem+'-dialog.png')})
      await dialog.getByTestId('png-preview-confirm').click()
    }
    const file=await received, path=info.outputPath(stem+'.png')
    await file.saveAs(path)
    const bytes=readFileSync(path), output=readSaved(bytes)
    const savedBlobId=await page.evaluate(url=>window.pngSizeQaBlobId(url),file.url())
    const expected=px===null?[native.width,native.height]:[native.width,native.height].map(n=>Math.max(1,Math.floor(n*px/Math.max(native.width,native.height))))
    evidence.push({stem,expected,output,displayed,previewBlobId,savedBlobId,post:requests[previous],
      postCount:requests.length-previous,downloadCount:downloads-previousDownloads,
      responseSHA256:sha(responseBytes),downloadSHA256:sha(bytes)})
    writeFileSync(info.outputPath('size-result.json'),JSON.stringify({native,chosen,edge,persistChecks,evidence},null,2))
    expect(bytes.equals(responseBytes)).toBe(true)
    expect([output.width,output.height]).toEqual(expected)
    if(displayed) {
      expect(output).toMatchObject(displayed)
      expect(previewBlobId).toBeDefined()
      expect(savedBlobId).toBe(previewBlobId)
    }
    expect(requests.length-previous).toBe(1)
    expect(downloads-previousDownloads).toBe(1)
    expect(requests[previous]).toEqual({format:'png',hasEdge:px!==null,edge:px,numeric:native.tag==='CANVAS',legacy:native.tag==='IMG'})
    for(const [i,box] of native.boxes.entries()) for(const [j,value] of box.entries()) {
      const scale=j%2===0?output.width/native.width:output.height/native.height
      expect(Math.abs(output.boxes[i][j]-value*scale),`${stem} marker ${i}, coordinate ${j}`).toBeLessThanOrEqual(Math.max(2,scale*1.5))
    }
    return output
  }
  async function checkOtherShell(value:string) {
    const peer=await context.newPage(), mobile=!isMobile
    try {
      await peer.setViewportSize(mobile?{width:412,height:850}:{width:1440,height:940})
      await peer.goto(mobile?'/m':'/')
      if(!mobile) {
        const locale=peer.locator('.app-initial-locale').getByRole('button',{name:/简体中文/})
        await expect(locale.or(peer.getByRole('button',{name:/打开设置|Open settings/i}).first()).first()).toBeVisible()
        if(await locale.isVisible()) await locale.click()
      }
      await openSettings(peer,mobile)
      await expect(select(peer,mobile)).toHaveValue(value)
      if(value==='custom') await expect(input(peer,mobile)).toHaveValue(String(edge))
      persistChecks.push({writer:isMobile?'mobile':'desktop',reader:mobile?'mobile':'desktop',value,
        custom:value==='custom'?await input(peer,mobile).inputValue():null})
    } finally {await peer.close();await page.bringToFront()}
  }
  const baseline=await save('current-before',false,null)
  await openSettings(page,isMobile)
  await expect(select(page,isMobile)).toHaveValue('current')
  await select(page,isMobile).selectOption(chosen)
  if(isMobile) {
    await input(page,true).fill(String(edge))
    await input(page,true).press('Enter')
    await expect(input(page,true)).toHaveValue(String(edge))
  }
  await page.screenshot({path:info.outputPath('size-settings.png')})
  await closeSettings(page,isMobile)
  await checkOtherShell(chosen)
  const sized=await save('sized-preview',true,edge)
  const direct=await save('sized-direct',false,edge)
  expect(direct.field).toBe(sized.field)
  await openSettings(page,isMobile)
  await select(page,isMobile).selectOption('current')
  await closeSettings(page,isMobile)
  await checkOtherShell('current')
  const reset=await save('current-reset',false,null)
  expect(reset.field).toBe(baseline.field)
  await page.waitForTimeout(400)
  expect(requests).toHaveLength(4)
  expect(downloads).toBe(4)
  writeFileSync(info.outputPath('size-result.json'),JSON.stringify({native,chosen,edge,persistChecks,evidence,
    totalPosts:requests.length,totalDownloads:downloads},null,2))
})

