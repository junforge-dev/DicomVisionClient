import { flushPromises, mount } from '@vue/test-utils'
import * as socket from '../../../services/socket'
import * as identity from '../../../services/workspaceIdentity'
import { getApiBaseURL, setApiBaseURL } from '../../../services/apiBase'
import { acknowledgeRegistration, beginDicomRegistration, currentRegistration, uploadRetention } from '../../../services/dicomRegistration'
import { defineComponent, h, inject, nextTick, ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import { getSeriesThumbnailSrc } from '../../../components/sidebar/seriesThumbnail'
import OrganMaskPanel from '../../../components/workspace/segmentation/OrganMaskPanel.vue'
import { api } from '../../../services/api'
import { organMaskApi } from '../../../services/localAi'
import { viewerRuntime } from '../../../platform/runtime'
import { registerPresentedExportPane } from '../../../rendering/presentedExportFrame'
import type { SliceHeader } from '../../../rendering/slice/protocol'
import { numericExportMeasurements } from '../../../rendering/slice/measurements'
import { acceptSlice, applyLocalSliceOperation, captureStackWorkspace, clearSliceViewports, getSliceViewport, prepareSliceOperation, resizeSliceViewport } from '../../../rendering/slice/runtime'
import type { FolderSeriesItem, ViewerTabItem } from '../../../types/viewer'
import { ORGAN_MASKS, type OrganMasks } from '../../segmentation/useOrganMasks'
import { createDefaultFusionInfo, createTab } from '../views/viewerWorkspaceTabs'
import { BACKEND_RESTART } from './backendRestart'
import { useViewerWorkspace } from './useViewerWorkspace'

function series(id: string): FolderSeriesItem {
  return { seriesId: id, seriesInstanceUid: id, studyInstanceUid: 'study', folderPath: '/data', modality: 'CT',
    seriesDescription: id, instanceCount: 3, width: 2, height: 2, isImageSeries: true } as FolderSeriesItem
}

function tab(id: string, overrides: Partial<ViewerTabItem> = {}): ViewerTabItem {
  return { ...createTab(series(id), 'Tag'), key: id, ...overrides }
}

afterEach(() => vi.restoreAllMocks())

it('distinguishes an untouched fusion view from a live drag or unsaved alignment before restarting', async () => {
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: getApiBaseURL().replace(/\/api\/v1$/, '')
  })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const Check = defineComponent({ setup() {
    const guard = inject(BACKEND_RESTART)!
    return () => h('span', guard.blocked.value ? 'blocked' : 'allowed')
  } })
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => h(Check) } }))
  try {
    workspace.viewerTabs.value = [tab('fusion', { viewType: 'PETCTFusion', fusionInfo: createDefaultFusionInfo('ct', 'pt') })]
    const view = workspace.viewerTabs.value[0]
    await flushPromises()
    expect(wrapper.text()).toBe('allowed')
    view.fusionRegistrationDragActive = true
    await nextTick()
    expect(wrapper.text()).toBe('blocked')
    view.fusionRegistrationDragActive = false
    view.fusionInfo!.registration.translateRowMm = 0.25
    await nextTick()
    expect(wrapper.text()).toBe('blocked')
    view.fusionInfo!.registration.saved = true
    await nextTick()
    expect(wrapper.text()).toBe('allowed')
    workspace.showStatusToast('Pending', 'info', { busy: true })
    await nextTick()
    expect(wrapper.text()).toBe('blocked')
  } finally { wrapper.unmount() }
})

it.each(['same path', 'different path', 'newer alert', 'upload', 'upload with warning'])('retires only matching load feedback on success: %s', async mode => {
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const pick = vi.spyOn(viewerRuntime, 'chooseFolder').mockResolvedValue({ kind: 'path', path: '/first' })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  let attempts = 0
  vi.spyOn(api, 'post').mockImplementation(async (url, _data, config) => {
    if (url !== '/dicom/loadFolder' && url !== '/dicom/upload') return { data: {} }
    if (++attempts === 1) throw new Error('lost reply')
    if (mode.startsWith('upload')) expect(workspace.statusToast.value?.busy).toBe(true)
    if (mode === 'newer alert' || mode === 'upload with warning') workspace.showStatusToast('Separate warning', 'warning')
    config?.onUploadProgress?.({ lengthComputable: true, loaded: 5, total: 5, bytes: 5 })
    if (mode === 'upload') expect(workspace.statusToast.value?.progressPercent).toBe(100)
    return { data: { seriesList: [series('ct')] } }
  })
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace((files, _origin, send, signal) => send(files, { signal })); return () => null } }))
  try {
    workspace.connectionState.value = 'connected'
    await workspace.chooseFolder()
    const failure = workspace.statusToast.value
    expect(failure?.message).toContain('lost reply')
    if (mode === 'different path') pick.mockResolvedValue({ kind: 'path', path: '/other' })
    if (mode.startsWith('upload')) pick.mockResolvedValue({ kind: 'files', files: [
      { file: new File(['dicom'], 'image.dcm'), relativePath: 'image.dcm' }
    ] })
    await workspace.chooseFolder()
    expect(workspace.seriesList.value.map(s => s.seriesId)).toEqual(['ct'])
    if (mode === 'same path' || mode === 'upload') expect(workspace.statusToast.value).toBeNull()
    else if (mode === 'different path') expect(workspace.statusToast.value).toBe(failure)
    else expect(workspace.statusToast.value?.message).toBe('Separate warning')
  } finally {
    wrapper.unmount()
  }
})

function plane(viewId: string, seriesId: string, index: number, overlay = false): SliceHeader {
  return {
    protocol: 'slice-v1', viewId, requestId: '', generation: 0, frameId: 'plane-' + index,
    dataVersion: 'unchanged-image', byteOrder: 'little',
    geometry: { width: 2, height: 2, pixelToPatient: null, patientToPixel: null, spacing: [1, 1], frameOfReferenceUid: 'frame' },
    layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 16, unit: 'HU', monochrome1: false }],
    metadata: { seriesId, viewType: 'Stack', studyInstanceUid: 'retry', seriesInstanceUid: seriesId,
      sourceSopInstanceUid: seriesId + index, slice_info: { current: index, total: 3 },
      presentationPolylines: overlay ? [{ measurementId: 'old', pixelPoints: [[0, 0], [1, 1]], labelLines: [] }] : [] }
  }
}

