import { confirmWebUpload } from './web-upload'
import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test, type Page, type Request } from '@playwright/test'
import { observeAiRequests, openLocalAiSettings, probeLocalRuntime } from './local-ai-settings'
import type { MaskSliceResponse, NoduleDetectionReport } from '../src/shared/generated/backendApi'

test.use({trace:'off',screenshot:'off',video:'off'})

test('checks the real nodule model from settings without importing images', async ({page,isMobile}, info) => {
  const token = process.env.DICOMVISION_E2E_RADIOMICS_TOKEN
  test.skip(isMobile || !token || !process.env.DICOMVISION_NODULE_PYTHON || !process.env.DICOMVISION_NODULE_BUNDLE)
  test.setTimeout(360_000)
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button',{name:/简体中文/}).click()
  const panel = await openLocalAiSettings(page)
  await panel.getByTestId('ct-ai-enabled').check()
  await panel.locator('input[type=password]').fill(token!)
  await panel.getByTestId('ai-connect').click()
  await expect(panel.locator('input[type=password]')).toHaveValue('')
  const { response: result } = await probeLocalRuntime(page, panel.getByTestId('nodules-probe'), '/api/v1/ai/nodules/probe')
  expect(result.status()).toBe(200)
  const report = await result.json()
  expect(report.model).toBe('lung_nodule_ct_detection')
  const status = panel.getByTestId('nodules-status')
  await expect(status).toContainText(report.bundle_version)
  await expect(status).toContainText(report.monai_version)
  await expect(panel.getByTestId('nodules-install')).toHaveCount(0)
  await status.screenshot({path:info.outputPath('verified-nodule-runtime.png')})
})

async function openCandidateMask(page: Page) {
  const reply=page.waitForResponse(r=>r.url().endsWith('/segmentation/nodules/mask'))
  await page.getByTestId('nodule-edit').click()
  const result=await reply
  expect(result.status()).toBe(200)
  await expect(page.getByTestId('organ-brush-surface')).toBeVisible()
  return (await result.json()).mask_id as string
}

async function historyAction(page: Page, where:'brush'|'mask', direction:'undo'|'redo') {
  const button=page.getByTestId(`organ-${where}-${direction}`)
  await expect(button).toBeEnabled()
  const [response]=await Promise.all([
    page.waitForResponse(r=>r.url().endsWith(`/segmentation/${direction}`),{timeout:8000}),
    button.click()
  ])
  expect(response.status()).toBe(200)
}

function writePhantom(directory: string, mode: 'single' | 'pair' | 'two-spheres' = 'single') {
  const server=resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? '../DicomVisionServer')
  execFileSync(join(server,'.venv/bin/python'),['-c',`
import sys, numpy as np
from pathlib import Path
from pydicom.uid import generate_uid
from tests.support.dicom_phantoms import write_ct_series
k,j,i=np.ogrid[:65,:65,:65]
v=np.where((k-43)**2+(j-22)**2+(i-45)**2<36,50,-850)
if sys.argv[2]=='two-spheres':
    v[(k-18)**2+(j-46)**2+(i-19)**2<36]=50
root=Path(sys.argv[1])
pair=sys.argv[2]=='pair'
study=generate_uid()
write_ct_series(root/'primary' if pair else root,v,spacing_zyx_mm=(1,1,1),study_uid=study,series_description='Nodule QA')
if pair:
    write_ct_series(root/'control',np.full((16,32,32),-800),study_uid=study,series_description='Control CT')
`,directory,mode],{cwd:server})
}

