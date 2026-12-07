import {afterEach,expect,it,vi} from 'vitest'
import {mergeWorkspacePlanes,type WorkspacePlane} from './cprWorkspaceFile'
import {measurementSeriesKey} from './measurementStorage'
import type {SliceHeader} from './protocol'
const h={dataVersion:'v',geometry:{frameOfReferenceUid:'frame'},metadata:{studyInstanceUid:'study',seriesInstanceUid:'series'}} as SliceHeader
function plane(role:'source'|'secondary'):WorkspacePlane{
  const pose={center:[0,0,0],row:[0,1,0],col:[1,0,0],normal:[0,0,1],width:4,height:4,spacingRow:1,spacingCol:1} as WorkspacePlane['pose']
  return {role,key:'verified-'+role,pose,vectors:[{id:'line',points:[[0,0,0],[1,1,0]],tool:'line'}]}
}
const store=(role:string)=>measurementSeriesKey({...h,metadata:{...h.metadata,viewType:'CPR:'+role}})!
afterEach(()=>{vi.restoreAllMocks();localStorage.clear()})
it('merges independent panes idempotently without overwriting local edits',()=>{
  const a=plane('source'),b=plane('secondary')
  mergeWorkspacePlanes([a,b],h);mergeWorkspacePlanes([a,b],h)
  expect(JSON.parse(localStorage.getItem(store('source'))!).records).toHaveLength(1)
  const before=[localStorage.getItem(store('source')),localStorage.getItem(store('secondary'))]
  a.vectors.push({...a.vectors[0],id:'new'})
  b.vectors[0].points=[[0,0,0],[2,2,0]]
  expect(()=>mergeWorkspacePlanes([a,b],h)).toThrow(/conflicts/)
  expect([localStorage.getItem(store('source')),localStorage.getItem(store('secondary'))]).toEqual(before)
})
it('rolls back an earlier pane when the next write hits quota',()=>{
  const a=plane('source'),b=plane('secondary')
  mergeWorkspacePlanes([a],h)
  const before=localStorage.getItem(store('source')),set=Storage.prototype.setItem
  vi.spyOn(Storage.prototype,'setItem').mockImplementation(function(this:Storage,k,v){
    if(k===store('secondary'))throw new DOMException('quota','QuotaExceededError')
    set.call(this,k,v)
  })
  a.vectors.push({...a.vectors[0],id:'another'})
  expect(()=>mergeWorkspacePlanes([a,b],h)).toThrow(/quota/)
  expect(localStorage.getItem(store('source'))).toBe(before)
  expect(localStorage.getItem(store('secondary'))).toBeNull()
})