function putPlane(...args: Parameters<typeof plane>) {
  acceptSlice(plane(...args), new Float32Array(4).buffer)
  resizeSliceViewport(args[0], 320, 240)
}

it('sends upload protection for an off-slice local arrow without exposing a client-only view ID', async () => {
  const sid = '00000000-0000-4000-9000-000000000001'
  const viewId = 'local-preview'
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  vi.spyOn(viewerRuntime, 'chooseFolder').mockResolvedValue({ kind: 'files', files: [
    { file: new File(['dicom'], 'image.dcm'), relativePath: 'image.dcm' }
  ] })
  const sent: FormData[] = []
  vi.spyOn(api, 'post').mockImplementation(async (url, data) => {
    if (url === '/dicom/upload') sent.push(data as FormData)
    return { data: { seriesList: [] } }
  })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({ setup() {
    workspace = useViewerWorkspace((files, _origin, send, signal) =>
      send(files, { signal }, undefined, undefined, workspace.getUploadViewGroups()))
    return () => null
  } }))
  try {
    workspace.connectionState.value = 'connected'
    workspace.seriesList.value = [series(sid)]
    workspace.viewerTabs.value = [tab(sid, { viewId, viewType: 'Stack' })]
    putPlane(viewId, sid, 0)
    expect(workspace.getUploadViewGroups()).toEqual([])
    applyLocalSliceOperation({ viewId, opType: 'annotation', subOpType: 'arrow', actionType: 'end',
      annotationId: 'one', text: 'private', points: [{x:.4,y:.4},{x:.6,y:.6}] })
    putPlane(viewId, sid, 1)
    const groups = [{ seriesIds: [sid], viewIds: [], hasLocalEdits: true }]
    expect(workspace.getUploadViewGroups()).toEqual(groups)
    await workspace.chooseFolder()
    expect(sent[0]?.get('uploadViewGroups')).toBe(JSON.stringify(groups))
    applyLocalSliceOperation({ viewId, opType: 'reset', subOpType: 'annotations' })
    expect(workspace.getUploadViewGroups()).toEqual([])
  } finally { wrapper.unmount(); clearSliceViewports() }
})

it('releases only the numeric views owned by the unmounted workspace', () => {
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
  try {
    workspace.viewerTabs.value = [tab('a', { viewId: 'a', viewType: 'Stack' })]
    putPlane('a', 'a', 0)
    putPlane('unrelated', 'b', 0)
    expect(getSliceViewport('a')).toBeDefined()
    wrapper.unmount()
    expect(getSliceViewport('a')).toBeUndefined()
    expect(getSliceViewport('unrelated')).toBeDefined()
  } finally { clearSliceViewports() }
})

const interruptedDrags = (['window', 'pan', 'zoom'] as const).flatMap(opType =>
  ['tab', 'round-trip', 'pagehide', 'hidden', 'restart'].map(reason => ({ opType, reason })))

it.each(interruptedDrags)('interrupts legacy $opType on $reason without writing to another image', ({ opType, reason }) => {
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
  try {
    workspace.viewerTabs.value = ['a', 'b'].map(id => tab(id, { viewId: id, viewType: 'Stack' }))
    workspace.activeTabKey.value = 'a'
    workspace.setActiveViewportKey('single')
    for (const id of ['a', 'b']) {
      putPlane(id, id, 0)
      applyLocalSliceOperation({ viewId: id, opType: 'window', ww: 256, wl: 128 })
    }
    const before = captureStackWorkspace('b')
    expect(before).not.toBeNull()
    const drag = (phase: 'start' | 'move' | 'end', deltaX: number, interactionId = 'first') => workspace.handleViewportDrag({
      viewportKey: 'single', opType, phase, deltaX, deltaY: -deltaX, interactionId, canvasHeight: 240, canvasWidth: 320
    })
    drag('start', 0)
    drag('move', 25)
    expect(captureStackWorkspace('a')).toBeNull()
    const edited = structuredClone(getSliceViewport('a')!.display)
    expect(edited).not.toEqual(getSliceViewport('b')!.display)
    if (reason === 'hidden') {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      document.dispatchEvent(new Event('visibilitychange'))
    } else if (reason === 'pagehide') window.dispatchEvent(new Event('pagehide'))
    else {
      workspace.activeTabKey.value = 'b'
      if (reason !== 'tab') workspace.activeTabKey.value = 'a'
    }
    if (reason === 'restart') drag('start', 0, 'second')
    drag('move', 72)
    drag('end', 80)
    drag('end', 82)
    expect(captureStackWorkspace('b')).toEqual(before)
    expect(getSliceViewport('a')!.display).toEqual(edited)
    if (reason === 'restart') {
      expect(captureStackWorkspace('a')).toBeNull()
      drag('end', 12, 'second')
      expect(getSliceViewport('a')!.display).not.toEqual(edited)
    }
    expect(captureStackWorkspace('a')).not.toBeNull()
  } finally {
    wrapper.unmount()
    clearSliceViewports()
  }
})

