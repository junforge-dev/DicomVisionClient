import { expect, it } from 'vitest'
import { measurementCsv } from './measurementCsv'

it('keeps two results distinct and writes full precision, negative numbers and safe text', () => {
  const bytes = measurementCsv({view:'Stack',slice:3,sourceFrame:1,origin:[1,2,3]}, [
    {toolType:'rect',layer:'image',quantities:[{name:'mean',value:-3.123456789,unit:'HU'}]},
    {toolType:'ellipse',layer:'pet',quantities:[{name:'CT mean',value:0,unit:'HU'},
      {name:'PET mean',value:.00123,unit:'=unsafe,"quoted"'}]}
  ])
  const lines = new TextDecoder().decode(bytes).trimEnd().split('\r\n')
  expect([...bytes.slice(0,3)]).toEqual([239,187,191])
  expect(lines).toHaveLength(4)
  expect(lines[1]).toContain('M001,rect,image,mean,-3.123456789,HU')
  expect(lines[2]).toContain('M002,ellipse,pet,CT mean,0,HU')
  expect(lines[3]).toContain('M002,ellipse,pet,PET mean,0.00123,"\'=unsafe,""quoted"""')
})

it('distinguishes an unquantifiable contour from a numeric zero, and refuses empty reports', () => {
  const context={view:'AX',slice:null,sourceFrame:null,origin:null}
  expect(new TextDecoder().decode(measurementCsv(context,[{toolType:'freeform',layer:'image',quantities:[]}])))
    .toContain('M001,freeform,image,,,,unavailable')
  expect(()=>measurementCsv(context,[])).toThrow()
})
