import { computed, shallowRef } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CornerInfo, ViewHoverResponse, ViewerTabItem } from '../../../types/viewer'
import { emitViewHover } from '../../../services/socket'
import { imagingModeController } from '../../../rendering/modes/imagingMode'
import { useViewerWorkspaceHover } from './useViewerWorkspaceHover'

vi.mock('../../../services/socket', () => ({
  emitViewHover: vi.fn(() => true)
}))

function createHoverHelpers() {
  return useViewerWorkspaceHover({
    activeTab: computed(() => null),
    activeViewportKey: { value: 'single' },
    sampleNumericHover: () => null,
    updateHoverCornerInfoByViewId: vi.fn()
  })
}

function createCornerInfo(bottomRight: string[]): CornerInfo {
  return {
    topLeft: [],
    topRight: [],
    bottomLeft: [],
    bottomRight
  }
}

function createInteractiveHoverHelpers() {
  const updateHoverCornerInfoByViewId = vi.fn()
  const tab = shallowRef({ key: 'a', viewType: 'Stack', viewId: 'view-1' } as ViewerTabItem)
  const sampleNumericHover = vi.fn<() => ViewHoverResponse | null>(() => null)
  const hover = useViewerWorkspaceHover({
    activeTab: computed(() => tab.value),
    activeViewportKey: { value: 'single' },
    sampleNumericHover,
    updateHoverCornerInfoByViewId
  })
  const point = (x: number, viewportKey = 'single') => hover.handleHoverViewportChange({ viewportKey, x, y: .5 })
  const answer = (displayText: string, viewId = 'view-1') => hover.handleHoverInfo({ viewId, row: 1, col: 1, displayText })
  return { hover, updateHoverCornerInfoByViewId, tab, point, answer, sampleNumericHover }
}

