import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QaWaterAnalysis } from '../../types/viewer'
import { captureQaReportImage } from './qaReportCapture'

const { getSliceViewport } = vi.hoisted(() => ({ getSliceViewport: vi.fn() }))
vi.mock('../../rendering/slice/runtime', () => ({ getSliceViewport }))

const analysis: QaWaterAnalysis = {
  viewId: 'view', viewportKey: 'single', source: 'slice:view:frame-1', status: 'ready',
  sample: {index: 1, spacingXY: [1,1], calculatedAt: '2026-11-20T00:00:00Z', phantomDiameterMm: 120},
  rois: [{id:'center', label:'Center', kind:'water', center:{x:0.5,y:0.5},radius:0.1}]
}

describe('report sampling identity', () => {
  afterEach(() => { document.body.replaceChildren(); vi.clearAllMocks() })
  it.each(['0', '2'])('rejects a mismatched presented slice (%s)', index => {
    const stage = document.createElement('div')
    stage.dataset.qaPresentedSource = analysis.source
    stage.dataset.qaPresentedIndex = index
    document.body.append(stage)
    expect(() => captureQaReportImage(analysis, 'water')).toThrow('Frame not presented')
    expect(getSliceViewport).not.toHaveBeenCalled()
  })
  it('rejects a matching cached slice if a different slice is pending', () => {
    const stage = document.createElement('div')
    stage.dataset.qaPresentedSource = analysis.source
    stage.dataset.qaPresentedIndex = '1'
    document.body.append(stage)
    getSliceViewport.mockReturnValue({source:analysis.source, requestedIndex:2,
      frame:{header:{metadata:{slice_info:{current:1}}}}, width:500, height:500})
    expect(() => captureQaReportImage(analysis, 'water')).toThrow('Frame has changed')
  })
})