it.each(['lost registration', 'cancelled registration'])('repairs a %s without publishing a cached GSPS or dropping unrelated edits', async mode => {
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  vi.spyOn(viewerRuntime, 'chooseFolder').mockResolvedValue({ kind: 'path', path: '/state.dcm' })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const revision = (n: number) => 'a'.repeat(32) + '.' + n
  const headers: string[] = []
  const image = series('ct'), kept = series('kept'), doc = { ...series('state'), isImageSeries: false }
  let resolveCancelled!: () => void
  const post = vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
    if (url === '/view/slice') {
      const { requestId, generation } = body as { requestId: string; generation: number }
      const json = new TextEncoder().encode(JSON.stringify({ ...plane('reopened', 'ct', 0), requestId, generation }))
      const packet = new Uint8Array(4 + json.length + 16)
      new DataView(packet.buffer).setUint32(0, json.length, true)
      packet.set(json, 4)
      return { data: packet.buffer }
    }
    if (url !== '/dicom/loadFolder') return { data: {} }
    const header = String(config?.headers?.['X-DicomVision-Registration'] ?? '')
    headers.push(header)
    if (headers.length === 1) return { data: { seriesList: [image, kept, series('removed')], registrationRevision: revision(1) } }
    if (headers.length === 2) {
      if (mode === 'lost registration') throw new Error('response lost after commit')
      await new Promise<void>(resolve => { resolveCancelled = resolve })
      return { data: { seriesList: [series('cancelled')], removedSeriesIds: ['kept'], registrationRevision: revision(2) } }
    }
    const missed = header.endsWith(':' + revision(1))
    return { data: {
      seriesList: [doc], changedSeriesIds: missed ? ['ct'] : [], removedSeriesIds: [], retiredMaskSeriesIds: ['state'],
      registrationRevision: revision(3),
      registrationRecovery: missed ? { activeSeriesIds: ['ct', 'state', 'kept', 'unknown'], seriesList: [image, series('unknown')] } : null
    } }
  })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
  try {
    workspace.connectionState.value = 'connected'
    await workspace.chooseFolder()
    workspace.viewerTabs.value = [
      tab('ct', { viewType: 'Stack', viewId: 'old' }), tab('removed'), tab('kept', { viewType: 'Stack', viewId: 'other' })
    ]
    workspace.activeTabKey.value = 'ct'
    putPlane('old', 'ct', 0, true)
    putPlane('old', 'ct', 1)
    applyLocalSliceOperation({ viewId: 'old', opType: 'measurement', subOpType: 'line', actionType: 'end',
      measurementId: 'local', points: [{ x: .4, y: .4 }, { x: .6, y: .6 }] })
    expect(numericExportMeasurements(getSliceViewport('old')!)).toHaveLength(1)
    putPlane('other', 'kept', 0)
    putPlane('other', 'kept', 1)
    applyLocalSliceOperation({ viewId: 'other', opType: 'pan', x: 31, y: -14 })
    const edited = workspace.viewerTabs.value[2]
    const transform = { ...getSliceViewport('other')!.display.transform }
    const pending = workspace.chooseFolder()
    if (mode === 'cancelled registration') await vi.waitFor(() => expect(resolveCancelled).toBeDefined())
    else await pending
    await workspace.chooseFolder()
    resolveCancelled?.()
    await pending
    expect(workspace.statusToast.value).toBeNull()
    expect(workspace.viewerTabs.value.map(t => t.key)).toEqual(['kept'])
    expect(workspace.viewerTabs.value[0]).toBe(edited)
    expect(workspace.seriesList.value.map(s => s.seriesId).sort()).toEqual(['ct', 'kept', 'state'])
    expect(getSliceViewport('old')).toBeUndefined()
    putPlane('reopened', 'ct', 1)
    expect(numericExportMeasurements(getSliceViewport('reopened')!)).toHaveLength(1)
    applyLocalSliceOperation({ viewId: 'reopened', opType: 'scroll', delta: -1 })
    applyLocalSliceOperation({ viewId: 'other', opType: 'scroll', delta: -1 })
    expect(getSliceViewport('other')?.frame.header.metadata.slice_info?.current).toBe(0)
    expect(getSliceViewport('other')?.display.transform).toEqual(transform)
    expect(getSliceViewport('reopened')?.frame.header.metadata.presentationPolylines).toEqual([])
    expect(prepareSliceOperation({ viewId: 'reopened', opType: 'annotation', actionType: 'end' })).toBeNull()
    expect(post.mock.calls.filter(([url]) => url === '/view/slice').map(([, body]) => body)).toMatchObject([{ viewId: 'reopened', sliceIndex: 0 }])
    await vi.waitFor(() => expect(getSliceViewport('reopened')?.frame.header.metadata.slice_info?.current).toBe(0))
    expect(getSliceViewport('reopened')?.frame.header.metadata.presentationPolylines).toEqual([])
    await workspace.chooseFolder()
    expect(headers[3]).toMatch(/:a{32}\.3$/)
    expect(headers[1]).not.toEqual(headers[2])
  } finally {
    resolveCancelled?.()
    wrapper.unmount()
    clearSliceViewports()
    localStorage.clear()
  }
})

it('selects the requested PACS target over appended rows, and never auto-opens a hidden PR target', async () => {
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
  try {
    workspace.seriesList.value = [series('target')]
    await workspace.applyLoadedDicomSeries(
      { seriesList: [series('target'), series('related')] }, { requestedSeriesId: 'target' }
    )
    expect(workspace.selectedSeriesId.value).toBe('target')
    for (const requestedSeriesId of [null, 'missing']) {
      await workspace.applyLoadedDicomSeries(
        { seriesList: [series('related')] }, { requestedSeriesId, openFirstSeriesView: true }
      )
      expect(workspace.selectedSeriesId.value).toBe('target')
      expect(workspace.viewerTabs.value).toHaveLength(0)
    }
  } finally { wrapper.unmount() }
})

it.each(['root', 'member', 'other', 'unchanged-source'])('notifies only when a loaded conflict retires an existing 4D %s', async mode => {
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
  try {
    const scope = mode === 'unchanged-source' ? 'root' : mode
    const blocked = { ...series(scope), viewCapabilities: { '4d': {
      supported: false, blockedCode: 'phase-source-conflict', blockedReason: 'private path'
    } } }
    workspace.seriesList.value = [series('root'), series('member'), series('kept'), series('other')]
    workspace.viewerTabs.value = [
      tab('kept'), tab('cycle', { viewType: '4D', seriesId: 'root', fourDPhaseItems: [
        { phaseIndex: 0, seriesId: 'member', label: '0%' }
      ] })
    ]
    const incoming = { seriesList: [blocked], changedSeriesIds: mode === 'unchanged-source' ? [] : [scope] }
    await workspace.applyLoadedDicomSeries(incoming)
    const affected = mode !== 'other'
    expect(workspace.viewerTabs.value.map(item => item.key)).toEqual(affected ? ['kept'] : ['kept', 'cycle'])
    expect(workspace.viewUnavailableNotice.value).toEqual(affected
      ? { viewType: '4D', blockedCode: 'phase-source-conflict' } : null)
    workspace.dismissViewUnavailableNotice()
    await workspace.applyLoadedDicomSeries(incoming)
    expect(workspace.viewUnavailableNotice.value).toBeNull()
  } finally { wrapper.unmount() }
})

