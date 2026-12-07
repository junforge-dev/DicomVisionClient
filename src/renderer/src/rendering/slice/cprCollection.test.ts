import { expect, it } from 'vitest'
import { encodeCollection, readCollection, savedColumn } from './cprCollection'
import { encodePath } from './cprDocument'
import type { CprDraft } from './cpr'

const identity={seriesUid:'1',frameOfReferenceUid:'2',fingerprint:'a'.repeat(64)}
const make=(id:string,width:number):CprDraft=>({query:{viewId:'temporary',dataVersion:'runtime',
  pathId:id,pathRevision:2,points:[[0,0,0],[3,4,0]],widthMm:width},plane:'mpr-ax',column:3})
const items=[{name:'Left',draft:make('a',12)},{name:'Right',draft:make('b',20)}]
it('round trips pane-scoped history choices without silently degrading them to live planes',()=>{
  const key=JSON.stringify(['c'.repeat(64),'CPR:section','a',1,3,1.5,4,4,[],[]])
  const file=JSON.parse(encodeCollection(identity,items,'a',40,undefined,{results:true,ratio:.6},{section:key}))
  expect(file.version).toBe(6)
  expect(readCollection(JSON.stringify(file),identity)).toMatchObject({history:{section:key},layout:{results:true,ratio:.6}})
  expect(()=>readCollection(JSON.stringify({...file,version:4}),identity)).toThrow()
  for(const history of [undefined,{},null,{source:key},{bad:key},{section:'x'.repeat(8192)}]){
    expect(()=>readCollection(JSON.stringify({...file,history}),identity)).toThrow()
  }
})
it('restores a result split as workspace presentation, rejecting invalid saved ratios',()=>{
  const secondary={plane:'mpr-cor',center:[0,0,0]} as const
  const layout={results:true,ratio:.72}
  const text=encodeCollection(identity,items,'a',40,secondary,layout)
  const file=JSON.parse(text)
  expect(readCollection(text,identity).layout).toEqual(layout)
  expect(file.paths[0]).not.toHaveProperty('layout')
  for(const invalid of [null,{results:'true',ratio:.5},{results:true,ratio:.01},{results:true,ratio:1}]){
    expect(()=>readCollection(JSON.stringify({...file,layout:invalid}),identity)).toThrow()
  }
  delete file.layout
  expect(readCollection(JSON.stringify(file),identity).layout).toEqual({results:false,ratio:2/3})
})
it('round trips two independent reference centers even on the same plane',()=>{
  const a=make('primary',40)
  a.referenceCenters={'mpr-ax':[1,2,3]}
  const b={plane:'mpr-ax',center:[1,2,7]} as const
  const file=encodeCollection(identity,[{name:'Path',draft:a}],'primary',40,b)
  const doc=JSON.parse(file)
  expect(doc.version).toBe(5)
  expect(readCollection(file,identity)).toMatchObject({secondary:b,paths:[{referenceCenters:a.referenceCenters}]})
  for(const secondary of [undefined,null,{...b,plane:'mpr-any'},{...b,center:[1,null,7]}]){
    expect(()=>readCollection(JSON.stringify({...doc,secondary}),identity)).toThrow()
  }
})
it('preserves named paths and their individual parameters without transport identifiers',()=>{
  const text=encodeCollection(identity,items,'b')
  expect(text).not.toMatch(/temporary|runtime/)
  const saved=readCollection(text,identity)
  expect(saved.selected).toBe('b')
  expect(saved.paths.map(p=>[p.name,p.pathId,p.widthMm,p.distanceMm])).toEqual([['Left','a',12,1.5],['Right','b',20,1.5]])
})
it('rejects the whole collection for duplicate IDs, an invalid inactive path, or a missing selection',()=>{
  const data=JSON.parse(encodeCollection(identity,items,'a'))
  for(const bad of [{...data,selected:'missing'},{...data,paths:[data.paths[0],data.paths[0]]},
    {...data,paths:[data.paths[0],{...data.paths[1],points:[[5,4,3]]}]}]) {
    expect(()=>readCollection(JSON.stringify(bad),identity)).toThrow()
  }
})
it('opens a legacy unnamed single path',()=>{
  const file=encodePath(identity,make('old',12),1.5)
  expect(readCollection(file,identity)).toMatchObject({selected:'old',paths:[{pathId:'old',distanceMm:1.5}]})
})
it('keeps independent cross-section width in the workspace, not on a path',()=>{
  for(const set of [[items[0]],items]) {
    const text=encodeCollection(identity,set,'a',36)
    const doc=JSON.parse(text)
    expect(doc.version).toBe(4)
    expect(doc.crossWidthMm).toBe(36)
    expect(doc.paths.every((p:object)=>!('crossWidthMm' in p))).toBe(true)
    expect(readCollection(text,identity)).toMatchObject({selected:'a',crossWidthMm:36})
    for(const crossWidthMm of [0,-3,501,'36',null,undefined]) {
      expect(()=>readCollection(JSON.stringify({...doc,crossWidthMm}),identity)).toThrow()
    }
  }
  expect(readCollection(encodeCollection(identity,items,'b'),identity).crossWidthMm).toBe(20)
  expect(readCollection(encodePath(identity,items[0].draft,1),identity).crossWidthMm).toBe(12)
})
it('round trips each sampling grid and its physical station without misleading older readers',()=>{
  const custom=make('sampled',14)
  custom.query.stepMm=1.4
  custom.query.angleRadians=Math.PI/3
  for(const paths of [[{name:'custom',draft:custom}], [...items,{name:'custom',draft:custom}]]) {
    const text=encodeCollection(identity,paths,'sampled')
    expect(JSON.parse(text).version).toBe(3)
    const restored=readCollection(text,identity).paths.at(-1)!
    expect(restored).toMatchObject({stepMm:1.4,angleRadians:Math.PI/3,distanceMm:3.75})
    expect(savedColumn(restored)).toBe(3)
  }
  expect(JSON.parse(encodeCollection(identity,items,'a')).version).toBe(2)
})
it('refuses invalid grid settings and paths over the sample budget',()=>{
  const base=JSON.parse(encodePath(identity,make('a',10),1))
  for(const fields of [{stepMm:.049},{stepMm:11},{stepMm:'1'},{angleRadians:null},
    {stepMm:.05,points:[[0,0,0],[210,0,0]]}]) {
    expect(()=>readCollection(JSON.stringify({...base,version:3,stepMm:.5,angleRadians:0,...fields}),identity)).toThrow()
  }
})
it('bounds path counts and refuses to save an inconsistent selection',()=>{
  const full=Array.from({length:64},(_,i)=>({name:String(i),draft:make(String(i),20)}))
  expect(readCollection(encodeCollection(identity,full,'63'),identity).paths).toHaveLength(64)
  for(const invalid of [[], [...full,{name:'65',draft:make('64',8)}], [full[0],full[0]]]) {
    expect(()=>encodeCollection(identity,invalid,'0')).toThrow()
  }
  expect(()=>encodeCollection(identity,full,'absent')).toThrow()
})
