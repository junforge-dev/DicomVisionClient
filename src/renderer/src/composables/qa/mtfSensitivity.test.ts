import {expect,it} from 'vitest'
import {maximumChange,sensitivityFrequency} from './mtfSensitivity'
import type {MtfSensitivityRow} from '@shared/generated/backendApi'

const rows:MtfSensitivityRow[]=[
  {variant:'baseline110',w:{mtf50:1,mtf10:2},h:{mtf10:null}},
  {variant:'window100',w:{mtf50:.1,mtf10:2.8},h:{mtf10:1}},
  {variant:'background55',w:{error:'background'},h:{error:'spectrum'}}
]
it('derives equivalent MTF50 sensitivity from MTF10 instead of the measured MTF50',()=>{
  expect(maximumChange(rows,'w','mtf50',false)).toBeCloseTo(90)
  expect(maximumChange(rows,'w','mtf50',true)).toBeCloseTo(40)
  expect(sensitivityFrequency(rows[1].w,'mtf50',true)).toBeCloseTo(2.8*Math.sqrt(Math.LN2/Math.LN10))
})
it('does not substitute a comparison for a missing baseline or report zero for missing variants',()=>{
  expect(maximumChange(rows,'h','mtf10',false)).toBeNull()
  expect(maximumChange([rows[0],rows[2]],'w','mtf10',false)).toBeNull()
})