it('retires dependent tabs on a changed or removed registration and preserves a repeated import', async () => {
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
  try {
    const changed = series('changed'), deleted = series('deleted'), kept = series('kept')
    workspace.seriesList.value = [changed, deleted, kept]
    workspace.viewerTabs.value = [
      tab('kept'), tab('changed'), tab('deleted'),
      tab('compare', { viewType: 'CompareStack', seriesId: 'kept', compareSeriesIds: { 'compare-a': 'kept', 'compare-b': 'deleted' } }),
      tab('layout', { viewType: 'Layout', seriesId: 'kept', layoutSlots: [
        { id: 'b', row: 0, column: 1, rowSpan: 1, columnSpan: 1, seriesId: 'changed' }
      ] }),
      tab('temporal', { viewType: '4D', seriesId: 'kept', fourDPhaseItems: [
        { phaseIndex: 0, seriesId: 'deleted', label: '0%' }
      ] })
    ]
    changed.thumbnailUrl = '/api/v1/dicom/thumbnail?seriesId=changed'
    const originalThumbnail = getSeriesThumbnailSrc(changed)
    const untouched = workspace.viewerTabs.value[0]
    await workspace.applyLoadedDicomSeries({ seriesList: [kept] })
    expect(workspace.viewerTabs.value).toHaveLength(6)
    const result = { seriesList: [{ ...changed, instanceCount: 5 }], changedSeriesIds: ['changed'], removedSeriesIds: ['deleted'] }
    await workspace.applyLoadedDicomSeries(result)
    expect(workspace.viewerTabs.value).toEqual([untouched])
    expect(workspace.viewerTabs.value[0]).toBe(untouched)
    expect(workspace.seriesList.value.map(s => [s.seriesId, s.instanceCount])).toEqual([['changed', 5], ['kept', 3]])
    const changedThumbnail = getSeriesThumbnailSrc(workspace.seriesList.value[0])
    expect(new URL(changedThumbnail).search).not.toBe(new URL(originalThumbnail).search)
    await workspace.applyLoadedDicomSeries({ seriesList: result.seriesList, changedSeriesIds: [], removedSeriesIds: [] })
    expect(getSeriesThumbnailSrc(workspace.seriesList.value[0])).toBe(changedThumbnail)
    const emptied = { seriesList: [], removedSeriesIds: ['changed', 'kept'] }
    await workspace.applyLoadedDicomSeries(emptied)
    expect(workspace.viewerTabs.value).toEqual([])
    expect(workspace.seriesList.value).toEqual([])
    expect(workspace.selectedSeriesId.value).toBe('')
  } finally { wrapper.unmount() }
})

it('keeps the CT brush when rescanning its presentation state and retires it when rescanning the same CT', async () => {
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  const choose = vi.spyOn(viewerRuntime, 'chooseFolder')
  const post = vi.spyOn(api, 'post')
  vi.spyOn(organMaskApi, 'scope').mockReturnValue('workspace')
  const source = series('ct')
  const mask = { id: 'm', organ_code: 'liver', label: 'Liver', color: '#ff0000', visible: true, revision: 1, provenance: {} }
  const descriptor = { source_key: { workspace_id: 'workspace', series_id: 'ct', phase_id: null, data_revision: 'unchanged' },
    collection_revision: 1, mask_epoch: 1, masks: [mask], can_undo: true,
    confirmation_id: 'c', frame_id: 'f', sample_id: 'p', geometry_revision: 1 }
  const describeMasks = vi.spyOn(organMaskApi, 'descriptor').mockResolvedValue(descriptor)
  const sampledPlane = { ...descriptor, width: 2, height: 2, thickness_mm: 1, pixel_to_lps: [] }
  const sample = vi.spyOn(organMaskApi, 'sample').mockResolvedValue({ ...sampledPlane,
    layers: [{ mask_id: 'm', mask_revision: 1, dtype: 'uint8', encoding: 'base64', data_base64: 'AQAAAA==' }] })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  let masks!: OrganMasks
  const MprSidebar = defineComponent({ setup() {
    masks = inject(ORGAN_MASKS)!
    return () => h(OrganMaskPanel, { closable: true })
  } })
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => h(MprSidebar) } }))
  try {
    workspace.connectionState.value = 'connected'
    workspace.seriesList.value = [source]
    workspace.selectedSeriesId.value = source.seriesId
    const view = { ...createTab(source, 'MPR'), viewportViewIds: { 'mpr-ax': 'ax' } }
    workspace.viewerTabs.value = [view]
    workspace.activeTabKey.value = view.key
    const active = workspace.activeTab.value
    masks.present({ viewId: 'ax', seriesId: 'ct', reference: {
      confirmationId: 'c', frameId: 'f', sampleId: 'p', geometryRevision: 1, maskEpoch: 1
    } })
    await masks.idle()
    await nextTick()
    const undo = wrapper.get<HTMLButtonElement>('[data-testid="organ-mask-undo"]')
    expect(undo.element.disabled).toBe(false)
    await wrapper.get('[data-testid="organ-mask-edit"]').trigger('click')
    expect(masks.brushMaskId.value).toBe('m')

    choose.mockResolvedValue({ kind: 'path', path: '/pr' })
    const summary = { seriesList: [source], changedSeriesIds: [], removedSeriesIds: [] }
    post.mockResolvedValue({ data: { ...summary, retiredMaskSeriesIds: ['pr'] } })
    await workspace.chooseFolder()
    expect(post).toHaveBeenCalledWith('/dicom/loadFolder', { folderPath: '/pr' }, expect.anything())
    expect(workspace.activeTab.value).toBe(active)
    expect(masks.brushMaskId.value).toBe('m')
    expect(undo.element.disabled).toBe(false)
    expect(describeMasks).toHaveBeenCalledTimes(1)

    choose.mockResolvedValue({ kind: 'path', path: '/ct' })
    describeMasks.mockResolvedValue({ ...descriptor, masks: [], can_undo: false })
    sample.mockResolvedValue({ ...sampledPlane, layers: [] })
    post.mockResolvedValue({ data: { ...summary, retiredMaskSeriesIds: ['ct'] } })
    await workspace.chooseFolder()
    await masks.idle()
    await nextTick()
    expect(workspace.activeTab.value).toBe(active)
    expect(describeMasks).toHaveBeenCalledTimes(2)
    expect(masks.error.value).toBeNull()
    expect(masks.brushMaskId.value).toBeNull()
    expect(wrapper.find('[data-testid="organ-mask-edit"]').exists()).toBe(false)
    expect(wrapper.find('[data-mask-id="m"]').exists()).toBe(false)
    expect(undo.element.disabled).toBe(true)
  } finally { wrapper.unmount() }
})

