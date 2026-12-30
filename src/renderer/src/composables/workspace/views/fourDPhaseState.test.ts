import { describe, expect, it, vi } from 'vitest'
import type { CornerInfo, ViewerTabItem } from '../../../types/viewer'
import {
  FourDPhaseRenderTracker,
  clampFourDPhaseIndex,
  createFourDPhaseCache,
  findFourDPhaseViewportByViewId,
  getFourDPhaseBackendViewIds,
  getFourDPhaseDisplayState,
  getFourDPhaseKey,
  hasReadyFourDPhaseCache,
  isFourDPhaseDisplayed,
  normalizeFourDPhaseItems,
  resolveFourDInitialPhaseIndex,
  resolveFourDSelection
} from './fourDPhaseState'

function emptyCornerInfo(): CornerInfo {
  return {
    topLeft: [],
    topRight: [],
    bottomLeft: [],
    bottomRight: []
  }
}

function createFourDTab(overrides: Partial<ViewerTabItem> = {}): ViewerTabItem {
  return {
    key: 'root::4D',
    seriesId: 'root',
    seriesTitle: 'Root',
    title: 'Root / 4D',
    viewType: '4D',
    viewId: '',
    imageSrc: '',
    sliceLabel: '',
    windowLabel: '',
    cornerInfo: emptyCornerInfo(),
    orientation: {
      top: null,
      right: null,
      bottom: null,
      left: null,
      volumeQuaternion: null
    },
    transformState: {
      rotationDegrees: 0,
      horFlip: false,
      verFlip: false
    },
    pseudocolorPreset: 'bw',
    fourDPhaseIndex: 0,
    fourDPhaseCount: 2,
    fourDPhaseItems: [
      { phaseIndex: 0, label: 'P0', seriesId: 'phase-0', imageSrc: 'preview-0' },
      { phaseIndex: 1, label: 'P1', seriesId: 'phase-1', imageSrc: 'preview-1' }
    ],
    fourDPhaseViewIds: {},
    fourDPhaseCache: {},
    ...overrides
  }
}

