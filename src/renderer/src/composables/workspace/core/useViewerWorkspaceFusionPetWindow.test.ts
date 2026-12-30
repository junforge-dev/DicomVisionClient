import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { FusionPaneKey, ViewerTabItem, ViewImageResponse } from '../../../types/viewer'
import * as socket from '../../../services/socket'
import { viewerRuntime } from '../../../platform/runtime'
import * as connection from '../connection/useViewerWorkspaceConnection'
import { renderedExportToken, renderedFrameIdentity } from '../views/renderedImageUrlRegistry'
import { createDefaultFusionInfo, createDefaultPetInfo, createEmptyCornerInfo } from '../views/viewerWorkspaceTabs'
import { useViewerWorkspace } from './useViewerWorkspace'

function fusionTab(key = 'group'): ViewerTabItem {
  return {
    key, seriesId: 'ct', title: 'CT + PT', seriesTitle: 'CT', viewType: 'PETCTFusion', viewId: '',
    fusionSeriesIds: { ctSeriesId: 'ct', petSeriesId: 'pt' },
    fusionViewIds: {
      'fusion-ct-ax': 'ct-view', 'fusion-pet-ax': 'pet-view', 'fusion-overlay-ax': 'overlay-view', 'fusion-pet-cor-mip': 'mip-view'
    },
    fusionImages: { 'fusion-ct-ax': 'ct', 'fusion-pet-ax': 'ax', 'fusion-overlay-ax': 'overlay', 'fusion-pet-cor-mip': 'mip' },
    fusionInfo: { ...createDefaultFusionInfo('ct', 'pt'), petWindowMax: 3.30526130132492 },
    petInfo: {
      ...createDefaultPetInfo('pt'), petUnit: 'SUVbw', petWindowMax: 3.30526130132492,
      unitOptions: [
        { unit: 'SUVbw', available: true, label: 'SUVbw', autoWindowMax: 3.18 },
        { unit: 'kBqml', available: true, label: 'kBq/ml', autoWindowMax: 14 }
      ]
    }
  } as ViewerTabItem
}

function harness(viewportKey = 'fusion-pet-ax') {
  const send = vi.spyOn(socket, 'emitViewOperation').mockImplementation(() => {})
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
  onTestFinished(() => {
    wrapper.unmount()
    vi.restoreAllMocks()
  })
  workspace.viewerTabs.value = [fusionTab()]
  workspace.activeTabKey.value = 'group'
  workspace.setActiveViewportKey(viewportKey)
  const drag = (phase: 'start' | 'move' | 'end', deltaX = 0, deltaY = 0, interactionId?: string) =>
    workspace.handleViewportDrag({ viewportKey, opType: 'window', phase, deltaX, deltaY, interactionId })
  const tab = () => workspace.viewerTabs.value[0]
  return { workspace, send, drag, tab }
}

