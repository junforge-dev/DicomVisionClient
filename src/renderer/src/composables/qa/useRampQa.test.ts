import { mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import type { RampRequest, RampResponse } from '@shared/generated/backendApi'
import type { ViewerTabItem } from '../../types/viewer'
import type {RampSourceResponse} from '@shared/generated/backendApi'
import { provideRampQa } from './useRampQa'

const post=vi.hoisted(()=>vi.fn())
vi.mock('../../services/typedApi',()=>({postApi:post}))
vi.mock('../../rendering/slice/runtime',()=>({getSliceViewport:()=>undefined}))

it('retains last confirmed ROI if a second edit fails and the first reply is late', async()=>{
  const sourceSlice={seriesId:'series',index:0,sopInstanceUid:'slice'}
  const tab=ref({viewId:'view',viewType:'Stack',seriesId:'series',
    mtfPlane:{sliceIndex:0,sopInstanceUid:'slice'}} as ViewerTabItem)
  let qa!:ReturnType<typeof provideRampQa>
  const wrapper=mount(defineComponent({setup(){
    qa=provideRampQa(tab,()=>[tab.value])
    return ()=>null
  }}))
  try {
    const original:RampRequest['pixelCorners']=[[2,3],[30,40]]
    const response={sourceSlice,direction:'x',requestedMethod:'half_height',angleDegrees:23,fwhmMm:3} as RampResponse
    post.mockResolvedValueOnce(response)
    await qa.draw(original)
    const id=qa.entry.value!.id
    let resolveLate!:(r:RampResponse)=>void
    post.mockImplementationOnce(()=>new Promise(resolve=>{resolveLate=resolve}))
    const late=qa.edit(id,[[4,4],[24,25]])
    post.mockRejectedValueOnce(new Error('Invalid profile'))
    await qa.edit(id,[[1,1],[2,2]])
    resolveLate({...response,fwhmMm:6})
    await late
    expect(qa.entry.value?.request.pixelCorners).toEqual(original)
    expect(qa.entry.value?.result?.fwhmMm).toBe(3)
    expect(qa.entry.value?.error).toBe('Invalid profile')
  } finally { wrapper.unmount() }
})

it('does not apply a file after the user removed a result while its source was being checked',async()=>{
  const tab=ref({viewId:'view',viewType:'Stack',seriesId:'series',
    mtfPlane:{sliceIndex:0,sopInstanceUid:'slice'}} as ViewerTabItem)
  let qa!:ReturnType<typeof provideRampQa>
  const wrapper=mount(defineComponent({setup(){
    qa=provideRampQa(tab,()=>[tab.value]);return ()=>null
  }}))
  try {
    const sourceSlice={seriesId:'series',index:0,sopInstanceUid:'slice'}
    const sourceFingerprint='f'.repeat(64)
    post.mockResolvedValueOnce({direction:'x',method:'half_height',requestedMethod:'half_height',spacingMm:.2,
      angleDegrees:23,background:0,profile:[0,0,1,5,5,1,0,0],fittedProfile:null,
      fwhmMm:.4,thicknessMm:.4*Math.tan(23*Math.PI/180),warnings:[],sourceSlice,pixelBounds:[0,0,7,0],
      sampleCount:8,sourceFingerprint,algorithmVersion:'ramp-v1',computedAt:'2026-11-23T00:00:00Z'} satisfies RampResponse)
    await qa.draw([[0,0],[7,0]])
    const text=qa.documentText()
    let release!:(v:RampSourceResponse)=>void
    post.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve}))
    const restoring=qa.prepareRestore()({text:async()=>text,size:text.length} as File)
    await vi.waitFor(()=>expect(release).toBeTypeOf('function'))
    qa.remove()
    release({sourceSlice,fingerprint:sourceFingerprint,width:8,height:1,spacingXyMm:[.2,.6]})
    await expect(restoring).rejects.toThrow('changed')
    expect(qa.frame.value?.entries).toEqual([])
  } finally {wrapper.unmount()}
})
