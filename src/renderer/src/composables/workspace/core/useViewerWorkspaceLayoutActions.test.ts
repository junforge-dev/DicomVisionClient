import { mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import { viewerRuntime } from '../../../platform/runtime'
import * as socket from '../../../services/socket'
import * as presentation from '../../../rendering/presentedExportFrame'
import { createDefaultPetInfo, createDefaultTransformInfo, createEmptyCornerInfo, createEmptyOrientationInfo } from '../views/viewerWorkspaceTabs'
import { useViewerWorkspace } from './useViewerWorkspace'

let unmount: (() => void) | undefined
afterEach(() => {
  unmount?.()
  vi.restoreAllMocks()
})

function openMixedLayout(active: string) {
  const send = vi.spyOn(socket, 'emitViewOperation').mockImplementation(() => {})
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({
    setup() {
      workspace = useViewerWorkspace()
      return () => null
    }
  }))
  unmount = () => wrapper.unmount()
  const geometry = { row: 0, rowSpan: 1, columnSpan: 1 }
  const petInfo = { ...createDefaultPetInfo('pet'), controlWindowMax: 12 }
  workspace.viewerTabs.value = [{
    key: 'layout', title: 'Layout', seriesId: 'ct', seriesTitle: 'CT', viewType: 'Layout',
    viewId: '', imageSrc: '', sliceLabel: '', windowLabel: '',
    cornerInfo: createEmptyCornerInfo(), orientation: createEmptyOrientationInfo(),
    transformState: createDefaultTransformInfo(), pseudocolorPreset: 'bw',
    layoutSlots: [
      { ...geometry, column: 0, id: 'pet', viewType: 'PET', seriesId: 'pet', viewId: 'pet-view', petInfo, pseudocolorPreset: 'hotiron' },
      { ...geometry, column: 1, id: 'ct', viewType: 'Stack', seriesId: 'ct', viewId: 'ct-view', pseudocolorPreset: 'bw' },
      { ...geometry, column: 2, id: 'ct2', viewType: 'Stack', seriesId: 'ct2', viewId: 'ct2-view', pseudocolorPreset: 'bw' },
      { ...geometry, column: 3, id: 'empty' }
    ]
  }]
  workspace.activeTabKey.value = 'layout'
  workspace.setActiveViewportKey(active)
  return { workspace, send, petInfo, tab: workspace.viewerTabs.value[0] }
}

it.each([false, true])('applies CT pseudocolor locally with a PET neighbour and stale tab cache %s', stale => {
  const { workspace, send, petInfo, tab } = openMixedLayout('ct')
  if (stale) tab.petInfo = petInfo
  workspace.triggerViewAction({ action: 'pseudocolor', value: 'rainbow' })
  expect(send).toHaveBeenCalledExactlyOnceWith({ viewId: 'ct-view', opType: 'pseudocolor', pseudocolorPreset: 'rainbow' })
  expect(workspace.viewerTabs.value[0].layoutSlots!.map(slot => slot.pseudocolorPreset))
    .toEqual(['hotiron', 'rainbow', 'bw', undefined])
})

it.each(['ct', 'empty'])('ignores PET-specific actions for the active %s slot', active => {
  const { workspace, send, tab, petInfo } = openMixedLayout(active)
  tab.petInfo = petInfo
  workspace.triggerViewAction({ action: 'petPseudocolor', value: 'petPseudocolor:rainbow' })
  expect(send).not.toHaveBeenCalled()
  expect(workspace.viewerTabs.value[0].layoutSlots![0].pseudocolorPreset).toBe('hotiron')
})

it('keeps PET controls local to the active view and never borrows settings during loading', () => {
  const { workspace, send, tab } = openMixedLayout('pet')
  tab.layoutSlots![0].petInfo = null
  workspace.triggerViewAction({ action: 'petControlWindowMax', value: 'petControlWindowMax:6' })
  expect(send).not.toHaveBeenCalled()
  workspace.triggerViewAction({ action: 'pseudocolor', value: 'rainbow' })
  expect(send).toHaveBeenCalledExactlyOnceWith({ viewId: 'pet-view', opType: 'petConfig', pseudocolorPreset: 'rainbow' })
  expect(workspace.viewerTabs.value[0].layoutSlots![0].pseudocolorPreset).toBe('rainbow')
})

