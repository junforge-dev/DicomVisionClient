import { confirmWebUpload } from './web-upload'
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test'
import type { MaskSliceResponse, RenalLesionSummary } from '../src/shared/generated/backendApi'
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { observeAiRequests, openLocalAiSettings, probeLocalRuntime } from './local-ai-settings'

// Opt-in, deidentified KiTS23 case_00002 only. Do not record the local AI credential.
test.use({ trace: 'off', screenshot: 'off', video: 'off' })
async function openRenal(page: Page, isMobile: boolean) {
  const dicom=process.env.DICOMVISION_TEST_KITS23_CASE2
  const token=process.env.DICOMVISION_E2E_RADIOMICS_TOKEN
  test.skip(isMobile || !dicom || !token || !process.env.LOCAL_AI_PYTHON_PATH || !process.env.LOCAL_AI_WEIGHTS_PATH)
  test.setTimeout(540_000)
  await page.goto('/')
  await page.locator('.app-initial-locale').getByRole('button',{name:/简体中文/}).click()
  const settings=await openLocalAiSettings(page)
  await settings.getByTestId('ct-ai-enabled').check()
  await settings.locator('input[type=password]').fill(token!)
  await settings.getByTestId('ai-connect').click()
  await expect(settings.locator('input[type=password]')).toHaveValue('')
  const { response: probe } = await probeLocalRuntime(page, settings.getByTestId('ai-probe'), '/api/v1/ai/probe')
  const capabilities = await probe.json()
  expect(capabilities.model_ready, capabilities.reason ?? capabilities.detail).toBe(true)
  await page.getByRole('button',{name:'关闭设置'}).click()
  await page.getByRole('button',{name:'上传 DICOM',exact:true}).click()
  const chooser=page.waitForEvent('filechooser')
  await page.getByRole('button',{name:/上传文件夹/}).click()
  await (await chooser).setFiles(dicom!)
  await confirmWebUpload(page)
  await expect(page.getByText('KiTS23 case 00002',{exact:true}).first()).toBeVisible({timeout:60000})
  await page.getByRole('button',{name:'MPR',exact:true}).first().click()
  await page.getByTestId('workspace-automatic').click()
  const dialog=page.getByRole('dialog',{name:'自动分割'})
  await dialog.getByTestId('ai-task').selectOption('renal_cysts')
  return dialog
}

test('unverified derived KiTS23 CT can be viewed but cannot start AI', async ({page,isMobile}) => {
  test.skip(!!process.env.DICOMVISION_VERIFIED_DERIVED_CT_SHA256)
  const dialog=await openRenal(page,isMobile)
  await expect(dialog.getByRole('status')).toContainText('通过本地验证的衍生 CT',{timeout:30000})
  await expect(dialog.getByTestId('ai-start')).toBeDisabled()
})

