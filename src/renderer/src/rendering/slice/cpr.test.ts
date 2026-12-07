import { expect, it, vi } from 'vitest'
import { confirmedCprPlanes, createCprChannel, type CprQuery } from './cpr'
import type { SliceFrame } from './protocol'
import type { SliceViewport } from './runtime'

const base: CprQuery = {
  viewId: 'ax', dataVersion: 'source', pathId: 'a', pathRevision: 1,
  points: [[1,2,3], [2,3,4]], sectionColumn: 0
}
function frame(query: CprQuery, id: string, gen: number): SliceFrame {
  const identity = [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]] as const
  return { header: { protocol: 'slice-v1', byteOrder: 'little', viewId: query.viewId, dataVersion: query.dataVersion,
    requestId: id, generation: gen, frameId: 'f', layers: [], geometry: {width: 1, height: 1, spacing: [1,1],
      frameOfReferenceUid: 'ref', pixelToPatient: identity, patientToPixel: identity},
    metadata: { cpr: { pathId: query.pathId, pathRevision: query.pathRevision, sectionColumn: 0, distanceMm: 0 } } },
    layers: [], byteLength: 4 }
}

it('coalesces edits and never presents an older CPR', async () => {
  const present = vi.fn(), fail = vi.fn()
  let resolve!: () => void
  const fetch = vi.fn(async (q: CprQuery, id: string, gen: number) => {
    if (gen === 1) await new Promise<void>(r => { resolve = r })
    return frame(q, id, gen)
  })
  const channel = createCprChannel(present, fail, fetch)
  for (const rev of [1,2,3]) channel.request({...base, pathRevision: rev})
  resolve()
  await vi.waitFor(() => expect(present).toHaveBeenCalledTimes(1))
  expect(present.mock.calls[0][0].header.generation).toBe(3)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(fail).not.toHaveBeenCalled()
})

it('never opens a single-plane or mixed-generation CPR workspace when frames arrive out of order',()=>{
  const sources={'mpr-ax':'slice:ax:1','mpr-cor':'slice:cor:1','mpr-sag':'slice:sag:1'}
  const lookup=new Map<string,SliceViewport>()
  for(const key of ['mpr-cor','mpr-sag','mpr-ax'] as const){
    const id=sources[key].split(':')[1]
    lookup.set(id,{source:sources[key],frame:frame({...base,viewId:id},id,1)} as SliceViewport)
    expect(confirmedCprPlanes(sources,v=>lookup.get(v)).length).toBe(lookup.size===3?3:0)
  }
  lookup.get('cor')!.frame.header.dataVersion='other'
  expect(confirmedCprPlanes(sources,v=>lookup.get(v))).toEqual([])
})

it('rejects a valid binary response from the wrong source', async () => {
  const present = vi.fn(), fail = vi.fn()
  const channel = createCprChannel(present, fail, async (q,id,g) => frame({...q, dataVersion: 'old'},id,g))
  channel.request(base)
  await vi.waitFor(() => expect(fail).toHaveBeenCalledOnce())
  expect(present).not.toHaveBeenCalled()
})
