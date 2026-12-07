import {expect,it} from 'vitest'
import type {PathEditState} from './cprCollection'
import {useCprPathEdits} from './useCprPathEdits'

function setup(){
  let state:PathEditState={query:{viewId:'ax',dataVersion:'v',pathId:'p',pathRevision:2,points:[[1,2,3],[2,3,4]]},
    plane:'mpr-ax',column:0,name:'0',order:['p'],others:[]}
  const read=()=>state,restore=(s:PathEditState)=>{state=s}
  return {h:useCprPathEdits(read,restore),read,restore}
}
it('caps history at 100 edits and keeps redo across navigation and identical edits',()=>{
  const {h,read,restore}=setup()
  for(let i=1;i<=105;i++)h.change(()=>restore({...read(),name:String(i)}))
  expect(h.undoSteps.value.length).toBe(100)
  for(let i=0;i<100;i++)h.replay(false)
  expect(read().name).toBe('5')
  h.change(()=>restore({...read(),column:6}))
  expect(h.redoSteps.value.length).toBe(100)
  const reopened=useCprPathEdits(read,restore,h.snapshot())
  reopened.replay(true);expect(read().name).toBe('6')
  reopened.change(()=>restore({...read(),name:'branch'}));expect(reopened.redoSteps.value).toHaveLength(0)
})
it('restores the measured revision after a drag with zero net displacement',()=>{
  const {h,read,restore}=setup()
  h.beginGesture()
  const q=read().query
  restore({...read(),query:{...q,pathRevision:h.nextRevision('p',2),points:q.points.map(p=>[...p])}})
  h.endGesture()
  expect(read().query.pathRevision).toBe(2)
  expect(h.undoSteps.value).toHaveLength(0)
  expect(h.nextRevision('p',2)).toBe(4)
})