test('round trips a nodule review file across fresh numeric Chrome sessions', async ({browser,baseURL,isMobile},info)=>{
  const token=process.env.DICOMVISION_E2E_RADIOMICS_TOKEN
  test.skip(isMobile || !token || !process.env.DICOMVISION_NODULE_PYTHON || !process.env.DICOMVISION_NODULE_BUNDLE ||
    process.env.VITE_CLIENT_SLICE_RENDERING==='0')
  test.setTimeout(180000)
  const root=await mkdtemp(join(tmpdir(),'dv-review-file-')), original=join(root,'original'), changed=join(root,'changed')
  const file=info.outputPath('nodule-review.json')
  const evidence:Record<string,unknown>={}
  let report!:NoduleDetectionReport
  try {
    writePhantom(original,'two-spheres')
    await cp(original,changed,{recursive:true})
    // Flip one stored pixel bit. Every UID, geometry tag, file length and other byte stays identical.
    const path=join(changed,'IM0033.dcm')
    const server=resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? '../DicomVisionServer')
    execFileSync(join(server,'.venv/bin/python'),['-c',`
import sys
from pathlib import Path
from pydicom import dcmread
p=Path(sys.argv[1]); raw=p.read_bytes(); ds=dcmread(p)
assert raw.endswith(ds.PixelData)
p.write_bytes(raw[:-1]+bytes([raw[-1]^1]))
assert (ds.pixel_array != dcmread(p).pixel_array).sum()==1
`,path])
    for(const phase of ['export','restore','reject'] as const) {
      const ctx=await browser.newContext({baseURL})
      try {
        const page=await ctx.newPage(), requests=observeAiRequests(page)
        evidence[phase+'Requests']=requests
        const samples=new Map<string,MaskSliceResponse>()
        page.on('response',async r=>{
          if(!r.ok() || !r.url().endsWith('/segmentation/slice')) return
          const s:MaskSliceResponse|null=await r.json().catch(()=>null)
          if(s) samples.set([s.frame_id,s.geometry_revision,s.collection_revision].join('/'),s)
        })
        await page.goto('/')
        await page.locator('.app-initial-locale').getByRole('button',{name:/简体中文/}).click()
        const settings=await openLocalAiSettings(page)
        await settings.getByTestId('ct-ai-enabled').setChecked(phase==='export')
        await settings.locator('input[type=password]').fill(token!)
        await settings.getByTestId('ai-connect').click()
        await expect(settings.locator('input[type=password]')).toHaveValue('')
        await page.getByRole('button',{name:'关闭设置'}).click()
        await page.getByRole('button',{name:'上传 DICOM',exact:true}).click()
        const upload=page.waitForEvent('filechooser')
        await page.getByRole('button',{name:/上传文件夹/}).click()
        await (await upload).setFiles(phase==='reject'?changed:original)
        await confirmWebUpload(page)
        await expect(page.getByText('Nodule QA',{exact:true})).toBeVisible()
        await page.getByRole('button',{name:'MPR',exact:true}).first().click()
        const pane=(id:string)=>page.locator(`[data-viewport-key="${id}"]`)
        const paired=async(id:string)=>{
          const key=await pane(id).getByTestId('organ-mask-overlay').evaluate(el=>el.dataset.maskState==='paired' ?
            [el.dataset.frameId,el.dataset.geometryRevision,el.dataset.collectionRevision].join('/'):'')
          return samples.get(key)
        }
        await expect(pane('mpr-ax').locator('canvas.viewer-numeric-slice')).toBeVisible()
        await expect.poll(async()=>(await paired('mpr-ax'))?.source_fingerprint,{timeout:20000}).toMatch(/^[0-9a-f]{64}$/)
        const fingerprint=(await paired('mpr-ax'))!.source_fingerprint
        evidence[phase+'Fingerprint']=fingerprint
        await page.getByTestId('workspace-nodules').click()
        const id=(key:string)=>page.getByTestId('nodule-'+key)
        const status=id('file-status').and(page.getByRole('status'))
        await expect(id('run')).toHaveCount(0)
        if(phase==='export'){
          const [r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/segmentation/nodules'),{timeout:60000}),id('detect').click()])
          expect(r.status()).toBe(200)
          report=await r.json()
          expect(report.source_fingerprint).toBe(fingerprint)
          expect(report.candidates).toHaveLength(2)
          expect(report.candidates.every(c=>!!c.edit_ref)).toBe(true)
          for(const truth of [[45,22,43],[19,46,18]])
            expect(report.candidates.some(c=>c.center_lps_mm.every((v,i)=>Math.abs(v-truth[i])<2))).toBe(true)
          await id('review').selectOption('accepted')
          await id('next').click()
          await expect(id('candidates')).toHaveValue('1')
          await id('review').selectOption('dismissed')
          await id('visible').uncheck()
          const [download]=await Promise.all([page.waitForEvent('download'),id('save-review').click()])
          expect(download.suggestedFilename()).toBe('nodule-review.json')
          await download.saveAs(file)
          await expect(status).toContainText('已导出')
          const json=JSON.parse(await readFile(file,'utf8'))
          expect(JSON.stringify(json)).not.toContain('"edit_ref"')
          expect(requests.filter(p=>p==='POST /api/v1/segmentation/nodules')).toHaveLength(1)
          continue
        }
        if(phase==='restore') expect(fingerprint).toBe(report.source_fingerprint)
        else expect(fingerprint).not.toBe(report.source_fingerprint)
        await expect(id('detect')).toHaveCount(0)
        await expect(id('load-review-file')).toHaveAttribute('type','file')
        const [chooser]=await Promise.all([page.waitForEvent('filechooser'),id('load-review').click()])
        expect(await chooser.element().getAttribute('data-testid')).toBe('nodule-load-review-file')
        await chooser.setFiles(file)
        if(phase==='reject'){
          await expect(status).toContainText('未导入')
          await expect(id('run')).toHaveCount(0)
          await expect(id('save-review')).toBeDisabled()
        } else {
          await expect(status).toContainText('已恢复')
          await expect(id('run')).toHaveValue(report.run_id)
          await expect(id('candidates')).toHaveValue('1')
          await expect(id('review')).toHaveValue('dismissed')
          await expect(id('visible')).not.toBeChecked()
          await expect(id('edit')).toBeDisabled()
          await id('visible').check()
          await id('locate').click()
          await expect(id('section').locator('polygon')).toHaveCount(3)
          const point=report.candidates[1].center_lps_mm
          for(const [view,axis] of [['mpr-ax',2],['mpr-cor',1],['mpr-sag',0]] as const){
            await expect.poll(async()=>{
              const s=await paired(view)
              if(!s || s.source_fingerprint!==fingerprint) return false
              const normal=s.pixel_to_lps.slice(0,3).map(row=>row[2]), norm=Math.hypot(...normal)
              const distance=Math.abs(normal.reduce((sum,v,i)=>sum+v*(point[i]-s.pixel_to_lps[i][3]),0))/norm
              evidence[view]={frame:s.frame_id,distance,thickness:s.thickness_mm}
              return Math.abs(normal[axis])/norm>.99 && distance<=s.thickness_mm/2+.001
            }).toBe(true)
          }
          await page.screenshot({path:info.outputPath('restored.png')})
          await id('previous').click()
          await expect(id('candidates')).toHaveValue('0')
          await expect(id('review')).toHaveValue('accepted')
          await expect(id('edit')).toBeDisabled()
        }
        expect(requests).toEqual([])
      } finally {await ctx.close()}
    }
  } finally {
    await writeFile(info.outputPath('review-file-evidence.json'),JSON.stringify(evidence,null,2))
    await rm(root,{recursive:true,force:true})
  }
})