it('uses the active PET slot for pseudocolor when its metadata is available', () => {
  const { workspace, send, tab } = openMixedLayout('pet')
  tab.petInfo = null
  workspace.triggerViewAction({ action: 'pseudocolor', value: 'rainbow' })
  expect(send).toHaveBeenCalledExactlyOnceWith({
    viewId: 'pet-view', opType: 'petConfig', pseudocolorPreset: 'rainbow', petControlWindowMax: 12
  })
  expect(workspace.viewerTabs.value[0].layoutSlots![0].petInfo?.pseudocolorPreset).toBe('rainbow')
})

it('discards a previous PET pane cache when changing pseudocolor in Compare CT', () => {
  const { workspace, send, petInfo, tab } = openMixedLayout('pet')
  workspace.viewerTabs.value = [{
    ...tab,
    viewType: 'CompareStack',
    layoutSlots: undefined,
    compareViewIds: { 'compare-a': 'ct-view', 'compare-b': 'pet-view' },
    compareSeriesModalities: { 'compare-a': 'CT', 'compare-b': 'PT' },
    comparePetInfos: { 'compare-b': petInfo }
  }]
  workspace.setActiveViewportKey('compare-a')
  workspace.viewerTabs.value[0].petInfo = petInfo
  workspace.triggerViewAction({ action: 'petPseudocolor', value: 'petPseudocolor:rainbow' })
  workspace.triggerViewAction({ action: 'pseudocolor', value: 'rainbow' })
  expect(send).toHaveBeenCalledExactlyOnceWith({ viewId: 'ct-view', opType: 'pseudocolor', pseudocolorPreset: 'rainbow' })
})

it.each([
  { modality: '', petModality: 'PT', hasPetInfo: false },
  { modality: ' ', petModality: '', hasPetInfo: true },
  { modality: 'CT', petModality: 'OT', hasPetInfo: true }
])('keeps window and palette off the PET pane during partial comparison metadata ($modality, $petModality)', ({
  modality, petModality, hasPetInfo
}) => {
  const { workspace, send, petInfo, tab } = openMixedLayout('ct')
  workspace.viewerTabs.value = [{
    ...tab,
    viewType: 'CompareStack',
    layoutSlots: undefined,
    compareSyncWindow: true,
    compareSyncPseudocolor: true,
    compareViewIds: { 'compare-a': 'stack-view', 'compare-b': 'pet-view' },
    compareSeriesModalities: { 'compare-a': modality, 'compare-b': petModality },
    comparePetInfos: hasPetInfo ? { 'compare-b': petInfo } : {},
    comparePseudocolorPresets: { 'compare-a': 'bw', 'compare-b': 'hotiron' }
  }]
  workspace.setActiveViewportKey('compare-a')
  workspace.triggerViewAction({ action: 'windowPreset', value: '480|40' })
  workspace.triggerViewAction({ action: 'pseudocolor', value: 'rainbow' })
  expect(send.mock.calls.map(([op]) => [op.viewId, op.opType])).toEqual([
    ['stack-view', 'window'], ['stack-view', 'pseudocolor']
  ])
  expect(workspace.viewerTabs.value[0].comparePseudocolorPresets).toEqual({
    'compare-a': 'rainbow', 'compare-b': 'hotiron'
  })
})

function linkedLayout() {
  const result = openMixedLayout('ct')
  const [left, right] = result.tab.layoutSlots!.slice(1)
  result.tab.layoutSyncWindow = true
  const source = (viewId: string, letter: string) => ({
    viewId, dataVersion: 'volume::' + letter.repeat(64), domain: '0', unit: 'HU' as const
  })
  left.initialWindowInfo = { ww: 256, wl: 128, windowSource: source('ct-view', 'a') }
  right.initialWindowInfo = { ww: 420, wl: 66, windowSource: source('ct2-view', 'b') }
  left.seriesModality = right.seriesModality = 'CT'
  const displayed = vi.spyOn(presentation, 'getPresentedFrameIdentity').mockImplementation((id) => {
    const current = (id === 'ct-view' ? left : right).initialWindowInfo?.windowSource
    return current ? { mode: 'remote', frameId: 'f', dataVersion: current.dataVersion, windowSource: current } : null
  })
  return { ...result, left, right, displayed }
}

