import { setup, surface, signal, mobileExportMenu } from './png-stack-fixture'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { expect, test, type Download, type Page, type TestInfo } from '@playwright/test'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
const server = resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? '../DicomVisionServer')
const python = join(server, '.venv/bin/python')
const modal = (page: Page) => page.getByRole('dialog', {name: /设置导出名称|Set export name/i})

type Corners = Record<string,string[]>
type Delivered = {viewId:string; exportFrameToken:string; cornerInfo?:Corners}
function observeStills(page: Page) {
  const frames: Delivered[] = []
  page.on('websocket', ws => ws.on('framereceived', ({payload}) => {
    if (typeof payload !== 'string' || !/^4[25]/.test(payload) || !payload.includes('"exportFrameToken"')) return
    const [event, meta] = JSON.parse(payload.slice(payload.indexOf('[')))
    if (event === 'image_update' && meta.exportFrameToken) frames.push(meta)
  }))
  return frames
}

function observeExports(page: Page, info: TestInfo, frames: Delivered[]) {
  const responses: {status:number; numeric:boolean; matchedStill:boolean; cornerTokenPresent:boolean;
    cornerTokenMatches:boolean; omittedCornerLines:number; requestedCorners?:Corners; socketCorners?:Corners; error?:unknown}[] = []
  page.on('response', async response => {
    if (!response.url().endsWith('/view/export') || response.request().method() !== 'POST') return
    const body = response.request().postDataJSON()
    const frame = frames.find(f=>f.exportFrameToken === body.exportFrameToken && f.viewId === body.viewId)
    responses.push({status:response.status(), numeric:!!body.clientSnapshot, matchedStill:!!frame,
      cornerTokenPresent:!!body.overlays?.cornerInfoFrameToken,
      cornerTokenMatches:!!body.exportFrameToken && body.overlays?.cornerInfoFrameToken===body.exportFrameToken,
      omittedCornerLines:Number(response.headers()['x-dicomvision-omitted-corner-lines'] ?? 0),
      requestedCorners:body.overlays?.cornerInfo, socketCorners:frame?.cornerInfo,
      error:response.ok() ? undefined : await response.json().catch(()=>null)})
    writeFileSync(info.outputPath('exports.json'),JSON.stringify(responses,null,2))
  })
  return responses
}

async function visibleCorners(page: Page): Promise<Corners> {
  const blocks = page.locator('.viewer-corner-overlay:visible')
  await expect(blocks).toHaveCount(1)
  const corners: Corners = {}
  for (const key of ['topLeft','topRight','bottomLeft','bottomRight']) {
    corners[key] = (await blocks.locator(`.viewer-corner-block--${key} .viewer-corner-line:visible`).allTextContents())
      .map(text=>text.trim())
  }
  return corners
}