it('reports an unavailable source when a newly mounted viewport cannot render its first frame', async () => {
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  const detail = 'The registered source changed. Reload the series.'
  const post = vi.spyOn(api, 'post').mockRejectedValue({ response: { status: 409, data: { detail } } })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
  const surface = document.createElement('div')
  surface.dataset.activeRenderSurface = 'true'
  surface.dataset.viewportKey = 'single'
  surface.getBoundingClientRect = () => ({ width: 200, height: 200 } as DOMRect)
  document.body.appendChild(surface)
  try {
    const view = { ...createTab(series('source'), 'Stack'), viewId: 'original' }
    workspace.seriesList.value = [series('source')]
    workspace.viewerTabs.value = [view]
    workspace.activeTabKey.value = view.key
    workspace.setViewerStage({ element: surface, viewportKey: 'single', viewportElements: { single: surface } })
    await vi.waitFor(() => expect(post.mock.calls.some(([url]) => url.endsWith('/view/setSize'))).toBe(true))
    await vi.waitFor(() => expect(workspace.message.value).toContain(detail))
  } finally { wrapper.unmount(); surface.remove() }
})

it.each(['reconnect', 'origin', 'workspace', 'restart', 'port-change', 'round-trip', 'closing', 'opening', 'partial', 'startup', 'preconnect', 'commands'])(
  'keeps live pixels and view identifiers within their backend owner on %s', async (transition) => {
    await import('../../../services/typedApi')
    const original = getApiBaseURL()
    const a = 'http://127.0.0.1:18081', b = 'http://127.0.0.1:18082'
    const ready = { ready: true, starting: false, error: null, origin: a }
    let change!: (origin: string) => void
    let status!: (value: Awaited<ReturnType<typeof viewerRuntime.getBackendStatus>>) => void
    vi.stubGlobal('viewerApi', {
      onBackendOriginChanged: (receive: typeof change) => { change = receive },
      onBackendStatusChanged: (receive: typeof status) => { status = receive }
    })
    let workspaceId = 'owner-a'
    const rotate = new Set<() => void>()
    vi.spyOn(identity, 'getWorkspaceId').mockImplementation(() => workspaceId)
    vi.spyOn(identity, 'onWorkspaceIdRotation').mockImplementation(listener => {
      rotate.add(listener)
      return () => rotate.delete(listener)
    })
    const getStatus = vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue(ready)
    let finishStartup!: () => void
    if (transition === 'startup' || transition === 'preconnect') getStatus.mockReturnValueOnce(new Promise(done => {
      finishStartup = () => done(ready)
    }))
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} })
    const bind = vi.spyOn(socket, 'bindView').mockReturnValue(undefined)
    const send = vi.spyOn(socket, 'emitViewOperation').mockImplementation(() => undefined)
    const listeners = new Map<string, () => void>()
    type Channel = ReturnType<typeof socket.connectSocket>
    let activeChannel: Channel | null = null
    vi.spyOn(socket, 'getSocket').mockImplementation(() => activeChannel)
    vi.spyOn(socket, 'connectSocket').mockImplementation(() => {
      // Each connection owns its listeners. Returning a different socket from
      // getSocket() intentionally disables rebinding and frame publication.
      listeners.clear()
      activeChannel = {
        io: { on: vi.fn(), off: vi.fn() },
        connected: true,
        disconnect: vi.fn(),
        on: (name: string, handler: () => void) => listeners.set(name, handler),
        off: (name: string, handler: () => void) => {
          if (listeners.get(name) === handler) listeners.delete(name)
        }
      } as unknown as Channel
      return activeChannel
    })
    let workspace!: ReturnType<typeof useViewerWorkspace>
    const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
    try {
      await flushPromises()
      if (transition === 'preconnect') {
        let choose!: () => void
        vi.spyOn(viewerRuntime, 'chooseFolder').mockReturnValueOnce(new Promise(done => {
          choose = () => done({ kind: 'path', path: '/copied-session' })
        }))
        const selection = workspace.chooseFolder()
        workspace.showStatusToast('Old task', 'info', { busy: true })
        workspaceId = 'owner-b'
        rotate.forEach(receive => receive())
        finishStartup()
        await flushPromises()
        listeners.get('connect')!()
        choose()
        await selection
        expect.soft(post.mock.calls.some(([url]) => url.endsWith('/dicom/loadFolder'))).toBe(false)
        expect.soft(workspace.statusToast.value).toBeNull()
        expect(workspace.workspaceEpoch.value).toBe(1)
        return
      }
      if (transition === 'startup') status(ready)
      listeners.get('connect')!()
      const view = { ...createTab(series('ct'), 'Stack'), viewId: 'image-a' }
      workspace.seriesList.value = [series('ct'), series('pt')]
      workspace.viewerTabs.value = [view, tab('pt', { viewType: 'PET', viewId: 'bitmap-a', imageSrc: 'blob:previous' })]
      workspace.activeTabKey.value = view.key
      workspace.selectedSeriesId.value = 'ct'
      putPlane('image-a', 'ct', 0)
      putPlane('elsewhere', 'another', 0)
      const previous = getSliceViewport('image-a')!
      const before = structuredClone(previous.display)
      bind.mockClear()
      if (transition === 'startup') {
        change(b)
        listeners.get('connect')!()
        workspace.seriesList.value = [series('new')]
        finishStartup()
        await flushPromises()
        expect(workspace.seriesList.value.map(item => item.seriesId)).toEqual(['new'])
        expect(getApiBaseURL()).toContain(b)
        return
      }
      if (transition === 'reconnect') {
        expect(listeners.has('image_update')).toBe(true)
        listeners.get('disconnect')!()
        expect(listeners.has('image_update')).toBe(false)
        change(a + '/')
        status(ready)
        listeners.get('connect')!()
        expect(listeners.has('image_update')).toBe(true)
        expect(getSliceViewport('image-a')).toBe(previous)
        expect(workspace.workspaceEpoch.value).toBe(0)
        expect(workspace.viewerTabs.value).toHaveLength(2)
        expect(bind.mock.calls.some(([id]) => id === 'image-a')).toBe(true)
        return
      }
      if (transition === 'commands') {
        workspace.viewerTabs.value[0].sliceLabel = '1 / 3'
        const analyze = workspace.handleMtfCommit({
          viewportKey: 'single', mtfId: 'old',
          points: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }]
        })
        const opening = workspace.openSeriesView('ct', 'Stack')
        change(b)
        listeners.get('connect')!()
        workspace.seriesList.value = [series('ct')]
        await Promise.all([opening, analyze])
        expect.soft(post.mock.calls.map(([url]) => url)).not.toContain('/view/mtf/analyze')
        expect.soft(post.mock.calls.map(([url]) => url)).not.toContain('/view/create')
        expect(workspace.viewerTabs.value).toHaveLength(0)
        return
      }
      if (transition === 'restart') {
        const previousUpload = {
          seriesList: [series('11111111-1111-1111-1111-111111111111')],
          registrationRevision: 'a'.repeat(32) + '.4'
        }
        const old = beginDicomRegistration(undefined, 'upload')
        old.receive(previousUpload)
        acknowledgeRegistration(previousUpload)
        expect(uploadRetention(previousUpload.seriesList, getApiBaseURL())?.revision).toEqual(previousUpload.registrationRevision)
        const late = beginDicomRegistration()
        const receipt = { seriesList: [series('stale')] }
        late.receive(receipt)
        status({ ...ready, ready: false, starting: true })
        status(ready)
        expect.soft(currentRegistration(receipt)).toBe(false)
        expect.soft(uploadRetention(previousUpload.seriesList, getApiBaseURL())).toBeUndefined()
        expect.soft(await workspace.applyLoadedDicomSeries(receipt)).toEqual([])
        expect.soft(beginDicomRegistration().config.headers['X-DicomVision-Registration']).toMatch(/:0$/)
      }
      let finishOpen: (() => Promise<void>) | undefined
      if (transition === 'opening' || transition === 'partial') {
        workspace.seriesList.value.push(series('other'))
        let resolve!: () => void
        const held = new Promise<void>(done => { resolve = done })
        let count = 0
        post.mockImplementation(async (url) => {
          if (!url.endsWith('/view/create')) return { data: {} }
          const index = ++count
          if (index === 1) await held
          return { data: { viewId: 'late-' + index } }
        })
        const opening = workspace.openSeriesView('other', transition === 'partial' ? 'MPR' : 'Stack')
        await vi.waitFor(() => expect(count).toBe(transition === 'partial' ? 3 : 1))
        await flushPromises()
        finishOpen = async () => { resolve(); await opening }
      }
      if (transition === 'workspace') {
        workspaceId = 'owner-b'
        rotate.forEach(receive => receive())
      } else if (transition === 'port-change') {
        status({ ...ready, ready: false, starting: true })
        change(b)
        status({ ...ready, origin: b, ready: false, starting: true })
        expect.soft(socket.connectSocket).toHaveBeenCalledTimes(1)
        status({ ...ready, origin: b })
        expect.soft(socket.connectSocket).toHaveBeenCalledTimes(2)
        expect.soft(workspace.workspaceEpoch.value).toBe(1)
      } else if (transition !== 'restart') {
        if (transition === 'closing') workspace.closeTab('pt')
        change(b)
        if (transition === 'round-trip' || finishOpen) change(a)
      }
      listeners.get('connect')!()
      await finishOpen?.()
      for (const phase of ['start', 'move', 'end'] as const) workspace.handleViewportDrag({
        viewportKey: 'single', opType: 'pan', phase, deltaX: 20, deltaY: 10, interactionId: 'late',
        canvasHeight: 240, canvasWidth: 320
      })
      workspace.activateTab('pt')
      if (workspace.activeTab.value?.viewId === 'bitmap-a') {
        for (const phase of ['start', 'move', 'end'] as const) workspace.handleViewportDrag({
          viewportKey: 'single', opType: 'pan', phase, deltaX: 20, deltaY: 10, interactionId: 'late-bitmap',
          canvasHeight: 240, canvasWidth: 320
        })
      }
      await flushPromises()
      await flushPromises()
      expect.soft(previous.display).toEqual(before)
      expect.soft(bind.mock.calls.map(([id]) => id)).toEqual([])
      expect.soft(send.mock.calls.map(([p]) => p.viewId)).toEqual([])
      expect.soft(workspace.viewerTabs.value.map(item => item.viewId)).toEqual([])
      expect.soft(workspace.seriesList.value.map(item => item.seriesId)).toEqual([])
      expect.soft(workspace.activeTabKey.value).toBe('')
      expect.soft(workspace.selectedSeriesId.value).toBe('')
      expect.soft(Boolean(getSliceViewport('image-a'))).toBe(false)
      expect(getSliceViewport('elsewhere')).toBeDefined()
      expect(post.mock.calls.filter(([url, , cfg]) => url.endsWith('/view/close') && cfg?.baseURL !== a + '/api/v1')).toEqual([])
    } finally {
      wrapper.unmount()
      vi.unstubAllGlobals()
      clearSliceViewports()
      setApiBaseURL(original)
    }
  }
)