describe('fourDPhaseState', () => {
  it('normalizes phase manifests into sorted, contiguous phase items', () => {
    expect(
      normalizeFourDPhaseItems([
        {
          phaseIndex: 5,
          label: '',
          seriesId: 'late',
          viewportImages: {
            'mpr-cor': 'cor-late'
          },
          status: 'pending'
        },
        {
          phaseIndex: 2,
          label: 'Early',
          seriesId: null,
          imageSrc: '',
          status: 'ready'
        }
      ])
    ).toEqual([
      {
        phaseIndex: 0,
        label: 'Early',
        seriesId: null,
        imageSrc: '',
        viewportImages: {},
        status: 'ready'
      },
      {
        phaseIndex: 1,
        label: 'Phase 02',
        seriesId: 'late',
        imageSrc: 'cor-late',
        viewportImages: {
          'mpr-cor': 'cor-late'
        },
        status: 'ready'
      }
    ])
  })

  it('keeps the source of the three displayed planes while a later phase is being prepared', () => {
    const views = { 'mpr-ax': 'a', 'mpr-cor': 'c', 'mpr-sag': 's' }
    const tab = createFourDTab({
      fourDPhaseIndex: 1, viewportViewIds: views, fourDPhaseViewIds: { 0: views },
      fourDPhaseCache: { 0: { status: 'ready' }, 1: { status: 'loading' } }
    })
    expect(resolveFourDSelection(tab)).toEqual({
      requestedIndex: 1, displayedIndex: 0, seriesId: 'phase-0', locked: true
    })
    const next = { 'mpr-ax': 'aa', 'mpr-cor': 'cc', 'mpr-sag': 'ss' }
    tab.fourDPhaseViewIds = { 0: views, 1: next }
    tab.viewportViewIds = { ...views, 'mpr-cor': 'cc' }
    expect(resolveFourDSelection(tab)).toEqual({
      requestedIndex: 1, displayedIndex: -1, seriesId: '', locked: true
    })
    tab.viewportViewIds = next
    expect(resolveFourDSelection(tab).locked).toBe(true)
    tab.fourDPhaseCache = { 1: { status: 'ready' } }
    expect(resolveFourDSelection(tab)).toEqual({
      requestedIndex: 1, displayedIndex: 1, seriesId: 'phase-1', locked: false
    })
    tab.fourDPhaseViewIds[0] = next
    expect(resolveFourDSelection(tab)).toMatchObject({ displayedIndex: -1, seriesId: '', locked: true })
  })

  it('allows unbound previews and never treats a failed request as a displayed phase', () => {
    const tab = createFourDTab({ fourDPhaseIndex: 1 })
    expect(resolveFourDSelection(tab)).toMatchObject({ displayedIndex: 1, seriesId: 'phase-1', locked: false })
    tab.fourDPhaseItems![1].seriesId = null
    expect(resolveFourDSelection(tab).seriesId).toBe('')
    tab.fourDPhaseItems![0].seriesId = null
    expect(resolveFourDSelection(tab).seriesId).toBe(tab.seriesId)
    tab.fourDPhaseCache = { 1: { status: 'error' } }
    expect(resolveFourDSelection(tab)).toMatchObject({ displayedIndex: -1, seriesId: '', locked: true })
  })

  it('clamps phase keys and initial indexes without leaking NaN', () => {
    const tab = createFourDTab()

    expect(getFourDPhaseKey(Number.NaN)).toBe('0')
    expect(clampFourDPhaseIndex(tab, 99)).toBe(1)
    expect(clampFourDPhaseIndex(tab, Number.NaN)).toBe(0)
    expect(resolveFourDInitialPhaseIndex('phase-1', tab.fourDPhaseItems ?? [], 0)).toBe(1)
    expect(resolveFourDInitialPhaseIndex('missing', tab.fourDPhaseItems ?? [], 99)).toBe(1)
  })

  it('builds cache seeds and display state from preview plus rendered phase data', () => {
    const cachedCornerInfo: CornerInfo = {
      topLeft: ['cached'],
      topRight: [],
      bottomLeft: [],
      bottomRight: []
    }
    const tab = createFourDTab({
      fourDPhaseViewIds: {
        '1': {
          'mpr-ax': 'ax-view',
          'mpr-cor': 'cor-view',
          'mpr-sag': 'sag-view'
        }
      },
      viewportViewIds: {
        'mpr-ax': 'ax-view',
        'mpr-cor': 'cor-view',
        'mpr-sag': 'sag-view'
      },
      fourDPhaseCache: {
        '1': {
          status: 'ready',
          viewportImages: {
            'mpr-ax': 'ax-rendered',
            'mpr-cor': 'cor-rendered',
            'mpr-sag': 'sag-rendered'
          },
          viewportSliceLabels: {
            'mpr-ax': '7 / 20'
          },
          viewportCornerInfos: {
            'mpr-ax': cachedCornerInfo
          },
          windowLabel: 'WW 400  WL 40'
        }
      }
    })

    expect(isFourDPhaseDisplayed(tab, '1')).toBe(true)
    expect(findFourDPhaseViewportByViewId(tab, 'cor-view')).toEqual({ phaseKey: '1', viewportKey: 'mpr-cor' })
    expect(getFourDPhaseBackendViewIds(tab)).toEqual(['ax-view', 'cor-view', 'sag-view'])
    expect(hasReadyFourDPhaseCache(tab.fourDPhaseCache?.['1'])).toBe(true)

    const displayState = getFourDPhaseDisplayState(tab, 1, {
      'phase-1': emptyCornerInfo()
    })
    expect(displayState.viewportImages).toEqual({
      'mpr-ax': 'ax-rendered',
      'mpr-cor': 'cor-rendered',
      'mpr-sag': 'sag-rendered'
    })
    expect(displayState.viewportSliceLabels['mpr-ax']).toBe('7 / 20')
    expect(displayState.cornerInfo).toBe(cachedCornerInfo)

    expect(createFourDPhaseCache(tab.fourDPhaseItems ?? [], tab.fourDPhaseCache)['0']?.status).toBe('preview')
  })

  it('tracks rendered viewport ids and clears pending waits by tab', async () => {
    vi.useFakeTimers()
    try {
      const tracker = new FourDPhaseRenderTracker()
      let rendered = false
      const renderWait = tracker
        .waitForRender(
          'tab-1',
          '0',
          {
            'mpr-ax': 'ax-view',
            'mpr-cor': 'cor-view',
            'mpr-sag': 'sag-view'
          },
          1000
        )
        .then(() => {
          rendered = true
        })

      tracker.notifyRendered('tab-1', '0', 'ax-view')
      await Promise.resolve()
      expect(rendered).toBe(false)

      tracker.notifyRendered('tab-1', '0', 'cor-view')
      tracker.notifyRendered('tab-1', '0', 'sag-view')
      await renderWait
      expect(rendered).toBe(true)

      let timedOut = false
      const timeoutWait = tracker
        .waitForRender('tab-1', '1', { 'mpr-ax': 'ax-view' }, 1000)
        .then(() => {
          timedOut = true
        })
      await vi.advanceTimersByTimeAsync(1000)
      await timeoutWait
      expect(timedOut).toBe(true)

      let cleared = false
      const clearWait = tracker
        .waitForRender('tab-1', '2', { 'mpr-ax': 'ax-view' }, 1000)
        .then(() => {
          cleared = true
        })
      tracker.clearTab('tab-1')
      await clearWait
      expect(cleared).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('confirms all three panes from the same phase sync, not late renders or a timeout', async () => {
    vi.useFakeTimers()
    try {
      const tracker = new FourDPhaseRenderTracker()
      const ids = { 'mpr-ax': 'ax', 'mpr-cor': 'cor', 'mpr-sag': 'sag' }
      const seen = vi.fn()
      const wait = tracker.waitForRender('tab', '1', ids, 100, 'sync-B').then(seen)
      for (const id of Object.values(ids)) tracker.notifyRendered('tab', '1', id, 'sync-old')
      await Promise.resolve()
      expect(seen).not.toHaveBeenCalled()
      tracker.notifyRendered('tab', '1', 'ax', 'sync-B')
      tracker.notifyRendered('tab', '1', 'cor', 'sync-B')
      await vi.advanceTimersByTimeAsync(100)
      await wait
      expect(seen).toHaveBeenCalledWith(false)
      const next = tracker.waitForRender('tab', '1', ids, 100, 'sync-C')
      for (const id of Object.values(ids)) tracker.notifyRendered('tab', '1', id, 'sync-C')
      await expect(next).resolves.toBe(true)
    } finally { vi.useRealTimers() }
  })
})