it('never forwards incomplete, malformed or nonpositive window presets to linked views', () => {
  const { workspace, send } = linkedLayout()
  for (const value of ['0|2', '-10|-2.5', '1| ', '1|0.5mm', '4|5|6', 'Infinity|45']) {
    workspace.triggerViewAction({ action: 'windowPreset', value })
  }
  expect(send).not.toHaveBeenCalled()
  workspace.triggerViewAction({ action: 'windowPreset', value: '0.0147|-2.5' })
  expect(send.mock.calls.map(([op]) => [op.viewId, op.ww, op.wl])).toEqual([
    ['ct-view', 0.0147, -2.5], ['ct2-view', 0.0147, -2.5]
  ])
})

it('does not trust an equal domain number across series, and resets each confirmed stack to its own window', () => {
  const { workspace, send, right } = linkedLayout()
  right.initialWindowInfo!.windowSource!.unit = undefined
  workspace.triggerViewAction({ action: 'windowPreset', value: '1500|-600' })
  expect(send.mock.calls.map(([op]) => op.viewId)).toEqual(['ct-view'])
  send.mockClear()
  workspace.triggerViewAction({ action: 'windowPreset', value: '256|128', restoreSourceWindow: true })
  expect(send.mock.calls.map(([op]) =>
    [op.viewId, op.ww, op.wl, op.subOpType, op.expectedWindowDomain, op.expectedDataVersion])).toEqual([
    ['ct-view', 256, 128, 'restoreSourceWindow', '0', 'volume::' + 'a'.repeat(64)],
    ['ct2-view', 420, 66, 'restoreSourceWindow', '0', 'volume::' + 'b'.repeat(64)]
  ])
})

it('keeps unverified legacy window changes local', () => {
  const { workspace, send, tab } = openMixedLayout('ct')
  tab.layoutSyncWindow = true
  workspace.triggerViewAction({ action: 'windowPreset', value: '1500|-600' })
  expect(send.mock.calls.map(([op]) => op.viewId)).toEqual(['ct-view'])
})

it('refuses a queued window change while the displayed peer frame still belongs to the previous domain', () => {
  const { workspace, send, displayed } = linkedLayout()
  const live = displayed.getMockImplementation()!
  displayed.mockImplementation((id, key) => id === 'ct-view' ? live(id, key) : null)
  workspace.triggerViewAction({ action: 'windowPreset', value: '1500|-600' })
  expect(send.mock.calls.map(([op]) => op.viewId)).toEqual(['ct-view'])
})

it('warns only for a current result, not a superseded adjustment or a round trip to another tab', () => {
  const { workspace, send } = linkedLayout()
  const apply = () => {
    workspace.triggerViewAction({ action: 'windowPreset', value: '1500|-600' })
    return send.mock.calls.at(-1)![1]!
  }
  const first = apply()
  const second = apply()
  first()
  expect(workspace.statusToast.value).toBeNull()
  workspace.activeTabKey.value = 'another'
  workspace.activeTabKey.value = 'layout'
  second()
  expect(workspace.statusToast.value).toBeNull()
  apply()()
  expect(workspace.statusToast.value?.tone).toBe('warning')
})

it('binds the source image window even on a single confirmed Stack, with no check on older servers', () => {
  const { workspace, send, left } = linkedLayout()
  const tab = workspace.activeTab.value!
  Object.assign(tab, {
    viewType: 'Stack', viewId: left.viewId, seriesId: left.seriesId, seriesModality: 'CT',
    initialWindowInfo: left.initialWindowInfo
  })
  workspace.setActiveViewportKey('single')
  workspace.triggerViewAction({ action: 'windowPreset', value: '480|40' })
  expect(send.mock.calls[0][0]).toMatchObject({ viewId: 'ct-view', expectedWindowDomain: '0',
    expectedDataVersion: left.initialWindowInfo!.windowSource!.dataVersion })
  tab.initialWindowInfo = { ww: 256, wl: 128 }
  workspace.triggerViewAction({ action: 'windowPreset', value: '480|40' })
  expect(send.mock.calls[1][0]).not.toHaveProperty('expectedWindowDomain')
})

it('requires an identical version and domain even when two panes refer to the same HU series', () => {
  const { workspace, send, left, right } = linkedLayout()
  right.seriesId = left.seriesId
  const apply = () => {
    send.mockClear()
    workspace.triggerViewAction({ action: 'windowPreset', value: '1500|-600' })
    return send.mock.calls.map(([op]) => op.viewId)
  }
  const peer = right.initialWindowInfo!.windowSource!
  expect(apply()).toEqual(['ct-view'])
  peer.dataVersion = left.initialWindowInfo!.windowSource!.dataVersion
  peer.domain = '1'
  expect(apply()).toEqual(['ct-view'])
  peer.domain = '0'
  expect(apply()).toEqual(['ct-view', 'ct2-view'])
})