// Only the input strings and quadrant come from the UI. Segment the saved
// bitmap into ink bands, then compare each whole glyph mask independently.
// No exporter, overlay selector or placement code is called by this oracle.
function readCornerInk(info: TestInfo, stem: string, expected: Corners) {
  return JSON.parse(execFileSync(python, ['-B','-c',`
import hashlib, json, os, sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont, __version__ as pillow_version
image=np.asarray(Image.open(sys.argv[1]).convert("RGB"), dtype="int16")
def ink(rgb):
    # Antialiased cool-white fill on a dark stroke; phantom pixels are neutral.
    return (rgb[:,:,0] > 130) & (rgb[:,:,2] - rgb[:,:,0] > 12)
def trim(mask):
    y,x=np.where(mask)
    return mask[y.min():y.max()+1,x.min():x.max()+1]
fonts=[ImageFont.load_default()]
# The reference uses actual local outline data, not browser CSS fonts.
# A missing character must never count as a match for a rendered .notdef box.
paths=(Path("/System/Library/Fonts/Hiragino Sans GB.ttc"),Path("/System/Library/Fonts/PingFang.ttc"),
       Path("/System/Library/Fonts/Supplemental/Arial Unicode.ttf"),
       *(Path(os.environ.get("WINDIR","C:/Windows"))/"Fonts"/n for n in ("msyh.ttc","msgothic.ttc","malgun.ttf","segoeui.ttf")),
       *(Path("/usr/share/fonts")/n for n in ("opentype/noto/NotoSansCJK-Regular.ttc","truetype/wqy/wqy-zenhei.ttc","truetype/dejavu/DejaVuSans.ttf")))
for path in paths:
    if path.is_file():
        try: fonts.append(ImageFont.truetype(str(path),14))
        except OSError: pass
def signature(font,char):
    mask=font.getmask(char)
    return mask.size,bytes(mask)
def glyphs(text):
    font=next(f for f in fonts if all(signature(f,c)!=signature(f,chr(0x10ffff)) for c in set(text) if not c.isspace()))
    tile=Image.new("RGBA",(image.shape[1],50),(0,0,0,255))
    ImageDraw.Draw(tile).text((5,4),text,font=font,fill=(234,243,251,255),
                              stroke_width=2,stroke_fill=(3,15,24,235))
    pixels=trim(ink(np.asarray(tile,dtype="int16")))
    return pixels,dict(face=font.getname(),size=getattr(font,"size",None),pillow=pillow_version,
                       glyphMaskSHA256=hashlib.sha256(pixels.tobytes()).hexdigest())
field=ink(image)
h,w=field.shape
out={}
for key,lines in json.loads(sys.argv[2]).items():
    ys=slice(0,h//4) if key.startswith("top") else slice(h-h//4,h)
    xs=slice(0,w//2) if key.endswith("Left") else slice(w//2,w)
    quadrant=field[ys,xs]
    rows=np.flatnonzero(quadrant.any(axis=1))
    bands=[trim(quadrant[g[0]:g[-1]+1]) for g in np.split(rows,np.where(np.diff(rows)>3)[0]+1) if g.size]
    patterns=[glyphs(line) for line in lines]
    indices=[[i for i,band in enumerate(bands) if np.array_equal(band,pattern)] for pattern,_ in patterns]
    out[key]=dict(text=lines, visibleBands=len(bands), matchIndices=indices, fonts=[meta for _,meta in patterns])
print(json.dumps(out))
`,info.outputPath(stem+'.png'),JSON.stringify(expected)],{encoding:'utf8'})) as
    Record<string,{text:string[]; visibleBands:number; matchIndices:number[][]}>
}


async function openPng(page: Page, mobile: boolean) {
  if (mobile) {
    await (await mobileExportMenu(page)).click()
  } else {
    await page.getByTitle('导出 选项',{exact:true}).click()
    await page.getByRole('menuitem',{name:/^PNG/}).click({position:{x:18,y:18}})
  }
  await expect(modal(page)).toBeVisible()
}

async function submitName(page: Page, stem: string) {
  await modal(page).getByRole('textbox').fill(stem)
  await modal(page).locator('button[type=submit]').click()
  await expect(modal(page)).toHaveCount(0)
}

async function checkPng(download: Download, info: TestInfo, stem: string) {
  expect(download.suggestedFilename()).toBe(stem+'.png')
  const dest=info.outputPath(stem+'.png')
  await download.saveAs(dest)
  return JSON.parse(execFileSync(python,['-B','-c',`
import hashlib,json,sys
from PIL import Image
with Image.open(sys.argv[1]) as png:
    assert png.format=='PNG'
    rgb=png.convert('RGB')
    assert max(hi-lo for lo,hi in rgb.getextrema())>15
    w,h=rgb.size
    field=rgb.crop((w//4,h//4,3*w//4,3*h//4))
    # At the fixture's default W/L every source intensity is below 220.
    # Thresholding separates bright burned-in text from the underlying image.
    ink=rgb.crop((0,0,min(175,w//3),min(80,h//5))).convert('L').point(lambda v: 255 if v>220 else 0)
    print(json.dumps(dict(size=rgb.size,sha256=hashlib.sha256(rgb.tobytes()).hexdigest(),
                          cornerInk=ink.histogram()[255],cornerMask=hashlib.sha256(ink.tobytes()).hexdigest(),
                          field=hashlib.sha256(field.tobytes()).hexdigest())))
`, dest],{encoding:'utf8'})) as {size:number[]; sha256:string; field:string; cornerInk:number; cornerMask:string}
}