test('navigates two real nodule candidates on confirmed patient planes',async ({page,isMobile},info)=>{
  const token=process.env.DICOMVISION_E2E_RADIOMICS_TOKEN
  test.skip(isMobile || !token || !process.env.DICOMVISION_NODULE_PYTHON || !process.env.DICOMVISION_NODULE_BUNDLE)
  test.setTimeout(120000)
  const directory=await mkdtemp(join(tmpdir(),'dv-two-nodules-'))
  const requests=observeAiRequests(page), samples=new Map<string,MaskSliceResponse>()
  page.on('response',async r=>{
    if (!r.ok() || !r.url().endsWith('/segmentation/slice')) return
    const s:MaskSliceResponse|null=await r.json().catch(()=>null)
    if(s) samples.set([s.frame_id,s.geometry_revision,s.collection_revision].join('/'),s)
  })
  try {
    writePhantom(directory,'two-spheres')
    await page.goto('/')
    await page.locator('.app-initial-locale').getByRole('button',{name:/简体中文/}).click()
    const settings=await openLocalAiSettings(page)
    await settings.getByTestId('ct-ai-enabled').check()
    await settings.locator('input[type=password]').fill(token!)
    await settings.getByTestId('ai-connect').click()
    await expect(settings.locator('input[type=password]')).toHaveValue('')
    await page.getByRole('button',{name:'关闭设置'}).click()
    await page.getByRole('button',{name:'上传 DICOM',exact:true}).click()
    const chooser=page.waitForEvent('filechooser')
    await page.getByRole('button',{name:/上传文件夹/}).click()
    await (await chooser).setFiles(directory)
    await confirmWebUpload(page)
    await expect(page.getByText('Nodule QA',{exact:true})).toBeVisible()
    await page.getByRole('button',{name:'MPR',exact:true}).first().click()
    await page.getByTestId('workspace-nodules').click()
    const [reply]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/segmentation/nodules'),{timeout:60000}),
      page.getByTestId('nodule-detect').click({timeout:20000})])
    expect(reply.status()).toBe(200)
    const report:NoduleDetectionReport=await reply.json(), points=report.candidates.map(c=>c.center_lps_mm)
    await writeFile(info.outputPath('detector.json'),JSON.stringify({run_id:report.run_id,model:report.model,
      version:report.bundle_version,device:report.device,points},null,2))
    expect(points).toHaveLength(2)
    for(const truth of [[45,22,43],[19,46,18]]) {
      expect(points.some(p=>p.every((v,i)=>Math.abs(v-truth[i])<2))).toBe(true)
    }
    const select=page.getByTestId('nodule-candidates'), next=page.getByTestId('nodule-next')
    const previous=page.getByTestId('nodule-previous'), review=page.getByTestId('nodule-review')
    const summary=page.getByTestId('nodule-summary'), center=page.getByTestId('nodule-center')
    for(const value of [report.bundle_version,report.device.toUpperCase(),'2 个候选']) await expect(summary).toContainText(value)
    const axes=[['mpr-ax',2],['mpr-cor',1],['mpr-sag',0]] as const
    const evidence:{action:string;index:number;pane:string;frame_id:string;distance_mm:number;thickness_mm:number}[]=[]
    async function confirmed(index:number,action:string) {
      const point=points[index]
      await expect(select).toHaveValue(String(index))
      await expect(center).toHaveText('LPS (mm): '+point.map(v=>v.toFixed(1)).join(', '))
      for(const [pane,axis] of axes) {
        const overlay=page.locator(`[data-viewport-key="${pane}"]`).getByTestId('organ-mask-overlay')
        await expect.poll(async()=>{
          const key=await overlay.evaluate(el=>el.dataset.maskState==='paired'
            ? [el.dataset.frameId,el.dataset.geometryRevision,el.dataset.collectionRevision].join('/') : '')
          const s=samples.get(key)
          if(!s || s.source_key.data_revision!==report.source_key.data_revision || s.source_key.series_id!==report.source_key.series_id) return false
          const normal=s.pixel_to_lps.slice(0,3).map(row=>row[2]), norm=Math.hypot(...normal)
          const distance=Math.abs(normal.reduce((sum,n,i)=>sum+n*(point[i]-s.pixel_to_lps[i][3]),0))/norm
          if(!(Math.abs(normal[axis])/norm>.99 && distance<=s.thickness_mm/2+.001)) return false
          evidence.push({action,index,pane,frame_id:s.frame_id,distance_mm:distance,thickness_mm:s.thickness_mm})
          return true
        },{message:action+': '+pane+' must show the selected LPS center',timeout:15000}).toBe(true)
      }
      await expect(select).toBeEnabled()
    }
    const baseline=requests.slice()
    await expect(select).toHaveValue('0')
    await expect(previous).toBeDisabled()
    await review.selectOption('accepted')
    // Hold only delivery of genuine slice samples, not the detection or locate ACK.
    const gate=await page.evaluateHandle(()=>{
      const original=window.fetch
      let release!:()=>void
      const held=new Promise<void>(resolve=>{release=resolve})
      const state={received:false,finish:()=>{window.fetch=original;release()}}
      window.fetch=async(input,init)=>{
        const r=await original.call(window,input,init)
        if(r.ok && r.url.endsWith('/segmentation/slice')) {state.received=true; await held}
        return r
      }
      return state
    })
    try {
      await next.click()
      await expect.poll(()=>gate.evaluate(s=>s.received)).toBe(true)
      await expect(previous).toBeDisabled()
      await expect(select).toBeDisabled()
    } finally {await gate.evaluate(s=>s.finish());await gate.dispose()}
    await confirmed(1,'next')
    await expect(next).toBeDisabled()
    await expect(review).toHaveValue('pending')
    await review.selectOption('dismissed')
    await previous.click()
    await confirmed(0,'previous')
    await expect(review).toHaveValue('accepted')
    await select.selectOption('1')
    await confirmed(1,'dropdown')
    await expect(review).toHaveValue('dismissed')
    await expect(page.getByTestId('nodule-section').locator('polygon')).toHaveCount(3)
    expect(requests).toEqual(baseline)
    expect(requests.filter(r=>r==='POST /api/v1/segmentation/nodules')).toHaveLength(1)
    await page.screenshot({path:info.outputPath('two-sphere-review.png')})
    await writeFile(info.outputPath('navigation.json'),JSON.stringify({evidence,requests},null,2))
  } finally { await rm(directory,{recursive:true,force:true}) }
})