it('drops the previous drag after leaving its pane, even after a round trip', () => {
  const { workspace, send } = linkedLayout()
  const drag = (phase: 'start' | 'move' | 'end') => workspace.handleViewportDrag({
    opType: 'window', phase, viewportKey: 'ct', deltaX: 15, deltaY: 10, interactionId: 'drag-1'
  })
  drag('start')
  expect(send.mock.calls.map(([op]) => op.viewId)).toEqual(['ct-view', 'ct2-view'])
  send.mockClear()
  workspace.setActiveViewportKey('ct2')
  workspace.setActiveViewportKey('ct')
  drag('move')
  drag('end')
  expect(send).not.toHaveBeenCalled()
})

it('closes an interrupted remote preview on the original panes without replaying a pointer position', () => {
  const { workspace, send } = linkedLayout()
  const drag = (phase: 'start' | 'move' | 'end') => workspace.handleViewportDrag({
    opType: 'window', phase, viewportKey: 'ct', deltaX: 15, deltaY: 10, interactionId: 'drag-1',
    canvasWidth: 320, canvasHeight: 240
  })
  drag('start')
  drag('move')
  send.mockClear()
  workspace.setActiveViewportKey('ct2')
  workspace.setActiveViewportKey('ct')
  drag('move')
  drag('end')
  expect(send.mock.calls.map(([op]) => op.viewId)).toEqual(['ct-view', 'ct2-view'])
  for (const [op] of send.mock.calls) {
    expect(op).toMatchObject({ actionType: 'end', interactionId: 'drag-1', expectedWindowDomain: '0' })
    for (const key of ['x', 'y', 'canvasWidth', 'canvasHeight']) expect(op).not.toHaveProperty(key)
  }
})

it('never enrolls a new calibration into an in-progress linked window drag', () => {
  const { workspace, send, right } = linkedLayout()
  const drag = (phase: 'start' | 'move' | 'end') => workspace.handleViewportDrag({
    opType: 'window', phase, viewportKey: 'ct', deltaX: 15, deltaY: 10, interactionId: 'drag-1'
  })
  drag('start')
  expect(send.mock.calls.map(([op]) => op.viewId)).toEqual(['ct-view', 'ct2-view'])
  send.mockClear()
  const old = right.initialWindowInfo!
  right.initialWindowInfo = { ...old, windowSource: { ...old.windowSource!, domain: '1' } }
  drag('move')
  right.initialWindowInfo = { ...old }
  drag('end')
  expect(send.mock.calls.map(([op]) => op.viewId)).toEqual(['ct-view', 'ct-view'])
})

it('synchronizes CT window and pseudocolor only with compatible layout views', () => {
  const { workspace, send, tab } = linkedLayout()
  tab.layoutSyncPseudocolor = true
  workspace.triggerViewAction({ action: 'windowPreset', value: '480|40' })
  workspace.triggerViewAction({ action: 'pseudocolor', value: 'rainbow' })
  expect(send.mock.calls.map(([op]) => [op.viewId, op.opType])).toEqual([
    ['ct-view', 'window'], ['ct2-view', 'window'], ['ct-view', 'pseudocolor'], ['ct2-view', 'pseudocolor']
  ])
  expect(workspace.viewerTabs.value[0].layoutSlots!.map(slot => slot.pseudocolorPreset))
    .toEqual(['hotiron', 'rainbow', 'rainbow', undefined])
})

it.each([false, true])('routes zoom commands and scoped resets with Zoom / Pan sync=%s, independently of mirroring', (syncView) => {
  const { workspace, send, tab } = openMixedLayout('ct')
  tab.layoutSyncView = syncView
  tab.layoutSyncTransform = !syncView
  for (const scope of ['zoom', 'pan'] as const) {
    send.mockClear()
    workspace.triggerViewAction({ action: 'transformReset', transformScope: scope })
    expect(send.mock.calls.map(([op]) => op.viewId))
      .toEqual(syncView ? ['ct-view', 'pet-view', 'ct2-view'] : ['ct-view'])
  }
  send.mockClear()
  workspace.triggerViewAction({ action: 'transformZoomPreset', transformZoom: 5 })
  expect(send.mock.calls.map(([op]) => [op.viewId,op.zoom]))
    .toEqual(syncView ? [['ct-view',5], ['pet-view',5], ['ct2-view',5]] : [['ct-view',5]])
  expect(workspace.viewerTabs.value[0].layoutSlots!.map(slot => slot.transformState?.zoom))
    .toEqual(syncView ? [5,5,5,undefined] : [undefined,5,undefined,undefined])
})