afterEach(() => {
  imagingModeController.clearRemoteFrameIdentity('view-1')
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('remote hover ownership', () => {
  it('shares one pending ticket with an explicit probe without publishing its results as normal hover', () => {
    vi.useFakeTimers()
    const { hover, point, updateHoverCornerInfoByViewId } = createInteractiveHoverHelpers()
    const frame = { frameId: 'frame-a', dataVersion: 'one', viewId: 'view-1' }
    imagingModeController.recordRemoteFrameIdentity(frame.viewId, frame.frameId, frame.dataVersion)
    const accept = vi.fn()
    point(.1)
    const request = { viewportKey: 'single', x: .6, y: .5, probe: { ...frame, accept } }
    hover.handleHoverViewportChange(request)
    vi.advanceTimersByTime(50)
    expect(emitViewHover).toHaveBeenCalledTimes(1)
    const reply = { ...frame, row: 3, col: 4, pixelValue: 5, valueUnit: 'HU', displayText: 'X:4 Y:3 5 HU' }
    hover.handleHoverInfo({ ...reply, col: 2 })
    vi.advanceTimersByTime(50)
    expect(emitViewHover).toHaveBeenCalledTimes(2)
    expect(accept).not.toHaveBeenCalled()
    hover.handleHoverInfo(reply)
    expect(accept).toHaveBeenCalledWith(reply)
    expect(updateHoverCornerInfoByViewId).not.toHaveBeenCalled()
    hover.handleHoverViewportChange(request)
    vi.advanceTimersByTime(50)
    imagingModeController.recordRemoteFrameIdentity(frame.viewId, 'frame-b', 'two')
    hover.refreshRemoteHover(frame.viewId)
    hover.handleHoverInfo(reply)
    hover.handleHoverViewportChange(request)
    vi.advanceTimersByTime(50)
    expect(accept).toHaveBeenCalledTimes(1)
    expect(emitViewHover).toHaveBeenCalledTimes(3)
    expect(hover.getLastHoverSample(frame.viewId)).toBeNull()
  })

  it('never falls back to a remote point if a local probe cannot sample the painted frame', () => {
    const { hover, sampleNumericHover } = createInteractiveHoverHelpers()
    const accept = vi.fn()
    const probe = { viewId: 'view-1', frameId: 'f', dataVersion: 'v', numeric: true, accept }
    hover.handleHoverViewportChange({ viewportKey: 'single', x: .6, y: .5, probe })
    expect(accept).toHaveBeenCalledWith(null)
    expect(emitViewHover).not.toHaveBeenCalled()
    hover.refreshNumericHover('view-1', 'slice:view-1:b')
    expect(sampleNumericHover).toHaveBeenCalledTimes(1)
  })

  it.each([false, true])('drains the old frame reply without needing its ACK (stale=%s)', stale => {
    vi.useFakeTimers()
    const { point, hover, updateHoverCornerInfoByViewId: update } = createInteractiveHoverHelpers()
    imagingModeController.recordRemoteFrameIdentity('view-1', 'frame-a', 'one')
    point(.2)
    imagingModeController.recordRemoteFrameIdentity('view-1', 'frame-b', 'two')
    hover.refreshRemoteHover('view-1')
    vi.advanceTimersByTime(50)
    hover.handleHoverInfo({
      viewId: 'view-1', frameId: stale ? 'frame-b' : 'frame-a', dataVersion: stale ? 'two' : 'one',
      stale, row: 1, col: 1, displayText: 'first'
    })
    vi.advanceTimersByTime(50)
    expect(emitViewHover).toHaveBeenCalledTimes(2)
    expect(update).not.toHaveBeenCalled()
    hover.handleHoverInfo({
      viewId: 'view-1', frameId: 'frame-b', dataVersion: 'two', row: 1, col: 1, displayText: 'second'
    })
    expect(update.mock.calls).toEqual([['view-1', { displayText: 'second' }]])
  })

  it('clears coordinates and value together while a different pixel is pending or failed', () => {
    vi.useFakeTimers()
    const { point, answer, hover, updateHoverCornerInfoByViewId: update } = createInteractiveHoverHelpers()
    point(.2)
    answer('X: 12 Y: 8 57 HU')
    point(.3)
    expect(hover.getLastHoverSample('view-1')).toBeNull()
    expect(update.mock.lastCall?.[1].displayText).toMatch(/^X:\s+Y:\s+$/)
    vi.advanceTimersByTime(40)
    vi.mocked(emitViewHover).mock.calls[1][1]!()
    expect(hover.getLastHoverSample('view-1')).toBeNull()
    point(.4)
    vi.advanceTimersByTime(40)
    answer('X: 25 Y: 8 83 HU')
    expect(hover.getLastHoverSample('view-1')?.displayText).toBe('X: 25 Y: 8 83 HU')
  })

  it.each(['MPR', '4D', 'PETCTFusion'] as const)('hides a former %s sample when its crosshair takes over', viewType => {
    const { tab, hover, point, answer } = createInteractiveHoverHelpers()
    tab.value = { ...tab.value, viewType, viewportViewIds: { 'mpr-ax': 'a' },
      fusionViewIds: { 'fusion-overlay-ax': 'a' } }
    const viewportKey = viewType === 'PETCTFusion' ? 'fusion-overlay-ax' : 'mpr-ax'
    point(.2, viewportKey)
    answer('X: 12 Y: 8 57 HU', 'a')
    expect(hover.getLastHoverSample('a')?.displayText).toContain('57 HU')
    hover.handleHoverViewportChange({ viewportKey, x: null, y: null })
    expect(hover.getLastHoverSample('a')).toBeNull()
  })

  it('ignores a detached Layout slot even if another slot is available', () => {
    const { tab, point } = createInteractiveHoverHelpers()
    tab.value = { ...tab.value, viewType: 'Layout', layoutSlots: [{ id: 'original', viewId: 'a' }] } as ViewerTabItem
    point(.2, 'removed-pane')
    expect(emitViewHover).not.toHaveBeenCalled()
  })

  it('does not retarget a pending sample after the selected pane changes and returns', () => {
    const activeViewportKey = shallowRef('compare-a')
    const update = vi.fn()
    const hover = useViewerWorkspaceHover({
      activeTab: computed(() => ({
        key: 'tab', viewType: 'CompareStack', compareViewIds: { 'compare-a': 'a', 'compare-b': 'b' }
      }) as ViewerTabItem),
      activeViewportKey,
      sampleNumericHover: () => null,
      updateHoverCornerInfoByViewId: update
    })
    hover.handleHoverViewportChange({ viewportKey: 'compare-a', x: .2, y: .4 })
    activeViewportKey.value = 'compare-b'
    activeViewportKey.value = 'compare-a'
    hover.handleHoverInfo({ viewId: 'a', row: 1, col: 1, displayText: 'old' })
    expect(update).not.toHaveBeenCalled()
  })

  it('waits for the in-flight read and sends only the latest point, even when the first ACK arrives late', () => {
    vi.useFakeTimers()
    const { point, answer, updateHoverCornerInfoByViewId: update } = createInteractiveHoverHelpers()
    point(.1)
    vi.advanceTimersByTime(50)
    point(.2)
    vi.advanceTimersByTime(50)
    point(.3)
    expect(emitViewHover).toHaveBeenCalledTimes(1)
    answer('old')
    vi.advanceTimersByTime(50)
    expect(update).not.toHaveBeenCalled()
    expect(vi.mocked(emitViewHover).mock.calls.map(([p]) => p.x)).toEqual([.1, .3])
    vi.mocked(emitViewHover).mock.calls[0][1]!()
    answer('current')
    expect(update.mock.calls).toEqual([['view-1', { displayText: 'current' }]])
  })

  it.each(['leave', 'tab', 'close'] as const)('invalidates a returning point after %s, even at the same pixel', mode => {
    vi.useFakeTimers()
    const { hover, tab, point, answer, updateHoverCornerInfoByViewId: update } = createInteractiveHoverHelpers()
    point(.1)
    if (mode === 'leave') hover.handleHoverViewportChange({ viewportKey: 'single', x: null, y: null })
    if (mode === 'close') hover.clearHoverSample('view-1')
    if (mode === 'tab') {
      const original = tab.value
      tab.value = { ...original, key: 'b', viewId: 'view-2' }
      tab.value = original
    }
    answer('previous')
    expect(update).not.toHaveBeenCalled()
    point(.1)
    vi.advanceTimersByTime(40)
    answer('returned')
    expect(update.mock.calls).toEqual([['view-1', { displayText: 'returned' }]])
  })

  it('does not mistake a read preceding leave for the next read at the very same position', () => {
    vi.useFakeTimers()
    const { hover, point, answer, updateHoverCornerInfoByViewId: update } = createInteractiveHoverHelpers()
    point(.1)
    hover.handleHoverViewportChange({ viewportKey: 'single', x: null, y: null })
    point(.1)
    vi.advanceTimersByTime(40)
    answer('old')
    vi.advanceTimersByTime(40)
    answer('current')
    expect(update.mock.calls).toEqual([['view-1', { displayText: 'current' }]])
  })

  it('drains an error ACK without starving the latest point or another pane', () => {
    vi.useFakeTimers()
    const { tab, point, answer, updateHoverCornerInfoByViewId: update } = createInteractiveHoverHelpers()
    tab.value = { ...tab.value, viewType: 'CompareStack', compareViewIds: { 'compare-a': 'a', 'compare-b': 'b' } }
    point(.1, 'compare-a')
    point(.2, 'compare-b')
    point(.3, 'compare-a')
    expect(vi.mocked(emitViewHover).mock.calls.map(([p]) => p.viewId)).toEqual(['a', 'b'])
    answer('second pane', 'b')
    vi.mocked(emitViewHover).mock.calls[0][1]!()
    vi.advanceTimersByTime(80)
    expect(emitViewHover).toHaveBeenCalledTimes(3)
    answer('first pane', 'a')
    expect(update.mock.calls).toEqual([['b', { displayText: 'second pane' }], ['a', { displayText: 'first pane' }]])
  })

  it('forgets the previous session and its ACK when the same view reconnects', () => {
    vi.useFakeTimers()
    const { hover, point, answer, updateHoverCornerInfoByViewId: update } = createInteractiveHoverHelpers()
    point(.1)
    point(.2)
    hover.resetRemoteHover()
    point(.4)
    vi.mocked(emitViewHover).mock.calls[0][1]!()
    vi.advanceTimersByTime(50)
    expect(vi.mocked(emitViewHover).mock.calls.map(([p]) => p.x)).toEqual([.1, .4])
    answer('new session')
    expect(update.mock.calls).toEqual([['view-1', { displayText: 'new session' }]])
  })

  it('samples locally while a remote response is in flight and rejects that old reply', () => {
    vi.useFakeTimers()
    const { hover, point, answer, sampleNumericHover, updateHoverCornerInfoByViewId: update } = createInteractiveHoverHelpers()
    point(.1)
    sampleNumericHover.mockReturnValue({ viewId: 'view-1', row: 1, col: 2, displayText: 'local' })
    hover.refreshNumericHover('view-1', 'frame')
    point(.2)
    vi.advanceTimersByTime(50)
    answer('remote')
    hover.resetRemoteHover()
    expect(emitViewHover).toHaveBeenCalledTimes(1)
    expect(update.mock.calls).toEqual([['view-1', { displayText: 'local' }]])
    expect(hover.getLastHoverSample('view-1')?.displayText).toBe('local')
  })
})

describe('useViewerWorkspaceHover corner info', () => {
  it('removes every stale coordinate/value line while preserving fixed zoom information', () => {
    const hover = createHoverHelpers()
    const cornerInfo = createCornerInfo(['Zoom:1.25x', 'X:12 Y:4 CT:99 HU', 'Cursor X:210 Y:99'])

    expect(hover.stripHoverCornerInfo(cornerInfo).bottomRight).toEqual(['Zoom:1.25x'])
  })

  it('uses the authoritative backend X/Y and value text without calculating it locally', () => {
    const hover = createHoverHelpers()
    const cornerInfo = createCornerInfo(['Zoom:1.25x', 'X:12 Y:-4'])

    const updated = hover.withHoverCornerInfo(cornerInfo, {
      displayText: 'X: 210 Y:  99    115 HU'
    })

    expect(updated.bottomRight).toEqual(['Zoom:1.25x', 'X: 210 Y:  99    115 HU'])
    expect(updated.tags?.coordinates).toEqual(['X: 210 Y:  99    115 HU'])
  })

  it('replaces empty coordinate placeholders instead of accumulating them across padding and slice changes', () => {
    const hover = createHoverHelpers()
    const initial = createCornerInfo(['Zoom:1.25x', 'Rot:0° / Flip:-'])
    let updated = initial
    for (let k = 0; k < 250; k++) {
      updated = hover.withHoverCornerInfo(updated)
      updated = hover.withHoverCornerInfo(updated, { displayText: 'X:0 Y:1 0 HU' })
      updated = hover.withHoverCornerInfo(updated)
    }
    expect(updated.bottomRight.length).toBe(3)
    expect(hover.stripHoverCornerInfo(updated).bottomRight).toEqual(initial.bottomRight)
    expect(hover.stripHoverCornerInfo(updated).tags?.coordinates).toBeUndefined()
  })

  it('shows an always-present placeholder before the first hover result', () => {
    const hover = createHoverHelpers()
    const cornerInfo = createCornerInfo(['Zoom:1.25x', 'Cursor X:210 Y:99'])

    expect(hover.withHoverCornerInfo(cornerInfo).bottomRight).toEqual([
      'Zoom:1.25x',
      `X:${' '.repeat(4)} Y:${' '.repeat(4)} ${' '.repeat(6)} ${' '.repeat(2)}`
    ])
  })

  it('updates configured coordinate tags even when the line is not pinned to bottomRight', () => {
    const hover = createHoverHelpers()
    const cornerInfo = {
      ...createCornerInfo(['Zoom:1.25x']),
      tags: {
        coordinates: ['X:12 Y:4']
      }
    }

    const updated = hover.withHoverCornerInfo(cornerInfo, {
      displayText: 'X:  88 Y:  37    -32 HU'
    })

    expect(updated.bottomRight).toEqual(['Zoom:1.25x', 'X:  88 Y:  37    -32 HU'])
    expect(updated.tags?.coordinates).toEqual(['X:  88 Y:  37    -32 HU'])
  })

  it('cancels pending hover coordinate requests when pointer interaction starts', () => {
    vi.useFakeTimers()
    const { hover } = createInteractiveHoverHelpers()
    const emitHover = vi.mocked(emitViewHover)

    hover.handleHoverViewportChange({ viewportKey: 'single', x: 0.1, y: 0.2 })
    hover.handleHoverViewportChange({ viewportKey: 'single', x: 0.3, y: 0.4 })
    hover.handleHoverViewportChange({ viewportKey: 'single', x: null, y: null })
    vi.advanceTimersByTime(60)

    expect(emitHover).toHaveBeenCalledTimes(1)
    expect(emitHover).toHaveBeenCalledWith({ viewId: 'view-1', x: 0.1, y: 0.2 }, expect.any(Function))
  })

  it('ignores locally estimated hover pixels and waits for backend mapped coordinates', () => {
    const { hover, updateHoverCornerInfoByViewId } = createInteractiveHoverHelpers()

    hover.handleHoverViewportChange({ viewportKey: 'single', x: 0.1, y: 0.2, row: 999, col: 999 })

    expect(updateHoverCornerInfoByViewId).not.toHaveBeenCalled()

    hover.handleHoverInfo({
      viewId: 'view-1',
      row: 999,
      col: 999,
      pixelValue: -999,
      valueLabel: 'wrong',
      valueUnit: 'wrong',
      displayText: 'X:  34 Y:  12     81 HU'
    })

    expect(updateHoverCornerInfoByViewId).toHaveBeenLastCalledWith('view-1', {
      displayText: 'X:  34 Y:  12     81 HU'
    })
  })

  it('clears the last reported value on an explicit empty sample even at the zero sentinel', () => {
    vi.useFakeTimers()
    const { hover, updateHoverCornerInfoByViewId } = createInteractiveHoverHelpers()
    hover.handleHoverViewportChange({ viewportKey: 'single', x: .1, y: .2 })
    hover.handleHoverInfo({ viewId: 'view-1', row: 12, col: 34, pixelValue: 70, displayText: 'X:34 Y:12 70 HU' })
    hover.handleHoverViewportChange({ viewportKey: 'single', x: .1, y: .2 })
    vi.advanceTimersByTime(50)
    hover.handleHoverInfo({ viewId: 'view-1', row: 0, col: 0, stale: true, pixelValue: null, displayText: null })
    expect(hover.getLastHoverSample('view-1')?.displayText).toContain('70 HU')
    hover.handleHoverViewportChange({ viewportKey: 'single', x: .1, y: .2 })
    vi.advanceTimersByTime(50)
    hover.handleHoverInfo({ viewId: 'view-1', row: 0, col: 0, stale: false, pixelValue: null, displayText: null })
    expect(hover.getLastHoverSample('view-1')).toBeNull()
    expect(updateHoverCornerInfoByViewId.mock.calls.at(-1)?.[1].displayText).toMatch(/^X:\s+Y:\s+$/)
  })

  it('keeps the last valid coordinate and value when the backend reports an out-of-range position', () => {
    vi.useFakeTimers()
    const { hover, updateHoverCornerInfoByViewId } = createInteractiveHoverHelpers()

    hover.handleHoverViewportChange({ viewportKey: 'single', x: 0.1, y: 0.2 })
    hover.handleHoverInfo({ viewId: 'view-1', row: 12, col: 34, displayText: 'X:  34 Y:  12     70 HU' })
    hover.handleHoverViewportChange({ viewportKey: 'single', x: .1, y: .2 })
    vi.advanceTimersByTime(50)
    hover.handleHoverInfo({ viewId: 'view-1', row: 0, col: 0, displayText: null })

    expect(updateHoverCornerInfoByViewId).toHaveBeenCalledTimes(1)
    expect(hover.getLastHoverSample('view-1')).toEqual({
      displayText: 'X:  34 Y:  12     70 HU'
    })
  })

  it('keeps the last valid coordinate and value after the pointer leaves the image area', () => {
    const { hover, updateHoverCornerInfoByViewId } = createInteractiveHoverHelpers()

    hover.handleHoverViewportChange({ viewportKey: 'single', x: 0.1, y: 0.2 })
    hover.handleHoverInfo({ viewId: 'view-1', row: 7, col: 9, displayText: 'X:   9 Y:   7    123 HU' })
    hover.handleHoverViewportChange({ viewportKey: 'single', x: null, y: null })

    expect(updateHoverCornerInfoByViewId).toHaveBeenCalledTimes(1)
    expect(hover.getLastHoverSample('view-1')?.displayText).toBe('X:   9 Y:   7    123 HU')
  })

  it('resamples a stationary pointer for a new numeric frame and drops stale values after leaving', () => {
    const { hover, sampleNumericHover: sample } = createInteractiveHoverHelpers()
    hover.handleHoverViewportChange({ viewportKey: 'single', x: .5, y: .5 })
    hover.handleHoverInfo({ viewId: 'view-1', row: 256, col: 256, displayText: 'X:256 Y:256 -24 HU' })
    sample.mockClear().mockReturnValue({ viewId: 'view-1', row: 256, col: 256, displayText: 'X:256 Y:256 264 HU' })
    hover.refreshNumericHover('view-1', 'frame44')
    expect(sample).toHaveBeenCalledWith('view-1', .5, .5)
    hover.handleHoverInfo({
      viewId: 'view-1', row: 256, col: 256, frameId: 'old-bitmap', dataVersion: 'previous',
      displayText: 'X:256 Y:256 -24 HU'
    })
    expect(hover.getLastHoverSample('view-1')?.displayText).toContain('264 HU')
    hover.handleHoverViewportChange({ viewportKey: 'single', x: null, y: null })
    hover.refreshNumericHover('view-1', 'frame44')
    expect(hover.getLastHoverSample('view-1')?.displayText).toContain('264 HU')
    hover.refreshNumericHover('view-1', 'frame32')
    expect(hover.getLastHoverSample('view-1')).toBeNull()
    expect(sample).toHaveBeenCalledTimes(1)
    expect(emitViewHover).toHaveBeenCalledTimes(1)
  })

  it('clears the previous readout on an in-image padding pixel', () => {
    vi.useFakeTimers()
    const { hover, updateHoverCornerInfoByViewId } = createInteractiveHoverHelpers()
    hover.handleHoverViewportChange({ viewportKey: 'single', x: .5, y: .5 })
    hover.handleHoverInfo({ viewId:'view-1', row:1, col:1, displayText:'X:1 Y:1 42 HU' })
    hover.handleHoverViewportChange({ viewportKey: 'single', x: .5, y: .5 })
    vi.advanceTimersByTime(50)
    hover.handleHoverInfo({ viewId:'view-1', row:2, col:2, pixelValue:null, displayText:null })
    expect(hover.getLastHoverSample('view-1')).toBeFalsy()
    expect(updateHoverCornerInfoByViewId.mock.lastCall?.[1].displayText).not.toContain('42')
  })

  it('stores hover samples independently per view and clears only the closed view', () => {
    const { hover } = createInteractiveHoverHelpers()
    hover.handleHoverViewportChange({ viewportKey: 'single', x: 0.1, y: 0.2 })
    hover.handleHoverInfo({ viewId: 'view-1', row: 2, col: 3, displayText: 'X:   3 Y:   2      4 HU' })

    expect(hover.getLastHoverSample('view-1')?.displayText).toBe('X:   3 Y:   2      4 HU')
    expect(hover.getLastHoverSample('view-2')).toBeNull()

    hover.clearHoverSample('view-1')
    expect(hover.getLastHoverSample('view-1')).toBeNull()
  })
})
