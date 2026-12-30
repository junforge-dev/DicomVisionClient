import { describe, expect, it } from 'vitest'
import { normalizeMprPlaneInfo } from './viewerWorkspaceTabs'
import { canvasNormalizedPointToWorld, worldPointToCanvasNormalized } from '../../measurements/mprVoiGeometry'
import { legacyMaskMatrix } from '../../../rendering/segmentation/maskFrames'

// A bright voxel at column 54, row 27 in a 95 x 63 anisotropic plane.
// Centers were measured on the decoded 768 x 512 PNG, independent of the transform.
const frame = { left: 0, top: 0, width: 768, height: 512, naturalWidth: 768, naturalHeight: 512 }
const plane = {
  outputShape: [63, 95], centerWorld: [58.75, 24.8, 24], colWorld: [1,0,0], rowWorld: [0,1,0],
  normalWorld: [0,0,1], pixelSpacingColMm: 1.25, pixelSpacingRowMm: .8, pixelSpacingNormalMm: 2
}

describe('MPR source pixel and canvas centers', () => {
  it.each([
    { name: 'fitted', pixel: [437,233], m: [[8.08421052631579,0,0],[0,5.173894736842105,93.02231578947368],[0,0,1]] },
    { name: 'rotated and reflected', pixel: [425,177.5], m: [[0,-6.984757894736842,613.0198736842106],[-10.913684210526316,0,766.4],[0,0,1]] }
  ])('maps a $name server bitmap to the same VOI and organ mask position', ({pixel, m}) => {
    const raw = { ...plane, imageToCanvasMatrix:m }
    const info = normalizeMprPlaneInfo(raw)!
    const point = worldPointToCanvasNormalized(info,[67.5,21.6,24],frame)
    const x = point.x*768, y = point.y*512
    expect(Math.hypot(x-pixel[0], y-pixel[1])).toBeLessThan(.5)
    const [a,b,c,d,e,f] = legacyMaskMatrix(info.imageToCanvasMatrix!,frame)!
    expect([54*a + 27*c + e, 54*b + 27*d + f]).toEqual([expect.closeTo(x,3), expect.closeTo(y,3)])
    const w = canvasNormalizedPointToWorld(info,{x:pixel[0]/768,y:pixel[1]/512},frame)
    expect(Math.hypot(w[0]-67.5,w[1]-21.6,w[2]-24)).toBeLessThan(.08)
    expect(normalizeMprPlaneInfo({mpr_plane:raw})).toEqual(info)
  })

  it('does not shift a numeric edge matrix or invent one when none is provided', () => {
    const matrix = [[3,0,7],[0,2,15],[0,0,1]]
    const view = normalizeMprPlaneInfo({ ...plane, imageToCanvasMatrix:matrix },'edge')!
    expect(view.imageToCanvasMatrix).toEqual(matrix)
    const point = worldPointToCanvasNormalized(view,[67.5,21.6,24],frame)
    expect(point.x*768).toBeCloseTo(54.5*3+7,3)
    expect(point.y*512).toBeCloseTo(27.5*2+15,3)
    expect(normalizeMprPlaneInfo(plane)?.imageToCanvasMatrix).toBeNull()
  })
})