it('converts linked zoom ticks and resets to each fitted absolute scale', () => {
  const { workspace, send, tab } = openMixedLayout('ct')
  tab.layoutSyncView = true
  tab.layoutSyncTransform = true
  const fits = [4, 2, .5]
  fits.forEach((fitZoom, index) => {
    tab.layoutSlots![index].transformState = {
      rotationDegrees: 90, horFlip: false, verFlip: false, zoom: 3, fitZoom, offsetX: 5
    }
  })
  for (const [action, expected] of [
    [{ action: 'transformZoomPreset', transformZoom: 2 }, [4, 8, 1]],
    [{ action: 'transformZoomPreset', transformZoom: 32 }, [64, 64, 16]],
    [{ action: 'transformReset', transformScope: 'zoom' }, [2, 4, .5]],
    [{ action: 'transformReset', transformScope: 'all' }, [2, 4, .5]]
  ] as const) {
    send.mockClear()
    workspace.triggerViewAction(action)
    expect(send.mock.calls.map(([op]) => op.zoom)).toEqual(expected)
    const transforms = workspace.viewerTabs.value[0].layoutSlots!.slice(0, 3).map(slot => slot.transformState)
    expect(transforms.map(it => it?.fitZoom)).toEqual(fits)
    expect(transforms.map(it => it?.zoom)).toEqual([expected[1], expected[0], expected[2]])
    if (action.action === 'transformZoomPreset' || action.transformScope === 'zoom') {
      expect(transforms.map(it => it?.rotationDegrees)).toEqual([90, 90, 90])
      expect(transforms.map(it => it?.offsetX)).toEqual([5, 5, 5])
    }
  }
})

it('limits a linked volume without capping the slice zoom', () => {
  const { workspace, send, tab } = openMixedLayout('ct')
  tab.layoutSlots![0].viewType = '3D'
  tab.layoutSyncView = true
  tab.layoutSyncTransform = true
  workspace.triggerViewAction({ action: 'transformZoomPreset', transformZoom: 40 })
  expect(send.mock.calls.map(([op]) => [op.viewId,op.zoom]))
    .toEqual([['ct-view',40], ['pet-view',2.35], ['ct2-view',40]])
  expect(workspace.viewerTabs.value[0].layoutSlots!.map(slot => slot.transformState?.zoom))
    .toEqual([2.35,40,40,undefined])
})

it.each([false, true])('links a comparison zoom by the view switch even when rotation sync is %s', (rotationOnly) => {
  const { workspace, send, petInfo, tab } = openMixedLayout('ct')
  workspace.viewerTabs.value = [{
    ...tab,
    viewType: 'CompareStack',
    layoutSlots: undefined,
    compareViewIds: { 'compare-a': 'ct-view', 'compare-b': 'pet-view' },
    compareSeriesModalities: { 'compare-a': 'CT', 'compare-b': 'PT' },
    comparePetInfos: { 'compare-b': petInfo },
    compareSyncTransform: rotationOnly,
    compareSyncView: !rotationOnly
  }]
  workspace.setActiveViewportKey('compare-b')
  for (const action of [
    { action: 'transformZoomPreset', transformZoom: 20 },
    { action: 'transformReset', transformScope: 'pan' },
    { action: 'transformReset', transformScope: 'zoom' }
  ] as const) {
    send.mockClear()
    workspace.triggerViewAction(action)
    expect(send.mock.calls.map(([op]) => op.viewId)).toEqual(rotationOnly ? ['pet-view'] : ['pet-view', 'ct-view'])
    const panes = workspace.viewerTabs.value[0].compareTransformStates!
    const expected = action.action === 'transformReset' && action.transformScope === 'zoom' ? 1 : 20
    expect(panes['compare-b']?.zoom).toBe(expected)
    expect(panes['compare-a']?.zoom ?? 1).toBe(rotationOnly ? 1 : expected)
  }
})