it.each(['ready', 'failed', 'unmount'] as const)('keeps a desktop file selection through a cold service start and respects %s', async outcome => {
  const platform = viewerRuntime.platform
  viewerRuntime.platform = 'desktop'
  const origin = 'http://127.0.0.1:18081'
  const status = vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({ ready: false, starting: true, error: null, origin })
  vi.spyOn(viewerRuntime, 'chooseFolder').mockResolvedValue({ kind: 'path', path: '/synthetic-cold-open' })
  vi.spyOn(socket, 'connectSocket').mockReturnValue({
    io: { on: vi.fn(), off: vi.fn() }, connected: true, disconnect: vi.fn(), on: vi.fn(), off: vi.fn()
  } as unknown as ReturnType<typeof socket.connectSocket>)
  const loads: unknown[] = []
  vi.spyOn(api, 'post').mockImplementation(async (url, data) => {
    if (url === '/dicom/loadFolder') loads.push(data)
    return { data: { seriesList: [series('ct')] } }
  })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
  let unmounted = false
  try {
    await flushPromises()
    vi.useFakeTimers()
    const request = workspace.chooseFolder()
    await vi.advanceTimersByTimeAsync(56_500)
    expect(loads).toHaveLength(0)
    expect(workspace.isLoadingFolder.value).toBe(true)
    expect(workspace.statusToast.value?.tone).not.toBe('error')
    if (outcome === 'unmount') { wrapper.unmount(); unmounted = true }
    status.mockResolvedValue({ ready: outcome !== 'failed', starting: false, origin,
      error: outcome === 'failed' ? 'Service unavailable' : null })
    await vi.advanceTimersByTimeAsync(500)
    await request
    expect(loads).toHaveLength(outcome === 'ready' ? 1 : 0)
    if (outcome === 'ready') expect(workspace.seriesList.value.map(item => item.seriesId)).toEqual(['ct'])
    if (outcome === 'failed') expect(workspace.statusToast.value?.tone).toBe('error')
  } finally {
    if (!unmounted) wrapper.unmount()
    vi.useRealTimers()
    viewerRuntime.platform = platform
  }
})

