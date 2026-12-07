import { expect, it } from 'vitest'
import { arcLength, clampInterval, markEndpoint } from './cprInterval'
import { encodeCollection, readCollection } from './cprCollection'
import type { CprDraft } from './cpr'

const points = [[0,0,0],[3,0,0],[3,4,0]] as const
const source = {seriesUid:'s',frameOfReferenceUid:null,fingerprint:'a'.repeat(64)}
const draft: CprDraft = {query:{viewId:'v',dataVersion:'d',pathId:'one',pathRevision:1,points},plane:'mpr-ax',column:4}

it('measures arc distance rather than the chord and permits coincident marks',()=>{
  const length=arcLength(points)
  expect(length).toBe(7)
  expect(markEndpoint(undefined,'end',7,length)).toEqual([0,7])
  expect(markEndpoint([0,4],'start',5,length)).toEqual([5,5])
  expect(markEndpoint([4,7],'end',2,length)).toEqual([2,2])
  expect(markEndpoint(undefined,'start',0,length)).toEqual([0,0])
  expect(()=>markEndpoint(undefined,'end',7.1,length)).toThrow()
  expect(()=>markEndpoint(undefined,'start',NaN,length)).toThrow()
})
it('clamps endpoints on shortening but does not create a mark on an unmarked path',()=>{
  expect(clampInterval([2,6],4)).toEqual([2,4])
  expect(clampInterval([2,6],1)).toEqual([1,1])
  expect(clampInterval(undefined,1)).toBeUndefined()
})
it('round-trips a separate interval per path and rejects invalid inactive intervals',()=>{
  const text=encodeCollection(source,[
    {name:'A',draft:{...draft,intervalMm:[2,6]}},
    {name:'B',draft:{...draft,query:{...draft.query,pathId:'two'}}}
  ],'two')
  expect(readCollection(text,source).paths.map(p=>p.intervalMm)).toEqual([[2,6],undefined])
  for(const invalid of [[3,2],[-1,1],[1,7.1],['1',2],[1],null]) {
    const doc=JSON.parse(text)
    doc.paths[0].intervalMm=invalid
    expect(()=>readCollection(JSON.stringify(doc),source)).toThrow()
  }
})