async function savePng(page: Page, info: TestInfo, stem: string) {
  const received = page.waitForEvent('download', { timeout: 12000 })
  await submitName(page, stem)
  return checkPng(await received, info, stem)
}

for (const change of ['slice','window','tab'] as const) {
  test(`named PNG keeps the click-time pixels across a ${change} change`,async({page,isMobile},info)=>{
    test.skip(isMobile && change!=='slice','Window drag and series tab switching use desktop controls.')
    test.setTimeout(80000)
    await setup(page,isMobile,info)
    let windowStart: {x:number; y:number} | undefined
    if (change==='window') {
      await page.getByTitle('窗宽窗位 选项',{exact:true}).click()
      const b=(await surface(page).boundingBox())!
      windowStart={x:b.x+b.width*.45,y:b.y+b.height*.55}
    }
    // F9 under pointer capture has cursor-dependent corner info. Take its
    // stationary reference using the same gesture and the same hover position.
    async function capturedWindowExport(move: boolean) {
      const {x,y}=windowStart!
      await page.mouse.move(x,y)
      await page.mouse.down()
      try {
        await page.keyboard.press('F9')
        await expect(modal(page)).toBeVisible()
        if (move) await page.mouse.move(x+95,y+65,{steps:8})
      } finally {await page.mouse.up()}
    }
    if (windowStart) await capturedWindowExport(false)
    else await openPng(page,isMobile)
    const original=await savePng(page,info,'click-reference')
    const before=await signal(page)
    let frozen: Awaited<ReturnType<typeof checkPng>>
    if (change === 'slice') {
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      await page.route('**/view/export', async route => { await gate; await route.continue() }, { times: 1 })
      const received = page.waitForEvent('download', { timeout: 45000 })
      try {
        await openPng(page, isMobile)
        await submitName(page, 'named-frozen')
        if (isMobile) await page.getByTestId('mobile-slice-range').press('End')
        else await page.keyboard.press('End')
        await expect.poll(() => signal(page)).toMatchObject({ polarity: -1 })
      } finally { release() }
      frozen = await checkPng(await received, info, 'named-frozen')
    } else {
      if (windowStart) await capturedWindowExport(true)
      else {
        await openPng(page, isMobile)
        await page.getByText('PNG QA B', { exact: true }).dblclick()
      }
      await expect(modal(page)).toBeVisible()
      await expect.poll(() => signal(page)).not.toEqual(before)
      frozen = await savePng(page, info, 'named-frozen')
    }
    await openPng(page,isMobile)
    const current=await savePng(page,info,'later-reference')
    writeFileSync(info.outputPath('pixels.json'), JSON.stringify({change,before,original,frozen,current},null,2))
    expect(current.sha256,'the changed view must export different pixels').not.toBe(original.sha256)
    expect(frozen,'all decoded RGB pixels, including dimensions').toEqual(original)
  })
}

