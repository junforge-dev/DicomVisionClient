import {expect,it} from 'vitest'
import type {ViewerMtfItem} from '../../types/viewer'
import {presentMtf} from './mtfPresentation'

const item:ViewerMtfItem={mtfId:'a',viewportKey:'single',points:[],status:'ready',
  curve:[{frequency:0,value:1}],curveW:[{frequency:0,value:1},{frequency:1,value:.02}],
  curveH:[{frequency:0,value:1},{frequency:.6,value:.2}],
  metrics:{unit:'lp/mm',mtf50:.4,mtf10:.7,mtf50W:.411,mtf10W:.8,mtf50H:.3,mtf10H:null,
    nyquistW:1,nyquistH:.6,fwhmW:.77,fwhmH:.89,peakValue:100,sampleCount:400}}

it('anchors each model to its own measured crossing, preserves widths and restores the measured object',()=>{
  const copy=structuredClone(item), result=presentMtf(item,true,true)!
  const f50=.8*Math.sqrt(Math.log(2)/Math.log(10))*10
  expect(result.metrics!.mtf50W).toBeCloseTo(f50,12)
  expect(result.curveW!.map(p=>p.frequency)).toEqual([0,result.metrics!.mtf50W,8,10])
  expect(result.curveW![1].value).toBeCloseTo(.5,12)
  expect(result.curveW![2].value).toBeCloseTo(.1,12)
  expect(result.curveH).toEqual([])
  expect(result.metrics).toMatchObject({mtf50H:null,mtf50:null,mtf10:null,fwhmW:.77,unit:'lp/cm'})
  expect(item).toEqual(copy)
  expect(presentMtf(item,false,false)).toBe(item)
})

it('does not convert pixel units or model a withheld, out-of-band or unstable anchor',()=>{
  const warnings=[{code:'unstable-dc-fallback',message:'low confidence'}]
  expect(presentMtf({...item,qualityWarnings:warnings},true,false)!.curveW).toEqual([])
  for(const mtf10W of [null,0,NaN,1.5]){
    const model=presentMtf({...item,metrics:{...item.metrics!,unit:'lp/pixel',mtf10W}},true,true)!
    expect(model.metrics?.unit).toBe('lp/pixel')
    expect(model.metrics?.mtf50W).toBeNull()
  }
  expect(presentMtf(item,false,true)!.metrics).toMatchObject({mtf50:4,nyquistH:6,fwhmW:.77})
})