const originalVersion = 'volume::' + '1'.repeat(64)
const replacementVersion = 'volume::' + '2'.repeat(64)

async function startVersionedWorkspace() {
  const events = new Map<string, (...args: unknown[]) => void>()
  const channel = {
    id: 'local',
    io: { on: vi.fn(), off: vi.fn() }, connected: true, disconnect: vi.fn(),
    on: (key: string, fn: (...args: unknown[]) => void) => events.set(key, fn),
    off: (key: string) => events.delete(key)
  } as unknown as ReturnType<typeof socket.connectSocket>
  vi.spyOn(socket, 'getSocket').mockReturnValue(channel)
  vi.spyOn(socket, 'connectSocket').mockReturnValue(channel)
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: true, starting: false, error: null, origin: getApiBaseURL().replace(/\/api\/v1$/, '')
  })
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
  await flushPromises()
  events.get('connect')?.()
  await flushPromises()
  workspace.seriesList.value = [{ ...series('ct'), dataVersion: originalVersion }]
  const close = () => { wrapper.unmount(); clearSliceViewports() }
  return { workspace, events, post, close }
}

it.each(['waiting', 'active', 'intact', 'displayed', 'primary'] as const)(
  'replacing a layout source preserves only independently displayed panes (%s)', async state => {
    const { workspace, events, post, close } = await startVersionedWorkspace()
    try {
      const first = workspace.seriesList.value[0]
      const other = { ...series('pt'), modality: 'PT', dataVersion: 'volume::' + '3'.repeat(64) }
      workspace.seriesList.value.push(other)
      const tab = createTab(first, 'Layout')
      const target = { id: 'right', row: 0, column: 1, rowSpan: 1, columnSpan: 1 }
      const stable = { id: 'left', row: 0, column: 0, rowSpan: 1, columnSpan: 1,
        viewId: 'retained', seriesId: 'ct', viewType: 'Stack' as const, imageSrc: 'blob:retained' }
      tab.layoutSlots = [stable, { ...target, viewId: 'stale', seriesId: 'pt', viewType: 'PET',
        imageSrc: state === 'displayed' ? 'blob:displayed' : '', seriesTitle: 'old PET', sliceLabel: '1 / 3' }]
      workspace.viewerTabs.value = [tab]
      workspace.activeTabKey.value = tab.key
      workspace.setActiveViewportKey(state === 'active' ? 'right' : 'left')
      if (state !== 'waiting') events.get('image_error')!({ viewId: 'stale', code: 'source-changed' })
      const changed = state === 'primary' ? first : other
      await workspace.applyLoadedDicomSeries({
        seriesList: [{ ...changed, dataVersion: replacementVersion }], changedSeriesIds: [changed.seriesId]
      })
      await vi.dynamicImportSettled()
      await flushPromises()
      const closed = post.mock.calls.filter(([url]) => url === '/view/close').map(([, body]) => body)
      if (state === 'active' || state === 'intact') {
        expect(workspace.viewerTabs.value).toHaveLength(1)
        expect(workspace.viewerTabs.value[0].layoutSlots).toEqual([stable, target])
        expect(workspace.activeTab.value?.key).toBe(tab.key)
        expect(closed).toEqual([{ viewId: 'stale' }])
        workspace.dismissStatusToast()
        events.get('image_error')!({ viewId: 'stale', code: 'source-changed' })
        expect(workspace.statusToast.value).toBeNull()
      } else {
        expect(workspace.viewerTabs.value).toHaveLength(0)
        expect(closed).toEqual([{ viewId: 'retained' }, { viewId: 'stale' }])
      }
    } finally { close() }
  }
)

it.each(['changed', 'missing', 'conflict'])('refuses %s series labels after losing a replacement receipt', async reason => {
  const { workspace, post, close } = await startVersionedWorkspace()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    post.mockImplementation(async url => {
      if (url === '/dicom/cornerInfo') return {
        data: { cornerInfo: { topRight: ['Older name'] } },
        headers: { 'x-dicomvision-data-version': reason === 'changed' ? replacementVersion : reason === 'conflict' ? originalVersion : '' }
      }
      if (url === '/view/create') throw { response: { status: 409, data: { detail: { code: 'source-changed' } } } }
      return { data: {} }
    })
    await workspace.openSeriesView('ct', 'Stack', { useHangingProtocol: false })
    expect(post.mock.calls.filter(([path]) => path === '/dicom/cornerInfo')).toHaveLength(1)
    expect(post.mock.calls.filter(([path]) => path === '/view/create')).toHaveLength(reason === 'conflict' ? 1 : 0)
    expect(workspace.viewerTabs.value).toEqual([])
    expect(workspace.statusToast.value?.message).toMatch(/reload|重新加载/i)
    if (viewerRuntime.folderSourceMode === 'web-upload')
      expect(workspace.statusToast.value?.message).toMatch(/uncheck|取消勾选/i)
  } finally { close() }
})

