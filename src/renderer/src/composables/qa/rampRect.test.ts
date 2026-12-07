import {expect, it} from 'vitest'
import {editRampRect, rampVertices, rampBoxFields, rampBoxCorners, type RampCorners} from './rampRect'

// Deliberately drawn from bottom-right towards top-left.
const corners: RampCorners = [[90,75],[35,40]]
const grid={width:129,height:129,spacingXyMm:[.25,.5] as [number,number]}
it('preserves zero-based centers and independent physical dimensions in either draw order',()=>{
  const fields=rampBoxFields(grid,corners)!
  expect(fields).toEqual({centerX:62.5,centerY:57.5,widthMm:13.75,heightMm:17.5})
  expect(rampBoxCorners(grid,fields,'x')).toEqual([[35,40],[90,75]])
  expect(rampBoxFields(grid)).toEqual({centerX:64,centerY:64,widthMm:10,heightMm:10})
  expect(rampBoxFields({...grid,spacingXyMm:undefined})).toBeNull()
})
it('counts inclusive pixel centers along the actual profile axis and rejects clipping',()=>{
  const box={centerX:3.5,centerY:0,widthMm:2,heightMm:.5}
  expect(rampBoxCorners(grid,box,'x')).toEqual([[-.5,-.5],[7.5,.5]])
  expect(rampBoxCorners(grid,box,'y')).toBeNull()
  expect(rampBoxCorners(grid,{...box,centerX:3},'x')).toBeNull()
  expect(rampBoxCorners(grid,{...box,centerY:.5,heightMm:.1},'x')).toBeNull()
  expect(rampBoxCorners({...grid,spacingXyMm:[0,1]},box,'x')).toBeNull()
})
it('round trips inclusive edges with decimal spacing without rounding genuine subpixel input',()=>{
  const decimal={...grid,spacingXyMm:[.1,.2] as [number,number]}
  const box=rampBoxFields(decimal,[[0,20],[43,42]])!
  expect(rampBoxCorners(decimal,box,'x')).toEqual([[0,20],[43,42]])
  const shifted=rampBoxCorners(decimal,{...box,centerX:box.centerX+1e-9},'x')!
  expect(Math.ceil(shifted[0][0])).toBe(1)
})
it('translates from the original press and stops the entire ROI at the raster boundary', () => {
  expect(editRampRect(corners, null, [5,-2], 100,100)).toEqual([[95,73],[40,38]])
  expect(editRampRect(corners, null, [20,80], 100,100)).toEqual([[99.5,99.5],[44.5,64.5]])
})
it.each([0,1,2,3])('preserves opposite source corner and press offset for handle %i', handle => {
  const before = rampVertices(corners)
  const after = rampVertices(editRampRect(corners,handle,[2,-3],100,100))
  expect(after[handle]).toEqual([before[handle][0]+2,before[handle][1]-3])
  expect(after[(handle+2)%4]).toEqual(before[(handle+2)%4])
})
