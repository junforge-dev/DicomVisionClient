import { describe, expect, it } from 'vitest'
import type { FolderSeriesItem, ViewerTabItem } from '../../../types/viewer'
import { registerPresentedExportPane, tagEvidence, type PresentedFrameIdentity } from '../../../rendering/presentedExportFrame'
import { resolvePresentedTagSource, resolveTagSeries } from './tagSource'

const version = 'volume::' + 'a'.repeat(64)
const other = 'volume::' + 'b'.repeat(64)
const source = { index: 0, total: 7, sopInstanceUid: '1.2.3.4' }
function resolve(tab: Partial<ViewerTabItem>, key: string, identity: Partial<PresentedFrameIdentity> = {}) {
  const unregister = registerPresentedExportPane({
    matches: (id, viewport) => id === 'shown' && viewport === key,
    readIdentity: () => ({ mode: 'remote', frameId: 'shown-id', dataVersion: version, stackSource: source, ...identity }),
    read: () => null, readNumericCorners: () => null
  })
  try {
    return resolvePresentedTagSource({ seriesId: 'series', ...tab } as ViewerTabItem, key, 'series')
  } finally { unregister() }
}

describe('series item evidence for DICOM tags', () => {
  it('does not use preview, incomplete, multi-frame or conflicting plane indices', () => {
    const meta = { slice_info: { current: 0, total: 7 }, sourceSopInstanceUid: source.sopInstanceUid }
    expect(tagEvidence({ ...meta, sourceFrameNumber: 1 }, true)).toEqual({ stackSource: source })
    for (const sourceFrameNumber of [null, undefined, 2]) expect(tagEvidence({ ...meta, sourceFrameNumber }, true)).toEqual({})
    expect(tagEvidence({ ...meta, mtfPlane: { sliceIndex: 0, sopInstanceUid: source.sopInstanceUid } }, false)).toEqual({ stackSource: source })
    expect(tagEvidence({ ...meta, mtfPlane: { sliceIndex: 1, sopInstanceUid: source.sopInstanceUid } }, false)).toEqual({})
    expect(tagEvidence({ ...meta, sourceFrameNumber: 1, slice_info: { current: 7, total: 7 } }, true)).toEqual({})
  })
  it('only resolves the confirmed virtual phase without borrowing the parent version or total', () => {
    const parent = { seriesId: 'root', instanceCount: 130, sourceRevision: 'old', dataVersion: version } as FolderSeriesItem
    const tab = { seriesId: 'root', viewType: '4D', sourceRevision: 'old', fourDPhaseIndex: 1,
      fourDPhaseItems: [{ phaseIndex: 0, seriesId: 'one', label: '01' }, { phaseIndex: 1, seriesId: 'two', label: '02' }] } as ViewerTabItem
    expect(resolveTagSeries([parent], tab, 'two')).toMatchObject({ seriesId: 'two', dataVersion: undefined, instanceCount: 0 })
    expect(resolveTagSeries([parent], tab, 'one')).toBeNull()
    expect(resolveTagSeries([{ ...parent, sourceRevision: 'new' }], tab, 'two')).toBeNull()
    expect(resolveTagSeries([parent], { ...tab, fourDIsPlaying: true }, 'two')).toBeNull()
  })
  it.each(['Stack', 'PET'] as const)('uses the visible zero-based %s instance', viewType => {
    expect(resolve({ viewType, viewId: 'shown', sliceLabel: '6 / 7' }, 'single')).toEqual({ dataVersion: version, ...source })
    expect(resolve({ viewType, viewId: 'hidden' }, 'single')).toBeNull()
    expect(resolve({ viewType, seriesId: 'other', viewId: 'shown' }, 'single')).toBeNull()
  })
  it('binds only the selected original in comparison and layout', () => {
    expect(resolve({ viewType: 'CompareStack', compareViewIds: { 'compare-a': 'hidden', 'compare-b': 'shown' },
      compareSeriesIds: { 'compare-a': 'other', 'compare-b': 'series' } }, 'compare-b')).toEqual({ dataVersion: version, ...source })
    const layout = { id: 'slot', seriesId: 'series', viewId: 'shown', row: 0, column: 0, rowSpan: 1, columnSpan: 1 }
    expect(resolve({ viewType: 'Layout', layoutSlots: [{ ...layout, viewType: 'Stack' }] }, 'slot')).toEqual({ dataVersion: version, ...source })
    expect(resolve({ viewType: 'Layout', layoutSlots: [{ ...layout, sourceViewType: 'MPR' }] }, 'slot')).toEqual({ dataVersion: version })
  })
  it('does not turn a reconstruction position into an original instance', () => {
    expect(resolve({ viewType: 'MPR', viewportViewIds: { 'mpr-ax': 'shown' } }, 'mpr-ax')).toEqual({ dataVersion: version })
    expect(resolve({ viewType: '3D', viewId: 'shown' }, 'volume')).toEqual({ dataVersion: version })
  })
  it('requires independent source versions for fusion, never the combined revision', () => {
    const tab = { viewType: 'PETCTFusion', fusionSeriesIds: { ctSeriesId: 'series', petSeriesId: 'other' },
      fusionViewIds: { 'fusion-ct-ax': 'shown' } } satisfies Partial<ViewerTabItem>
    expect(resolve(tab, 'fusion-ct-ax')).toBeNull()
    expect(resolve(tab, 'fusion-ct-ax', { sourceDataVersions: { series: other } })).toEqual({ dataVersion: other })
  })
})