describe('fusion palette bitmap ownership', () => {
  let next = 0
  function palette(pane: FusionPaneKey) {
    const channel = vi.spyOn(connection, 'useViewerWorkspaceConnection')
    const { workspace, send, tab } = harness(pane)
    const receive = channel.mock.calls[0]![0].onImageUpdate
    const viewId = tab().fusionViewIds![pane]!
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:fusion-palette-' + ++next, revokeObjectURL: vi.fn() })
    onTestFinished(() => { vi.unstubAllGlobals() })
    const image = () => tab().fusionImages![pane]!
    const frame = (revision: number, overrides: Partial<ViewImageResponse> = {}) => receive({
      viewId, renderRevision: revision, imageFormat: 'webp', renderIntent: 'full',
      frameId: 'frame-' + revision, dataVersion: 'volume', exportFrameToken: 'token-' + revision,
      fusionInfo: { ...createDefaultFusionInfo('ct', 'pt'), paneRole: pane, revision },
      slice_info: { current: 1, total: 10 }, color: { pseudocolorPreset: 'rainbow' },
      cornerInfo: createEmptyCornerInfo(), ...overrides
    }, new Uint8Array([revision]))
    const recolor = () => {
      workspace.triggerViewAction({ action: 'fusionPanePseudocolor', value: 'fusionPanePseudocolor:' + pane + ':rainbow' })
      expect(send.mock.lastCall?.[0]).toMatchObject({ opType: 'pseudocolor', viewId, pseudocolorPreset: 'rainbow' })
    }
    return { image, frame, recolor, tab, viewId, token: () => renderedExportToken(image(), viewId) }
  }

  const drawings: Partial<ViewImageResponse> = {
    annotations: [{ annotationId: 'a', toolType: 'arrow', text: 'target', color: '#da3456', size: 'md', points: [] }],
    measurements: [{ measurementId: 'm', toolType: 'line', points: [], labelLines: ['5 mm'] }]
  }

  it('keeps the displayed fusion palette with the bitmap until the pane receives the new color', () => {
    const pane = 'fusion-pet-ax'
    const { frame, recolor, tab } = palette(pane)
    frame(1, { ...drawings, color: { pseudocolorPreset: 'bwinverse' } })
    recolor()
    expect(tab().fusionPseudocolorPresets?.[pane]).toBe('bwinverse')
    frame(2, drawings)
    expect(tab().fusionPseudocolorPresets?.[pane]).toBe('rainbow')
  })

  it.each(['fusion-pet-cor-mip', 'fusion-pet-ax'] as const)('retains the new still and its drawings for %s', pane => {
    const { frame, recolor, image, tab, token, viewId } = palette(pane)
    frame(1, drawings)
    const previous = image()
    recolor()
    frame(2, drawings)
    expect(renderedExportToken(previous, viewId)).toBeNull()
    expect(token()).toBe('token-2')
    expect(renderedFrameIdentity(image(), viewId)?.frameId).toBe('frame-2')
    expect(tab().viewportAnnotations?.[pane]).toEqual(drawings.annotations)
    expect(tab().viewportMeasurements?.[pane]).toEqual(drawings.measurements)
    frame(1)
    expect(token()).toBe('token-2')
  })

  it('retains drawings when an older server omits both arrays without granting export rights', () => {
    const pane = 'fusion-pet-ax'
    const { frame, recolor, tab, token } = palette(pane)
    frame(1, drawings)
    recolor()
    frame(2, { frameId: null, exportFrameToken: null })
    expect(token()).toBeNull()
    expect(tab().viewportAnnotations?.[pane]).toEqual(drawings.annotations)
    expect(tab().viewportMeasurements?.[pane]).toEqual(drawings.measurements)
  })

  it('uses only the confirmed new slice after a palette command and never exports a preview or incomplete response', () => {
    const pane = 'fusion-pet-ax'
    const { frame, recolor, tab, token } = palette(pane)
    frame(1, drawings)
    recolor()
    frame(2, { ...drawings, fastPreview: true, renderIntent: 'geometry-preview' })
    expect(token()).toBeNull()
    recolor()
    frame(3, { measurements: [] })
    expect(token()).toBeNull()
    recolor()
    frame(5, { annotations: [], measurements: [], slice_info: { current: 2, total: 10 } })
    frame(4, drawings)
    expect(tab().fusionSliceLabels?.[pane]).toBe('3 / 10')
    expect(tab().viewportAnnotations?.[pane]).toEqual([])
    expect(tab().viewportMeasurements?.[pane]).toEqual([])
    expect(token()).toBe('token-5')
  })
})

