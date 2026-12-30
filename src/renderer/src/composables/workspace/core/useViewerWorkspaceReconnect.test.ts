import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ViewerCanvasStage from '../../../components/viewer/views/ViewerCanvasStage.vue'
import { viewerRuntime } from '../../../platform/runtime'
import { imagingModeController } from '../../../rendering/modes/imagingMode'
import { registerPresentedExportPane } from '../../../rendering/presentedExportFrame'
import * as workspaceIdentity from '../../../services/workspaceIdentity'
import type { SliceRequest } from '../../../rendering/slice/protocol'
import { clearSliceViewports, getSliceViewport, hoverSlice, resizeSliceViewport } from '../../../rendering/slice/runtime'
import { api } from '../../../services/api'
import { threeDTransportMode } from '../../../services/threeDWebRtcTransport'
import { createDefaultMprSegmentationConfig, normalizeMprThresholdRegion, normalizeMprThresholdRegionBox,
  type FolderSeriesItem } from '../../../types/viewer'
import { useUiPreferences } from '../../ui/useUiPreferences'
import { petRangePresentation, petWindowTarget } from '../operations/petIntensityRange'
import { createDefaultVolumeRenderConfig } from '../volume/volumeRenderConfig'
import { createDefaultPetInfo, createEmptyCornerInfo, createTab } from '../views/viewerWorkspaceTabs'
import { useViewerWorkspace } from './useViewerWorkspace'

const io = vi.hoisted(() => vi.fn())
const postApi = vi.hoisted(() => vi.fn())
vi.mock('socket.io-client', () => ({ io }))
vi.mock('../../../services/typedApi', () => ({
  postApi,
  getSeriesCorners: async () => ({ data: { cornerInfo: createEmptyCornerInfo() } })
}))

type Ack = (error: Error | null, response?: { ok: boolean; transport?: string; sharedInitialResize?: boolean }) => void
function createEvents() {
  type Listener = (...args: unknown[]) => void
  const listeners = new Map<string, Set<Listener>>()
  return {
    on(name: string, listener: Listener) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name)!.add(listener)
    },
    off(name: string, listener: Listener) { listeners.get(name)?.delete(listener) },
    listeners: (name: string) => [...(listeners.get(name) ?? [])],
    emit(name: string, ...args: unknown[]) { listeners.get(name)?.forEach(listener => listener(...args)) }
  }
}