test('opens the exact real lesion batch result on the phantom', async ({page,isMobile}, info) => {
  const token=process.env.DICOMVISION_E2E_RADIOMICS_TOKEN
  test.skip(!token || !process.env.DICOMVISION_NODULE_PYTHON || !process.env.DICOMVISION_NODULE_BUNDLE ||
    (!isMobile && (!process.env.LOCAL_AI_PYTHON_PATH || !process.env.LOCAL_AI_WEIGHTS_PATH)))
  test.setTimeout(510_000)
  page.setDefaultTimeout(15000)
  const directory=await mkdtemp(join(tmpdir(),'dv-batch-phantom-'))
  const requests=observeAiRequests(page)
  try {
    writePhantom(directory)
    await page.goto(isMobile ? '/m' : '/')
    if (isMobile) {
      await page.getByTestId('mobile-settings-button').tap()
      await page.getByTestId('mobile-settings-nav-ai').tap()
    } else {
      await page.locator('.app-initial-locale').getByRole('button',{name:/简体中文/}).click()
      await openLocalAiSettings(page)
    }
    const settings=page.getByTestId('local-ai-settings')
    await settings.getByTestId('ct-ai-enabled').check()
    await settings.locator('input[type=password]').fill(token!)
    await settings.getByTestId('ai-connect').click()
    await expect(settings.locator('input[type=password]')).toHaveValue('')
    if (isMobile) await page.getByTestId('mobile-settings-close').tap()
    else {
      const { response: probe } = await probeLocalRuntime(page, settings.getByTestId('ai-probe'), '/api/v1/ai/probe')
      const capabilities = await probe.json()
      expect(capabilities.model_ready, capabilities.reason ?? capabilities.detail).toBe(true)
      await page.getByRole('button',{name:'关闭设置'}).click()
      await page.getByRole('button',{name:'上传 DICOM',exact:true}).click()
    }
    const chooser=page.waitForEvent('filechooser')
    if (isMobile) await page.getByTestId('mobile-load-local').tap()
    else await page.getByRole('button',{name:/上传文件夹/}).click()
    await (await chooser).setFiles(directory)
    await confirmWebUpload(page, isMobile)
    if (isMobile) {
      await expect(page.locator('.mobile-shell__series-title',{hasText:'Nodule QA'})).toBeVisible()
      if (!await page.getByTestId('mobile-open-mpr').isVisible()) await page.getByTestId('mobile-title-series-button').tap()
      await page.getByTestId('mobile-open-mpr').tap()
      await expect(page.getByTestId('mobile-mpr-viewport')).toBeVisible()
      await expect(page.getByTestId('mobile-mpr-primary').getByTestId('organ-mask-overlay')).toHaveAttribute('data-mask-state','paired',{timeout:20000})
      await page.getByTestId('mobile-more-button').tap()
      await page.getByTestId('mobile-sheet-tab-segmentation').tap()
    } else {
      await expect(page.getByText('Nodule QA',{exact:true})).toBeVisible()
      await page.getByRole('button',{name:'MPR',exact:true}).first().click()
    }
    let legacyFrame
    if (process.env.VITE_CLIENT_SLICE_RENDERING === '0') {
      const pane=isMobile ? page.getByTestId('mobile-mpr-primary') : page.locator('[data-viewport-key="mpr-ax"]').first()
      const overlay=pane.getByTestId('organ-mask-overlay')
      await expect(overlay).toHaveAttribute('data-mask-state','paired',{timeout:20000})
      await expect(overlay).toHaveAttribute('data-base-renderer','legacy')
      const size=await pane.locator('img.viewer-image:not([aria-hidden="true"])').first()
        .evaluate((img:HTMLImageElement)=>[img.naturalWidth,img.naturalHeight])
      expect(size.every(n=>n>0)).toBe(true)
      legacyFrame={renderer:await overlay.getAttribute('data-base-renderer'),frameId:await overlay.getAttribute('data-frame-id'),size}
      expect(legacyFrame.frameId).toBeTruthy()
    }
    const start=requests.length
    if (isMobile) await page.getByTestId('mobile-batch').tap()
    else await page.getByTestId('workspace-batch').click()
    const run=page.getByTestId('batch-run'), renal=page.getByTestId('batch-task-renal_cysts')
    const lung=page.getByTestId('batch-task-nodules')
    await expect(run).toBeDisabled()
    await expect(lung).not.toBeChecked(); await expect(renal).not.toBeChecked()
    if (!isMobile) await renal.check()
    if (isMobile) await lung.tap()
    else await lung.check()
    try {
      await expect(run).toBeEnabled({timeout:20000})
    } catch (error) {
      const frames=await page.locator('[data-viewport-key]').evaluateAll(nodes=>nodes.map(el=>({
        viewport:el.getAttribute('data-viewport-key'),active:el.getAttribute('data-active-viewport'),
        viewId:el.querySelector('canvas[data-view-id]')?.getAttribute('data-view-id'),
        frame:el.querySelector('[data-frame-id]')?.getAttribute('data-frame-id'),
        maskState:el.querySelector('[data-mask-state]')?.getAttribute('data-mask-state'),
        imageSrc:el.querySelector('img.viewer-image')?.getAttribute('src')?.slice(0,100)
      })))
      await writeFile(info.outputPath('frame-diagnostics.json'),JSON.stringify(frames,null,2))
      throw error
    }
    expect(requests.slice(start)).toEqual([])
    let batchRunId='', candidateCount=0
    page.on('response',async r=>{
      if (r.ok() && r.url().endsWith('/segmentation/nodules') && !batchRunId) {
        const report=await r.json()
        batchRunId=report.run_id; candidateCount=report.candidates.length
      }
    })
    if (isMobile) await run.tap()
    else await run.click()
    if (!isMobile) {
      await expect(page.getByTestId('batch-state-nodules')).toHaveAttribute('data-state','queued')
      await expect(page.getByTestId('batch-state-renal_cysts')).toHaveAttribute('data-state',/completed|failed|cancelled/,{timeout:120000})
      await expect(page.getByTestId('batch-state-renal_cysts')).toHaveAttribute('data-state','completed')
    }
    await expect(page.getByTestId('batch-state-nodules')).toHaveAttribute('data-state',/completed|failed|cancelled/,{timeout:60000})
    await expect(page.getByTestId('batch-state-nodules')).toHaveAttribute('data-state','completed')
    expect(candidateCount).toBeGreaterThan(0)
    const actual=requests.slice(start), detection='POST /api/v1/segmentation/nodules'
    if (isMobile) expect(actual).toEqual([detection])
    else {
      expect(actual.filter(p=>p==='POST /api/v1/ai/jobs')).toHaveLength(1)
      expect(actual.filter(p=>p===detection)).toHaveLength(1)
      expect(actual.at(-1)).toBe(detection)
      expect(actual.some(p=>p.endsWith('/apply') || p.endsWith('/discard'))).toBe(false)
      await expect(page.getByTestId('batch-renal-result')).toBeVisible()
    }
    await page.getByRole('dialog',{name:/病灶批量分析|Batch lesion analysis/}).screenshot({path:info.outputPath('completed-batch.png')})
    if (isMobile) await page.getByTestId('batch-nodule-result').tap()
    else await page.getByTestId('batch-nodule-result').click()
    await expect(page.getByTestId('nodule-run')).toHaveValue(batchRunId)
    if (!isMobile) {
      await page.getByTestId('nodule-detect').click()
      await expect(page.getByTestId('nodule-run').locator('option')).toHaveCount(2,{timeout:60000})
      await expect(page.getByTestId('nodule-run')).not.toHaveValue(batchRunId)
      await page.getByRole('dialog',{name:'肺结节候选'}).getByRole('button',{name:'关闭'}).click()
      await page.getByTestId('workspace-batch').click()
      await page.getByTestId('batch-nodule-result').click()
      await expect(page.getByTestId('nodule-run')).toHaveValue(batchRunId)
    }
    await writeFile(info.outputPath('batch-evidence.json'),JSON.stringify({isMobile,batchRunId,candidateCount,legacyFrame,requests:actual},null,2))
  } finally { await rm(directory,{recursive:true,force:true}) }
})

