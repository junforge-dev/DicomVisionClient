import {expect,it} from 'vitest'
import {readRampDocument} from './rampDocument'

const fp='f'.repeat(64)
const record={id:1,corners:[[0,0],[7,0]],direction:'x',requestedMethod:'half_height',method:'half_height',
  spacingMm:.5,angleDegrees:45,background:4,profile:[0,0,2,4,4,2,0,0],fittedProfile:null,
  pixelBounds:[0,0,7,0],sampleCount:8,fwhmMm:1.5,thicknessMm:1.5,warnings:[],
  algorithmVersion:'ramp-v1',computedAt:'2026-11-23T01:23:45.600Z'}
const document=(...entries:unknown[])=>JSON.stringify({format:'DicomVision.ramp',version:1,
  frames:[{index:1,fingerprint:fp,selected:1,entries}]})
it('accepts historical results and preserves a nonmeasurable width as null',()=>{
  const missing={...record,id:2,requestedMethod:'gaussian',fwhmMm:null,thicknessMm:null,warnings:['missing-crossing']}
  expect(readRampDocument(document(record,missing)).frames[0].entries).toEqual([record,missing])
})
it.each([{angleDegrees:0},{sampleCount:7},{direction:'z'},{warnings:['other']},{profile:[1]},
  {pixelBounds:[0,0,8,0]},{corners:[[1,0],[7,0]]},{thicknessMm:30},{computedAt:'yesterday'}])(
  'rejects inconsistent record %o',patch=>expect(()=>readRampDocument(document({...record,...patch}))).toThrow())
it('rejects duplicate ROI ids',()=>expect(()=>readRampDocument(document(record,record))).toThrow())