describe('fusion registration drag ownership', () => {
  it('rejects registration, scrolling and color changes on a new connection until the group repaints', () => {
    const channel = vi.spyOn(connection, 'useViewerWorkspaceConnection')
    const { workspace, tab, send, drag } = harness('fusion-overlay-ax')
    workspace.connectionState.value = 'connected'
    workspace.connectionState.value = 'disconnected'
    channel.mock.calls[0]![0].onDisconnected()
    workspace.connectionState.value = 'connected'
    workspace.handleFusionConfigChange({ manualRegistration: true })
    workspace.handleViewportWheel(120)
    workspace.triggerViewAction({ action: 'fusionPanePseudocolor', value: 'fusionPanePseudocolor:fusion-pet-ax:rainbow' })
    drag('start')
    drag('move', 63, 7)
    drag('end')
    expect(tab().fusionManualRegistration).not.toBe(true)
    expect(send).not.toHaveBeenCalled()
  })

  function register() {
    const base = harness('fusion-overlay-ax')
    const { workspace, tab } = base
    workspace.connectionState.value = 'connected'
    tab().fusionManualRegistration = true
    const rotate = (phase: 'start' | 'move' | 'end', angle = 0) => workspace.handleFusionRegistrationDrag({
      viewportKey: 'fusion-overlay-ax', phase, subOpType: 'rotate', rotationDeltaDegrees: angle,
      deltaX: angle, deltaY: 0, anchorX: 41, anchorY: 12, currentX: 41 + angle, currentY: 12
    })
    rotate('start')
    rotate('move', 32)
    return { ...base, rotate }
  }

  it('ends only on the original fusion view when switching away and back', () => {
    const { workspace, send, tab, rotate } = register()
    const second = fusionTab('other')
    second.fusionViewIds!['fusion-overlay-ax'] = 'other-overlay'
    second.fusionManualRegistration = true
    workspace.viewerTabs.value.push(second)
    workspace.activeTabKey.value = 'other'
    expect(tab().fusionRegistrationDragActive).toBe(false)
    expect(send.mock.lastCall?.[0]).toMatchObject({ actionType: 'end', viewId: 'overlay-view', rotationDeltaDegrees: 32 })
    const sent = send.mock.calls.length
    rotate('move', 71)
    workspace.activeTabKey.value = 'group'
    rotate('end', 88)
    expect(send.mock.calls).toHaveLength(sent)
    expect(workspace.statusToast.value?.tone).toBe('warning')
  })

  it('does not resume a drag after reconnect and releases it only on explicit exit', () => {
    const { workspace, send, tab, rotate } = register()
    const sent = send.mock.calls.length
    workspace.connectionState.value = 'disconnected'
    workspace.handleFusionConfigChange({ manualRegistration: false })
    workspace.handleFusionConfigChange({ action: 'reset' })
    expect(tab().fusionRegistrationDragActive).toBe(true)
    workspace.connectionState.value = 'connected'
    rotate('move', 52)
    rotate('end', 87)
    expect(send.mock.calls).toHaveLength(sent)
    expect(tab().fusionRegistrationDragActive).toBe(true)
    expect(workspace.statusToast.value?.tone).toBe('warning')
    workspace.handleFusionConfigChange({ manualRegistration: false })
    expect(tab().fusionRegistrationDragActive).toBe(false)
    expect(workspace.statusToast.value).toBeNull()
    expect(send.mock.lastCall?.[0]).toMatchObject({ opType: 'fusionConfig', fusionManualRegistration: false })
    workspace.handleFusionConfigChange({ manualRegistration: true })
    rotate('start')
    rotate('end', 19)
    expect(send.mock.lastCall?.[0]).toMatchObject({ actionType: 'end', rotationDeltaDegrees: 19 })
  })

  it('discards old samples after overlay replacement and never finalizes in the replacement', () => {
    const { send, tab, rotate } = register()
    const sent = send.mock.calls.length
    tab().fusionViewIds!['fusion-overlay-ax'] = 'replacement'
    rotate('end', 48)
    tab().fusionViewIds!['fusion-overlay-ax'] = 'overlay-view'
    rotate('end', 98)
    expect(send.mock.calls).toHaveLength(sent)
  })

  it('reports a background interruption only when visible and ignores the old pointer-up', () => {
    const { send, tab, rotate, workspace } = register()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(tab().fusionRegistrationDragActive).toBe(false)
    expect(send.mock.lastCall?.[0]).toMatchObject({ actionType: 'end', rotationDeltaDegrees: 32 })
    expect(workspace.statusToast.value).toBeNull()
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    const sent = send.mock.calls.length
    rotate('end', 120)
    expect(send.mock.calls).toHaveLength(sent)
    expect(workspace.statusToast.value?.tone).toBe('warning')
    rotate('start')
    expect(workspace.statusToast.value).toBeNull()
  })

  it('unlocks on explicit disable and ignores the release from the previous mode', () => {
    const { workspace, send, tab, rotate } = register()
    workspace.handleFusionConfigChange({ manualRegistration: false })
    expect(tab().fusionRegistrationDragActive).toBe(false)
    workspace.handleFusionConfigChange({ manualRegistration: true })
    rotate('end', 98)
    expect(send.mock.lastCall?.[0]).toMatchObject({ opType: 'fusionConfig', fusionManualRegistration: true })
  })
})