for (const corners of ['default','off','desktop off'] as const) test(`forward real PNG export only after the same Stack confirms B (corners ${corners})`, async ({page,isMobile},info)=>{
  test.skip(isMobile,'The desktop Stack has native slice navigation shortcuts.')
  test.setTimeout(60000)
  const frames = observeStills(page)
  const transfers=observeExports(page,info,frames)
  if (corners==='off') {
    // Preferences written from the mobile shell must carry over to desktop.
    await page.goto('/m')
    await page.getByTestId('mobile-settings-button').click()
    await page.getByTestId('mobile-settings-nav-dicom-export').click()
    await page.getByTestId('mobile-settings-export-png-corner').click()
    await page.getByTestId('mobile-settings-close').click()
  }
  await setup(page,false,info)
  const sliceLabel = (index: number) => page.getByText(new RegExp('^Im:\\s*'+index+'\\s*/\\s*24$')).first()
  await expect(sliceLabel(2)).toBeVisible()
  if (corners === 'desktop off') {
    await page.getByRole('button', { name: /打开设置/ }).first().click()
    const group = page.getByTestId('settings-group-export')
    if (await group.getAttribute('aria-expanded') !== 'true') await group.click()
    await page.getByTestId('settings-section-dicomExport').click()
    const png = page.getByRole('group', { name: 'PNG', exact: true })
    const dicom = page.getByRole('group', { name: 'DICOM', exact: true })
    for (const name of ['导出测量', '导出标注']) {
      const raster = png.getByRole('checkbox', { name })
      const data = dicom.getByRole('checkbox', { name })
      const before = await data.isChecked()
      const selected = await raster.isChecked()
      await raster.setChecked(!selected)
      expect(await data.isChecked()).toBe(before)
      await raster.setChecked(selected)
    }
    const field = png.getByRole('checkbox', { name: '导出四角信息' })
    await field.uncheck()
    await expect(field).not.toBeChecked()
    await page.screenshot({ path: info.outputPath('png-settings.png') })
    await page.getByRole('button', { name: '关闭设置' }).click()
  }
  await openPng(page,false)
  const shownA=await visibleCorners(page)
  const a = await savePng(page,info,'slice-a')
  const aSignal = await signal(page)
  let release!: () => void
  const gate = new Promise<void>(resolve=>{release=resolve})
  let request: {format:string; snapshotIndex:number|null; bitmap:boolean; cornerLines:number; token:boolean} | undefined
  const timeline: string[] = []
  await page.route('**/view/export', async route=>{
    const payload=route.request().postDataJSON()
    request={format:payload.exportFormat, snapshotIndex:payload.clientSnapshot?.sliceIndex ?? null,
      bitmap:Boolean(payload.clientSnapshot?.imagePng), token:!!payload.exportFrameToken,
      cornerLines:Object.values(payload.overlays?.cornerInfo ?? {}).flat().length}
    timeline.push('held')
    await gate
    timeline.push('forward')
    await route.continue()
  }, {times:1})
  const completed = page.waitForResponse(r=>r.url().endsWith('/view/export') && r.request().method()==='POST')
  const received = page.waitForEvent('download', { timeout: 45000 })
  try {
    await openPng(page,false)
    await expect.poll(()=>request?.format).toBe('png')
    await submitName(page, 'held-export')
    await page.keyboard.press('End')
    await expect(sliceLabel(24)).toBeVisible()
    await expect.poll(()=>signal(page)).toMatchObject({polarity:-1})
    timeline.push('B-confirmed')
  } finally { release() }
  const response=await completed
  expect(response.ok()).toBeTruthy()
  const saved=await checkPng(await received,info,'held-export')
  await expect(sliceLabel(24)).toBeVisible()
  const bSignal=await signal(page)
  await openPng(page,false)
  const shownB=await visibleCorners(page)
  const b=await savePng(page,info,'slice-b')
  const raster: Record<string, ReturnType<typeof readCornerInk>> = {}
  for (const [stem,shown] of [['slice-a',shownA],['held-export',shownA],['slice-b',shownB]] as const)
    raster[stem]=readCornerInk(info,stem,shown)
  writeFileSync(info.outputPath('corner-proof.json'),JSON.stringify({raster,transfers},null,2))
  const evidence={timeline,request,status:response.status(),aSignal,bSignal,a,b,saved,
    fieldMatchesA:saved.field===a.field,fieldMatchesB:saved.field===b.field}
  writeFileSync(info.outputPath('pixels.json'),JSON.stringify(evidence,null,2))
  expect(timeline).toEqual(['held','B-confirmed','forward'])
  expect(aSignal.polarity).toBe(1)
  expect(bSignal.polarity).toBe(-1)
  expect(b.field).not.toBe(a.field)
  expect(request?.cornerLines !== 0).toBe(corners==='default')
  expect(transfers).toHaveLength(3)
  expect(shownA.topLeft).toContain('Im: 2/24')
  expect(shownB.topLeft).toContain('Im: 24/24')
  for (const [i,stem] of ['slice-a','held-export','slice-b'].entries()) {
    const shown=i===2?shownB:shownA
    expect(Object.values(shown).flat()).toHaveLength(9)
    expect(shown.bottomRight).toEqual([expect.stringMatching(/^Zoom:/), expect.stringMatching(/^Rot:/)])
    for (const [key,band] of Object.entries(raster[stem])) {
      const wanted=corners==='default'?shown[key].map((_,n)=>[n]):shown[key].map(()=>[])
      expect.soft(band.matchIndices,`${stem} ${key}: ${band.text.join(' | ')}`).toEqual(wanted)
      expect.soft(band.visibleBands,`${stem} ${key} line count`).toBe(corners==='default'?shown[key].length:0)
    }
    const t=transfers[i]
    expect.soft(t.requestedCorners ?? null).toEqual(corners==='default'?shown:null)
    expect.soft(t.omittedCornerLines,`${stem} omitted lines`).toBe(0)
    if (!t.numeric) {
      expect.soft(t.matchedStill).toBe(true)
      expect.soft(t.cornerTokenPresent).toBe(corners==='default')
      expect.soft(t.cornerTokenMatches).toBe(corners==='default')
    }
  }
  if (corners==='default') {
    expect(a.cornerInk).toBeGreaterThan(0)
    expect(b.cornerInk).toBeGreaterThan(0)
    expect(b.cornerMask).not.toBe(a.cornerMask)
  } else {
    expect([a.cornerInk,b.cornerInk]).toEqual([0,0])
  }
  expect(saved,JSON.stringify(evidence)).toEqual(a)
})