test('restores nodule review after switching CT workspace tabs without new inference', async ({page,isMobile}) => {
  const token=process.env.DICOMVISION_E2E_RADIOMICS_TOKEN
  test.skip(isMobile || !token || !process.env.DICOMVISION_NODULE_PYTHON || !process.env.DICOMVISION_NODULE_BUNDLE)
  test.setTimeout(120000)
  const directory=await mkdtemp(join(tmpdir(),'dv-lung-review-'))
  try {
    writePhantom(directory,'pair')
    const requests=observeAiRequests(page)
    await page.goto('/')
    await page.locator('.app-initial-locale').getByRole('button',{name:/简体中文/}).click()
    await page.getByRole('button',{name:'上传 DICOM',exact:true}).click()
    const chooser=page.waitForEvent('filechooser')
    await page.getByRole('button',{name:/上传文件夹/}).click()
    await (await chooser).setFiles(directory)
    await confirmWebUpload(page)
    const openMpr=async (title:string) => {
      await page.locator('.series-list-panel').getByText(title,{exact:true}).click({button:'right'})
      await page.getByTestId('series-context-mpr').click()
    }
    await openMpr('Nodule QA')
    const selectedMpr=page.getByRole('tab',{name:/MPR/,selected:true})
    await expect(selectedMpr).toBeVisible()
    const key=await selectedMpr.getAttribute('data-tab-key')
    expect(key).toBeTruthy()
    const primary=page.locator(`[role="tab"][data-tab-key=${JSON.stringify(key)}]`)
    const settings=await openLocalAiSettings(page)
    await settings.getByTestId('ct-ai-enabled').check()
    await settings.locator('input[type=password]').fill(token!)
    await settings.getByTestId('ai-connect').click()
    await expect(settings.locator('input[type=password]')).toHaveValue('')
    await page.getByRole('button',{name:'关闭设置'}).click()
    const openReview=() => page.getByTestId('workspace-nodules').click()
    const panel=page.getByRole('dialog',{name:'肺结节候选'})
    const closeReview=() => panel.getByRole('button',{name:'关闭'}).click()
    await openReview()
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/segmentation/nodules'),{timeout:60000}),
      panel.getByTestId('nodule-detect').click({timeout:20000})
    ])
    expect(response.status()).toBe(200)
    const report=await response.json()
    const index=report.candidates.length-1
    expect(index).toBeGreaterThanOrEqual(0)
    const run=panel.getByTestId('nodule-run'), candidates=panel.getByTestId('nodule-candidates')
    const review=panel.getByTestId('nodule-review'), visible=panel.getByTestId('nodule-visible')
    await candidates.selectOption(String(index))
    await review.selectOption('accepted')
    await visible.uncheck()
    const paired=page.locator('[data-viewport-key="mpr-ax"] [data-mask-state="paired"]')
    await expect(paired).toHaveAttribute('data-source-identity',/.+/)
    const source=await paired.getAttribute('data-source-identity')
    const observed=requests.slice()
    expect(observed.filter(r=>r==='POST /api/v1/segmentation/nodules')).toHaveLength(1)
    await closeReview()
    await openLocalAiSettings(page)
    await settings.getByTestId('ct-ai-enabled').uncheck()
    await page.getByRole('button',{name:'关闭设置'}).click()
    await openMpr('Control CT')
    await expect(primary).toHaveAttribute('aria-selected','false')
    await expect(selectedMpr).toBeVisible()
    await openReview()
    await expect.poll(async () => {
      const id=await paired.getAttribute('data-source-identity')
      return !!id && id!==source
    }).toBe(true)
    await expect(panel.getByTestId('nodule-enable-ai')).toBeVisible()
    for (const item of [run,candidates,review,page.getByTestId('nodule-section')]) await expect(item).toHaveCount(0)
    await closeReview()
    await primary.click()
    await expect(primary).toHaveAttribute('aria-selected','true')
    await openReview()
    await expect(paired).toHaveAttribute('data-source-identity',source!)
    await expect(run).toHaveValue(report.run_id)
    await expect(candidates).toHaveValue(String(index))
    await expect(review).toHaveValue('accepted')
    await expect(visible).not.toBeChecked()
    await expect(panel.getByTestId('nodule-enable-ai')).toBeVisible()
    expect(requests).toEqual(observed)
  } finally { await rm(directory,{recursive:true,force:true}) }
})

