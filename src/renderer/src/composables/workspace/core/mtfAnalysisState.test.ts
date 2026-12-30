import { describe, expect, it } from 'vitest'
import type { ViewerTabItem } from '../../../types/viewer'
import { createKeyedLatestRequestGuard } from '../requests/latestRequest'
import { applyMtfAnalysisResultToTabs, bitmapMtfPlane, buildMtfAnalysisRequest } from './mtfAnalysisState'

function createTab(key: string, mtfId: string): ViewerTabItem {
  return {
    key,
    title: key,
    viewType: 'Stack',
    seriesId: `series-${key}`,
    mtfState: {
      selectedMtfId: mtfId,
      items: [
        {
          mtfId,
          viewportKey: 'single',
          points: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
          status: 'calculating'
        }
      ]
    }
  } as ViewerTabItem
}

describe('MTF analysis result routing', () => {
  it('converts old bitmap matrices to edge coordinates once, including rotated unequal axes', () => {
    const old = {
      sopInstanceUid: 'sample', sliceIndex: 3, width: 100, height: 50,
      matrix: [0, .8, -.4, 0, .6, .1] as [number,number,number,number,number,number]
    }
    // The center of sample (30,10) maps to indices (260,85) in the 500 x 250 bitmap.
    const fixed = bitmapMtfPlane(old, 500, 250)
    const [a,b,c,d,e,f] = fixed.matrix
    expect((a * .305 + c * .21 + e) * 500).toBeCloseTo(260.5, 9)
    expect((b * .305 + d * .21 + f) * 250).toBeCloseTo(85.5, 9)
    expect(bitmapMtfPlane(fixed, 500, 250)).toBe(fixed)
    expect(bitmapMtfPlane({ ...old, pixelOrigin: 'edge' }, 500, 250).matrix).toBe(old.matrix)
    expect(old.matrix).toEqual([0, .8, -.4, 0, .6, .1])
  })

  it('pins the backend request to the source slice shown when the ROI was committed', () => {
    expect(buildMtfAnalysisRequest({
      viewId: 'view-1',
      viewportKey: 'single',
      points: [{ x: 0.2, y: 0.3 }, { x: 0.8, y: 0.9 }],
      sourceSliceIndex: 7
    })).toEqual({
      viewId: 'view-1',
      viewportKey: 'single',
      points: [{ x: 0.2, y: 0.3 }, { x: 0.8, y: 0.9 }],
      sourceSliceIndex: 7
    })
  })

  it('updates the initiating tab even after another tab becomes active', () => {
    const source = createTab('source', 'mtf-1')
    const active = createTab('active', 'mtf-2')

    const nextTabs = applyMtfAnalysisResultToTabs([source, active], 'source', 'mtf-1', (tab) => ({
      ...tab,
      title: 'source-updated'
    }))

    expect(nextTabs[0]?.title).toBe('source-updated')
    expect(nextTabs[1]).toBe(active)
  })

  it('does not recreate an ROI that was removed while analysis was pending', () => {
    const source = { ...createTab('source', 'mtf-1'), mtfState: null }
    const nextTabs = applyMtfAnalysisResultToTabs([source], 'source', 'mtf-1', (tab) => ({
      ...tab,
      title: 'should-not-update'
    }))

    expect(nextTabs[0]).toBe(source)
  })

  it('rejects an older response for the same tab and ROI', () => {
    const guard = createKeyedLatestRequestGuard<string>()
    const key = 'source:mtf-1'
    const older = guard.start(key)
    const latest = guard.start(key)

    expect(guard.isCurrent(key, older.token)).toBe(false)
    expect(guard.isCurrent(key, latest.token)).toBe(true)
  })
})