test('withdraws a real renal submission before its successful Start acknowledgement reaches the UI', async ({page,isMobile}, info) => {
  test.skip(process.env.VITE_CLIENT_SLICE_RENDERING !== '1' || !process.env.DICOMVISION_VERIFIED_DERIVED_CT_SHA256)
  const requests = observeAiRequests(page)
  const dialog = await openRenal(page,isMobile)
  page.setDefaultTimeout(15000)
  // Keep the genuine network response, URL and job. Only delay delivery to the caller.
  const gate = await page.evaluateHandle(() => {
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const control = { job:null as null | {id:string; state:string; workspace_id:string}, release }
    const fetch = window.fetch.bind(window)
    window.fetch = async (...args) => {
      const response = await fetch(...args)
      if (args[1]?.method === 'POST' && new URL(response.url).pathname === '/api/v1/ai/jobs' && response.ok) {
        window.fetch = fetch
        control.job = await response.clone().json()
        await pending
      }
      return response
    }
    return control
  })
  try {
    const [ack] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/v1/ai/jobs') && r.request().method() === 'POST'),
      dialog.getByTestId('ai-start').click()
    ])
    expect(ack.ok()).toBe(true)
    const command = ack.request().postDataJSON()
    expect(command.submission_id).toBeTruthy()
    await expect.poll(() => gate.evaluate(c => !!c.job)).toBe(true)
    const job = (await gate.evaluate(c => c.job))!
    expect(['queued','preparing','running']).toContain(job.state)
    await dialog.getByRole('button',{name:'AI 环境'}).click()
    const enabled = dialog.getByTestId('ct-ai-enabled')
    await expect(enabled).toBeChecked()
    const withdrawalPath = '/api/v1/ai/submissions/withdraw'
    const withdrawalIds: string[] = []
    page.on('request', request => {
      if (new URL(request.url()).pathname === withdrawalPath && request.method() === 'POST') {
        withdrawalIds.push(request.postDataJSON().submission_id)
      }
    })
    const [withdraw] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === withdrawalPath && r.request().method() === 'POST'),
      enabled.click()
    ])
    expect(withdraw.request().postDataJSON().submission_id).toBe(command.submission_id)
    expect(withdraw.status()).toBe(200)
    const receipt = await withdraw.json()
    expect(receipt).toMatchObject({
      submission_id: command.submission_id, job_id: job.id, settled: expect.any(Boolean)
    })
    await gate.evaluate(c => c.release())
    await expect(dialog).not.toBeVisible()
    await expect(page.getByTestId('workspace-automatic')).toBeDisabled()

    // Poll independently of the renderer: its own polling must stay stopped.
    const origin = new URL(ack.url())
    expect(origin.hostname).toBe('127.0.0.1')
    const headers = { Origin:new URL(page.url()).origin, 'X-DicomVision-Workspace-Id':job.workspace_id,
      'X-DicomVision-AI-Capability':process.env.DICOMVISION_E2E_RADIOMICS_TOKEN! }
    await expect.poll(async () => {
      const response = await page.request.get(origin.href + '/' + encodeURIComponent(job.id), {headers,maxRedirects:0})
      expect(response.status()).toBe(200)
      const status = await response.json()
      return [status.state,status.cleanup_state,status.result_summary]
    }, {timeout:30000}).toEqual(['cancelled','clear',null])

    const settings = await openLocalAiSettings(page)
    await expect(settings.getByTestId('ct-ai-enabled')).not.toBeChecked()
    await settings.getByTestId('ct-ai-enabled').check()
    await page.getByRole('button',{name:'关闭设置'}).click()
    await page.getByTestId('workspace-automatic').click()
    await expect(dialog.getByTestId('ai-start')).toBeEnabled({ timeout: 30_000 })
    await expect(dialog.locator('.ai-result')).toHaveCount(0)
    expect(requests.filter(r => r.startsWith('POST /api/v1/ai/jobs'))).toEqual(['POST /api/v1/ai/jobs'])
    expect(withdrawalIds.length).toBeGreaterThan(0)
    expect(new Set(withdrawalIds)).toEqual(new Set([command.submission_id]))
    expect(requests.filter(r => r.startsWith('GET /api/v1/ai/jobs/'))).toEqual([])
    const evidence = info.outputPath('withdrawal.json')
    await writeFile(evidence,JSON.stringify({
      submission_id:command.submission_id,withdrawn_submission_id:withdraw.request().postDataJSON().submission_id,
      start_http:ack.status(),withdraw_http:withdraw.status(),renderer_starts:1,renderer_job_polls:0,
      initial_state:job.state,initial_withdrawal_settled:receipt.settled,withdrawal_checks:withdrawalIds.length,
      final_state:'cancelled',cleanup_state:'clear',result_summary:null
    }, null, 2))
    await info.attach('withdrawal',{contentType:'application/json',path:evidence})
  } finally { if (!page.isClosed()) await gate.evaluate(c => c.release()) }
})

// Pair the visible overlay with the sampled plane, not with the last network response.
function trackRenalSlices(page: Page) {
  type Sample = Pick<MaskSliceResponse,'source_key'|'source_fingerprint'> & {matrix:number[][]; thickness:number; masks:string[]}
  const samples = new Map<string,Sample>()
  page.on('response', async response => {
    if (!response.ok() || !response.url().endsWith('/segmentation/slice')) return
    const sample: MaskSliceResponse | null = await response.json().catch(() => null)
    if (sample) samples.set([sample.frame_id,sample.geometry_revision,sample.collection_revision].join('/'), {
      source_key:sample.source_key, source_fingerprint:sample.source_fingerprint,
      matrix:sample.pixel_to_lps, thickness:sample.thickness_mm, masks:sample.layers.map(layer => layer.mask_id)
    })
  })
  return async (pane:string) => {
    const overlay = page.locator(`[data-viewport-key="${pane}"]`).getByTestId('organ-mask-overlay')
    const key = await overlay.evaluate(el => el.dataset.maskState === 'paired'
      ? [el.dataset.frameId,el.dataset.geometryRevision,el.dataset.collectionRevision].join('/') : '')
    return samples.get(key)
  }
}