test('numeric PNG prints the applied rotation and flip, not the default transform', async ({page,isMobile},info)=>{
  test.skip(isMobile, 'Uses the desktop rotation menu')
  await setup(page,false,info)
  test.skip(await surface(page).evaluate(el=>el.tagName)!=='CANVAS','Requires the numeric renderer')
  const rotation=page.locator('.viewer-corner-line:visible').filter({hasText:/^Rot:/})
  await expect(rotation).toHaveText(/^Rot:\s*0°\s*\/\s*Flip:\s*-$/)
  await openPng(page,false)
  const original=await savePng(page,info,'original')
  for (const [name,text] of [[/^顺时针 90/,/^Rot:\s*90°\s*\/\s*Flip:\s*-$/],[/^水平镜像/,/^Rot:\s*90°\s*\/\s*Flip:\s*H$/]] as const) {
    await page.getByTitle('旋转 选项',{exact:true}).click()
    await page.getByRole('menuitem',{name}).click()
    await expect(rotation).toHaveText(text)
  }
  const returned=page.waitForResponse(r=>r.url().endsWith('/view/export') && r.request().method()==='POST')
  await openPng(page,false)
  const shown=await visibleCorners(page)
  const response=await returned
  const payload=response.request().postDataJSON()
  const saved=await savePng(page,info,'rotated-flipped')
  const raster=readCornerInk(info,'rotated-flipped',shown)
  const omitted=Number(response.headers()['x-dicomvision-omitted-corner-lines'] ?? 0)
  const transform=payload.clientSnapshot?.display?.transform
  writeFileSync(info.outputPath('transform-proof.json'),JSON.stringify({shown,raster,original,saved,
    transform,requestedCorners:payload.overlays?.cornerInfo,omitted,status:response.status()},null,2))
  expect(response.status()).toBe(200)
  expect(transform).toMatchObject({rotation:90,flipX:true,flipY:false})
  expect(saved.field).not.toBe(original.field)
  expect(omitted).toBe(0)
  expect(Object.values(shown).flat()).toHaveLength(9)
  expect(shown.bottomRight).toEqual([expect.stringMatching(/^Zoom:/), expect.stringMatching(/^Rot:/)])
  for (const [key,band] of Object.entries(raster)) {
    expect.soft(band.matchIndices,key).toEqual(shown[key].map((_,i)=>[i]))
    expect.soft(band.visibleBands,key).toBe(shown[key].length)
  }
  expect(payload.overlays.cornerInfo.bottomRight).toContain(shown.bottomRight.find(s=>s.startsWith('Rot:')))
})