let dispose: (() => void) | undefined
afterEach(async () => {
  dispose?.()
  vi.useRealTimers()
  await flushPromises()
  clearSliceViewports()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

// A silent bind subscribes immediately, independently of when its ACK arrives.
// The HTTP resize and the socket pixels can complete in either order.
async function setup({ holdConfig = false, holdBind = false, holdPixels = false, holdResize = false,
  dropBinds = false, dropSize = false, holdSocketSize = false, holdFirstFor = '', legacy = false,
  delaySizeRequest = false, losePalette = false, holdRebind = false, timeoutRebind = false } = {}) {
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: true, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(true)
  const events = createEvents()
  const socket = {
    id: 'first', connected: true, io: { ...createEvents(), engine: createEvents() },
    timeout: vi.fn().mockReturnThis(), disconnect: vi.fn(), emit: vi.fn(),
    on: events.on, off: events.off, listeners: events.listeners
  }
  const sized = new Set<string>(), bound = new Set<string>()
  const config: Ack[] = [], bindings: Ack[] = [], resized: (() => void)[] = []
  const palettes: Ack[] = []
  const reconnectAcks: Ack[] = []
  const syncAcks: Ack[] = []
  const frames: string[] = [], socketSizes: string[] = [], sizing: Ack[] = []
  const heldFrames: (() => void)[] = []
  function send(viewId: string, deliver = false, revision = 1) {
    if ((holdPixels && !deliver) || !sized.has(viewId) || !bound.has(viewId) || !socket.connected) return
    frames.push(viewId)
    const receive = () => events.emit('slice_result', {
      protocol: 'slice-v1', viewId, requestId: '', generation: 0, frameId: 'f' + (revision - 1), dataVersion: 'v1', byteOrder: 'little',
      geometry: { width: 1, height: 1, spacing: [1, 1], frameOfReferenceUid: null, pixelToPatient: null, patientToPixel: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4, unit: 'HU', monochrome1: false }],
      metadata: { viewId, viewType: 'Stack', seriesId: viewId, renderRevision: revision,
        cornerInfo: createEmptyCornerInfo(), numericNavigationGeneration: 0, slice_info: { current: 0, total: 20 } }
    }, new Float32Array([0]).buffer)
    if (viewId === holdFirstFor && !heldFrames.length) heldFrames.push(receive)
    else receive()
  }
  socket.emit.mockImplementation((event, payload, ack?: Ack) => {
    // The service emits hover_info before the empty ACK. Tests control the
    // response and can release that specific ACK through outgoing.mock.calls.
    if (event === 'view_hover') return
    if (event === 'first_frame_sync' && ack) {
      expect(payload).toEqual({})
      syncAcks.push(ack)
      setTimeout(() => ack(new Error('operation has timed out')), socket.timeout.mock.lastCall![0])
      return
    }
    if (event === 'webrtc_3d_config' && holdConfig && ack) return config.push(ack)
    if (event === 'view_operation' && payload.pseudocolorPreset && losePalette && ack) return palettes.push(ack)
    if (event === 'set_view_size') {
      expect(payload).toMatchObject({ size: { width: 640, height: 420 }, sliceProtocol: 'slice-v1' })
      socketSizes.push(payload.viewId)
      if (dropSize && ack) return sizing.push(ack)
      sized.add(payload.viewId)
      bound.add(payload.viewId)
      send(payload.viewId)
      if (holdSocketSize && ack) return sizing.push(ack)
      return ack?.(null)
    }
    if (event === 'bind_view') {
      if (!dropBinds || payload.render !== false) bound.add(payload.viewId)
      if (payload.render !== false) {
        if (timeoutRebind && ack) {
          // A reconnect sharing the queued HTTP render subscribes without
          // new pixels. Socket.IO discards the callback after its timeout.
          events.emit('view_bound', { viewId: payload.viewId })
          setTimeout(() => ack(new Error('operation has timed out')), socket.timeout.mock.lastCall![0])
          return
        }
        if (holdRebind && ack) return reconnectAcks.push(ack)
        send(payload.viewId)
      }
      if (holdBind && ack) return bindings.push(ack)
    }
    ack?.(null, { ok: true, transport: 'webp' })
  })
  io.mockReturnValue(socket)
  const sizes: string[] = []
  const replacementViewIds = new Map<string, string>()
  postApi.mockImplementation(async (op, body) => {
    if (op === 'CreateViewApiV1ViewCreatePost') return { viewId: replacementViewIds.get(body.seriesId) ?? body.seriesId }
    if (op === 'SetViewSizeApiV1ViewSetSizePost') {
      if (delaySizeRequest) await new Promise<void>(resolve => resized.push(resolve))
      sized.add(body.viewId)
      sizes.push(body.viewId)
      send(body.viewId)
      if (holdResize) await new Promise<void>(resolve => resized.push(resolve))
      if (!legacy) return { supportsConditionalBind: true }
    }
    return {}
  })
  let ws!: ReturnType<typeof useViewerWorkspace>
  const root = mount(defineComponent({ setup() { ws = useViewerWorkspace(); return () => h('div') } }))
  const stage = document.createElement('div')
  stage.dataset.activeRenderSurface = 'true'
  stage.dataset.viewportKey = 'single'
  stage.getBoundingClientRect = () => new DOMRect(0, 0, 640, 420)
  document.body.appendChild(stage)
  dispose = () => {
    root.unmount()
    stage.remove()
    for (const ack of [...config, ...bindings, ...sizing, ...palettes]) ack(new Error('closed'))
    for (const resolve of resized) resolve()
  }
  await flushPromises()
  ws.seriesList.value = ['a', 'b'].map(seriesId => ({
    seriesId, seriesDescription: seriesId, seriesInstanceUid: seriesId, studyInstanceUid: 'study',
    modality: 'CT', width: 512, height: 512, instanceCount: 20, isImageSeries: true
  } as FolderSeriesItem))
  const ready = () => ws.setViewerStage({ element: stage, viewportKey: 'single', viewportElements: { single: stage } })
  ready()
  const open = (id = 'a') => ws.openSeriesView(id, 'Stack', { useHangingProtocol: false })
  function connect(conditional: boolean | 'sync' = false, workspaceGeneration?: string) {
    socket.connected = true
    socket.io.emit('open')
    if (workspaceGeneration) events.emit('connected', { sid: socket.id, workspaceId: workspaceIdentity.getWorkspaceId(), workspaceGeneration })
    if (conditional) {
      const capabilities = ['slice-v1', 'conditional-first-frame-v1']
      if (conditional === 'sync') capabilities.push('first-frame-sync-v1')
      events.emit('connected', { sid: socket.id, capabilities })
    }
    events.emit('connect')
  }
  function disconnect() {
    socket.connected = false
    bound.clear()
    events.emit('disconnect')
    socket.id += '-next'
    socket.io.engine = createEvents()
  }
  connect()
  await flushPromises()
  const renders = () => socket.emit.mock.calls.filter(([event, body]) => event === 'bind_view' && body.render !== false)
    .map(([, body]) => body.viewId)
  return { ws, open, config, bindings, resized, frames, sizes, socketSizes, sizing, renders, disconnect, connect, palettes,
    reconnectAcks, syncAcks, events, incoming: (data: string | ArrayBuffer) => socket.io.engine.emit('data', data),
    outgoing: socket.emit, ready, send, stage, heldFrames, replacementViewIds }
}

describe('MPR thresholds across socket sessions', () => {
  async function thresholdEditor() {
    const { ws, outgoing, disconnect, connect } = await setup({ holdPixels: true })
    const tab = createTab(ws.seriesList.value[0]!, 'MPR')
    const region = normalizeMprThresholdRegion({
      id: 'r1', thresholdMode: 'hu', thresholdHu: 300,
      box: normalizeMprThresholdRegionBox({ sourceViewport: 'mpr-ax', depthMm: 10 })!
    })!
    tab.viewportViewIds = { 'mpr-ax': 'ax' }
    tab.mprSegmentationConfig = {
      ...createDefaultMprSegmentationConfig(), enabled: true, supportsDataVersionCheck: true,
      selectedRegionId: region.id, thresholdRegions: [region]
    }
    ws.viewerTabs.value = [tab]
    ws.activeTabKey.value = tab.key
    ws.setActiveViewportKey('mpr-ax')
    const painted = ref(true)
    const dataVersion = 'volume::' + 'a'.repeat(64)
    const remove = registerPresentedExportPane({
      matches: (id, key) => id === 'ax' && key === 'mpr-ax',
      readIdentity: () => painted.value ? { mode: 'remote', frameId: 'shown', dataVersion } : null,
      read: () => null, readNumericCorners: () => null
    })
    const config = () => ws.activeTab.value!.mprSegmentationConfig!
    const edit = (actionType: 'move' | 'end', value: number) => ws.triggerViewAction({
      action: 'mprSegmentation', actionType,
      segmentationConfig: { ...config(), thresholdRegions: [{ ...region, thresholdHu: value, thresholdValue: value }] }
    })
    const sent = () => outgoing.mock.calls
      .filter(([event, p]) => event === 'view_operation' && p.opType === 'mprSegmentation')
      .map(([, p]) => [p.actionType, p.mprSegmentationConfig.thresholdRegions[0].thresholdHu])
    return { disconnect, connect, painted, remove, config, edit, sent }
  }

  it.each(['before', 'during'])('drops a pending move queued %s a disconnect', async when => {
    const { disconnect, connect, remove, edit, sent } = await thresholdEditor()
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
    try {
      if (when === 'during') disconnect()
      edit('move', 24)
      vi.advanceTimersByTime(35)
      edit('move', 42) // Inside the 80 ms segmentation interval.
      if (when === 'before') disconnect()
      const expected = when === 'before' ? [['move', 24]] : []
      expect(sent()).toEqual(expected)
      vi.advanceTimersByTime(20)
      connect()
      await vi.advanceTimersByTimeAsync(120)
      expect(sent()).toEqual(expected)
      edit('end', 51)
      expect(sent()).toEqual([...expected, ['end', 51]])
    } finally { remove() }
  })

  it.each(['move', 'end'] as const)('leaves the confirmed threshold untouched on an offline %s', async action => {
    const { disconnect, remove, config, edit, sent } = await thresholdEditor()
    try {
      disconnect()
      edit(action, 24)
      await flushPromises()
      expect(sent()).toEqual([])
      expect(config().clientRevision).toBe(0)
      expect(config().thresholdRegions[0]?.thresholdHu).toBe(300)
    } finally { remove() }
  })

  it('can still finish a drag during a repaint on the same connection', async () => {
    const { painted, remove, edit, sent } = await thresholdEditor()
    try {
      edit('move', 24)
      painted.value = false
      edit('end', 42)
      expect(sent()).toEqual([['move', 24], ['end', 42]])
    } finally { remove() }
  })
})

describe('reconnecting to a replaced workspace', () => {
  const a = 'a'.repeat(32)
  const b = 'b'.repeat(32)
  const announce = (viewer: Awaited<ReturnType<typeof setup>>, workspaceGeneration: unknown,
                    sid = 'first', workspaceId = workspaceIdentity.getWorkspaceId()) =>
    viewer.events.emit('connected', { sid, workspaceId, workspaceGeneration })

  function presentation(viewId: string) {
    const painted = ref(false)
    const unregister = registerPresentedExportPane({
      matches: (id, key) => id === viewId && key === 'single',
      readIdentity: () => painted.value ? { frameId: 'shown', dataVersion: 'v1', mode: 'numeric' } : null,
      read: () => null, readNumericCorners: () => null
    })
    return { painted, unregister }
  }

  it('keeps the expiry warning through reimport until the new frame is presented', async () => {
    const viewer = await setup()
    const { ws } = viewer
    announce(viewer, a)
    const original = ws.seriesList.value.slice()
    await viewer.open('a')
    viewer.disconnect()
    viewer.connect(false, b)
    await flushPromises()
    const warning = ws.statusToast.value
    expect(warning?.message).toMatch(/过期|expired/i)
    ws.seriesList.value = original
    const next = presentation('b')
    try {
      await viewer.open('b')
      await flushPromises()
      expect(ws.activeTab.value?.viewId).toBe('b')
      expect(ws.statusToast.value).toBe(warning)
      next.painted.value = true
      await flushPromises()
      expect(ws.statusToast.value).toBeNull()
    } finally { next.unregister() }
  })

  it.each([false, true])('only clears the failed tab notice after its replacement paints (new warning: %s)', async superseded => {
    const viewer = await setup()
    const { ws, events } = viewer
    announce(viewer, a)
    await viewer.open('a')
    await viewer.open('b')
    events.emit('render_error', { viewId: 'a', code: 'view-unavailable', workspaceGeneration: a })
    const warning = ws.statusToast.value
    expect(warning?.message).toMatch(/视图已失效|view is unavailable/i)
    const other = presentation('b'), next = presentation('new-a')
    try {
      other.painted.value = true
      await flushPromises()
      expect(ws.statusToast.value).toBe(warning)
      viewer.replacementViewIds.set('a', 'new-a')
      await viewer.open('a')
      await flushPromises()
      expect(ws.activeTab.value?.viewId).toBe('new-a')
      expect(ws.statusToast.value).toBe(warning)
      // A later message, even one with identical text and tone, has a different owner.
      if (superseded) ws.showStatusToast(warning!.message, 'warning')
      const latest = ws.statusToast.value
      next.painted.value = true
      await flushPromises()
      expect(ws.statusToast.value).toBe(superseded ? latest : null)
      expect(ws.viewerTabs.value.map(t => t.viewId)).toEqual(['b', 'new-a'])
    } finally {
      other.unregister()
      next.unregister()
    }
  })

  it.each(['before-connect', 'after-connect', 'only-list'])('retires stale pixels and sources on replacement (%s)', async when => {
    const viewer = await setup()
    const { ws } = viewer
    announce(viewer, a)
    if (when !== 'only-list') await viewer.open('a')
    const epoch = ws.workspaceEpoch.value
    viewer.disconnect()
    expect(ws.seriesList.value).toHaveLength(2)
    if (when === 'before-connect') viewer.connect(false, b)
    else {
      viewer.connect()
      announce(viewer, b, 'first-next')
    }
    await flushPromises()
    expect(ws.viewerTabs.value).toHaveLength(0)
    expect(ws.activeTabKey.value).toBe('')
    expect(ws.seriesList.value).toHaveLength(0)
    expect(ws.workspaceEpoch.value).toBe(epoch + 1)
    expect(ws.statusToast.value).toMatchObject({ tone: 'warning' })
    expect(ws.statusToast.value?.message).toMatch(/过期|expired/i)
  })

  it('ignores unverified, repeated and delayed announcements while accepting the same workspace', async () => {
    const viewer = await setup()
    const { ws } = viewer
    announce(viewer, a)
    await viewer.open('a')
    const epoch = ws.workspaceEpoch.value
    viewer.disconnect()
    viewer.connect()
    announce(viewer, b, 'first')
    announce(viewer, b, 'first-next', 'other')
    for (const invalid of [null, '', 'not-a-version', '0'.repeat(33), [b], undefined]) announce(viewer, invalid, 'first-next')
    announce(viewer, a, 'first-next')
    announce(viewer, b, 'first-next')
    await flushPromises()
    expect(ws.workspaceEpoch.value).toBe(epoch)
    expect(ws.viewerTabs.value).toHaveLength(1)
    expect(ws.seriesList.value).toHaveLength(2)
  })

  it('never interprets ordinary errors or a missing single view as loss of every open study', async () => {
    const viewer = await setup()
    const { ws, events } = viewer
    announce(viewer, a)
    await viewer.open('a')
    await viewer.open('b')
    const epoch = ws.workspaceEpoch.value
    const failed = { message: 'viewId not found', viewId: 'a', code: 'view-unavailable', workspaceGeneration: a }
    const [previous] = events.listeners('render_error')
    events.emit('render_error', { message: failed.message, viewId: failed.viewId })
    viewer.disconnect()
    viewer.connect(false, a)
    previous(failed)
    events.emit('render_error', { ...failed, workspaceGeneration: b })
    events.emit('render_error', { ...failed, viewId: 'already-closed' })
    expect(ws.viewerTabs.value).toHaveLength(2)
    const active = getSliceViewport('b')
    expect(active).toBeDefined()
    events.emit('render_error', failed)
    await flushPromises()
    expect(ws.workspaceEpoch.value).toBe(epoch)
    expect(ws.seriesList.value).toHaveLength(2)
    expect(ws.viewerTabs.value.map(t => t.viewId)).toEqual(['b'])
    expect(ws.activeTab.value?.viewId).toBe('b')
    expect(getSliceViewport('a')).toBeUndefined()
    expect(getSliceViewport('b')).toBe(active)
    expect(hoverSlice('b', .5, .5)?.pixelValue).toBe(0)
    expect(ws.statusToast.value).toMatchObject({ tone: 'warning' })
  })
})

describe('PET range controls across connections', () => {
  it.each([
    ['PET', 'bitmap'], ['MPR', 'bitmap'], ['PET', 'numeric'], ['MPR', 'numeric']
  ] as const)('cannot reuse a previous %s %s frame after reconnecting', async (viewType, transport) => {
    const viewer = await setup({ holdPixels: true })
    await viewer.open('a')
    const { ws } = viewer
    const key = viewType === 'MPR' ? 'mpr-ax' : 'single'
    const tab = () => ws.viewerTabs.value[0]
    const viewId = tab().viewId!
    const version = 'volume::' + 'a'.repeat(64)
    const petInfo = { ...createDefaultPetInfo('a'), supportsPetWindowCheck: true, petWindowMax: 42 }
    ws.viewerTabs.value = [{
      ...tab(), viewType, petInfo, petFrameVersion: version,
      ...(viewType === 'MPR' ? { viewportViewIds: { 'mpr-ax': viewId } } : {})
    }]
    const numeric = (renderRevision = 10) => viewer.events.emit('slice_result', {
      protocol: 'slice-v1', viewId, requestId: '', generation: 0, frameId: 'f', dataVersion: version, byteOrder: 'little',
      geometry: { width: 1, height: 1, spacing: [1, 1], pixelToPatient: null, patientToPixel: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4, unit: 'source', monochrome1: false }],
      metadata: { viewId, viewType, seriesId: 'a', petInfo, renderRevision, cornerInfo: createEmptyCornerInfo(),
        ...(viewType === 'MPR' ? { mprPlane: { viewport: key } } : { slice_info: { current: 0, total: 1 } }) }
    }, new Float32Array([20]).buffer)
    if (transport === 'numeric') {
      numeric()
      expect(getSliceViewport(viewId)?.frame.header.frameId).toBe('f')
    }
    const painted = ref(true)
    const remove = registerPresentedExportPane({
      matches: (id, pane) => id === viewId && pane === key,
      readIdentity: () => painted.value ? { frameId: 'f', dataVersion: version, mode: 'remote' } : null,
      readDisplayedVolume: () => version, read: () => null, readNumericCorners: () => null
    })
    try {
      expect(petRangePresentation(tab())).toBe('ready')
      painted.value = false
      expect.soft(petRangePresentation(tab())).toBe('refreshing')
      viewer.disconnect()
      expect.soft(petRangePresentation(tab())).toBe('blocked')
      if (transport === 'numeric') {
        resizeSliceViewport(viewId, 210, 450)
        expect(petRangePresentation(tab())).toBe('blocked')
      }
      viewer.connect()
      await flushPromises()
      if (transport === 'numeric') {
        numeric(9) // a stale render
        resizeSliceViewport(viewId, 450, 210)
      }
      painted.value = true // decode of the last bitmap from the previous socket
      expect.soft(petRangePresentation(tab())).toBe('blocked')
      expect.soft(petWindowTarget(tab())).toBeUndefined()
      if (transport === 'numeric') numeric() // a new socket may send the same frame ID
      else viewer.events.emit('image_update', {
        viewId, renderRevision: 10, frameId: 'new', dataVersion: version, petInfo, imageFormat: 'webp'
      }, new Uint8Array([1]))
      await flushPromises()
      expect(petRangePresentation(tab())).toBe('ready')
      expect(tab().petFrameVersion).toBe(version)
    } finally { remove() }
  })
})

