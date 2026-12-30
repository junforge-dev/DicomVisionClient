import { confirmWebUpload } from './web-upload'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import type { MaskSliceResponse, NoduleDetectionReport } from '../src/shared/generated/backendApi'
import { observeAiRequests, openLocalAiSettings } from './local-ai-settings'
import { encodeRenalReview } from '../src/renderer/src/rendering/segmentation/renalReviewFile'

test.use({trace:'off',screenshot:'off',video:'off'})

async function openFourD(page:Page, directory:string, token:string, detect:boolean) {
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button',{name:/简体中文/}).click()
  const settings=await openLocalAiSettings(page)
  await settings.getByTestId('ct-ai-enabled').setChecked(detect)
  await settings.locator('input[type=password]').fill(token)
  await settings.getByTestId('ai-connect').click()
  await expect(settings.locator('input[type=password]')).toHaveValue('')
  await page.getByRole('button',{name:'关闭设置'}).click()
  await page.getByRole('button',{name:'上传 DICOM',exact:true}).click()
  const upload=page.waitForEvent('filechooser')
  await page.getByRole('button',{name:/上传文件夹/}).click()
  await (await upload).setFiles(directory)
  await confirmWebUpload(page)
  await page.getByText('Respiratory nodule QA',{exact:true}).click({button:'right'})
  await page.getByText('呼吸相位播放',{exact:true}).click()
  await expect(page.getByRole('button',{name:/选择 4D 第 \d+ 帧/})).toHaveCount(2)
  await expect(page.locator('canvas.viewer-numeric-slice')).toHaveCount(3)
}

async function importReview(page:Page, file:string) {
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByTestId('nodule-load-review').click()])
  expect(await chooser.element().getAttribute('data-testid')).toBe('nodule-load-review-file')
  await chooser.setFiles(file)
  return page.getByTestId('nodule-file-status').and(page.getByRole('status'))
}

test('4D renal review checks the displayed group member even with a matching voxel fingerprint',async ({page,isMobile},info)=>{
  const token=process.env.DICOMVISION_E2E_RADIOMICS_TOKEN
  test.skip(isMobile || !token || process.env.VITE_CLIENT_SLICE_RENDERING !== '1')
  test.setTimeout(120000)
  const directory=info.outputPath('phantom'), server=resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? '../DicomVisionServer')
  execFileSync(join(server,'.venv/bin/python'),[resolve('e2e/prepare-nodule-4d.py'),directory],{cwd:server})
  const requests=observeAiRequests(page), samples=new Map<string,MaskSliceResponse>()
  page.on('response',async r=>{
    if (!r.ok() || !r.url().endsWith('/segmentation/slice')) return
    const s:MaskSliceResponse|null=await r.json().catch(()=>null)
    if (s) samples.set([s.frame_id,s.geometry_revision,s.collection_revision].join('/'),s)
  })
  await openFourD(page,directory,token!,false)
  const overlay=page.locator('[data-viewport-key="mpr-ax"]').getByTestId('organ-mask-overlay')
  const panel=page.getByRole('dialog',{name:'肾囊肿复核文件'})
  async function openPhase(n:number, beforeKey?:string) {
    const b=page.getByRole('button',{name:new RegExp(`^选择 4D 第 ${n} 帧:`)})
    await b.click()
    await expect(b).toHaveClass(/four-d-phase-button--active/)
    let confirmed!:MaskSliceResponse
    await expect.poll(async()=>{
      const key=await overlay.evaluate(el=>el.dataset.maskState==='paired' ?
        [el.dataset.frameId,el.dataset.geometryRevision,el.dataset.collectionRevision].join('/'):'')
      const s=samples.get(key)
      if (!s?.stable_phase_key || !s.source_fingerprint || s.stable_phase_key===beforeKey) return false
      confirmed=s
      return true
    },{timeout:20000}).toBe(true)
    await page.getByTestId('workspace-renal-files').click()
    return confirmed
  }
  async function load(file:string) {
    const [choose]=await Promise.all([page.waitForEvent('filechooser'),panel.getByTestId('renal-file-open').click()])
    await choose.setFiles(file)
  }
  const second=await openPhase(2)
  // This is authored QA data for testing binding, not model output on a clinical 4D CT.
  const snapshot={selectedId:'phantom-run',runs:[{id:'phantom-run',appliedAt:1000,selectedLesion:'local',
    reviews:new Map([['local','accepted' as const]]),lesions:[{mask_id:'local',side:'right' as const,number:1,
      center_lps_mm:[48,22,43] as [number,number,number],volume_ml:1,voxel_count:1000}]}]}
  const file=info.outputPath('renal-4d.json'), key=second.stable_phase_key!
  await writeFile(file,encodeRenalReview(snapshot,{phase:'1',phaseKey:key,fingerprint:second.source_fingerprint!}))
  await load(file)
  await expect(panel.getByTestId('renal-file-report')).toContainText('右肾 #1')
  await expect(panel.getByTestId('renal-file-report').locator('tbody select')).toHaveValue('accepted')
  await panel.getByRole('button',{name:'关闭',exact:true}).click()
  const first=await openPhase(1,key)
  const wrong=info.outputPath('other-member.json')
  await writeFile(wrong,encodeRenalReview(snapshot,{phase:'0',phaseKey:key,fingerprint:first.source_fingerprint!}))
  await load(wrong)
  await expect(panel.getByRole('status')).toContainText(/不匹配|不同/)
  await expect(panel.getByTestId('renal-file-report')).toHaveCount(0)
  expect(requests).toEqual([])
})