for (const language of ['English','Chinese'] as const) {
  test(`explicit PNG preview: cancel and save the displayed bitmap (${language})`, async ({page,isMobile},info)=>{
    test.skip(isMobile && language==='English', 'Mobile drawer uses its initial Chinese locale')
    const english=language==='English'
    await setup(page,isMobile,info,{english,defaultName:true})
    const posts: {numeric:boolean; token:boolean; format:string}[]=[]
    const downloads: string[]=[]
    const evidence: object[]=[]
    page.on('download', d=>downloads.push(d.suggestedFilename()))
    page.on('request', r=>{
      if (r.method()!=='POST' || !new URL(r.url()).pathname.endsWith('/view/export')) return
      const body=r.postDataJSON()
      posts.push({numeric:!!body.clientSnapshot?.imagePng, token:!!body.exportFrameToken, format:body.exportFormat})
    })
    const transport=await surface(page).evaluate(el=>el.tagName)
    const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')
    for (const action of ['cancel','save'] as const) {
      const index=action==='cancel'?1:2
      if (action==='save') {
        if (isMobile) await page.getByTestId('mobile-slice-range').press('End')
        else await page.keyboard.press('End')
        await expect.poll(()=>signal(page)).toMatchObject({polarity:-1})
      }
      const polarity=(await signal(page)).polarity
      if (isMobile) await mobileExportMenu(page)
      else await page.getByTitle(english?'Export options':'导出 选项',{exact:true}).click()
      const choice=isMobile ? page.getByTestId('mobile-export-preview-png')
        : page.getByRole('menuitem',{name:english?/^Preview PNG\b/i:/^预览 PNG/})
      await expect(choice).toBeVisible()
      const responsePromise=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname.endsWith('/view/export'))
      await choice.click()
      const response=await responsePromise
      expect(response.status()).toBe(200)
      const bytes=await response.body()
      expect(bytes.subarray(0,8).toString('hex')).toBe('89504e470d0a1a0a')
      const dialog=page.getByRole('dialog',{name:english?'PNG preview':'PNG 预览',exact:true})
      await expect(dialog).toBeVisible()
      const img=dialog.getByTestId('png-preview-image')
      await expect(img).toBeVisible()
      const preview=await img.evaluate(async (el:HTMLImageElement)=>{
        await el.decode()
        const sha=async (buffer:ArrayBuffer)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),b=>b.toString(16).padStart(2,'0')).join('')
        const w=el.naturalWidth,h=el.naturalHeight
        const canvas=document.createElement('canvas')
        canvas.width=w; canvas.height=h
        const ctx=canvas.getContext('2d')!
        ctx.drawImage(el,0,0)
        const rgba=ctx.getImageData(0,0,w,h).data
        const sample=(x:number)=>rgba[4*(Math.floor(h*29/64)*w+Math.floor(w*x/64))]
        const left=sample(28),right=sample(36)
        if (!/^(blob:|data:image\/png)/.test(el.currentSrc)) throw Error('Expected a local preview image')
        return {width:w,height:h,rgbaSHA256:await sha(rgba.buffer as ArrayBuffer),left,right}
      })
      // Chrome's img-src permits the blob but connect-src does not. Read
      // the already displayed pixels above; do not fetch it or bypass CSP.
      const decode=(data:Buffer)=>JSON.parse(execFileSync(python,['-B','-c',`
import hashlib,io,json,sys
from PIL import Image
with Image.open(io.BytesIO(sys.stdin.buffer.read())) as im:
    assert im.format=="PNG"
    print(json.dumps(dict(width=im.width,height=im.height,rgbaSHA256=hashlib.sha256(im.convert("RGBA").tobytes()).hexdigest())))
`],{input:data,encoding:'utf8'}))
      expect(preview).toMatchObject(decode(bytes))
      expect(preview.width).toBeGreaterThan(64)
      expect(preview.height).toBeGreaterThan(64)
      await expect(dialog.getByTestId('png-preview-dimensions')).toContainText(`${preview.width} × ${preview.height}`)
      await expect(dialog.getByTestId('png-preview-confirm')).toBeEnabled()
      expect(Math.abs(preview.right-preview.left)).toBeGreaterThan(15)
      expect(Math.sign(preview.right-preview.left)).toBe(polarity)
      expect(downloads).toHaveLength(0)
      expect(posts).toHaveLength(index)
      expect(posts[index-1]).toEqual({format:'png',numeric:transport==='CANVAS',token:transport==='IMG'})
      await dialog.screenshot({path:info.outputPath(`preview-${action}.png`)})
      let saved
      if (action==='cancel') {
        if (!isMobile) await page.keyboard.press('End')
        await dialog.getByRole('button',{name:/^(取消|Cancel)$/i}).click()
      } else {
        const downloaded=page.waitForEvent('download')
        await dialog.getByRole('button',{name:/^(保存|Save)( PNG)?$/i}).click()
        const file=await downloaded
        expect(file.suggestedFilename()).toMatch(/\.png$/i)
        const dest=info.outputPath('saved.png')
        await file.saveAs(dest)
        const raw=readFileSync(dest)
        expect(raw.equals(bytes),'disk bytes must equal the single POST response').toBe(true)
        const decoded=decode(raw)
        expect(preview).toMatchObject(decoded)
        saved={...decoded,pngSHA256:hash(raw),name:file.suggestedFilename()}
      }
      await expect(dialog).toHaveCount(0)
      // Observe late requests/downloads as well as the synchronous click handlers.
      await page.waitForTimeout(500)
      if (action==='cancel') expect((await signal(page)).polarity).toBe(polarity)
      expect(posts).toHaveLength(index)
      expect(downloads).toHaveLength(action==='save'?1:0)
      evidence.push({action,preview,saved,responseBytes:bytes.length,responseSHA256:hash(bytes),postCount:posts.length,downloadCount:downloads.length})
      writeFileSync(info.outputPath('preview-evidence.json'),JSON.stringify({language,isMobile,transport,posts,evidence},null,2))
    }
  })
}

