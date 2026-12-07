import { describe, expect, it } from 'vitest'
import { resolveLocalAiDisplayTarget } from './useViewerWorkspaceViews'
import type { ViewerTabItem } from '../../../types/viewer'
import { createTab } from './viewerWorkspaceTabs'

const ids = { 'mpr-ax': 'ax0', 'mpr-cor': 'cor0', 'mpr-sag': 'sag0' }
const tab: ViewerTabItem = { ...createTab({ seriesId: 'parent', instanceCount: 20, folderPath: '', modality: 'CT' }, '4D'), fourDPhaseIndex: 0, viewportViewIds: ids,
  fourDPhaseItems: [{ phaseIndex: 0, label: '0%', seriesId: 'phase0' }, { phaseIndex: 1, label: '50%', seriesId: 'phase1' }],
  fourDPhaseViewIds: { '0': ids, '1': { 'mpr-ax': 'ax1', 'mpr-cor': 'cor1', 'mpr-sag': 'sag1' } },
  fourDPhaseCache: { '0': { status: 'ready' }, '1': { status: 'ready' } } }
describe('confirmed AI display target', () => {
  it('uses the active member proof only on a confirmed 4D display', () => {
    const key='a'.repeat(64)
    const t={...tab,fourDPhaseItems:[{...tab.fourDPhaseItems![0],stablePhaseKey:key},tab.fourDPhaseItems![1]]}
    expect(resolveLocalAiDisplayTarget(t,'mpr-cor',false)).toMatchObject({fourDSourceSeriesId:'parent',expectedStablePhaseKey:key})
    expect(resolveLocalAiDisplayTarget({...t,fourDIsPlaying:true},'mpr-cor',false)?.expectedStablePhaseKey).toBeUndefined()
    expect(resolveLocalAiDisplayTarget({...t,viewType:'MPR'},'mpr-cor',false)?.expectedStablePhaseKey).toBeUndefined()
  })
  it('uses displayed MPR plane and current confirmed 4D phase series, not parent or prefetch', () => {
    expect(resolveLocalAiDisplayTarget(tab, 'mpr-cor', false)).toMatchObject({ viewId: 'cor0', seriesId: 'phase0', phaseId: '0', confirmed: true })
    expect(resolveLocalAiDisplayTarget({ ...tab, viewType: 'MPR', seriesId: 'ct' }, 'mpr-ax', false)).toMatchObject({ viewId: 'ax0', seriesId: 'ct', phaseId: null })
  })
  it('refuses requested phase before confirmed display replacement and during playback', () => {
    expect(resolveLocalAiDisplayTarget({ ...tab, fourDPhaseIndex: 1 }, 'mpr-ax', false)?.confirmed).toBe(false)
    expect(resolveLocalAiDisplayTarget({ ...tab, fourDIsPlaying: true }, 'mpr-ax', false)?.confirmed).toBe(false)
    expect(resolveLocalAiDisplayTarget(tab, 'mpr-ax', true)?.confirmed).toBe(false)
  })
})