function trackRenalPlanes(page:Page, paired=trackRenalSlices(page)) {
  return async (pane:string, lesion:Pick<RenalLesionSummary,'center_lps_mm'|'mask_id'>, fileWorkspace?:string) => {
    const sample=await paired(pane)
    if (!sample || (fileWorkspace ? sample.source_key.workspace_id!==fileWorkspace || sample.masks.length!==0 :
        !sample.masks.includes(lesion.mask_id))) return null
    const normal = sample.matrix.slice(0,3).map(row => row[2])
    const distance = Math.abs(normal.reduce((sum,n,i) => sum+n*(lesion.center_lps_mm[i]-sample.matrix[i][3]),0))/Math.hypot(...normal)
    return {pane,distance_mm:distance,thickness_mm:sample.thickness,normal}
  }
}

async function saveMaskArchive(page:Page,info:TestInfo,name:string) {
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByTestId('mask-archive-save').click()])
  expect(download.suggestedFilename()).toBe('organ-masks.dvmask')
  const path=info.outputPath(name)
  await download.saveAs(path)
  return path
}

async function maskCommand(page:Page,command:string,action:()=>Promise<unknown>){
  const [reply]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/segmentation/'+command) &&
    r.request().method()==='POST'),action()])
  expect(reply.status(),command).toBe(200)
  return reply
}

async function inspectSingleMask(file:string) {
  // The digest covers the JSON header and packed voxels; compare voxels separately from provenance.
  const bytes=await readFile(file), length=bytes.readUInt32BE(8), body=bytes.subarray(44)
  expect(bytes.subarray(0,8).toString('ascii')).toBe('DVMSK002')
  const sha=(data:Buffer)=>createHash('sha256').update(data).digest('hex')
  expect(sha(body)).toBe(bytes.subarray(12,44).toString('hex'))
  const header=JSON.parse(body.subarray(0,length).toString()), bits=body.subarray(length)
  expect(header.version).toBe(2)
  expect(header.masks).toHaveLength(1)
  const {offset,shape}=header.masks[0]
  expect(bits.length).toBe(Math.ceil(shape.reduce((a:number,b:number)=>a*b,1)/8))
  const popcount=bits.reduce((n,b)=>{while(b){n++; b &= b-1}return n},0)
  return {offset,shape,popcount,bytes:bits.length,sha256:sha(bits)}
}

async function renameMask(page:Page,id:string,label:string){
  const name=page.getByTestId('organ-mask-name-'+id)
  await name.fill(label)
  await maskCommand(page,'style',()=>name.press('Tab'))
}

async function editableMaskPixel(overlay:Locator){
  return overlay.evaluate(node=>{
    const canvas=node as HTMLCanvasElement, rect=canvas.getBoundingClientRect()
    const {width:w,height:h}=canvas, rgba=canvas.getContext('2d')!.getImageData(0,0,w,h).data
    for(let y=3;y<h-3;y++) for(let x=3;x<w-3;x++) {
      if(![0,-2,2,-2*w,2*w].every(i=>rgba[4*(y*w+x+i)+3]>0)) continue
      const px=rect.x+(x+.5)*rect.width/w, py=rect.y+(y+.5)*rect.height/h
      if(document.elementFromPoint(px,py)?.getAttribute('data-testid')==='organ-brush-surface')
        return {px,py,x,y}
    }
    throw new Error('No editable interior pixel on the centroid plane')
  })
}