test('evicted legacy PNG reports a conflict rather than saving a later slice', async ({page,isMobile},info)=>{
  test.skip(isMobile,'Requires desktop Stack navigation')
  test.setTimeout(60000)
  const frames = observeStills(page)
  observeExports(page,info,frames)
  await setup(page,false,info)
  test.skip(await surface(page).evaluate(el=>el.tagName)!=='IMG','Only the legacy still cache evicts tokens')
  let release!: () => void
  const gate = new Promise<void>(resolve=>{release=resolve})
  let token = '', view = ''
  const downloads:string[]=[]
  page.on('download', d=>downloads.push(d.suggestedFilename()))
  await page.route('**/view/export', async route=>{
    const payload=route.request().postDataJSON()
    token=payload.exportFrameToken
    view=payload.viewId
    await gate
    await route.continue()
  }, {times:1})
  const completed=page.waitForResponse(r=>r.url().endsWith('/view/export') && r.request().method()==='POST')
  const confirmed:number[]=[]
  const newer=()=>new Set(frames.slice(frames.findIndex(f=>f.exportFrameToken===token)+1)
    .filter(f=>f.viewId===view).map(f=>f.exportFrameToken)).size
  try {
    await openPng(page,false)
    await expect.poll(()=>frames.some(f=>f.exportFrameToken===token && f.viewId===view)).toBe(true)
    await submitName(page, 'must-not-save')
    for (const index of [3,4,5]) {
      const previous=newer()
      await page.keyboard.press('ArrowRight')
      await expect(page.getByText(new RegExp('^Im:\\s*'+index+'\\s*/\\s*24$')).first()).toBeVisible()
      await expect.poll(newer).toBeGreaterThan(previous)
      confirmed.push(index)
    }
  } finally { release() }
  const response=await completed
  expect(response.status()).toBe(409)
  const {detail}=await response.json()
  expect(detail).toMatch(/export frame unavailable/i)
  await expect(page.getByText(/导出失败|Export failed/i).first()).toBeVisible()
  await expect(page.getByText('要导出的图像帧已过期。请等当前图像显示完毕，再次导出。', { exact: true })).toBeVisible()
  await expect(modal(page)).toHaveCount(0)
  expect(downloads).toEqual([])
  writeFileSync(info.outputPath('eviction.json'),JSON.stringify({confirmed,newerTokens:newer(),status:409,detail,downloads},null,2))
})

test('cancel and document unload while naming do not download a PNG',async({page,isMobile},info)=>{
  test.setTimeout(60000)
  await setup(page,isMobile,info)
  const downloads:string[]=[]
  page.on('download',d=>downloads.push(d.suggestedFilename()))
  await openPng(page,isMobile)
  await modal(page).getByRole('button',{name:/取消|Cancel/i}).click()
  await expect(modal(page)).toHaveCount(0)
  await openPng(page,isMobile)
  await page.reload()
  await expect(modal(page)).toHaveCount(0)
  await page.waitForTimeout(600)
  expect(downloads).toEqual([])
})