it.each(['first', 'update', 'bitmap', 'missing', 'metadata', 'other-series', 'PET', 'same', 'legacy'])(
  'checks the %s frame against the open Stack after an unacknowledged replacement', async mode => {
    const { workspace, events, close } = await startVersionedWorkspace()
    try {
      const pet = mode === 'PET'
      const item = workspace.seriesList.value[0]
      if (mode === 'legacy') delete item.dataVersion
      if (pet) item.modality = 'PT'
      const opened = { ...createTab(item, pet ? 'PET' : 'Stack'), viewId: 'view' }
      workspace.viewerTabs.value = [opened]
      workspace.activeTabKey.value = opened.key
      const deliver = (version: string) => {
        const h = plane('view', mode === 'other-series' ? 'other' : 'ct', 1)
        h.dataVersion = version
        if (pet) h.metadata.viewType = 'PET'
        events.get('slice_result')!(h, new Float32Array([1, 2, 3, 4]).buffer)
      }
      if (mode === 'update') {
        deliver(originalVersion)
        expect(getSliceViewport('view')?.frame.header.dataVersion).toBe(originalVersion)
      }
      if (mode === 'metadata') {
        events.get('image_update_metadata')!({ viewId: 'view', dataVersion: replacementVersion })
      } else if (mode === 'bitmap' || mode === 'missing') {
        events.get('image_update')!({ viewId: 'view', seriesId: 'ct', frameId: 'new',
          dataVersion: mode === 'bitmap' ? replacementVersion : undefined }, new Uint8Array([1]))
      } else deliver(mode === 'same' || mode === 'other-series' ? originalVersion : replacementVersion)
      if (mode === 'same' || mode === 'legacy') {
        expect(getSliceViewport('view')?.frame.header.dataVersion).toBe(mode === 'same' ? originalVersion : replacementVersion)
        expect(workspace.viewerTabs.value[0].imageSrc).toBe('slice:view:plane-1')
      } else {
        expect(workspace.statusToast.value?.message).toMatch(/reload|重新加载/i)
        expect(getSliceViewport('view')?.frame.header.dataVersion).not.toBe(replacementVersion)
        expect(workspace.viewerTabs.value[0]?.imageSrc ?? '').not.toMatch(/^blob:/)
      }
    } finally { close() }
  }
)

it.each(['recovered', 'unrelated', 'newer', 'old-frame'])(
  'retires only the matching source warning when a replacement paints (%s)', async mode => {
    const { workspace, events, close } = await startVersionedWorkspace()
    const identity = ref('')
    const remove = registerPresentedExportPane({
      matches: (id, key) => id === 'next' && key === 'single',
      readIdentity: () => identity.value ? { frameId: 'shown', dataVersion: identity.value, mode: 'numeric' } : null,
      read: () => null, readNumericCorners: () => null
    })
    try {
      const opened = { ...createTab(workspace.seriesList.value[0], 'Stack'), viewId: 'old' }
      workspace.viewerTabs.value = [opened]
      workspace.activeTabKey.value = opened.key
      const bad = plane('old', 'ct', 1)
      bad.dataVersion = replacementVersion
      events.get('slice_result')!(bad, new Float32Array([1, 2, 3, 4]).buffer)
      await flushPromises()
      expect(workspace.statusToast.value?.message).toMatch(/reload|重新加载/i)
      const warning = workspace.statusToast.value
      const id = mode === 'unrelated' ? 'different' : 'ct'
      const row = { ...series(id), dataVersion: replacementVersion }
      workspace.seriesList.value = [row]
      const tab = { ...createTab(row, 'Stack'), viewId: 'next' }
      workspace.viewerTabs.value = [tab]
      workspace.activeTabKey.value = tab.key
      await flushPromises()
      expect(workspace.statusToast.value).toBe(warning)
      if (mode === 'newer') workspace.showStatusToast('New warning', 'warning')
      const latest = workspace.statusToast.value
      identity.value = mode === 'old-frame' ? originalVersion : replacementVersion
      await flushPromises()
      expect(workspace.statusToast.value).toBe(mode === 'recovered' ? null : latest)
    } finally { remove(); close() }
  }
)

it.each(['MPR', '3D', 'CompareStack', 'Layout', 'PETCTFusion'] as const)(
  'blocks replacement pixels before painting a %s pane with its old labels', async kind => {
    const { workspace, events, close } = await startVersionedWorkspace()
    const row = { ...series('pt'), modality: 'PT', dataVersion: 'volume::' + '3'.repeat(64) }
    const first = workspace.seriesList.value[0]
    workspace.seriesList.value.push(row)
    const tab = createTab(first, kind)
    if (kind === 'MPR') tab.viewportViewIds = { 'mpr-ax': 'old' }
    if (kind === '3D') tab.viewId = 'old'
    if (kind === 'CompareStack') {
      tab.compareViewIds = { 'compare-a': 'left', 'compare-b': 'old' }
      tab.compareSeriesIds = { 'compare-a': 'ct', 'compare-b': 'pt' }
    }
    if (kind === 'Layout') {
      tab.layoutSlots = [{ id: 'right', row: 0, column: 1, rowSpan: 1, columnSpan: 1, viewId: 'old', seriesId: 'pt', viewType: 'PET' }]
    }
    if (kind === 'PETCTFusion') {
      tab.fusionSeriesIds = { ctSeriesId: 'ct', petSeriesId: 'pt' }
      tab.fusionViewIds = { ...tab.fusionViewIds, 'fusion-overlay-ax': 'old' }
    }
    workspace.viewerTabs.value = [tab]
    workspace.activeTabKey.value = tab.key
    try {
      const group = kind === 'CompareStack' || kind === 'Layout'
      const header = plane('old', group ? 'pt' : 'ct', 1)
      // The focused left pane and right pane have distinct versions.
      header.dataVersion = group ? originalVersion : replacementVersion
      if (kind === 'PETCTFusion') header.metadata.sourceDataVersions = { ct: originalVersion, pt: replacementVersion }
      events.get('slice_result')!(header, new Float32Array([5, 6, 7, 8]).buffer)
      expect(workspace.statusToast.value?.message).toMatch(/reload|重新加载/i)
      expect(getSliceViewport('old')).toBeFalsy()
      if (group) {
        workspace.dismissStatusToast()
        header.dataVersion = row.dataVersion
        events.get('slice_result')!(header, new Float32Array([1, 2, 3, 4]).buffer)
        expect(getSliceViewport('old')?.frame.header.dataVersion).toBe(row.dataVersion)
        expect(workspace.statusToast.value).toBeNull()
      }
    } finally { close() }
  }
)

it('reports a source conflict from the socket without replacing a presented MPR image', async () => {
  const { workspace, events, close } = await startVersionedWorkspace()
  const tab = createTab(workspace.seriesList.value[0], 'MPR')
  tab.viewportViewIds = { 'mpr-ax': 'checked' }
  tab.viewportImages = { 'mpr-ax': 'slice:checked:old' }
  workspace.viewerTabs.value = [tab]
  workspace.activeTabKey.value = tab.key
  try {
    events.get('image_error')!({ viewId: 'checked', code: 'source-changed', message: 'internal sentinel' })
    expect(workspace.statusToast.value?.message).toMatch(/reload|重新加载/i)
    expect(workspace.statusToast.value?.message).not.toContain('sentinel')
    expect(workspace.activeTab.value?.viewportImages?.['mpr-ax']).toBe('slice:checked:old')
  } finally { close() }
})