async function verifyRestoredMasks(p:Page,info:TestInfo,file:string,candidate:RenalLesionSummary,
    planeAt:ReturnType<typeof trackRenalPlanes>,color:string){
  const panel=p.getByTestId('organ-mask-panel'), rows=panel.locator('[data-mask-id]')
  const openPanel=()=>p.getByTestId('workspace-organ-masks').click()
  const importFile=async(expected:number)=>{
    const [chooser]=await Promise.all([p.waitForEvent('filechooser'),panel.getByTestId('mask-archive-open').click()])
    expect(await chooser.element().getAttribute('data-testid')).toBe('mask-archive-input')
    const receipt=panel.getByRole('status').filter({hasText:'已追加 1 个蒙版，未覆盖已有蒙版'})
    if(expected===1){
      // Hold delivery of the genuine refreshed slice, not the import response or its transaction.
      const gate=await p.evaluateHandle(()=>{
        const original=window.fetch
        let release!:()=>void, committed=false
        const pending=new Promise<void>(resolve=>{release=resolve})
        const state={held:false,finish:()=>{window.fetch=original;release()}}
        window.fetch=async(...args)=>{
          const response=await original.apply(window,args), path=new URL(response.url).pathname
          if(response.ok && path.endsWith('/segmentation/archive/import')) committed=true
          if(committed && response.ok && path.endsWith('/segmentation/slice')) {state.held=true;await pending}
          return response
        }
        return state
      })
      try {
        await chooser.setFiles(file)
        await expect.poll(()=>gate.evaluate(g=>g.held),{timeout:20000}).toBe(true)
        await expect(panel.getByTestId('mask-archive-open')).toBeDisabled()
        await expect(receipt).toBeHidden()
      } finally {await gate.evaluate(g=>g.finish());await gate.dispose()}
    } else await chooser.setFiles(file)
    await expect(receipt).toBeVisible({timeout:20000})
    await expect(rows).toHaveCount(expected,{timeout:30000})
    const selected=panel.locator('[data-selected="true"]')
    await expect(selected).toHaveCount(1)
    const id=(await selected.getAttribute('data-mask-id'))!
    await expect(p.getByTestId('organ-mask-name-'+id)).toHaveValue('QA archived right cyst')
    await expect(p.getByTestId('organ-mask-color-'+id)).toHaveValue(color)
    await expect(p.getByTestId('organ-mask-visible-'+id)).toBeChecked()
    expect(id).not.toBe(candidate.mask_id)
    return id
  }
  await openPanel()
  await expect(rows).toHaveCount(0)
  const control=await importFile(1)
  const reexport=await saveMaskArchive(p,info,'restored.dvmask')
  const voxels=await inspectSingleMask(file)
  expect(voxels.popcount).toBe(candidate.voxel_count)
  expect(await inspectSingleMask(reexport)).toEqual(voxels)
  await renameMask(p,control,'QA retained layer')
  await maskCommand(p,'style',()=>p.getByTestId('organ-mask-visible-'+control).uncheck())
  const restored=await importFile(2)
  expect(restored).not.toBe(control)
  const planes=[]
  for(const key of ['mpr-ax','mpr-cor','mpr-sag']){
    await expect.poll(async()=>{
      const s=await planeAt(key,{...candidate,mask_id:restored})
      return s && s.distance_mm<=s.thickness_mm/2+.001
    }).toBe(true)
    planes.push(await planeAt(key,{...candidate,mask_id:restored}))
    const overlay=p.locator(`[data-viewport-key="${key}"]`).getByTestId('organ-mask-overlay')
    await expect.poll(()=>overlay.evaluate(el=>{
      const c=el as HTMLCanvasElement
      return c.getContext('2d')!.getImageData(0,0,c.width,c.height).data.some((v,i)=>i%4===3 && v>0)
    })).toBe(true)
  }
  await p.screenshot({path:info.outputPath('restored-mask.png')})
  await panel.getByTestId('organ-mask-edit').click()
  const active=p.locator('[data-active-viewport="true"]'), overlay=active.getByTestId('organ-mask-overlay')
  await expect(active.getByTestId('organ-brush-surface')).toBeVisible()
  await active.getByRole('button',{name:'擦除',exact:true}).click()
  const hit=await editableMaskPixel(overlay)
  const alpha=()=>overlay.evaluate((el,pt)=>(el as HTMLCanvasElement).getContext('2d')!.getImageData(pt.x,pt.y,1,1).data[3],hit)
  const stroke=await maskCommand(p,'stroke',()=>p.mouse.click(hit.px,hit.py))
  expect(stroke.request().postDataJSON()).toMatchObject({mask_id:restored,operation:'erase'})
  await expect.poll(alpha).toBe(0)
  for(const direction of ['undo','redo','undo'] as const){
    await maskCommand(p,direction,()=>active.getByTestId('organ-brush-'+direction).click())
    await expect.poll(async()=>(await alpha())>0).toBe(direction==='undo')
  }
  await active.getByTestId('organ-brush-done').click()
  await openPanel()
  await maskCommand(p,'undo',()=>panel.getByTestId('organ-mask-undo').click())
  await expect(rows).toHaveCount(1)
  await expect(p.getByTestId('organ-mask-select-'+restored)).toHaveCount(0)
  await expect(p.getByTestId('organ-mask-name-'+control)).toHaveValue('QA retained layer')
  await expect(p.getByTestId('organ-mask-visible-'+control)).not.toBeChecked()
  expect(await inspectSingleMask(await saveMaskArchive(p,info,'retained-after-undo.dvmask'))).toEqual(voxels)
  return {control,restored,planes,reexport,voxels}
}