for (const firstAction of ['locate','edit'] as const)
test(`detects, locates and paints a synthetic CT candidate: ${firstAction} first`, async ({page,isMobile}, info) => {
  const token = process.env.DICOMVISION_E2E_RADIOMICS_TOKEN
  test.skip(isMobile || !token || !process.env.DICOMVISION_NODULE_PYTHON || !process.env.DICOMVISION_NODULE_BUNDLE)
  test.setTimeout(120000)
  const directory = await mkdtemp(join(tmpdir(),'dv-lung-phantom-'))
  const requests = observeAiRequests(page)
  const detections = () => requests.filter(r => r === 'POST /api/v1/segmentation/nodules')
  try {
    writePhantom(directory)
    const bootErrors:string[] = []
    const onConsole=(msg:import('@playwright/test').ConsoleMessage) => {
      if(msg.type()==='error') bootErrors.push(msg.text())
    }
    page.on('console',onConsole)
    await page.goto('/')
    const locale=page.locator('.app-initial-locale').getByRole('button',{name:/简体中文/})
    await expect(locale.or(page.locator('.app-start-error'))).toBeVisible()
    page.off('console',onConsole)
    expect(await locale.isVisible(),bootErrors.join('\n')).toBe(true)
    await locale.click()
    await page.getByRole('button',{name:'上传 DICOM',exact:true}).click()
    const chooser=page.waitForEvent('filechooser')
    await page.getByRole('button',{name:/上传文件夹/}).click()
    await (await chooser).setFiles(directory)
    await confirmWebUpload(page)
    await expect(page.getByText('Nodule QA',{exact:true})).toBeVisible()
    await page.getByRole('button',{name:'MPR',exact:true}).first().click()
    await expect(page.getByTestId('workspace-automatic')).toBeDisabled()
    await page.getByTestId('workspace-nodules').click()
    const detect=page.getByTestId('nodule-detect')
    await expect(page.getByRole('dialog',{name:'肺结节候选'})).toBeVisible()
    await expect(detect).toHaveCount(0)
    expect(requests).toEqual([])
    await page.getByRole('dialog',{name:'肺结节候选'}).getByRole('button',{name:'关闭'}).click()
    const settings=await openLocalAiSettings(page)
    await settings.getByTestId('ct-ai-enabled').check()
    await expect(settings.getByTestId('nodules-probe')).toBeEnabled()
    expect(requests).toEqual([])
    await settings.locator('input[type=password]').fill(token!)
    await settings.getByTestId('ai-connect').click()
    await expect(settings.locator('input[type=password]')).toHaveValue('')
    await page.getByRole('button',{name:'关闭设置'}).click()
    await page.getByTestId('workspace-nodules').click()
    await expect(detect).toBeEnabled({timeout:20000})
    expect(detections()).toHaveLength(0)
    const response=page.waitForResponse(r=>r.url().endsWith('/segmentation/nodules'),{timeout:60000})
    await detect.click()
    const r=await response
    expect(r.status()).toBe(200)
    const report=await r.json()
    expect(report.candidates.length).toBeGreaterThan(0)
    for (const [axis,mm] of [45,22,43].entries()) expect(Math.abs(report.candidates[0].center_lps_mm[axis]-mm)).toBeLessThan(2)
    await expect(page.getByTestId('nodule-candidates').locator('option')).toHaveCount(report.candidates.length)
    await expect(page.getByTestId('nodule-section')).toHaveCount(0)
    let originalId: string | null = null
    if(firstAction==='edit') {
      originalId = await openCandidateMask(page)
      await expect(page.getByTestId('nodule-section').locator('polygon')).toHaveCount(3)
      await page.getByTestId('organ-brush-done').click()
      await page.getByTestId('workspace-organ-masks').click()
      await historyAction(page,'mask','undo')
      await expect(page.getByTestId('organ-mask-panel').locator('[data-mask-id]')).toHaveCount(0)
      await expect(page.getByTestId('organ-mask-undo')).toBeDisabled()
      await historyAction(page,'mask','redo')
      await expect(page.getByTestId(`organ-mask-select-${originalId}`)).toBeVisible()
      await page.getByTestId('organ-mask-panel').getByRole('button',{name:'关闭',exact:true}).click()
      await page.getByTestId('workspace-nodules').click()
    } else {
      await page.getByTestId('nodule-locate').click()
    }
    await expect(page.getByTestId('nodule-section').locator('polygon')).toHaveCount(3)
    await page.getByTestId('nodule-review').selectOption('accepted')
    await page.getByTestId('nodule-visible').uncheck()
    await expect(page.getByTestId('nodule-section')).toHaveCount(0)
    await page.getByTestId('nodule-visible').check()
    await page.getByRole('dialog',{name:'肺结节候选'}).getByRole('button',{name:'关闭'}).click()
    await expect(page.getByTestId('nodule-section')).toHaveCount(3)
    for (const overlay of await page.getByTestId('nodule-section').all()) {
      await expect.poll(() => overlay.evaluate(svg => {
        const canvas=svg.parentElement!.querySelector<HTMLCanvasElement>('[data-testid="mpr-crosshair"]')!
        const {width:w,height:h}=canvas, rgba=canvas.getContext('2d')!.getImageData(0,0,w,h).data
        const cols=new Float64Array(w), rows=new Float64Array(h)
        for(let y=0;y<h;y++) for(let x=0;x<w;x++){
          const alpha=rgba[4*(y*w+x)+3]; cols[x]+=alpha; rows[y]+=alpha
        }
        const axis=(a:Float64Array) => {
          const max=a.reduce((m,v)=>Math.max(m,v),0)
          if(!max) return Infinity
          let sum=0,count=0
          a.forEach((v,i)=>{ if(v>max*.9){sum+=i+.5;count++} })
          return sum/count
        }
        const rect=canvas.getBoundingClientRect(), box=svg.querySelector('polygon')!.getBoundingClientRect()
        return Math.max(Math.abs(rect.x+axis(cols)*rect.width/w-box.x-box.width/2),
          Math.abs(rect.y+axis(rows)*rect.height/h-box.y-box.height/2))
      })).toBeLessThanOrEqual(1)
    }
    await page.screenshot({path:info.outputPath('nodule-mpr.png')})
    await page.getByTestId('workspace-nodules').click()
    await expect(page.getByTestId('nodule-review')).toHaveValue('accepted')
    const maskId=await openCandidateMask(page)
    if(originalId) expect(maskId).toBe(originalId)
    const active=page.locator('[data-active-viewport="true"]').filter({has:page.getByTestId('organ-brush-surface')})
    const box=await active.getByTestId('nodule-section').locator('polygon').boundingBox()
    const planeKey=await active.getAttribute('data-viewport-key')
    const normal=({ 'mpr-ax':2, 'mpr-cor':1, 'mpr-sag':0 })[planeKey as 'mpr-ax'|'mpr-cor'|'mpr-sag']
    expect(normal).toBeDefined()
    const target={x:box!.x+box!.width/2,y:box!.y+box!.height/2}
    let expectedDiameter=3
    if(firstAction==='locate') {
      await page.getByTestId('organ-brush-options').click()
      await page.getByTestId('organ-brush-shape').selectOption('sphere')
      await active.getByRole('checkbox',{name:'按视口百分比'}).check()
      await active.getByRole('spinbutton').fill('8')
      await page.getByTestId('organ-brush-options').click()
      const extent=await active.getByTestId('organ-brush-surface').boundingBox()
      const projectedArea=await active.getByTestId('nodule-section').locator('polygon').evaluate(node=>{
        const polygon=node as SVGPolygonElement
        const pts=Array.from(polygon.points,p=>p.matrixTransform(polygon.getScreenCTM()!))
        return Math.abs(pts.reduce((s,p,i)=>{ const q=pts[(i+1)%pts.length];return s+p.x*q.y-q.x*p.y },0))/2
      })
      const lps=report.candidates[0].box_lps_mm
      const area=[0,1,2].filter(i=>i!==normal).reduce((a,i)=>a*(lps[i+3]-lps[i]),1)
      expectedDiameter=Math.min(extent!.width,extent!.height)*.08/Math.sqrt(projectedArea/area)
    }
    // Test the composited screen, not the CT or mask canvas hidden behind another element.
    const visiblePhantom = async () => {
      const clip={x:Math.ceil(box!.x+box!.width*.2), y:Math.ceil(box!.y+box!.height*.2),
        width:Math.floor(box!.width*.6),height:Math.floor(box!.height*.6)}
      const encoded=(await page.screenshot({clip})).toString('base64')
      return page.evaluate(async b64 => {
        const bitmap=await createImageBitmap(new Blob([Uint8Array.from(atob(b64),ch=>ch.charCodeAt(0))],{type:'image/png'}))
        const c=document.createElement('canvas')
        c.width=bitmap.width; c.height=bitmap.height
        const ctx=c.getContext('2d')!
        ctx.drawImage(bitmap,0,0); bitmap.close()
        const rgba=ctx.getImageData(0,0,c.width,c.height).data
        // The phantom has +50 HU at the target with WW 2000 and WL 0.
        // Matching all three channels excludes crosshairs and allows for 8-bit quantization.
        const expectedGrey = Math.round(255 * ((50 + 0.5) / (2000 - 1) + 0.5))
        // The server's nodule mask is #ffd363, composited at 35% opacity.
        const [red, green, blue] = [0xff, 0xd3, 0x63].map(v => Math.round(v * .35 + expectedGrey * .65))
        let tissue=0, yellow=0
        for(let i=0;i<rgba.length;i+=4) {
          const [r,g,b]=[rgba[i],rgba[i+1],rgba[i+2]]
          if (Math.max(Math.abs(r - expectedGrey), Math.abs(g - expectedGrey), Math.abs(b - expectedGrey)) <= 2) tissue++
          if (Math.max(Math.abs(r - red), Math.abs(g - green), Math.abs(b - blue)) <= 3) yellow++
        }
        return {tissue:tissue/(rgba.length/4),yellow}
      },encoded)
    }
    await expect.poll(async ()=>(await visiblePhantom()).tissue).toBeGreaterThan(.15)
    const baselineYellow=(await visiblePhantom()).yellow
    const painted=()=>active.getByTestId('organ-mask-overlay').evaluate((el,pt)=>{
      const c=el as HTMLCanvasElement, r=c.getBoundingClientRect()
      return c.getContext('2d')!.getImageData(Math.floor((pt.x-r.x)*c.width/r.width),
        Math.floor((pt.y-r.y)*c.height/r.height),1,1).data[3]
    },target)
    expect(await painted()).toBe(0)
    const stroke=page.waitForResponse(r=>r.url().endsWith('/segmentation/stroke'),{timeout:8000})
    await page.mouse.click(target.x,target.y)
    const strokeResult=await stroke
    expect(strokeResult.status()).toBe(200)
    const request=strokeResult.request().postDataJSON()
    expect(request.mask_id).toBe(maskId)
    expect(request.operation).toBe('paint')
    expect(request.brush_shape).toBe(firstAction==='locate'?'sphere':'slice')
    expect(Math.abs(request.diameter_mm-expectedDiameter),JSON.stringify({planeKey,box,lps:report.candidates[0].box_lps_mm,expectedDiameter,actual:request.diameter_mm})).toBeLessThan(.06)
    for (const [axis,mm] of report.candidates[0].center_lps_mm.entries()){
      expect(Math.abs(request.points_lps[0][axis]-mm)).toBeLessThan(.4)
    }
    await expect.poll(painted).toBeGreaterThan(0)
    await expect.poll(async ()=>(await visiblePhantom()).yellow).toBeGreaterThan(baselineYellow+4)
    await page.screenshot({path:info.outputPath('candidate-brush.png')})
    if(firstAction==='edit') {
      const paired=active.getByTestId('organ-mask-overlay')
      const initialRevision=await paired.getAttribute('data-geometry-revision')
      const wheel=async(delta:number) => {
        const before=await paired.getAttribute('data-geometry-revision')
        await page.mouse.move(target.x,target.y); await page.mouse.wheel(0,delta)
        await expect.poll(async()=>Number(await paired.getAttribute('data-geometry-revision'))).toBeGreaterThan(Number(before))
      }
      // Delay only delivery of the real response. Keep fetch/CORS/auth and the server sampler intact.
      const delay=await page.evaluateHandle(viewId=>{
        const original=window.fetch
        let release!:()=>void
        const gate=new Promise<void>(resolve=>{release=resolve})
        const state={ held:false, finish:()=>{window.fetch=original;release()} }
        window.fetch=async(input,init)=>{
          const result=await original.call(window,input,init)
          if(result.url.endsWith('/segmentation/slice') && typeof init?.body==='string' &&
              JSON.parse(init.body).view_id===viewId) { state.held=true; await gate }
          return result
        }
        return state
      },request.view_id)
      let staleWrites=0
      const observe=(r:Request)=>{ if(r.url().endsWith('/segmentation/stroke')) staleWrites++ }
      page.on('request',observe)
      try {
        await page.mouse.move(target.x,target.y); await page.mouse.wheel(0,120)
        await expect.poll(()=>delay.evaluate(state=>state.held)).toBe(true)
        await page.mouse.click(target.x,target.y)
      } finally {
        await delay.evaluate(state=>state.finish()); await delay.dispose()
      }
      await expect.poll(async()=>Number(await paired.getAttribute('data-geometry-revision'))).toBeGreaterThan(Number(initialRevision))
      page.off('request',observe)
      expect(staleWrites).toBe(0)
      expect(await painted()).toBe(0)
      // Resume refinement on this slice without relocating to the candidate center.
      await page.getByTestId('organ-brush-done').click()
      await page.getByTestId('workspace-organ-masks').click()
      await page.getByTestId(`organ-mask-select-${maskId}`).click()
      await page.getByTestId('organ-mask-edit').click()
      await expect(page.getByTestId('organ-brush-surface')).toBeVisible()
      const [second]=await Promise.all([
        page.waitForResponse(r=>r.url().endsWith('/segmentation/stroke'),{timeout:8000}),
        page.mouse.click(target.x,target.y)
      ])
      expect(second.status()).toBe(200)
      const next=second.request().postDataJSON()
      expect(next.mask_id).toBe(maskId)
      expect(next.expected_geometry_revision).toBeGreaterThan(Number(initialRevision))
      expect(Math.abs(next.points_lps[0][normal]-request.points_lps[0][normal])).toBeGreaterThan(.9)
      await expect.poll(painted).toBeGreaterThan(0)
      await historyAction(page,'brush','undo')
      await expect.poll(painted).toBe(0)
      await expect.poll(async ()=>(await visiblePhantom()).yellow).toBeLessThanOrEqual(baselineYellow+4)
      await historyAction(page,'brush','redo')
      await expect.poll(painted).toBeGreaterThan(0)
      await expect.poll(async ()=>(await visiblePhantom()).yellow).toBeGreaterThan(baselineYellow+4)
      await wheel(-120)
      await expect.poll(painted).toBeGreaterThan(0)
      await page.screenshot({path:info.outputPath('brush-history.png')})
    } else {
      const layer=active.getByTestId('organ-mask-overlay')
      const before=await layer.getAttribute('data-geometry-revision')
      await page.mouse.wheel(0,120)
      await expect.poll(async()=>Number(await layer.getAttribute('data-geometry-revision'))).toBeGreaterThan(Number(before))
      // A sphere, unlike a disk, is visible on the neighbor before another stroke.
      await expect.poll(painted).toBeGreaterThan(0)
      const undo=page.waitForResponse(r=>r.url().endsWith('/segmentation/undo'),{timeout:8000})
      await page.keyboard.press('Control+z')
      expect((await undo).status()).toBe(200)
      await expect.poll(painted).toBe(0)
      const redo=page.waitForResponse(r=>r.url().endsWith('/segmentation/redo'),{timeout:8000})
      await page.keyboard.press('Control+Shift+z')
      expect((await redo).status()).toBe(200)
      await expect.poll(painted).toBeGreaterThan(0)
      const adjacent=await layer.getAttribute('data-geometry-revision')
      await page.mouse.wheel(0,-120)
      await expect.poll(async()=>Number(await layer.getAttribute('data-geometry-revision'))).toBeGreaterThan(Number(adjacent))
    }
    await page.getByTestId('organ-brush-done').click()
    await page.getByTestId('workspace-nodules').click()
    await detect.click()
    const runs = page.getByTestId('nodule-run')
    await expect(runs.locator('option')).toHaveCount(2,{timeout:60000})
    await expect(page.getByTestId('nodule-review')).toHaveValue('pending')
    expect(await openCandidateMask(page)).toBe(maskId)
    await expect.poll(painted).toBeGreaterThan(0)
    await active.getByRole('button',{name:'擦除',exact:true}).click()
    const erase=page.waitForResponse(r=>r.url().endsWith('/segmentation/stroke'),{timeout:8000})
    await page.mouse.click(target.x,target.y)
    const erased=await erase
    expect(erased.status()).toBe(200)
    expect(erased.request().postDataJSON()).toMatchObject({mask_id:maskId,operation:'erase'})
    await expect.poll(painted).toBe(0)
    await expect.poll(async ()=>(await visiblePhantom()).yellow).toBeLessThanOrEqual(baselineYellow+4)
    await page.getByTestId('organ-brush-done').click()
    await page.getByTestId('workspace-nodules').click()
    await runs.selectOption(report.run_id)
    await expect(page.getByTestId('nodule-review')).toHaveValue('accepted')
    await page.getByRole('dialog',{name:'肺结节候选'}).getByRole('button',{name:'关闭'}).click()
    await openLocalAiSettings(page)
    await settings.getByTestId('ct-ai-enabled').uncheck()
    await page.getByRole('button',{name:'关闭设置'}).click()
    await page.getByTestId('workspace-nodules').click()
    await expect(detect).toHaveCount(0)
    await expect(runs.locator('option')).toHaveCount(2)
    await runs.selectOption({index:1})
    await expect(page.getByTestId('nodule-review')).toHaveValue('pending')
    await runs.selectOption(report.run_id)
    await expect(page.getByTestId('nodule-review')).toHaveValue('accepted')
    await expect(page.getByTestId('nodule-candidates').locator('option')).toHaveCount(report.candidates.length)
    expect(detections()).toHaveLength(2)
  } finally { await rm(directory,{recursive:true,force:true}) }
})