test('4D nodule review restores only on the saved respiratory phase in a new workspace',async ({browser,baseURL,isMobile},info)=>{
  const token=process.env.DICOMVISION_E2E_RADIOMICS_TOKEN
  test.skip(isMobile || !token || !process.env.DICOMVISION_NODULE_PYTHON || !process.env.DICOMVISION_NODULE_BUNDLE ||
    process.env.VITE_CLIENT_SLICE_RENDERING!=='1')
  test.setTimeout(180000)
  const directory=process.env.DICOMVISION_E2E_NODULE_4D_PHANTOM || info.outputPath('phantom')
  if(!process.env.DICOMVISION_E2E_NODULE_4D_PHANTOM) {
    const server=resolve(process.env.DICOM_VISION_E2E_SERVER_ROOT ?? '../DicomVisionServer')
    execFileSync(join(server,'.venv/bin/python'),[resolve('e2e/prepare-nodule-4d.py'),directory],{cwd:server})
  }
  const file=info.outputPath('nodule-review.json'), evidence:Record<string,unknown>={directory}
  let report!:NoduleDetectionReport
  let savedKey=''
  try {
    for(const mode of ['detect','reopen'] as const){
      const ctx=await browser.newContext({baseURL})
      try {
        const page=await ctx.newPage(), requests=observeAiRequests(page)
        page.setDefaultTimeout(20000)
        evidence[mode+'Requests']=requests
        const samples=new Map<string,MaskSliceResponse>()
        page.on('response',async r=>{
          if(!r.ok() || !r.url().endsWith('/segmentation/slice')) return
          const s:MaskSliceResponse|null=await r.json().catch(()=>null)
          if(s) samples.set([s.frame_id,s.geometry_revision,s.collection_revision].join('/'),s)
        })
        await openFourD(page,directory,token!,mode==='detect')
        const phase=(n:number)=>page.getByRole('button',{name:new RegExp(`^选择 4D 第 ${n} 帧:`)})
        const id=(name:string)=>page.getByTestId('nodule-'+name)
        const panel=page.getByRole('dialog',{name:'肺结节候选'})
        const overlay=page.locator('[data-viewport-key="mpr-ax"]').getByTestId('organ-mask-overlay')
        async function confirmedPhase(n:number){
          await phase(n).click()
          await expect(phase(n)).toHaveClass(/four-d-phase-button--active/)
          await page.getByTestId('workspace-nodules').click()
          const sample=async()=>{
            const key=await overlay.evaluate(el=>el.dataset.maskState==='paired' ?
              [el.dataset.frameId,el.dataset.geometryRevision,el.dataset.collectionRevision].join('/'):'')
            return samples.get(key)
          }
          await expect.poll(async()=>(await sample())?.source_fingerprint).toMatch(/^[a-f0-9]{64}$/)
          const s=(await sample())!
          evidence[mode+n]={source:s.source_key,fingerprint:s.source_fingerprint,stablePhaseKey:s.stable_phase_key}
          await expect.poll(async()=>(await sample())?.stable_phase_key).toMatch(/^[a-f0-9]{64}$/)
          await expect(id('load-review')).toBeEnabled({timeout:20000})
          await expect(id('run')).toHaveCount(0)
          return s
        }
        if(mode==='reopen'){
          const wrong=await confirmedPhase(1)
          expect(wrong.source_key.workspace_id).not.toBe(report.source_key.workspace_id)
          expect(wrong.source_fingerprint).not.toBe(report.source_fingerprint)
          expect(wrong.stable_phase_key).not.toBe(savedKey)
          await expect(await importReview(page,file)).toContainText('未导入')
          await expect(id('run')).toHaveCount(0)
          await expect(id('save-review')).toBeDisabled()
          await panel.getByRole('button',{name:'关闭'}).click()
        }
        const same=await confirmedPhase(2)
        if(mode==='detect'){
          const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/segmentation/nodules'),{timeout:60000}),id('detect').click()])
          expect(response.status()).toBe(200)
          report=await response.json()
          expect(report.source_key).toEqual(same.source_key)
          expect(report.source_fingerprint).toBe(same.source_fingerprint)
          const points=report.candidates.map(c=>c.center_lps_mm)
          evidence.points=points
          expect(points).toHaveLength(2)
          for(const truth of [[48,22,43],[22,46,18]])
            expect(points.some(p=>p.every((v,i)=>Math.abs(v-truth[i])<2))).toBe(true)
          await id('review').selectOption('accepted')
          await id('next').click()
          await expect(id('candidates')).toHaveValue('1')
          await id('review').selectOption('dismissed')
          await id('visible').uncheck()
          const [download]=await Promise.all([page.waitForEvent('download'),id('save-review').click()])
          expect(download.suggestedFilename()).toBe('nodule-review.json')
          await download.saveAs(file)
          const raw=await readFile(file,'utf8'), doc=JSON.parse(raw)
          expect(raw).not.toContain('"edit_ref"')
          expect(doc).toMatchObject({version:2,stable_phase_key:same.stable_phase_key})
          savedKey=doc.stable_phase_key
          expect(requests.filter(p=>p==='POST /api/v1/segmentation/nodules')).toHaveLength(1)
        } else {
          expect(same.source_fingerprint).toBe(report.source_fingerprint)
          expect(same.stable_phase_key).toBe(savedKey)
          await expect(id('detect')).toHaveCount(0)
          await expect(await importReview(page,file)).toContainText('已恢复')
          await expect(id('run')).toHaveValue(report.run_id)
          await expect(id('review')).toHaveValue('dismissed')
          await expect(id('candidates')).toHaveValue('1')
          await expect(id('visible')).not.toBeChecked()
          await id('visible').check()
          await id('locate').click()
          await expect(id('section').locator('polygon')).toHaveCount(3)
          await expect(id('edit')).toBeDisabled()
          await page.screenshot({path:info.outputPath('restored-4d.png')})
          await id('previous').click()
          await expect(id('review')).toHaveValue('accepted')
          expect(requests).toEqual([])
        }
      } finally {await ctx.close()}
    }
  } finally {await writeFile(info.outputPath('phase-evidence.json'),JSON.stringify(evidence,null,2))}
})