for(const masks of [false,true])
test(masks?'round trips an editable renal mask archive in a fresh numeric workspace':
  'round trips a real applied renal review file in a fresh numeric workspace',async ({page,browser,baseURL,isMobile},info)=>{
  test.skip(process.env.VITE_CLIENT_SLICE_RENDERING!=='1' || !process.env.DICOMVISION_VERIFIED_DERIVED_CT_SHA256)
  const liveRequests=observeAiRequests(page), liveSlice=trackRenalSlices(page)
  const dialog=await openRenal(page,isMobile)
  const [ready]=await Promise.all([page.waitForResponse(async r=>
    /\/api\/v1\/ai\/jobs\/[^/]+$/.test(r.url()) && r.ok() &&
    ['ready','failed','cancelled','discarded'].includes((await r.json()).state),{timeout:160000}),
    dialog.getByTestId('ai-start').click({timeout:60000})])
  const job=await ready.json()
  expect(job.state,JSON.stringify({stage:job.stage,error:job.error})).toBe('ready')
  const [candidate]=job.result_summary.renal_lesions as RenalLesionSummary[]
  await dialog.getByTestId('ai-apply').click()
  const decision=dialog.getByTestId('ai-renal-lesion').getByRole('combobox')
  await decision.selectOption('rejected',{timeout:30000})
  await expect(decision).toHaveValue('rejected')
  await dialog.getByRole('button',{name:'关闭',exact:true}).click()
  await page.getByTestId('workspace-renal-files').click()
  await expect.poll(async()=>(await liveSlice('mpr-ax'))?.source_key.workspace_id).toBe(job.workspace_id)
  const source=(await liveSlice('mpr-ax'))!
  async function download(p:Page,button:string,name:string){
    const [d]=await Promise.all([p.waitForEvent('download'),p.getByTestId(button).click()])
    expect(d.suggestedFilename()).toBe('renal-review.json')
    const path=info.outputPath(name)
    await d.saveAs(path)
    return JSON.parse(await readFile(path,'utf8'))
  }
  const doc=await download(page,'renal-file-save','renal-review.json')
  expect(source.source_fingerprint).toMatch(/^[a-f0-9]{64}$/)
  expect(doc.binding).toStrictEqual({fingerprint:source.source_fingerprint,phaseKey:null})
  expect(doc.selectedId).toBe(job.id)
  const [saved]=doc.runs[0].lesions
  expect(saved).toMatchObject({side:'right',number:1,status:'rejected',center_lps_mm:candidate.center_lps_mm})
  expect(saved.volume_ml).toBeCloseTo(26.62,2)
  expect(saved).not.toHaveProperty('mask_id')
  expect(liveRequests.filter(r=>r==='POST /api/v1/ai/jobs')).toHaveLength(1)
  let archive='',color=''
  if(masks){
    await page.getByRole('dialog',{name:'肾囊肿复核文件'}).getByRole('button',{name:'关闭'}).click()
    await page.getByTestId('workspace-organ-masks').click()
    await page.getByTestId('organ-mask-select-'+candidate.mask_id).click()
    await renameMask(page,candidate.mask_id,'QA archived right cyst')
    color='#38ba79'
    // The OS color chooser isn't exposed to Playwright. Commit through the real input's change handler.
    const swatch=page.getByTestId('organ-mask-color-'+candidate.mask_id)
    await maskCommand(page,'style',()=>swatch.evaluate((input:HTMLInputElement,value)=>{
      input.value=value
      input.dispatchEvent(new Event('change',{bubbles:true}))
    },color))
    await expect(swatch).toHaveValue(color)
    archive=await saveMaskArchive(page,info,'organ-masks.dvmask')
  }
  await page.context().close()

  const fresh=await browser.newContext({baseURL})
  try {
    const p=await fresh.newPage(), paired=trackRenalSlices(p), planeAt=trackRenalPlanes(p,paired)
    const ai=observeAiRequests(p), api:string[]=[]
    p.on('request',r=>{const path=new URL(r.url()).pathname
      if(path.startsWith('/api/')) api.push(r.method()+' '+path)})
    await p.goto('/')
    await p.locator('.app-initial-locale').getByRole('button',{name:/简体中文/}).click()
    const settings=await openLocalAiSettings(p)
    await settings.getByTestId('ct-ai-enabled').uncheck()
    await settings.locator('input[type=password]').fill(process.env.DICOMVISION_E2E_RADIOMICS_TOKEN!)
    await settings.getByTestId('ai-connect').click()
    await expect(settings.locator('input[type=password]')).toHaveValue('')
    await p.getByRole('button',{name:'关闭设置'}).click()
    await p.getByRole('button',{name:'上传 DICOM',exact:true}).click()
    const upload=p.waitForEvent('filechooser')
    await p.getByRole('button',{name:/上传文件夹/}).click()
    await (await upload).setFiles(process.env.DICOMVISION_TEST_KITS23_CASE2!)
    await confirmWebUpload(p)
    await expect(p.getByText('KiTS23 case 00002',{exact:true}).first()).toBeVisible({timeout:60000})
    await p.getByRole('button',{name:'MPR',exact:true}).first().click()
    await expect(p.locator('canvas.viewer-numeric-slice')).toHaveCount(3)
    await expect(p.getByTestId('workspace-automatic')).toBeDisabled()
    await p.getByTestId('workspace-renal-files').click()
    const files=p.getByRole('dialog',{name:'肾囊肿复核文件'})
    await expect(files.getByTestId('renal-file-open')).toBeEnabled({timeout:20000})
    for(const pane of ['mpr-ax','mpr-cor','mpr-sag'])
      await expect.poll(async()=>(await paired(pane))?.source_fingerprint).toBe(doc.binding.fingerprint)
    const reopened=(await paired('mpr-ax'))!
    expect(reopened.source_key.workspace_id).not.toBe(source.source_key.workspace_id)
    expect(reopened.masks).toEqual([])
    const offset=api.length, report=files.getByTestId('renal-file-report')
    async function open(path:string){
      const [chooser]=await Promise.all([p.waitForEvent('filechooser'),files.getByTestId('renal-file-open').click()])
      expect(await chooser.element().getAttribute('data-testid')).toBe('renal-file-input')
      await chooser.setFiles(path)
    }
    const wrong=structuredClone(doc), hex=wrong.binding.fingerprint
    wrong.binding.fingerprint=(hex.startsWith('0')?'1':'0')+hex.slice(1)
    const mismatch=info.outputPath('wrong-fingerprint.json')
    await writeFile(mismatch,JSON.stringify(wrong))
    await open(mismatch)
    await expect(files.getByRole('status')).toContainText('不匹配')
    await expect(report).toHaveCount(0)
    await open(info.outputPath('renal-review.json'))
    await expect(files.getByRole('status')).toHaveText('已打开复核文件。')
    await expect(report.getByTestId('renal-file-run')).toHaveValue(job.id)
    const row=report.locator('tbody tr')
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('右肾 #1')
    await expect(row).toContainText('26.62')
    await expect(row.getByRole('combobox')).toHaveValue('rejected')
    await expect(files.getByTestId('renal-file-save')).toBeDisabled()
    await expect(p.getByTestId('ai-renal-edit')).toHaveCount(0)
    await files.screenshot({path:info.outputPath('reopened.png')})
    expect(await download(p,'renal-file-resave','resaved.json')).toEqual(doc)
    const fileRequests=api.slice(offset)
    expect(fileRequests).toEqual([])
    const workspace=reopened.source_key.workspace_id, planes=[]
    await row.getByRole('radio').check()
    const begin=api.length
    const before=await planeAt('mpr-ax',candidate,workspace)
    expect(before!.distance_mm).toBeGreaterThan(before!.thickness_mm/2)
    await report.getByTestId('renal-file-locate').click()
    for(const [key,axis] of [['mpr-ax',2],['mpr-cor',1],['mpr-sag',0]] as const){
      await expect.poll(async()=>{
        const plane=await planeAt(key,candidate,workspace)
        return plane && Math.abs(plane.normal[axis])/Math.hypot(...plane.normal)>.99 &&
          plane.distance_mm<=plane.thickness_mm/2+.001
      },{timeout:15000}).toBe(true)
      planes.push(await planeAt(key,candidate,workspace))
    }
    await expect(p.getByTestId('organ-brush-surface')).toHaveCount(0)
    await expect(files).not.toBeVisible()
    await p.screenshot({path:info.outputPath('located-centroid.png')})
    expect(ai).toEqual([])
    const navigation=api.slice(begin)
    expect(navigation.filter(s=>s.includes('/segmentation/') && !/\/segmentation\/(slice$|masks\/)/.test(s))).toEqual([])
    await writeFile(info.outputPath('archive-evidence.json'),JSON.stringify({source:source.source_key,
      reopened:reopened.source_key,fingerprint:source.source_fingerprint,run:doc.selectedId,saved,
      fileRequests,navigation,ai,before,planes},null,2))
    if(masks){
      const result=await verifyRestoredMasks(p,info,archive,candidate,planeAt,color)
      expect(ai).toEqual([])
      await writeFile(info.outputPath('mask-evidence.json'),JSON.stringify({
        live:source.source_key,fresh:reopened.source_key,originalId:candidate.mask_id,...result,color,ai
      },null,2))
    }
  } finally {await fresh.close()}
})