describe('standalone volume gesture handoff', () => {
  async function volume(next: '3D' | 'Stack' | 'MPR' = '3D') {
    const { ws, events, outgoing, disconnect, connect } = await setup({ holdPixels: true })
    ws.viewerTabs.value = ws.seriesList.value.map((series, i) => ({
      ...createTab(series, i ? next : '3D'), viewId: series.seriesId
    }))
    const select = (index: number) => {
      ws.activeTabKey.value = ws.viewerTabs.value[index]!.key
      ws.setActiveViewportKey('volume')
    }
    select(0)
    const drag = (opType: 'rotate3d' | 'zoom' | 'pan' | 'window', interactionId: string) => {
      for (const phase of ['start', 'move', 'end'] as const) {
        ws.handleViewportDrag({ viewportKey: 'volume', opType, phase, interactionId,
          deltaX: 2, deltaY: 3, canvasWidth: 640, canvasHeight: 420, canvasX: 200, canvasY: 110 })
      }
      expect(outgoing).toHaveBeenCalledWith('view_operation',
        expect.objectContaining({ opType, interactionId, actionType: 'end' }))
    }
    const frame = (renderRevision: number, interactionId?: string, fastPreview = false, viewId = 'a') =>
      events.emit('image_update', { viewId, renderRevision, interactionId, fastPreview,
        renderIntent: fastPreview ? 'geometry-preview' : 'full', imageFormat: 'webp',
        frameId: 'f' + renderRevision, dataVersion: 'volume', cornerInfo: createEmptyCornerInfo()
      }, new Uint8Array([renderRevision]))
    const revision = () => ws.activeTab.value!.imageUpdateRevisions?.[ws.activeTab.value!.viewId]
    frame(1)
    expect(revision()).toBe(1)
    return { ws, events, outgoing, drag, frame, select, revision, disconnect, connect }
  }

  it.each(['pan', 'zoom'] as const)('lets %s replace a rotation whose final was superseded', async op => {
    const { drag, frame, revision } = await volume()
    drag('rotate3d', 'rotate')
    drag(op, 'pinch')
    frame(2, 'rotate', true)
    expect(revision()).toBe(1)
    frame(3, 'pinch', true)
    expect(revision()).toBe(3)
    frame(4, 'pinch')
    frame(5, 'rotate', true)
    frame(6, 'rotate')
    expect(revision()).toBe(4)
    frame(7) // Untagged resize after the final still.
    expect(revision()).toBe(7)
  })

  it.each([true, false])('hands 3D PET intensity drags back to rotation (prior rotation settled %s)', async settled => {
    const { ws, drag, frame, revision } = await volume()
    const tab = ws.activeTab.value!
    tab.seriesModality = 'PT'
    tab.petInfo = createDefaultPetInfo('a')
    drag('rotate3d', 'start')
    frame(2, 'start', !settled)
    drag('window', 'first')
    frame(3, 'first', true)
    expect(revision()).toBe(3)
    frame(4, 'first')
    drag('window', 'second')
    frame(5, 'first')
    expect(revision()).toBe(4)
    frame(6, 'second')
    expect(revision()).toBe(6)
    drag('rotate3d', 'back')
    frame(7, 'second', true)
    expect(revision()).toBe(6)
    frame(8, 'back')
    expect(revision()).toBe(8)
  })

  it.each(['Layout', 'CompareStack'] as const)('routes PET upper limits only to the selected %s view', async viewType => {
    const { ws, outgoing } = await setup({ holdPixels: true })
    const pet = { ...createDefaultPetInfo('a'), petUnit: 'SUVbw', controlWindowMax: 30, petWindowMax: 5 }
    const key = viewType === 'Layout' ? 'slot-a' : 'compare-a'
    ws.viewerTabs.value = [{
      ...createTab(ws.seriesList.value[0]!, 'PET'), viewType, viewId: '',
      compareViewIds: { 'compare-a': 'a', 'compare-b': 'b' },
      compareSeriesIds: { 'compare-a': 'a', 'compare-b': 'b' },
      comparePetInfos: { 'compare-a': pet },
      layoutSlots: [
        { id: 'slot-a', row: 0, column: 0, rowSpan: 1, columnSpan: 1, viewId: 'a', seriesId: 'a', viewType: 'PET', petInfo: pet },
        { id: 'slot-b', row: 0, column: 1, rowSpan: 1, columnSpan: 1, viewId: 'b', seriesId: 'b', viewType: 'Stack' }
      ]
    }]
    ws.activeTabKey.value = ws.viewerTabs.value[0]!.key
    ws.setActiveViewportKey(key)
    const setUpper = (value: string) => ws.triggerViewAction({ action: 'petWindow', value: 'petWindow:0:' + value })
    outgoing.mockClear()
    setUpper('6.25')
    expect(outgoing).toHaveBeenCalledExactlyOnceWith('view_operation',
      expect.objectContaining({ opType: 'petConfig', viewId: 'a', petWindowMin: 0, petWindowMax: 6.25 }))
    outgoing.mockClear()
    setUpper('0')
    setUpper('NaN')
    ws.setActiveViewportKey('missing')
    setUpper('7')
    ws.setActiveViewportKey(viewType === 'Layout' ? 'slot-b' : 'compare-b')
    setUpper('8')
    ws.setActiveViewportKey(key)
    const tab = ws.activeTab.value!
    if (viewType === 'Layout') tab.layoutSlots![0]!.seriesId = 'new'
    else tab.compareSeriesIds!['compare-a'] = 'new'
    setUpper('9')
    expect(outgoing).not.toHaveBeenCalled()
  })

  async function petVolume() {
    const view = await volume()
    const tab = view.ws.activeTab.value!
    tab.seriesModality = 'PT'
    tab.petInfo = {
      ...createDefaultPetInfo('a'), petUnit: 'SUVbw', controlWindowMax: 30,
      unitOptions: [
        { unit: 'SUVbw', available: true, label: 'SUVbw', autoWindowMax: 4.5, controlWindowMax: 30 },
        { unit: 'kBqml', available: true, label: 'kBq/ml', autoWindowMax: 20, controlWindowMax: 20 }
      ]
    }
    return view
  }

  it.each(['rotate3d', 'window'] as const)('keeps the %s still when reselecting the current PET settings produces no replacement', async op => {
    const { ws, outgoing, drag, frame, revision } = await petVolume()
    drag(op, 'current')
    frame(3, 'current', true)
    ws.triggerViewAction({ action: 'petControlWindowMax', value: 'petControlWindowMax:30' })
    ws.triggerViewAction({ action: 'petUnit', value: 'petUnit:SUVbw' })
    expect(outgoing).toHaveBeenLastCalledWith('view_operation',
      expect.objectContaining({ opType: 'petConfig', viewId: 'a', petUnit: 'SUVbw', petControlWindowMax: 30 }))
    frame(2) // A stale untagged frame discarded by the image reducer cannot settle the gesture.
    frame(4, undefined, true)
    expect(revision()).toBe(3)
    frame(5, 'current')
    expect(revision()).toBe(5)
    frame(6, 'current', true)
    expect(revision()).toBe(5)
  })

  it('accepts a replacement after switching PET units and immediately setting the upper bound', async () => {
    const { ws, outgoing, drag, frame, revision } = await petVolume()
    drag('window', 'before')
    frame(2, 'before', true)
    ws.triggerViewAction({ action: 'petUnit', value: 'petUnit:kBqml' })
    ws.triggerViewAction({ action: 'petWindow', value: 'petWindow:0:7' })
    expect(outgoing).toHaveBeenLastCalledWith('view_operation',
      expect.objectContaining({ opType: 'petConfig', viewId: 'a', petWindowMax: 7, petControlWindowMax: 20 }))
    frame(3)
    frame(4, 'before')
    expect(revision()).toBe(3)
    frame(5)
    frame(6, 'before', true)
    expect(revision()).toBe(5)
  })

  it('does not allow an old untagged PET replacement to settle a newer gesture', async () => {
    const { ws, drag, frame, revision } = await petVolume()
    drag('window', 'before')
    ws.triggerViewAction({ action: 'petControlWindowMax', value: 'petControlWindowMax:30' })
    drag('rotate3d', 'after')
    frame(2, 'after', true)
    frame(3)
    frame(4, 'before')
    expect(revision()).toBe(2)
    frame(5, 'after')
    expect(revision()).toBe(5)
  })

  it.each(['accepted', 'legacy', 'rejected'] as const)('waits for actual pixels if an earlier checked setting has a late %s ACK', async reply => {
    const { ws, outgoing, drag, frame, revision } = await petVolume()
    drag('rotate3d', 'current')
    frame(2, 'current', true)
    const token = 'a'.repeat(64)
    outgoing.mockImplementationOnce(() => undefined) // Deliver the clip response after the PET command.
    const remove = registerPresentedExportPane({
      matches: (id, key) => id === 'a' && key === 'volume',
      readIdentity: () => ({ frameId: 'f1', dataVersion: 'volume', mode: 'remote', volumeClipToken: token }),
      read: () => null, readNumericCorners: () => null
    })
    try {
      ws.handleVolumeClip({ viewportKey: 'volume', mode: 'outside',
        origin: { tabKey: ws.activeTab.value!.key, viewportKey: 'volume', viewId: 'a', frameId: 'f1', dataVersion: 'volume', token },
        points: [{ x: .2, y: .2 }, { x: .3, y: .5 }, { x: .4, y: .2 }]
      })
    } finally { remove() }
    expect(outgoing).toHaveBeenLastCalledWith('view_operation', expect.objectContaining({ volumeClipToken: token }), expect.any(Function))
    const acknowledge = outgoing.mock.lastCall![2]
    ws.triggerViewAction({ action: 'petControlWindowMax', value: 'petControlWindowMax:30' })
    acknowledge(null, reply === 'legacy' ? undefined : { ok: reply === 'accepted', volumeClipToken: token })
    await flushPromises()
    frame(3, 'current')
    expect(revision()).toBe(3)
    frame(4)
    frame(5, 'current')
    expect(revision()).toBe(4)
  })

  it('does not revive an old rotation on another tab or when its own tab is shown again', async () => {
    const { select, drag, frame, revision } = await volume()
    drag('rotate3d', 'first')
    drag('rotate3d', 'second')
    frame(2, 'second')
    select(1)
    frame(3, undefined, false, 'b')
    frame(4, 'first', true)
    expect(revision()).toBe(3)
    select(0)
    expect(revision()).toBe(2)
    drag('rotate3d', 'third')
    frame(5, 'third', true)
    frame(6, 'second')
    expect(revision()).toBe(5)
    frame(7, 'third')
    expect(revision()).toBe(7)
  })

  it('lets an untagged orientation button replace a rotation without admitting its late still', async () => {
    const { ws, frame, drag, revision } = await volume()
    drag('rotate3d', 'old')
    ws.triggerViewAction({ action: 'volumeOrientation', value: 'L' })
    frame(2)
    expect(revision()).toBe(2)
    frame(3, 'old')
    expect(revision()).toBe(2)
    ws.triggerViewAction({ action: 'reset' })
    frame(4)
    frame(2)
    expect(revision()).toBe(4)
  })

  it('accepts an untagged rebind of the same volume after a disconnect', async () => {
    const { drag, frame, revision, disconnect, connect, events } = await volume()
    drag('rotate3d', 'interrupted')
    const old = events.listeners('image_update')[0]!
    disconnect()
    connect()
    await flushPromises()
    frame(2)
    old({ viewId: 'a', renderRevision: 3, interactionId: 'interrupted' }, new Uint8Array([3]))
    expect(revision()).toBe(2)
  })

  it.each(['3D', 'Stack', 'MPR'] as const)('does not finish a rotation in a newly selected %s tab', async type => {
    const { ws, select, outgoing, frame, revision } = await volume(type)
    const drag = (phase: 'start' | 'move' | 'end') => ws.handleViewportDrag({
      viewportKey: 'volume', opType: 'rotate3d', phase, interactionId: 'from-a',
      deltaX: 3, deltaY: 1, canvasWidth: 640, canvasHeight: 420, canvasX: 120, canvasY: 91
    })
    drag('start')
    drag('move')
    select(1)
    frame(1, undefined, false, 'b')
    drag('move')
    drag('end')
    expect(outgoing).not.toHaveBeenCalledWith('view_operation', expect.objectContaining({ viewId: 'b', interactionId: 'from-a' }))
    expect(outgoing).toHaveBeenCalledWith('view_operation', expect.objectContaining({ viewId: 'a', actionType: 'end', interactionId: 'from-a' }))
    expect(revision()).toBe(1)
  })

  it('keeps video metadata and the final camera together even past the untagged fallback timeout', async () => {
    const { events, drag, frame, revision } = await volume()
    const time = vi.spyOn(performance, 'now')
    try {
      drag('rotate3d', 'old')
      drag('zoom', 'current')
      time.mockReturnValue(performance.now() + 4000)
      frame(2, 'old')
      expect(revision()).toBe(1)
      frame(2) // A legacy resize is allowed, but it cannot retire an identified gesture.
      expect(revision()).toBe(2)
      events.emit('image_update_metadata', { viewId: 'a', renderRevision: 3, interactionId: 'current', fastPreview: false })
      expect(revision()).toBe(3)
      events.emit('image_update_metadata', { viewId: 'a', renderRevision: 4, interactionId: 'old', fastPreview: true })
      frame(5, 'current', true)
      expect(revision()).toBe(3)
    } finally {
      time.mockRestore()
    }
  })

  it('does not change a volume or send disconnected commands to the next socket', async () => {
    const { ws, outgoing, disconnect, connect } = await volume()
    disconnect()
    const before = ws.activeTab.value?.transformState
    outgoing.mockClear()
    ws.triggerViewAction({ action: 'transformZoomPreset', transformZoom: 2 })
    ws.triggerViewAction({ action: 'volumeOrientation', value: 'L' })
    ws.triggerViewAction({ action: 'rotate3dReset' })
    ws.triggerViewAction({ action: 'reset' })
    expect(ws.activeTab.value?.transformState).toEqual(before)
    expect(outgoing.mock.calls.filter(([kind]) => kind === 'view_operation')).toEqual([])
    connect()
    await flushPromises()
    expect(outgoing.mock.calls.filter(([kind, payload]) => kind === 'view_operation' &&
      ['reset', 'rotate3d', 'transform2d'].includes(payload.opType))).toEqual([])
    ws.triggerViewAction({ action: 'volumeOrientation', value: 'L' })
    expect(outgoing).toHaveBeenCalledWith('view_operation', expect.objectContaining({
      viewId: 'a', opType: 'rotate3d', subOpType: 'orientation:L'
    }))
  })

  it.each(['volumeConfig', 'surfaceConfig'] as const)(
    'drops %s edits and outstanding debounce on disconnect without losing a new edit', async opType => {
      const { ws, outgoing, disconnect, connect } = await volume()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const commands = () => outgoing.mock.calls.filter(([kind, payload]) =>
        kind === 'view_operation' && payload.opType === opType)
      const apply = (value: number) => {
        if (opType === 'volumeConfig') {
          const config = ws.activeTab.value!.volumeRenderConfig ?? createDefaultVolumeRenderConfig()
          ws.handleVolumeConfigChange({ ...config, lighting: { ...config.lighting, ambient: value } })
        } else {
          ws.handleSurfaceConfigChange({ ...ws.activeTab.value!.surfaceRenderConfig!, decimation: value })
        }
      }
      try {
        apply(.2)
        disconnect()
        const before = ws.activeTab.value!
        apply(.4)
        expect(ws.activeTab.value!.surfaceRenderConfig).toEqual(before.surfaceRenderConfig)
        expect(ws.activeTab.value!.volumeRenderConfig).toEqual(before.volumeRenderConfig)
        connect()
        await vi.advanceTimersByTimeAsync(300)
        expect(commands()).toHaveLength(0)
        apply(.3)
        await vi.advanceTimersByTimeAsync(300)
        expect(commands()).toHaveLength(1)
      } finally {
        vi.useRealTimers()
      }
    }
  )

  it('does not replay a rotation that is still under the finger on disconnect', async () => {
    const { ws, outgoing, disconnect, connect, frame, revision } = await volume()
    const drag = (phase: 'start' | 'move' | 'end') => ws.handleViewportDrag({
      viewportKey: 'volume', opType: 'rotate3d', phase, interactionId: 'before-loss',
      deltaX: 0, deltaY: 0, canvasWidth: 640, canvasHeight: 420, canvasX: 120, canvasY: 91
    })
    drag('start')
    drag('move')
    disconnect()
    outgoing.mockClear()
    drag('move')
    connect()
    await flushPromises()
    drag('end')
    frame(2)
    expect(revision()).toBe(2)
    expect(outgoing).not.toHaveBeenCalledWith('view_operation', expect.objectContaining({ interactionId: 'before-loss' }))
  })

  it.each(['rejected', 'frame-first', 'superseded'])('handles a checked surface setting with %s delivery', async order => {
    const { ws, outgoing, drag, frame, revision } = await volume()
    drag('rotate3d', 'before-setting')
    const responses: Ack[] = []
    outgoing.mockImplementationOnce((event, payload, ack: Ack) => {
      expect(event).toBe('view_operation')
      expect(payload.opType).toBe('surfaceConfig')
      responses.push(ack)
    })
    ws.handleSurfaceConfigChange({ ...ws.activeTab.value!.surfaceRenderConfig!, isoValue: 5096 })
    expect(responses).toHaveLength(1)
    if (order === 'superseded') drag('pan', 'after-setting')
    if (order !== 'rejected') {
      frame(2)
      expect(revision()).toBe(order === 'superseded' ? 1 : 2)
    }
    responses[0]!(null, { ok: order !== 'rejected' })
    await flushPromises()
    frame(3, 'before-setting')
    if (order === 'superseded') frame(4, 'after-setting')
    expect(revision()).toBe(order === 'rejected' ? 3 : order === 'frame-first' ? 2 : 4)
  })
})

