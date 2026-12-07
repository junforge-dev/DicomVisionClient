import { expect, it } from 'vitest'
import { formatMeasurementNumber } from './measurementPrecision'

it.each([
  [12.3456,0,'12'],[12.3456,1,'12.3'],[12.3456,2,'12.35'],[12.3456,3,'12.346'],
  [1200,2,'1200.00'],[.0004,3,'0.000'],[-.0004,3,'0.000'],[-0,0,'0'],[-12.3456,2,'-12.35'],
  [2.125,2,'2.12'],[-2.375,2,'-2.38'],[2.675,2,'2.67'],[1.015,2,'1.01'],[.5000000000000001,0,'1'],
  [2.5,0,'2'],[3.5,0,'4'],[-.5,0,'0'],[Number.MIN_VALUE,3,'0.000'],
  [1e21,1,'1000000000000000000000.0'],[Number.MAX_VALUE,3,BigInt(Number.MAX_VALUE)+'.000'],
  [NaN,2,'\u2014'],[Infinity,3,'\u2014'],[-Infinity,0,'\u2014']
] as const)('formats %s at %s places as %s',(value,places,expected)=>{
  expect(formatMeasurementNumber(value,places)).toBe(expected)
})