test('reviews and edits the full-field right renal cyst on the verified KiTS23 CT', async ({page,isMobile},info) => {
  test.skip(!process.env.DICOMVISION_VERIFIED_DERIVED_CT_SHA256)
  const requests = observeAiRequests(page)
  const planeAt = trackRenalPlanes(page)
  const dialog=await openRenal(page,isMobile)
  const start=dialog.getByTestId('ai-start')
  await expect(start).toBeEnabled({timeout:60000})
  const [ready] = await Promise.all([page.waitForResponse(async response =>
    /\/api\/v1\/ai\/jobs\/[^/]+$/.test(response.url()) && response.ok() &&
    (await response.json()).state === 'ready', {timeout:160000}), start.click()])
  const [candidate]: RenalLesionSummary[] = (await ready.json()).result_summary.renal_lesions
  const row=dialog.getByTestId('ai-renal-lesion')
  await expect(row).toHaveCount(1,{timeout:160000})
  await expect(row).toContainText('右肾')
  await expect(row).toContainText('26.62')
  await dialog.getByTestId('ai-apply').click()
  await expect(row.locator('select')).toBeEnabled({timeout:30000})
  await row.locator('select').selectOption('accepted')
  await expect(dialog.getByTestId('ai-renal-edit')).toBeEnabled({timeout:30000})
  await dialog.screenshot({path:info.outputPath('renal-review.png')})
  await dialog.getByTestId('ai-renal-edit').click()
  const active=page.locator('[data-active-viewport="true"]')
  await expect(active.getByTestId('organ-brush-surface')).toBeVisible({timeout:15000})
  await expect(page.getByTestId('organ-mask-overlay')).toHaveCount(3)
  // Inspect the rendered binary overlay on all three centroid planes, not only the dialog.
  for (const layer of await page.getByTestId('organ-mask-overlay').all()) {
    await expect.poll(()=>layer.evaluate(node=>{
      const canvas=node as HTMLCanvasElement
      const pixels=canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height).data
      let colored=0;for(let i=3;i<pixels.length;i+=4) if(pixels[i]) colored++
      return colored
    })).toBeGreaterThan(4)
  }
  await page.screenshot({path:info.outputPath('renal-location.png')})
  async function eraseAndUndo() {
    const overlay=active.getByTestId('organ-mask-overlay')
    const hit=await editableMaskPixel(overlay)
    const alpha=()=>overlay.evaluate((node,{x,y})=>(node as HTMLCanvasElement)
      .getContext('2d')!.getImageData(x,y,1,1).data[3],hit)
    await active.getByRole('button',{name:'擦除',exact:true}).click()
    const [stroke]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/segmentation/stroke')),
      page.mouse.click(hit.px,hit.py)])
    expect(stroke.status()).toBe(200)
    expect(stroke.request().postDataJSON()).toMatchObject({mask_id:candidate.mask_id,operation:'erase'})
    await expect.poll(alpha).toBe(0)
    const [undo] = await Promise.all([page.waitForResponse(r => r.url().endsWith('/segmentation/undo')),
      active.getByTestId('organ-brush-undo').click()])
    expect(undo.status()).toBe(200)
    await expect.poll(alpha).toBeGreaterThan(0)
    await active.getByTestId('organ-brush-done').click()
    return {stroke:stroke.status(),undo:undo.status()}
  }
  await eraseAndUndo()
  const activeKey = (await active.getAttribute('data-viewport-key'))!
  await active.getByTestId('organ-mask-overlay').hover({force:true})
  await page.mouse.wheel(0,120)
  await expect.poll(async () => {
    const plane = await planeAt(activeKey,candidate)
    return plane && plane.distance_mm > plane.thickness_mm/2
  }).toBe(true)
  await page.getByTestId('workspace-automatic').click()
  await expect(dialog.getByTestId('ai-renal-lesion').locator('select')).toHaveValue('accepted')
  await dialog.getByRole('button',{name:'关闭',exact:true}).click()
  const settings = await openLocalAiSettings(page)
  const beforeOff = requests.length
  await settings.getByTestId('ct-ai-enabled').uncheck()
  await page.getByRole('button',{name:'关闭设置'}).click()
  await expect(page.getByTestId('workspace-automatic')).toBeDisabled()
  const reportButton = page.getByTestId('workspace-renal-report')
  await reportButton.click()
  const report = page.getByRole('dialog',{name:'肾囊肿报告'})
  const lesion = report.getByTestId('ai-renal-lesion')
  await expect(lesion).toHaveCount(1)
  await expect(lesion).toContainText('右肾')
  await expect(lesion).toContainText('26.62')
  await expect(lesion.locator('select')).toHaveValue('accepted')
  await expect(report.getByTestId('ai-start')).toHaveCount(0)
  await lesion.locator('select').selectOption('rejected')
  await report.getByRole('button',{name:'关闭',exact:true}).click()
  await reportButton.click()
  await expect(lesion.locator('select')).toHaveValue('rejected')
  await report.screenshot({path:info.outputPath('renal-report-ct-ai-off.png')})
  const beforeLocate = await planeAt(activeKey,candidate)
  expect(beforeLocate!.distance_mm).toBeGreaterThan(beforeLocate!.thickness_mm/2)
  await report.getByTestId('ai-renal-locate').click({timeout:15000})
  await expect(report).not.toBeVisible()
  const planes = []
  for (const [key,axis] of [['mpr-ax',2],['mpr-cor',1],['mpr-sag',0]] as const) {
    await expect.poll(async () => {
      const p = await planeAt(key,candidate)
      return p && Math.abs(p.normal[axis])/Math.hypot(...p.normal) > .99 && p.distance_mm <= p.thickness_mm/2+.001
    },{message:`Confirmed ${key} plane must intersect the renal centroid`,timeout:15000}).toBe(true)
    planes.push(await planeAt(key,candidate))
  }
  await expect(active.getByTestId('organ-brush-surface')).toHaveCount(0)
  const mode = process.env.VITE_CLIENT_SLICE_RENDERING
  if (mode === '1' || mode === '0') {
    await expect(active.locator(mode === '1' ? 'canvas.viewer-numeric-slice' : 'img.viewer-image')).toBeVisible()
  }
  const baseRenderer = await active.getByTestId('organ-mask-overlay').getAttribute('data-base-renderer')
  await page.screenshot({path:info.outputPath('renal-located-ct-ai-off.png')})
  await reportButton.click()
  await report.getByTestId('ai-renal-edit').click({timeout:15000})
  await expect(report).not.toBeVisible()
  await expect(active.getByTestId('organ-brush-surface')).toBeVisible()
  await page.screenshot({path:info.outputPath('renal-brush-ct-ai-off.png')})
  const edits = await eraseAndUndo()
  await expect(page.getByTestId('workspace-automatic')).toBeDisabled()
  expect(requests.slice(beforeOff)).toEqual([])
  expect(requests.filter(r => r === 'POST /api/v1/ai/jobs')).toHaveLength(1)
  await writeFile(info.outputPath('off-mask-evidence.json'),JSON.stringify({
    baseRenderer, center_lps_mm:candidate.center_lps_mm, beforeLocate, planes, edits, ai_requests_while_off:requests.slice(beforeOff)
  },null,2))

  const firstId = (await ready.json()).id
  const environment = await openLocalAiSettings(page)
  await environment.getByTestId('ct-ai-enabled').check()
  await page.getByRole('button',{name:'关闭设置'}).click()
  await page.getByTestId('workspace-automatic').click()
  await expect(start).toBeEnabled({timeout:30000})
  const [next] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/ai/jobs') && r.request().method() === 'POST'), start.click()
  ])
  expect((await next.json()).id).not.toBe(firstId)
  const picker = dialog.getByTestId('renal-history-select')
  await picker.selectOption(firstId)
  const history = dialog.getByTestId('renal-history-report')
  await expect(history).toContainText('已拒绝')
  await expect(history).toContainText('26.62')
  await expect(dialog.getByTestId('ai-renal-edit')).toHaveCount(0)
  await expect(start).toHaveCount(0)
  await dialog.screenshot({path:info.outputPath('renal-history.png')})
  await picker.selectOption('')
  await dialog.getByRole('button',{name:'取消任务'}).click()
  await expect(dialog.locator('.ai-result')).toContainText('已取消',{timeout:30000})
  expect(requests.filter(r => r === 'POST /api/v1/ai/jobs')).toHaveLength(2)
})