describe('bitmap MPR batch ownership', () => {
  it.each(['disconnect', 'previous listener', 'workspace', 'decoding'])(
    'cannot complete a bitmap group with retained data after %s', async reason => {
      const viewer = await setup({ holdPixels: true })
      await viewer.open('a')
      const tab = viewer.ws.viewerTabs.value[0]
      viewer.ws.viewerTabs.value = [{
        ...tab, viewType: 'MPR', viewportViewIds: { 'mpr-ax': 'a', 'mpr-cor': 'b' },
        viewportImages: { 'mpr-ax': 'confirmed-a', 'mpr-cor': 'confirmed-b' }
      }]
      const displayed = () => viewer.ws.viewerTabs.value[0].viewportImages
      const held: (() => void)[] = []
      let index = 0
      vi.stubGlobal('URL', class extends URL {
        static createObjectURL() { return 'blob:frame-' + ++index }
        static revokeObjectURL() {}
      })
      vi.stubGlobal('Image', class {
        decode() {
          return reason === 'decoding' && index <= 2
            ? new Promise<void>(resolve => { held.push(resolve) })
            : Promise.resolve()
        }
      })
      const saved = viewer.events.listeners('image_update')[0]
      const frame = (viewId: string) => ({
        viewId, renderRevision: 2, mprRevision: 2, mprBatchId: 'drag:2:final', mprBatchFinal: true,
        mprBatchViewportKeys: ['mpr-ax', 'mpr-cor'], imageFormat: 'webp'
      })
      const send = (id: string) => viewer.events.emit('image_update', frame(id), new Uint8Array([1]))
      try {
        if (reason === 'workspace') {
          const swap = vi.spyOn(workspaceIdentity, 'getWorkspaceId').mockReturnValue('other')
          try { send('b') } finally { swap.mockRestore() }
        } else {
          if (reason !== 'previous listener') send('b')
          if (reason === 'decoding') {
            send('a')
            expect(held).toHaveLength(2)
          }
          viewer.disconnect()
          viewer.connect()
          await flushPromises()
          if (reason === 'previous listener') saved(frame('b'), new Uint8Array([2]))
        }
        send('a')
        for (const release of held) release()
        await flushPromises()
        expect(displayed()).toMatchObject({ 'mpr-ax': 'confirmed-a', 'mpr-cor': 'confirmed-b' })
        send('b')
        await flushPromises()
        const offset = reason === 'decoding' ? 2 : 0
        expect(displayed()).toMatchObject({
          'mpr-ax': 'blob:frame-' + (offset + 1), 'mpr-cor': 'blob:frame-' + (offset + 2)
        })
      } finally {
        vi.unstubAllGlobals()
      }
    }
  )
})

describe('numeric MPR batch ownership', () => {
  it.each(['disconnect', 'previous listener', 'workspace', 'closed view', 'unmount'])(
    'never completes a new batch with an old plane after %s', async reason => {
      async function pair() {
        const viewer = await setup({ holdPixels: true })
        await viewer.open('a')
        await viewer.open('b')
        return viewer
      }
      let viewer = await pair()
      const saved = viewer.events.listeners('slice_result')[0]
      function plane(viewId: string, revision: number) {
        const viewport = viewId === 'a' ? 'mpr-ax' : 'mpr-cor'
        return [{
          protocol: 'slice-v1', viewId, requestId: '', generation: 0, frameId: 'f' + revision,
          dataVersion: 'v1', byteOrder: 'little',
          geometry: { width: 1, height: 1, spacing: [1, 1], pixelToPatient: null, patientToPixel: null },
          layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4, unit: 'HU', monochrome1: false }],
          metadata: { viewId, viewType: 'MPR', seriesId: 'a', viewGroupId: 'group', mprPlane: { viewport },
            renderRevision: revision, cornerInfo: createEmptyCornerInfo(), mprBatchId: 'batch' + revision,
            mprBatchViewportKeys: ['mpr-ax', 'mpr-cor'], mprRevision: revision }
        }, new Float32Array([revision]).buffer] as const
      }
      const send = (id: string, revision: number) => viewer.events.emit('slice_result', ...plane(id, revision))
      send('a', 1)
      send('b', 1)
      expect(getSliceViewport('a')?.renderRevision).toBe(1)
      if (reason === 'workspace') {
        const owner = vi.spyOn(workspaceIdentity, 'getWorkspaceId').mockReturnValue('replacement')
        send('b', 2)
        owner.mockRestore()
      } else {
        send('b', 2)
        if (reason === 'closed view') {
          viewer.ws.closeTab(viewer.ws.activeTabKey.value)
          send('b', 2)
          await viewer.open('b')
        } else if (reason === 'unmount') {
          dispose?.()
          viewer = await pair()
          saved(...plane('b', 2))
        } else {
          viewer.disconnect()
          viewer.connect()
          if (reason === 'previous listener') saved(...plane('b', 2))
        }
      }
      send('a', 2)
      expect(getSliceViewport('a')?.renderRevision).toBe(reason === 'unmount' ? undefined : 1)
      expect(getSliceViewport('b')?.renderRevision).not.toBe(2)
      send('b', 2)
      expect(getSliceViewport('a')?.renderRevision).toBe(2)
      expect(getSliceViewport('b')?.renderRevision).toBe(2)
    })
})

function mountComparePanes(stage: HTMLElement) {
  for (const key of ['compare-a', 'compare-b']) {
    const pane = document.createElement('div')
    pane.dataset.activeRenderSurface = 'true'
    pane.dataset.viewportKey = key
    pane.getBoundingClientRect = stage.getBoundingClientRect
    stage.appendChild(pane)
  }
  // Keep real animation frames for layout and control only the recovery deadline.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
}