describe('PET fusion window gestures', () => {
  it.each(['fusion-pet-ax', 'fusion-pet-cor-mip'])('uses the full release displacement on %s after a late preview', (key) => {
    const { drag, tab, send } = harness(key)
    const origin = tab().fusionInfo!.petWindowMax!
    drag('start')
    drag('move', 40, -30)
    expect(send.mock.lastCall?.[0].fusionPetWindowMax).toBeCloseTo(origin * 1.7)
    tab().fusionInfo!.petWindowMax = 5.42613747
    drag('end', 40, -30)
    expect(send.mock.lastCall?.[0]).toMatchObject({ actionType: 'end', fusionPetWindowMin: 0 })
    expect(send.mock.lastCall?.[0].fusionPetWindowMax).toBeCloseTo(origin * 1.7, 8)
    expect(tab().fusionInfo!.petWindowMax).toBeCloseTo(origin * 1.7, 8)
  })

  it('honours a release between move events and a return to the gesture origin', () => {
    const { drag, tab, send } = harness()
    const origin = tab().fusionInfo!.petWindowMax!
    drag('start')
    drag('end', 20)
    expect(send.mock.lastCall?.[0].fusionPetWindowMax).toBeCloseTo(origin * 1.2)
    drag('start')
    drag('move', 50)
    drag('end', 0)
    expect(send.mock.lastCall?.[0].fusionPetWindowMax).toBeCloseTo(origin * 1.2)
  })

  it('ignores a replaced gesture and a release after leaving and returning to the same tab', () => {
    const { drag, workspace, send } = harness()
    drag('start', 0, 0, 'old')
    drag('start', 0, 0, 'new')
    drag('end', 60, 0, 'old')
    expect(send).not.toHaveBeenCalled()
    workspace.viewerTabs.value.push(fusionTab('other'))
    workspace.activeTabKey.value = 'other'
    workspace.activeTabKey.value = 'group'
    drag('end', 20, 0, 'new')
    expect(send).not.toHaveBeenCalled()
  })

  it('retains the displayed unit and blocks old drags and pending values during conversion', () => {
    const { drag, tab, workspace, send } = harness()
    drag('start')
    workspace.handleFusionConfigChange({ petUnit: 'kBqml' })
    expect(tab().fusionInfo?.petUnit).toBe('SUVbw')
    expect(tab().pendingFusionPetUnit?.unit).toBe('kBqml')
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ fusionPetUnit: 'kBqml' }))
    send.mockClear()
    drag('move', 40)
    workspace.handleFusionConfigChange({ petWindowMax: 4.5 })
    workspace.triggerViewAction({ action: 'fusionPetControlWindowMax', value: 'fusionPetControlWindowMax:12' })
    workspace.handleFusionConfigChange({ petUnit: 'SUVbw' })
    drag('start', 0, 0, 'pending')
    drag('end', 30, 0, 'pending')
    tab().fusionInfo!.petUnit = 'kBqml'
    tab().fusionInfo!.petWindowMax = 14
    tab().pendingFusionPetUnit = null
    drag('end', 20)
    expect(send).not.toHaveBeenCalled()
    drag('start')
    drag('end', 10)
    expect(send.mock.lastCall?.[0].fusionPetWindowMax).toBeCloseTo(15.4)
  })

  it('uses the calibrated lower bound only for the matching automatic range', () => {
    const { tab, workspace, send } = harness()
    Object.assign(tab().petInfo!.unitOptions![0], { autoWindowMin: -3, autoWindowMax: 17 })
    workspace.triggerViewAction({ action: 'fusionPetDisplayReset' })
    expect(send.mock.lastCall?.[0]).toMatchObject({
      opType: 'fusionConfig', fusionPetUnit: 'SUVbw', fusionPetWindowMin: -3, fusionPetWindowMax: 17
    })
    workspace.handleFusionConfigChange({ petUnit: 'SUVbw', petWindowMin: -3, petWindowMax: 9 })
    expect(send.mock.lastCall?.[0]).toMatchObject({ fusionPetWindowMin: 0, fusionPetWindowMax: 9 })
    workspace.triggerViewAction({ action: 'fusionPetWindow', value: 'fusionPetWindow:-3:6.25' })
    expect(send.mock.lastCall?.[0]).toMatchObject({ fusionPetWindowMin: 0, fusionPetWindowMax: 6.25 })
  })

  it('sends a cross-unit reset as one configuration with the corresponding range', () => {
    const { tab, workspace, send } = harness()
    tab().fusionInfo!.petUnit = tab().petInfo!.petUnit = 'kBqml'
    workspace.triggerViewAction({ action: 'fusionPetDisplayReset' })
    const ranges = send.mock.calls.map(([op]) => op).filter(op => op.fusionPetUnit || op.fusionPetWindowMax != null)
    expect(ranges).toEqual([expect.objectContaining({ fusionPetUnit: 'SUVbw', fusionPetWindowMin: 0, fusionPetWindowMax: 3.18 })])
  })
})
