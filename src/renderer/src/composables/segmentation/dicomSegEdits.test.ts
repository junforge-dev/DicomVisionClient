import { describe, expect, it } from 'vitest'
import { brushLine, strokeRuns } from './dicomSegEdits'

describe('DICOM SEG one-voxel brush', () => {
  it('fills gaps between sampled mouse positions on oblique drags in both directions', () => {
    const points = brushLine([2, 5], [5, 8])
    expect(points).toEqual([[2,5], [3,6], [4,7], [5,8]])
    expect(brushLine([5,8],[2,5])).toEqual([...points].reverse())
    expect(brushLine([3,2],[3,2])).toEqual([[3,2]])
  })

  it('packs a stroke into disjoint half-open runs scoped to a single segment and slice', () => {
    const points: [number, number][] = [[3,2],[2,2],[3,2],[5,2],[1,1]]
    expect(strokeRuns(points, 18, 3, false)).toEqual([
      { segmentNumber:18, sliceIndex:3, row:1, start:1, end:2, value:false },
      { segmentNumber:18, sliceIndex:3, row:2, start:2, end:4, value:false },
      { segmentNumber:18, sliceIndex:3, row:2, start:5, end:6, value:false },
    ])
  })
})

it('clips a round nine-pixel brush at the image edge and joins diagonal movement', async () => {
  const { brushFootprint } = await import('./dicomSegEdits')
  const footprint = brushFootprint(brushLine([0,0],[3,3]),9,5,5)
  expect(footprint.every(([x,y]) => x >= 0 && y >= 0 && x < 5 && y < 5)).toBe(true)
  expect(strokeRuns(footprint, 2, 0, true)).toHaveLength(5)
  const disk = brushFootprint([[6,6]],5,13,13)
  expect(disk).toContainEqual([8,6])
  expect(disk).not.toContainEqual([8,8])
})