describe('subscription ownership across initial render, reconnect and tab changes', () => {
  it.each(['full', 'pixel-only'] as const)('binds the stationary cursor to the accepted bitmap (%s)', async renderIntent => {
    const { ws, open, events, outgoing } = await setup({ holdPixels: true })
    vi.mocked(imagingModeController.isClientSliceModeActive).mockReturnValue(false)
    vi.useFakeTimers()
    await open()
    const image = (revision: number, frameId: string, dataVersion = 'v1') =>
      events.emit('image_update', {
        viewId: 'a', frameId, dataVersion, renderRevision: revision, imageFormat: 'webp',
        renderIntent, cornerInfo: createEmptyCornerInfo(), window_info: { ww: 400, wl: 42 }
      }, new Uint8Array([revision]))
    const sample = (frameId: string, text: string, dataVersion = 'v1') =>
      events.emit('hover_info', { viewId: 'a', frameId, dataVersion, row: 20, col: 30, displayText: 'X:30 Y:20 ' + text })
    const label = () => ws.activeTab.value?.cornerInfo.tags?.coordinates?.join(' ') ?? ''
    const requests = () => outgoing.mock.calls.filter(([event]) => event === 'view_hover').map(([, body]) => body)
    image(1, 'f1')
    ws.handleHoverViewportChange({ viewportKey: 'single', x: .4, y: .6 })
    sample('f1', '67 a.u.')
    expect(label()).toContain('67 a.u.')
    image(2, 'f1')
    image(1, 'dropped')
    expect(label()).toContain('67 a.u.')
    expect(requests()).toHaveLength(1)
    image(3, 'f2')
    expect(label()).not.toContain('67 a.u.')
    await vi.advanceTimersByTimeAsync(40)
    expect(requests()).toHaveLength(2)
    expect(requests()[1]).toMatchObject({ frameId: 'f2', dataVersion: 'v1', x: .4, y: .6 })
    sample('f1', '67 a.u.')
    expect(label()).not.toContain('67 a.u.')
    sample('f2', '135 HU')
    expect(label()).toContain('135 HU')
    ws.handleHoverViewportChange({ viewportKey: 'single', x: null, y: null })
    image(4, 'f2', 'v2')
    sample('f2', '135 HU')
    await vi.advanceTimersByTimeAsync(40)
    expect(label()).not.toContain('135 HU')
    expect(requests()).toHaveLength(2)
  })

  it('waits for the old frame to drain and rejects delayed callbacks across reconnection', async () => {
    const { ws, open, events, outgoing, disconnect, connect } = await setup({ holdPixels: true })
    vi.mocked(imagingModeController.isClientSliceModeActive).mockReturnValue(false)
    vi.useFakeTimers()
    await open()
    const show = (revision: number) => events.emit('image_update', {
      viewId: 'a', frameId: 'frame' + revision, dataVersion: 'v1', renderRevision: revision,
      imageFormat: 'webp', renderIntent: 'full', cornerInfo: createEmptyCornerInfo()
    }, new Uint8Array([revision]))
    const label = () => ws.activeTab.value?.cornerInfo.tags?.coordinates?.join(' ') ?? ''
    const reads = () => outgoing.mock.calls.filter(([event]) => event === 'view_hover')
    const point = (x: number) => ws.handleHoverViewportChange({ viewportKey: 'single', x, y: .6 })
    const sample = (revision: number, value: number) => ({
      viewId: 'a', frameId: 'frame' + revision, dataVersion: 'v1', row: 20, col: 30, displayText: 'X:30 Y:20 ' + value + ' HU'
    })
    show(1)
    point(.4)
    show(2)
    point(.6)
    await vi.advanceTimersByTimeAsync(40)
    expect(reads()).toHaveLength(1)
    events.emit('hover_info', sample(1, 67))
    expect(label()).not.toContain('67 HU')
    reads()[0][2]()
    await vi.advanceTimersByTimeAsync(40)
    expect(reads()).toHaveLength(2)
    expect(reads()[1][1]).toMatchObject({ frameId: 'frame2', x: .6 })
    const oldHover = events.listeners('hover_info')[0]
    disconnect()
    connect()
    await flushPromises()
    show(3)
    point(.7)
    await vi.advanceTimersByTimeAsync(40)
    expect(reads()).toHaveLength(3)
    oldHover(sample(3, 92))
    reads()[1][2]()
    expect(label()).not.toContain('92 HU')
    events.emit('hover_info', sample(3, 135))
    expect(label()).toContain('135 HU')
  })

  it('waits for both queued binary bodies on one slow Compare connection', async () => {
    const { ws, stage, send, incoming, renders, sizes } = await setup({ holdPixels: true })
    mountComparePanes(stage)
    await ws.openSeriesCompare('a', 'b')
    for (const id of ['a', 'b']) {
      incoming(`51-["slice_result",{"viewId":"${id}"},{"_placeholder":true,"num":0}]`)
      await vi.advanceTimersByTimeAsync(23_000)
      expect(renders()).toEqual([])
      incoming(new ArrayBuffer(4))
      send(id, true)
    }
    await vi.advanceTimersByTimeAsync(60_000)
    expect(ws.activeTab.value?.compareImages).toMatchObject({ 'compare-a': 'slice:a:f0', 'compare-b': 'slice:b:f0' })
    expect(sizes.sort()).toEqual(['a', 'b'])
    expect(renders()).toEqual([])
  })

  it.each(['complete', 'stalled'])('bounds the wait for a different binary event (%s)', async state => {
    const { open, incoming, renders } = await setup({ holdPixels: true })
    vi.useFakeTimers()
    await open()
    incoming('51-["image_update",{"viewId":"other"},{"_placeholder":true,"num":0}]')
    await vi.advanceTimersByTimeAsync(17_000)
    expect(renders()).toEqual([])
    if (state === 'complete') incoming(new ArrayBuffer(4))
    await vi.advanceTimersByTimeAsync(1000)
    expect(renders()).toEqual(state === 'complete' ? ['a'] : [])
    await vi.advanceTimersByTimeAsync(42_000)
    expect(renders()).toEqual(['a'])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(renders()).toEqual(['a'])
  })

  it.each([
    { mode: 'normal', holdFirstFor: '' },
    { mode: 'delayed', holdFirstFor: 'b' },
    { mode: 'lost', holdFirstFor: 'a' },
    { mode: 'lost', holdFirstFor: 'b' }
  ] as const)('recovers only the missing Compare pane ($mode $holdFirstFor)', async ({ mode, holdFirstFor }) => {
    const { ws, stage, frames, heldFrames, sizes, socketSizes, renders } = await setup({ holdFirstFor })
    mountComparePanes(stage)
    await ws.openSeriesCompare('a', 'b')
    expect(renders()).toEqual([])
    const image = (id: 'a' | 'b') => ws.activeTab.value?.compareImages?.[id === 'a' ? 'compare-a' : 'compare-b']
    const healthy = holdFirstFor === 'a' ? 'b' : 'a'
    expect(image(healthy)).toBe(`slice:${healthy}:f0`)
    expect([...frames].sort()).toEqual(['a', 'b'])
    expect(heldFrames).toHaveLength(holdFirstFor ? 1 : 0)
    await vi.advanceTimersByTimeAsync(10_000)
    if (holdFirstFor) expect(image(holdFirstFor)).toBeFalsy()
    if (mode === 'delayed') heldFrames[0]()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(image('a')).toBe('slice:a:f0')
    expect(image('b')).toBe('slice:b:f0')
    const retried = mode === 'lost' ? [holdFirstFor] : []
    expect(renders()).toEqual(retried)
    expect([...frames].sort()).toEqual(['a', 'b', ...retried].sort())
    expect([...sizes, ...socketSizes].sort()).toEqual(['a', 'b'])
  })

  it.each(['closed', 'switched', 'reconnected', 'disposed', 'failed', 'expired'])(
    'retires the missing Compare pane when %s', async state => {
      const { ws, stage, renders, disconnect, connect, send, events, open } = await setup({ holdPixels: true })
      mountComparePanes(stage)
      await ws.openSeriesCompare('a', 'b')
      send('a', true)
      if (state === 'closed') ws.closeTab(ws.activeTabKey.value)
      if (state === 'switched') {
        ws.seriesList.value.push({ ...ws.seriesList.value[0], seriesId: 'c' })
        await open('c')
        send('c', true)
      }
      if (state === 'reconnected') { disconnect(); connect() }
      if (state === 'disposed') { dispose?.(); dispose = undefined }
      if (state === 'failed') events.emit('render_error', { viewId: 'b', message: 'failed' })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(renders().sort()).toEqual(state === 'reconnected' ? ['a', 'b'] : state === 'expired' ? ['b'] : [])
    })

  it('releases both Compare views if the second creation finishes after disposal', async () => {
    const { ws, outgoing } = await setup()
    const original = postApi.getMockImplementation()!
    let created!: () => void
    postApi.mockImplementation((op, body) =>
      op === 'CreateViewApiV1ViewCreatePost' && body.seriesId === 'b'
        ? new Promise(resolve => { created = () => resolve({ viewId: 'b' }) }) : original(op, body))
    const opening = ws.openSeriesCompare('a', 'b')
    await vi.waitFor(() => expect(created).toBeTypeOf('function'))
    dispose?.()
    dispose = undefined
    created()
    await opening
    await flushPromises()
    expect(outgoing.mock.calls.some(([event]) => event === 'bind_view')).toBe(false)
    expect(postApi.mock.calls.filter(([op]) => op === 'CloseViewApiV1ViewClosePost')
      .map(([, body]) => body.viewId).sort()).toEqual(['a', 'b'])
  })

  it('configures CT and PET before sizing and still resets a reused Compare view to bw', async () => {
    const { ws, stage, outgoing, events } = await setup({ holdPixels: true })
    mountComparePanes(stage)
    ws.seriesList.value[1].modality = 'PT'
    const { defaultCtPseudocolorKey: ct, defaultPetPseudocolorKey: pet } = useUiPreferences()
    const previous = [ct.value, pet.value]
    try {
      ct.value = 'rainbow'
      pet.value = 'bw'
      await ws.openSeriesCompare('a', 'b')
      for (const [id, preset] of [['a', 'rainbow'], ['b', 'bw']]) {
        const index = outgoing.mock.calls.findIndex(([event, body]) =>
          event === 'view_operation' && body.viewId === id && body.pseudocolorPreset === preset)
        const size = postApi.mock.calls.findIndex(([op, body]) => op === 'SetViewSizeApiV1ViewSetSizePost' && body.viewId === id)
        expect(index).toBeGreaterThanOrEqual(0)
        expect(outgoing.mock.invocationCallOrder[index]).toBeLessThan(postApi.mock.invocationCallOrder[size])
      }
      // An old service may discard the preset on first size. Encoded
      // pixels need one server correction even if it returns bw again.
      outgoing.mockClear()
      for (const renderRevision of [1, 2]) {
        events.emit('image_update', { viewId: 'a', renderRevision, imageFormat: 'webp',
          color: { pseudocolorPreset: 'bw' } }, new Uint8Array([1]))
      }
      expect(outgoing.mock.calls.filter(([event]) => event === 'view_operation')).toHaveLength(1)
      expect(outgoing).toHaveBeenCalledWith('view_operation', expect.objectContaining({
        viewId: 'a', opType: 'pseudocolor', pseudocolorPreset: 'rainbow'
      }), expect.any(Function))
      expect(ws.activeTab.value?.compareImages?.['compare-a']).toBeFalsy()
      ct.value = 'bw'
      outgoing.mockClear()
      await ws.openSeriesCompare('a', 'b')
      expect(outgoing).toHaveBeenCalledWith('view_operation', expect.objectContaining({
        viewId: 'a', opType: 'pseudocolor', pseudocolorPreset: 'bw'
      }), expect.any(Function))
    } finally {
      ct.value = previous[0]
      pet.value = previous[1]
    }
  })

  it('repaints a cached plane after a newer socket render without accepting late pixels or premature measurements', async () => {
    const { ws, open, events, outgoing } = await setup()
    await open()
    const tab = () => ws.activeTab.value!
    const first = getSliceViewport('a')!.frame.header
    const second = { ...first, frameId: 'f1', metadata: {
      ...first.metadata, slice_info: { current: 1, total: 20 }, renderRevision: undefined
    } }
    const requests = vi.spyOn(api, 'post').mockImplementationOnce(async (_, payload) => {
      const { requestId, generation } = payload as SliceRequest
      const header = { ...second, requestId, generation }
      const bytes = new TextEncoder().encode(JSON.stringify(header))
      const data = new ArrayBuffer(8 + bytes.length)
      new DataView(data).setUint32(0, bytes.length, true)
      new Uint8Array(data, 4).set(bytes)
      new DataView(data).setFloat32(4 + bytes.length, 80, true)
      return { data }
    })
    // Use the real Canvas2D sampler. Only the browser backing store is missing in jsdom.
    let gray = -1
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(type => type === '2d' ? {
      createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: (pixels: ImageData) => { gray = pixels.data[0] }
    } as unknown as CanvasRenderingContext2D : null)
    const stage = mount(ViewerCanvasStage, { props: {
      alt: 'CT', imageSrc: tab().imageSrc, orientation: tab().orientation, cornerInfo: tab().cornerInfo,
      viewportKey: 'single', placeholder: '', activeOperation: 'stack:measure:line', showCrosshair: false
    } })
    const paint = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const wheel = (deltaY: number) => ws.handleViewportWheel({ viewportKey: 'single', deltaY, exact: true })
    const draw = () => stage.get('.viewer-viewport').trigger('pointerdown')
    try {
      vi.spyOn(stage.get('canvas').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1, 1))
      await paint()
      const initialGray = gray
      expect(initialGray).toBeGreaterThan(0)
      ws.handleHoverViewportChange({ viewportKey: 'single', x: .5, y: .5 })
      wheel(1)
      await flushPromises()
      // Clearing MTF asks the server to render the current plane again.
      ws.triggerViewAction({ action: 'clearMtf' })
      expect(outgoing).toHaveBeenCalledWith('view_operation', expect.objectContaining({
        viewId: 'a', opType: 'reset', subOpType: 'mtf',
        numericSliceContext: { frameId: 'f1', dataVersion: 'v1', sliceIndex: 1, navigationGeneration: 1 }
      }))
      events.emit('slice_result', { ...second, metadata: { ...second.metadata, renderRevision: 2,
        numericNavigationGeneration: 1 } }, new Float32Array([80]).buffer)
      await stage.setProps({ imageSrc: tab().imageSrc })
      await paint()
      expect(gray).toBeGreaterThan(initialGray)
      expect(tab().sliceLabel).toBe('2 / 20')
      expect(tab().cornerInfo.tags?.coordinates?.[0]).toContain('80.000 HU')

      wheel(-1)
      expect(requests).toHaveBeenCalledTimes(1)
      expect(tab().imageSrc).toBe('slice:a:f0')
      expect(tab().sliceLabel).toBe('1 / 20')
      expect(tab().imageUpdateRevisions?.a).toBe(2)
      expect(tab().cornerInfo.tags?.coordinates?.[0]).toContain(' 0.000 HU')
      await stage.setProps({ imageSrc: tab().imageSrc })
      await draw()
      expect(stage.emitted('pointerDown')).toBeUndefined()
      await paint()
      expect(gray).toBe(initialGray)
      await draw()
      expect(stage.emitted('pointerDown')).toHaveLength(1)

      // Even a matching navigation generation cannot grant an old socket
      // render permission to replace the confirmed local frame.
      events.emit('slice_result', { ...first, frameId: 'late', metadata: { ...first.metadata,
        numericNavigationGeneration: 2 } }, new Float32Array([250]).buffer)
      events.emit('image_update', { viewId: 'a', renderRevision: 1 }, new Uint8Array([1]))
      await paint()
      expect(tab().imageSrc).toBe('slice:a:f0')
      expect(hoverSlice('a', .5, .5)?.pixelValue).toBe(0)
      expect(gray).toBe(initialGray)
    } finally { stage.unmount() }
  })

  it('does not rebind a Stack opened while the first 3D configuration was outstanding', async () => {
    const { ws, open, config, frames, renders } = await setup({ holdConfig: true })
    await open()
    expect(ws.activeTab.value?.imageSrc).toBe('slice:a:f0')
    config.shift()!(null, { ok: true, transport: 'webp' })
    await flushPromises()
    expect(frames).toEqual(['a'])
    expect(renders()).toEqual([])
  })

  it('recovers 2D immediately and resumes only surviving volumes from the current connection', async () => {
    const { ws, open, config, renders, connect, disconnect } = await setup({ holdConfig: true })
    await open()
    const stack = ws.activeTab.value!
    ws.viewerTabs.value.push({ ...stack, viewId: 'old', key: 'old', viewType: '3D' },
      { ...stack, viewId: 'survivor', key: 'survivor', viewType: '3D' })
    disconnect()
    connect()
    expect(renders()).toEqual(['a'])
    ws.closeTab('old')
    await open('b')
    expect(config).toHaveLength(2)
    config.pop()!(null, { ok: true, transport: 'webp' })
    await flushPromises()
    config.pop()!(null, { ok: true, transport: 'webrtc' })
    await flushPromises()
    expect(threeDTransportMode.value).toBe('webp')
    expect(renders()).toEqual(['a', 'survivor'])
  })

  it.each([false, true])('gets one numeric frame with both silent ACKs missing (requests dropped %s)', async dropBinds => {
    const { ws, open, bindings, frames, renders, sizes, socketSizes, sizing } =
      await setup({ holdBind: true, dropBinds, holdSocketSize: true })
    const opening = open()
    await vi.waitFor(() => expect(bindings).toHaveLength(1))
    bindings.shift()!(new Error('timeout'))
    await flushPromises()
    bindings.shift()!(new Error('timeout'))
    await vi.waitFor(() => expect(sizing).toHaveLength(1))
    expect(ws.activeTab.value?.imageSrc).toBe('slice:a:f0')
    sizing.shift()!(new Error('timeout'))
    await opening
    expect(frames).toEqual(['a'])
    expect(socketSizes).toEqual(['a'])
    expect(sizes).toEqual([])
    expect(renders()).toEqual([])
  })

  it('accepts the size notification before a slow image and its final Socket.IO ACK', async () => {
    const { ws, open, bindings, frames, renders, sizes, socketSizes, sizing, events, send } =
      await setup({ holdBind: true, holdSocketSize: true, holdPixels: true })
    const opening = open()
    await vi.waitFor(() => expect(bindings).toHaveLength(1))
    bindings.shift()!(new Error('timeout'))
    await flushPromises()
    bindings.shift()!(new Error('timeout'))
    await vi.waitFor(() => expect(sizing).toHaveLength(1))
    // Both old and new servers send this before waiting for the render.
    events.emit('view_ack', { success: true, message: 'View size updated', viewId: 'a' })
    sizing.shift()!(new Error('timeout'))
    await opening
    send('a', true)
    expect(ws.activeTab.value?.imageSrc).toBe('slice:a:f0')
    expect(frames).toEqual(['a'])
    expect(socketSizes).toEqual(['a'])
    expect(sizes).toEqual([])
    expect(renders()).toEqual([])
  })

  it.each(['subscribed', 'slow', 'absent', 'dropped', 'closed', 'never', 'legacy', 'legacy-absent'])(
    'identifies the first render after both binding ACKs and socket sizing are lost (%s)', async state => {
      const bound = state === 'subscribed' || state === 'slow' || state === 'legacy'
      const { ws, open, bindings, sizing, incoming, sizes, frames, renders, heldFrames } = await setup({
        legacy: state.startsWith('legacy'),
        holdBind: true, dropSize: true, dropBinds: !bound, holdPixels: state === 'never',
        holdFirstFor: bound || state === 'dropped' ? 'a' : ''
      })
      vi.useFakeTimers()
      const opening = open()
      for (let attempt = 0; attempt < 2; attempt++) {
        await vi.waitFor(() => expect(bindings).toHaveLength(1))
        bindings.shift()!(new Error('timeout'))
      }
      await vi.waitFor(() => expect(sizing).toHaveLength(1))
      sizing.shift()!(new Error('timeout'))
      await opening
      expect(sizes).toEqual(['a'])
      expect(renders()).toEqual([])
      if (state === 'closed') ws.closeTab(ws.activeTabKey.value)
      if (bound) {
        if (state === 'slow') incoming('51-["slice_result",{"viewId":"a"},{"_placeholder":true,"num":0}]')
        await vi.advanceTimersByTimeAsync(state === 'slow' ? 8000 : state === 'legacy' ? 6000 : 400)
        if (state === 'slow') incoming(new ArrayBuffer(4))
        expect(renders()).toEqual([])
        heldFrames.shift()!()
      }
      await vi.advanceTimersByTimeAsync(3100)
      if (state === 'legacy-absent') {
        expect(renders()).toEqual([])
        await vi.advanceTimersByTimeAsync(4500)
      }
      const needsBind = !bound && state !== 'closed'
      expect(renders()).toHaveLength(needsBind ? 1 : 0)
      await vi.advanceTimersByTimeAsync(65_000)
      const retried = state === 'dropped' || state === 'never'
      expect(renders()).toHaveLength(retried ? 2 : Number(needsBind))
      if (state !== 'closed' && state !== 'never') {
        expect(frames).toHaveLength(retried ? 2 : 1)
        expect(ws.activeTab.value?.imageSrc).toBe('slice:a:f0')
      }
    })

  it.each(['painted', 'confirmed', 'lost', 'closed', 'stalled'])(
    'does not duplicate socket sizing while an attachment delays the ACK (%s)', async state => {
      const { ws, open, bindings, sizes, sizing, incoming, events, renders, send } =
        await setup({ holdBind: true, holdSocketSize: true, holdPixels: true })
      vi.useFakeTimers()
      const opening = open()
      await vi.waitFor(() => expect(bindings).toHaveLength(1))
      bindings.shift()!(null, { ok: false })
      await vi.waitFor(() => expect(sizing).toHaveLength(1))
      incoming('51-["slice_result",{"viewId":"b"},{"_placeholder":true,"num":0}]')
      sizing.shift()!(new Error('timeout'))
      await vi.advanceTimersByTimeAsync(2500)
      expect(sizes).toEqual([])
      expect(renders()).toEqual([])
      if (state === 'closed') ws.closeTab(ws.activeTabKey.value)
      if (state !== 'stalled' && state !== 'closed') incoming(new ArrayBuffer(4))
      if (state === 'confirmed') events.emit('view_ack', { success: true, message: 'View size updated', viewId: 'a' })
      if (state === 'painted') send('a', true)
      await vi.advanceTimersByTimeAsync(state === 'stalled' ? 58_000 : 1000)
      await opening
      const fallback = state === 'lost' || state === 'stalled'
      expect(sizes).toEqual(fallback ? ['a'] : [])
      expect(renders()).toEqual([])
      if (state === 'confirmed') send('a', true)
      await vi.advanceTimersByTimeAsync(3100)
      expect(renders()).toEqual(fallback ? ['a'] : [])
      if (fallback) send('a', true)
      await vi.advanceTimersByTimeAsync(65_000)
      expect(renders()).toEqual(fallback ? ['a'] : [])
    })

  it('never lets a late size confirmation from a closed owner satisfy a reused view ID', async () => {
    const { ws, open, bindings, sizes, sizing, events, renders } =
      await setup({ holdBind: true, holdSocketSize: true, holdPixels: true })
    vi.useFakeTimers()
    async function exhaustBindings() {
      await vi.waitFor(() => expect(bindings).toHaveLength(1))
      bindings.shift()!(new Error('timeout'))
      await flushPromises()
      bindings.shift()!(new Error('timeout'))
      await flushPromises()
    }
    const old = open()
    await exhaustBindings()
    ws.closeTab(ws.activeTabKey.value)
    const reopened = open()
    await exhaustBindings()
    expect(sizing).toHaveLength(2)
    events.emit('view_ack', { success: true, message: 'View size updated', viewId: 'a' })
    sizing.shift()!(new Error('timeout'))
    await old
    expect(sizes).toEqual([])
    sizing.shift()!(new Error('timeout'))
    await reopened
    expect(sizes).toEqual(['a'])
    expect(renders()).toEqual([])
    await vi.advanceTimersByTimeAsync(3100)
    expect(renders()).toEqual(['a'])
  })

  it('recovers an accepted resize with missing pixels once and releases the stalled size for a later retry', async () => {
    const { open, sizes, renders, ready } = await setup({ holdPixels: true })
    vi.useFakeTimers()
    await open()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(renders()).toEqual([])
    await vi.advanceTimersByTimeAsync(50_000)
    expect(renders()).toEqual(['a'])
    expect(sizes).toEqual(['a'])
    ready()
    await vi.advanceTimersByTimeAsync(100)
    expect(sizes).toEqual(['a', 'a'])
  })

  it('keeps the recovered frame if the old numeric or encoded first frame arrives late', async () => {
    const { ws, open, send, events, renders, sizes } = await setup({ holdPixels: true })
    vi.useFakeTimers()
    await open()
    await vi.advanceTimersByTimeAsync(16_000)
    expect(renders()).toEqual(['a'])
    send('a', true, 2)
    expect(ws.activeTab.value?.imageSrc).toBe('slice:a:f1')
    send('a', true, 1)
    events.emit('image_update', { viewId: 'a', renderRevision: 1, imageFormat: 'webp' }, new Uint8Array([1]))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(ws.activeTab.value?.imageSrc).toBe('slice:a:f1')
    expect(sizes).toEqual(['a'])
    expect(renders()).toEqual(['a'])
  })

  it('does not resume sizing after disposal during the first silent bind', async () => {
    const { open, bindings, sizes, renders } = await setup({ holdBind: true, holdPixels: true })
    const opening = open()
    await vi.waitFor(() => expect(bindings).toHaveLength(1))
    dispose?.()
    dispose = undefined
    await opening
    expect(bindings).toHaveLength(1)
    expect(sizes).toEqual([])
    expect(renders()).toEqual([])
  })

  it.each(['painted', 'closed', 'switched', 'reconnected', 'failed', 'disposed'])(
    'does not retry an initial render that was %s', async state => {
      const { ws, open, renders, connect, disconnect, send, events } = await setup({ holdPixels: true })
      vi.useFakeTimers()
      await open()
      if (state === 'closed') ws.closeTab(ws.activeTabKey.value)
      if (state === 'painted') send('a', true)
      if (state === 'reconnected') { disconnect(); connect() }
      if (state === 'switched') { await open('b'); send('b', true) }
      if (state === 'failed') events.emit('render_error', { viewId: 'a', message: 'failed' })
      if (state === 'disposed') { dispose?.(); dispose = undefined }
      await vi.advanceTimersByTimeAsync(60_000)
      expect(renders()).toEqual(state === 'reconnected' ? ['a'] : [])
    })

  it.each([false, true])('keeps one reconnect render during initial HTTP resize (pixels delayed %s)', async holdPixels => {
    const { open, bindings, frames, resized, connect, disconnect, renders } = await setup({ holdBind: true, holdResize: true, holdPixels })
    const opening = open()
    await vi.waitFor(() => expect(bindings).toHaveLength(1))
    disconnect()
    bindings.shift()!(new Error('disconnected'))
    await vi.waitFor(() => expect(resized).toHaveLength(1))
    connect()
    await flushPromises()
    resized.shift()!()
    await opening
    expect(frames).toEqual(holdPixels ? [] : ['a'])
    expect(renders()).toEqual(['a'])
  })

  it.each(['Stack', 'PET'] as const)('recovers the lost first %s image if reconnect came before HTTP sizing', async kind => {
    const { ws, resized, sizes, disconnect, connect, renders, frames, heldFrames } =
      await setup({ delaySizeRequest: true, holdFirstFor: 'a' })
    if (kind === 'PET') ws.seriesList.value[0].modality = 'PT'
    const opening = ws.openSeriesView('a', kind, { useHangingProtocol: false })
    await vi.waitFor(() => expect(resized).toHaveLength(1))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    disconnect()
    connect()
    expect(renders()).toEqual(['a'])
    expect(frames).toEqual([]) // No dimensions, so the reconnect cannot have rendered.
    resized.shift()!()
    await opening
    expect(sizes).toEqual(['a'])
    expect(heldFrames).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(14_999)
    expect(ws.activeTab.value?.imageSrc).toBe('')
    await vi.advanceTimersByTimeAsync(1)
    expect(ws.activeTab.value?.imageSrc).toBe('slice:a:f0')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(renders()).toEqual(['a', 'a'])
    expect(frames).toEqual(['a', 'a'])
  })

  it.each([0, 14_000])('recovers one lost frame when a shared reconnect at %i ms never gets its ACK', async reconnectAt => {
    const { ws, open, disconnect, connect, sizes, frames, renders } =
      await setup({ holdFirstFor: 'a', timeoutRebind: true })
    vi.useFakeTimers()
    await open()
    await vi.advanceTimersByTimeAsync(reconnectAt)
    disconnect()
    connect(true)
    const due = Math.max(15_000 - reconnectAt, 3_000)
    await vi.advanceTimersByTimeAsync(due - 1)
    expect(renders()).toEqual(['a'])
    expect(ws.activeTab.value?.imageSrc).toBe('')
    await vi.advanceTimersByTimeAsync(1)
    expect(ws.activeTab.value?.imageSrc).toBe('slice:a:f0')
    await vi.advanceTimersByTimeAsync(90_000)
    expect(renders()).toEqual(['a', 'a'])
    expect(frames).toEqual(['a', 'a'])
    expect(sizes).toEqual(['a'])
  })

  it.each(['numeric', 'encoded', 'missing', 'closed', 'switched', 'changed mode', 'new session'] as const)(
    'checks the reconnect queue once before recovering a blank pane (%s)', async state => {
      const { ws, open, disconnect, connect, events, send, syncAcks, renders, sizes } =
        await setup({ holdPixels: true, timeoutRebind: true })
      const mode = vi.mocked(imagingModeController.isClientSliceModeActive).mockReturnValue(state !== 'encoded')
      vi.useFakeTimers()
      await open()
      await vi.advanceTimersByTimeAsync(14_000)
      disconnect()
      connect('sync') // view_bound arrives before the independently rendered frame and its ACK.
      await vi.advanceTimersByTimeAsync(3_000)
      expect(renders()).toEqual(['a'])
      expect(syncAcks).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1_500)
      if (state === 'closed') ws.closeTab(ws.activeTabKey.value)
      if (state === 'switched') { await open('b'); send('b', true) }
      if (state === 'changed mode') mode.mockReturnValue(false)
      if (state === 'new session') { disconnect(); connect(true) }
      if (state === 'numeric' || state === 'new session') send('a', true, 2)
      if (state === 'encoded') {
        events.emit('image_update', { viewId: 'a', renderRevision: 2, imageFormat: 'webp' }, new Uint8Array([1]))
      }
      syncAcks[0](null, { ok: true })
      await vi.advanceTimersByTimeAsync(1)
      if (state === 'numeric') expect(ws.activeTab.value?.imageSrc).toBe('slice:a:f1')
      if (state === 'encoded') expect(ws.activeTab.value?.imageSrc).toBeTruthy()
      if (state === 'switched') expect(ws.activeTab.value?.imageSrc).toBe('slice:b:f0')
      const expected = state === 'missing' || state === 'new session' ? ['a', 'a'] : ['a']
      expect(renders()).toEqual(expected)
      await vi.advanceTimersByTimeAsync(90_000)
      expect(renders()).toEqual(expected)
      expect(syncAcks).toHaveLength(1)
      expect(sizes).toEqual(state === 'switched' ? ['a', 'b'] : ['a'])
    })

  it('checks the reconnect queue only for the missing Compare pane', async () => {
    const { ws, stage, disconnect, connect, send, renders, syncAcks } =
      await setup({ holdPixels: true, timeoutRebind: true })
    mountComparePanes(stage)
    await ws.openSeriesCompare('a', 'b')
    await vi.advanceTimersByTimeAsync(14_000)
    disconnect()
    connect('sync')
    const order = renders()
    expect([...order].sort()).toEqual(['a', 'b'])
    send('b', true)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(syncAcks).toHaveLength(1)
    expect(renders()).toEqual(order)
    syncAcks[0](null, { ok: true })
    await vi.advanceTimersByTimeAsync(90_000)
    expect(renders()).toEqual([...order, 'a'])
    expect(ws.activeTab.value?.compareImages?.['compare-b']).toBe('slice:b:f0')
  })

  it('only checks the reconnect queue at the original retry deadline if the pane is still blank', async () => {
    const { open, disconnect, connect, renders, syncAcks, heldFrames } =
      await setup({ holdFirstFor: 'a', timeoutRebind: true })
    vi.useFakeTimers()
    await open()
    await vi.advanceTimersByTimeAsync(2_000)
    disconnect()
    connect('sync')
    await vi.advanceTimersByTimeAsync(12_999)
    expect(syncAcks).toHaveLength(0)
    heldFrames[0]()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(syncAcks).toHaveLength(0)
    expect(renders()).toEqual(['a'])
  })

  it.each([1, 4])('bounds a lost queue ACK across %i reconnects without resetting the transfer limit', async count => {
    const { ws, open, disconnect, connect, renders, syncAcks } = await setup({ holdFirstFor: 'a', timeoutRebind: true })
    vi.useFakeTimers()
    await open()
    for (let i = 0; i < count; ++i) {
      await vi.advanceTimersByTimeAsync(14_000)
      disconnect()
      connect('sync')
    }
    await vi.advanceTimersByTimeAsync(Math.min(15_000, 60_000 - count * 14_000) - 1)
    expect(renders()).toHaveLength(count)
    expect(syncAcks).toHaveLength(count)
    await vi.advanceTimersByTimeAsync(1)
    expect(ws.activeTab.value?.imageSrc).toBe('slice:a:f0')
    await vi.advanceTimersByTimeAsync(90_000)
    expect(renders()).toHaveLength(count + 1)
  })

  it('releases the pending size even if a fourth reconnect ACK would cross the 60s deadline', async () => {
    const { open, disconnect, connect, ready, renders, sizes } = await setup({ holdPixels: true, timeoutRebind: true })
    vi.useFakeTimers()
    await open()
    for (let i = 0; i < 4; ++i) {
      await vi.advanceTimersByTimeAsync(14_900)
      disconnect()
      connect('sync')
    }
    await vi.advanceTimersByTimeAsync(400)
    expect(renders()).toHaveLength(4)
    ready()
    await vi.advanceTimersByTimeAsync(100)
    expect(sizes).toEqual(['a', 'a'])
  })

  it.each([true, 'sync'] as const)('does not re-request slow first pixels after a reconnect ACK timeout (%s)', async capabilities => {
    const { ws, open, disconnect, connect, incoming, heldFrames, frames, renders, syncAcks } =
      await setup({ holdFirstFor: 'a', timeoutRebind: true })
    vi.useFakeTimers()
    await open()
    disconnect()
    connect(capabilities)
    await vi.advanceTimersByTimeAsync(5_200)
    incoming('51-["slice_result",{"viewId":"a"},{"_placeholder":true,"num":0}]')
    await vi.advanceTimersByTimeAsync(11_000)
    incoming(new ArrayBuffer(4))
    heldFrames[0]()
    await vi.advanceTimersByTimeAsync(90_000)
    expect(ws.activeTab.value?.imageSrc).toBe('slice:a:f0')
    expect(syncAcks).toHaveLength(0)
    expect(frames).toEqual(['a'])
    expect(renders()).toEqual(['a'])
  })

  it.each(['shared', 'independent', 'closed', 'timed out', 'changed mode', 'new session'] as const)(
    'settles a remote reconnect across the first-frame deadline (%s)', async state => {
      const { ws, open, disconnect, connect, reconnectAcks, renders, outgoing } =
        await setup({ holdPixels: true, holdRebind: true })
      const mode = vi.mocked(imagingModeController.isClientSliceModeActive).mockReturnValue(false)
      vi.useFakeTimers()
      await open()
      await vi.advanceTimersByTimeAsync(14_000)
      disconnect()
      connect(true)
      expect(outgoing).toHaveBeenCalledWith('bind_view',
        expect.objectContaining({ viewId: 'a', shareInitialResize: true }), expect.any(Function))
      if (state === 'new session') { disconnect(); connect(true) }
      await vi.advanceTimersByTimeAsync(1_500)
      expect(renders()).toEqual(state === 'new session' ? ['a', 'a'] : ['a'])
      if (state === 'closed') ws.closeTab(ws.activeTabKey.value)
      if (state === 'changed mode') mode.mockReturnValue(true)
      if (state === 'timed out' || state === 'changed mode' || state === 'new session') {
        await vi.advanceTimersByTimeAsync(1_500)
        reconnectAcks[0](new Error('operation has timed out'))
        reconnectAcks[0](null, { ok: true, sharedInitialResize: true })
        if (state === 'new session') reconnectAcks[1](null, { ok: true })
      } else reconnectAcks[0](null, { ok: true, sharedInitialResize: state !== 'independent' })
      await vi.advanceTimersByTimeAsync(90_000)
      expect(renders()).toEqual(['shared', 'timed out', 'new session'].includes(state) ? ['a', 'a'] : ['a'])
    })

  it.each(['shared', 'legacy', 'delayed', 'old connection', 'error', 'painted', 'switched', 'closed', 'duplicate', 'late'] as const)(
    'only restores one recovery for a reconnect sharing the initial resize (%s)', async state => {
      const { ws, open, disconnect, connect, reconnectAcks, send, sizes, renders } =
        await setup({ holdPixels: true, holdRebind: true })
      vi.useFakeTimers()
      await open()
      disconnect()
      connect()
      expect(reconnectAcks).toHaveLength(1)
      const acknowledge = reconnectAcks[0]
      if (state === 'old connection') { disconnect(); connect() }
      if (state === 'switched') { await open('b'); send('b', true) }
      if (state === 'closed') ws.closeTab(ws.activeTabKey.value)
      if (state === 'painted') send('a', true)
      if (state === 'delayed') await vi.advanceTimersByTimeAsync(2_000)
      if (state === 'late') await vi.advanceTimersByTimeAsync(16_000)
      acknowledge(state === 'error' ? new Error('timeout') : null,
        state === 'legacy' ? { ok: true } : { ok: true, sharedInitialResize: true })
      if (state === 'error') acknowledge(null, { ok: true, sharedInitialResize: true })
      await vi.advanceTimersByTimeAsync(15_000)
      if (state === 'duplicate') acknowledge(null, { ok: true, sharedInitialResize: true })
      await vi.advanceTimersByTimeAsync(90_000)
      expect(sizes).toEqual(state === 'switched' ? ['a', 'b'] : ['a'])
      const twice = ['shared', 'delayed', 'duplicate', 'old connection'].includes(state)
      expect(renders()).toEqual(twice ? ['a', 'a'] : ['a'])
      if (state === 'switched') expect(ws.activeTab.value?.imageSrc).toBe('slice:b:f0')
      if (state === 'painted') expect(ws.activeTab.value?.imageSrc).toBe('slice:a:f0')
    })

  it('does not give the neighbouring Compare pane a retry for another view’s shared resize', async () => {
    const { ws, stage, disconnect, connect, reconnectAcks, renders, send } =
      await setup({ holdPixels: true, holdRebind: true })
    mountComparePanes(stage)
    await ws.openSeriesCompare('a', 'b')
    disconnect()
    connect()
    const order = renders()
    expect([...order].sort()).toEqual(['a', 'b'])
    reconnectAcks[order.indexOf('b')](null, { ok: true, sharedInitialResize: true })
    reconnectAcks[order.indexOf('a')](null, { ok: true })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(renders()).toEqual([...order, 'b'])
    send('b', true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(ws.activeTab.value?.compareImages?.['compare-b']).toBe('slice:b:f0')
    expect(ws.activeTab.value?.compareImages?.['compare-a']).toBeFalsy()
    expect(renders()).toEqual([...order, 'b'])
  })

  it('takes the latest sharing confirmation and never resets recovery after a real retry', async () => {
    const { open, disconnect, connect, reconnectAcks, renders } = await setup({ holdPixels: true, holdRebind: true })
    vi.useFakeTimers()
    await open()
    disconnect()
    connect()
    disconnect()
    connect()
    expect(reconnectAcks).toHaveLength(2)
    reconnectAcks[1](null, { ok: true, sharedInitialResize: true })
    reconnectAcks[0](null, { ok: true })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(renders()).toEqual(['a', 'a', 'a'])
    disconnect()
    connect()
    expect(reconnectAcks).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(renders()).toEqual(['a', 'a', 'a', 'a'])
  })

  it.each(['Stack', 'PET'] as const)('replays a lost initial %s palette on the next live connection before sizing', async kind => {
    const { ws, palettes, outgoing, disconnect, connect, sizes, frames } = await setup({ losePalette: true })
    if (kind === 'PET') ws.seriesList.value[0].modality = 'PT'
    const preferences = useUiPreferences()
    const preset = kind === 'PET' ? preferences.defaultPetPseudocolorKey : preferences.defaultCtPseudocolorKey
    const previous = preset.value
    try {
      preset.value = 'rainbow'
      const opening = ws.openSeriesView('a', kind, { useHangingProtocol: false })
      await vi.waitFor(() => expect(palettes).toHaveLength(1))
      disconnect()
      palettes.shift()!(new Error('disconnected'))
      await flushPromises()
      expect(palettes).toHaveLength(0)
      expect(sizes).toEqual([])
      connect()
      await vi.waitFor(() => expect(palettes).toHaveLength(1))
      expect(sizes).toEqual([])
      palettes.shift()!(null, { ok: true })
      await opening
      const payloads = outgoing.mock.calls.filter(([name]) => name === 'view_operation').map(([, body]) => body)
      expect(payloads).toHaveLength(2)
      expect(payloads[1]).toEqual(payloads[0])
      expect(payloads[1]).toMatchObject({ viewId: 'a', pseudocolorPreset: 'rainbow',
        opType: kind === 'PET' ? 'petConfig' : 'pseudocolor', sliceProtocol: 'slice-v1' })
      expect(sizes).toEqual(['a'])
      expect(frames).toEqual(['a'])
    } finally {
      preset.value = previous
    }
  })

  it.each(['closed', 'disposed', 'ack lost', 'repeated disconnect', 'offline timeout'] as const)(
    'limits an interrupted initial PET configuration when %s', async cause => {
      const { ws, palettes, outgoing, disconnect, connect, sizes } = await setup({ losePalette: true })
      ws.seriesList.value[0].modality = 'PT'
      const opening = ws.openSeriesView('a', 'PET', { useHangingProtocol: false })
      await vi.waitFor(() => expect(palettes).toHaveLength(1))
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      if (cause !== 'ack lost') disconnect()
      palettes.shift()!(new Error(cause))
      await flushPromises()
      if (cause === 'closed') ws.closeTab(ws.activeTabKey.value)
      if (cause === 'disposed') { dispose?.(); dispose = undefined }
      if (cause === 'offline timeout') await vi.advanceTimersByTimeAsync(8_000)
      if (cause === 'repeated disconnect') {
        connect()
        await flushPromises()
        expect(palettes).toHaveLength(1)
        disconnect()
        palettes.shift()!(new Error('disconnected again'))
      }
      await opening
      if (cause !== 'ack lost') connect()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(outgoing.mock.calls.filter(([event]) => event === 'view_operation'))
        .toHaveLength(cause === 'repeated disconnect' ? 2 : 1)
      expect(sizes).toEqual(cause === 'closed' || cause === 'disposed' ? [] : ['a'])
    })

  it('keeps one recovery bind when reconnect precedes the first resize', async () => {
    const { open, bindings, connect, disconnect, renders, sizes } = await setup({ holdBind: true, holdPixels: true })
    const opening = open()
    await vi.waitFor(() => expect(bindings).toHaveLength(1))
    disconnect()
    connect()
    bindings.shift()!(new Error('disconnected'))
    await opening
    expect(sizes).toEqual(['a'])
    expect(renders()).toEqual(['a'])
  })

  it.each(['error', 'timeout'])('retires a retry after %s when the original pixels arrive during its bind', async cause => {
    const { ws, open, bindings, send, sizes, events, renders } = await setup({ holdBind: true, holdPixels: true })
    if (cause === 'timeout') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const first = open()
    await vi.waitFor(() => expect(bindings).toHaveLength(1))
    bindings.shift()!(null, { ok: true })
    await first
    // Reopening while the original transfer is pending must share it. Only
    // failure or exhausting the automatic recovery makes this a new request.
    await open()
    expect(bindings).toHaveLength(0)
    expect(sizes).toEqual(['a'])
    if (cause === 'error') {
      events.emit('render_error', { viewId: 'a', message: 'render failed' })
      expect(renders()).toEqual([])
    } else {
      await vi.advanceTimersByTimeAsync(60_000)
      vi.useRealTimers()
      expect(renders()).toEqual(['a'])
    }
    const retry = open()
    await vi.waitFor(() => expect(bindings).toHaveLength(1))
    send('a', true)
    bindings.shift()!(null, { ok: true })
    await retry
    expect(ws.activeTab.value?.imageSrc).toBe('slice:a:f0')
    expect(sizes).toEqual(['a'])
  })

  it('allows an old untagged error to release the single stalled Stack', async () => {
    const { ws, open, events, ready, sizes, renders } = await setup({ holdPixels: true })
    await open()
    events.emit('view_progress', { viewId: 'a', phase: 'preprocess', progressPercent: 16 })
    events.emit('image_error', { message: 'render failed' })
    expect(ws.activeTab.value?.loadingProgress).toBeNull()
    ready()
    await vi.waitFor(() => expect(sizes).toEqual(['a', 'a']))
    expect(renders()).toEqual([])
  })

  it('keeps a render error that arrived before the HTTP acknowledgement', async () => {
    const { ws, open, events, resized } = await setup({ holdResize: true, holdPixels: true })
    const opening = open()
    await vi.waitFor(() => expect(resized).toHaveLength(1))
    events.emit('render_error', { viewId: 'a', message: 'render failed' })
    resized.shift()!()
    await opening
    expect(ws.message.value).toContain('render failed')
    expect(ws.activeTab.value?.imageSrc).toBe('')
  })

  it.each([false, true])('allows retrying an inactive blank Stack without clearing its neighbour (tagged %s)', async tagged => {
    const { ws, open, events, sizes, ready } = await setup({ holdPixels: true })
    await open('a')
    const key = ws.activeTabKey.value
    await open('b')
    const progress = { viewId: 'b', message: 'loading', phase: 'preprocess', progressPercent: 36 }
    events.emit('view_progress', progress)
    expect(ws.activeTab.value?.loadingProgress?.progressPercent).toBe(36)
    const error = { message: 'render failed', ...(tagged ? { viewId: 'a' } : {}) }
    events.emit('image_error', error)
    events.emit('render_error', error)
    expect(ws.activeTab.value?.loadingProgress?.progressPercent).toBe(36)
    ready()
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    expect(sizes).toEqual(['a', 'b'])
    ws.activateTab(key)
    ready()
    await vi.waitFor(() => expect(sizes).toEqual(['a', 'b', 'a']))
  })
})
