import {beforeEach,describe,expect,it} from 'vitest'
import {forgetWaterSnapshot,readWaterSnapshot,waterSnapshotKey,writeWaterSnapshot,type WaterSnapshot} from './waterSnapshotStore'

const fp = 'a'.repeat(64), key = waterSnapshotKey(fp)
const geometry = {waterDiameterMm:8,noiseDiameterMm:null,edgeClearanceMm:0}
const layout:WaterSnapshot = {geometry,selected:'noise',placements:[
  {id:'noise',center:[10.5,20],diameterMm:20},{id:'center',center:[10,20],diameterMm:8}]}
beforeEach(()=>localStorage.clear())
describe('source-bound water QA snapshots',()=>{
  it('isolates water and air records; stores only placement, settings and selection',()=>{
    localStorage.setItem('dicomvision:qa-air:v1:'+fp,'untouched')
    writeWaterSnapshot(fp,layout)
    expect(readWaterSnapshot(fp)).toEqual({state:'ready',layout:{...layout,placements:[...layout.placements].reverse()}})
    expect(readWaterSnapshot('b'.repeat(64)).state).toBe('absent')
    forgetWaterSnapshot(fp)
    expect(localStorage.getItem('dicomvision:qa-air:v1:'+fp)).toBe('untouched')
    expect(readWaterSnapshot(fp).state).toBe('absent')
  })
  it('refuses malformed records rather than silently using automatic geometry or zero',()=>{
    writeWaterSnapshot(fp,layout)
    const valid = JSON.parse(localStorage.getItem(key)!)
    for (const change of [{version:2},{fingerprint:'b'.repeat(64)},{selected:'right'},{placements:[]},
      {placements:[layout.placements[0],layout.placements[0]]},{placements:[{...layout.placements[0],center:[null,2]}]},
      {geometry:{...geometry,edgeClearanceMm:101}},{geometry:{...geometry,waterDiameterMm:0}}]) {
      const raw = JSON.stringify({...valid,...change})
      localStorage.setItem(key,raw)
      expect(readWaterSnapshot(fp).state).toBe('invalid')
      expect(localStorage.getItem(key)).toBe(raw)
    }
  })
})
