import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, effectScope, ref, watch } from 'vue'
import { mount } from '@vue/test-utils'
import { acceptSlice, applyLocalSliceOperation, clearSliceViewports, getSliceViewport, resizeSliceViewport, slicePresentation, subscribeSlices } from '../../../rendering/slice/runtime'
import type { SliceHeader } from '../../../rendering/slice/protocol'
import type { StackWorkspaceEntry } from '../../../rendering/workspace/workspaceDocument'
import type { FolderSeriesItem, ViewerTabItem } from '../../../types/viewer'
import { createStackWorkspaceStaging } from './stackWorkspaceStaging'
import * as stackModule from './stackWorkspaceStaging'
import * as documentModule from './workspaceDocumentAccess'
import { useViewerWorkspace } from './useViewerWorkspace'
import { viewerRuntime } from '../../../platform/runtime'
import { applyViewportCornerInfoPreference, createDefaultViewportCornerInfoPreference } from '../../ui/viewportCornerInfo'
import * as typedApi from '../../../services/typedApi'

const entry: StackWorkspaceEntry = { type: 'Stack', index: 2, source: 0, display: {
  width: 8, center: 6, zoom: 2, panX: 3, panY: -4, rotation: 90, flipX: true, flipY: false,
  invert: true, preset: 'bw', interpolation: 'nearest', petUnit: 'source'
} }
const version = 'volume::' + 'a'.repeat(64)
const corners = { topRight: ['Synthetic', 'Fixture ID'], topLeft: ['Se: 4'], bottomLeft: ['2.5mm'], bottomRight: [],
  tags: { patientName: ['Synthetic'], patientSummary: ['Fixture ID'], seriesNumber: ['Se: 4'], sliceThickness: ['2.5mm'] } }
function setup(modality = 'CT') {
  const series: FolderSeriesItem = { seriesId: 's', instanceCount: 3, modality, folderPath: '/test',
    studyInstanceUid: '1.2', seriesInstanceUid: '1.2.3' }
  const owner = { origin: 'https://original.test', workspace: 'first' }
  const tabs = ref<ViewerTabItem[]>([]).value
  const sources = ref([series]).value
  const ctrl = new AbortController()
  const bind = vi.fn(async () => true)
  let edit = (_: SliceHeader) => {}
  let onCreate = () => {}
  let sized = false
  let onLookup = () => {}
  let sliceResponse = (bytes: Uint8Array<ArrayBuffer>, _index: number) => new Response(bytes)
  let cornerResponse = () => Response.json({ cornerInfo: corners })
  let created = async () => Response.json({ viewId: 'v' })
  let closed = async (_: RequestInit) => Response.json({})
  const requests: { url: string; init: RequestInit; body: Record<string, unknown> }[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    requests.push({ url, init, body })
    if (url.endsWith('/create')) { onCreate(); return created() }
    if (url.endsWith('/close')) return closed(init)
    if (url.endsWith('/dicom/cornerInfo')) return cornerResponse()
    if (url.endsWith('/tags')) return Response.json({ seriesId: 's', index: body.index, total: 3, sopInstanceUid: '1.2.3.' + (body.index + 2) })
    if (url.endsWith('/frame-indices')) {
      onLookup()
      return Response.json({ seriesId: 's', indices: body.sopInstanceUids.map((s: string) => Number(s.split('.').pop()) - 2) })
    }
    if (url.endsWith('/setSize')) {
      sized = body.opType === 'setSize' && body.viewId === 'v' && body.size.width > 0 && body.size.height > 0
      expect(bind).not.toHaveBeenCalled()
      return Response.json({ viewId: 'v', success: sized, message: 'ok' })
    }
    if (!url.endsWith('/slice')) throw new Error('unexpected request')
    if (!sized) return Response.json({ detail: 'View size has not been set' }, { status: 400 })
    const pet = modality === 'PT'
    const header: SliceHeader = {
      protocol: 'slice-v1', requestId: body.requestId, viewId: 'v', generation: body.generation,
      dataVersion: 'version', byteOrder: 'little', frameId: body.sliceIndex === 2 ? 'frame' : 'frame-' + body.sliceIndex,
      geometry: { width: 1, height: 1, pixelToPatient: null, patientToPixel: null, spacing: null, frameOfReferenceUid: null },
      layers: [{ key: 'image', channels: 1, dtype: 'float32', byteOffset: 0, byteLength: 4,
        unit: pet ? 'source' : 'HU', monochrome1: false }],
      metadata: { viewId: 'v', seriesId: 's', viewType: pet ? 'PET' : 'Stack', modality,
        seriesInstanceUid: '1.2.3', studyInstanceUid: '1.2', sourceFrameNumber: 1, sourceSopInstanceUid: '1.2.3.' + (body.sliceIndex + 2),
        slice_info: { current: body.sliceIndex, total: 3 }, window_info: { ww: 400, wl: 50 },
        ...(pet ? { petInfo: { seriesId: 's', petUnit: 'source', petWindowMin: 0, petWindowMax: 20,
          unitOptions: [{ unit: 'source', label: 'raw', available: true, scale: 1, offset: 0 }] } } : {}) }
    }
    edit(header)
    const bytes = new TextEncoder().encode(JSON.stringify(header))
    const packet = new Uint8Array(4 + bytes.length + 4)
    new DataView(packet.buffer).setUint32(0, bytes.length, true)
    packet.set(bytes, 4)
    return sliceResponse(packet, body.sliceIndex)
  })
  const staging = createStackWorkspaceStaging({
    owner: () => ({ ...owner }), series: () => sources, tabs: () => tabs, enabled: () => true, bind,
    stageSize: () => ({ width: 850, height: 450 })
  })
  return { staging, requests, tabs, owner, series, sources, ctrl, bind, edit: (fn: typeof edit) => { edit = fn },
    onLookup: (fn: typeof onLookup) => { onLookup = fn },
    cornerResponse: (fn: typeof cornerResponse) => { cornerResponse = fn },
    sliceResponse: (fn: typeof sliceResponse) => { sliceResponse = fn },
    onCreate: (fn: typeof onCreate) => { onCreate = fn },
    created: (fn: typeof created) => { created = fn }, closed: (fn: typeof closed) => { closed = fn },
    stage: (target = entry) => staging.stageStack(sources[0], target, ctrl.signal) }
}
afterEach(() => { clearSliceViewports(); localStorage.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks() })

it('restores the requested layer when only getRandomValues is available', async () => {
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
  const f = setup()
  const { dispose } = await f.stage()
  try {
    const samples = f.requests.filter(r => r.url.endsWith('/slice'))
    expect(samples).toHaveLength(1)
    expect(samples[0].body).toMatchObject({ sliceIndex: entry.index, requestId: expect.any(String) })
    expect(getSliceViewport('v')!.frame.header.frameId).toBe('frame')
  } finally {
    await dispose()
  }
})

it.each(['CT', 'PT'])('stages verified %s series labels separately from mutable slice corners', async modality => {
  const f = setup(modality)
  f.series.dataVersion = version
  f.edit(h => {
    h.dataVersion = version
    h.metadata.cornerInfo = { topLeft: ['Im: 3/3'], topRight: [], bottomLeft: [], bottomRight: [], tags: { imageIndex: ['Im: 3/3'] } }
  })
  f.cornerResponse(() => Response.json({ cornerInfo: corners }, { headers: { 'X-DicomVision-Data-Version': version } }))
  const lease = await f.stage()
  try {
    expect(f.requests.find(r => r.url.endsWith('/view/create'))?.body).toMatchObject({
      seriesId: f.series.seriesId, expectedDataVersion: version
    })
    const request = f.requests.filter(r => r.url.endsWith('/dicom/cornerInfo'))
    expect(request).toHaveLength(1)
    expect(request[0].url).toBe(f.owner.origin + '/api/v1/dicom/cornerInfo')
    expect(request[0].body).toEqual({ seriesId: f.series.seriesId })
    expect(request[0].init.signal).toBe(f.ctrl.signal)
    expect(new Headers(request[0].init.headers).get('X-DicomVision-Workspace-Id')).toBe(f.owner.workspace)
    expect(lease.seriesCornerInfo).toEqual(corners)
    const prefs = createDefaultViewportCornerInfoPreference()
    const info = lease.tab.cornerInfo!
    expect(applyViewportCornerInfoPreference(info, prefs)).toMatchObject({
      topLeft: ['Se: 4', 'Im: 3/3'], topRight: ['Synthetic', 'Fixture ID'], bottomLeft: expect.arrayContaining(['2.5mm'])
    })
    expect(applyViewportCornerInfoPreference(info, { ...prefs, topRight: [] }).topRight).toEqual([])
  } finally { await lease.dispose() }
})

it.each(['missing', 'mismatch', 'frame', 'owner', 'abort', 'replaced', 'conflict'])(
  'never binds a restored view with %s series corner evidence', async reason => {
    const f = setup()
    f.series.dataVersion = version
    f.edit(h => { h.dataVersion = reason === 'frame' ? 'volume::' + 'b'.repeat(64) : version })
    f.cornerResponse(() => {
      if (reason === 'owner') f.owner.workspace = 'other'
      if (reason === 'abort') f.ctrl.abort()
      if (reason === 'replaced') f.sources[0] = { ...f.series }
      const actual = reason === 'mismatch' ? 'volume::' + 'b'.repeat(64) : version
      return Response.json({ cornerInfo: corners }, {
        status: reason === 'conflict' ? 409 : 200,
        headers: reason === 'missing' ? {} : { 'X-DicomVision-Data-Version': actual }
      })
    })
    await expect(f.stage()).rejects.toThrow(/workspace-(changed|unavailable)/)
    expect(getSliceViewport('v')).toBeUndefined()
    expect(f.bind).not.toHaveBeenCalled()
    expect(f.requests.filter(r => r.url.endsWith('/close'))).toHaveLength(1)
  }
)

async function drawOnTwoFrames() {
  const f = setup()
  const { tab, dispose } = await f.stage()
  const view = getSliceViewport('v')!, h = structuredClone(view.frame.header)
  h.viewId = h.metadata.viewId = 'peer'
  h.frameId = 'frame-0'
  h.metadata.slice_info!.current = 0
  h.metadata.sourceSopInstanceUid = '1.2.3.2'
  acceptSlice(h, new Uint8Array(4))
  for (const viewId of ['v', 'peer']) {
    applyLocalSliceOperation({ viewId, opType: 'measurement', actionType: 'end', subOpType: 'line',
      measurementId: 'local-' + viewId, scope: 'image', points: [{ x: .4, y: .45 }, { x: .6, y: .55 }] })
  }
  tab.measurements = slicePresentation(view).measurements
  f.tabs.push(tab)
  return { f, tab: f.tabs[0], dispose }
}

it.each([false, true])('restores editable anchors and only visible overlays (without randomUUID: %s)', async legacy => {
  if (legacy) {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto), subtle: crypto.subtle })
  }
  const { f, tab, dispose } = await drawOnTwoFrames()
  const saved = await f.staging.captureStack(tab, f.ctrl.signal)
  expect(saved?.measurements?.map(m => m.index).sort()).toEqual([0, 2])
  const lookup = f.requests.find(r => r.url.endsWith('/workspace/frame-indices'))!
  expect(lookup.url).toBe(f.owner.origin + '/api/v1/workspace/frame-indices')
  expect(lookup.init.signal).toBe(f.ctrl.signal)
  expect(lookup.body.seriesId).toBe('s')
  expect(new Headers(lookup.init.headers).get('X-DicomVision-Workspace-Id')).toBe('first')
  await dispose()
  clearSliceViewports()
  localStorage.clear()
  const g = setup()
  const published: number[] = []
  const stop = subscribeSlices(v => published.push(v.frame.header.metadata.slice_info!.current))
  try {
    const lease = await g.stage({ ...entry, ...saved! })
    expect(g.requests.filter(r => r.url.endsWith('/slice')).map(r => r.body.sliceIndex).sort()).toEqual([0, 2])
    expect(published).not.toContain(0)
    expect(localStorage.length).toBe(0)
    expect(lease.tab.measurements ?? []).toEqual([])
    lease.edits!.commit()
    expect(lease.tab.measurements).toHaveLength(1)
    expect(lease.tab.cornerInfo?.topRight).toEqual(corners.topRight)
    expect(slicePresentation(getSliceViewport('v')!).measurements).toEqual(lease.tab.measurements)
    lease.edits!.rollback()
    expect(localStorage.length).toBe(0)
    expect(slicePresentation(getSliceViewport('v')!).measurements).toEqual([])
    expect(lease.tab.measurements ?? []).toEqual([])
    await lease.dispose()
  } finally { stop() }
})

it('rejects a forged offscreen anchor before publication and keeps v2 strict over local records', async () => {
  const { f, tab, dispose } = await drawOnTwoFrames()
  const saved = await f.staging.captureStack(tab)
  expect(saved?.measurements).toHaveLength(2)
  await dispose()
  clearSliceViewports()
  const g = setup()
  await expect(g.stage()).rejects.toThrow()
  const raw = localStorage.getItem(localStorage.key(0)!)
  const broken = saved!.measurements!.map(m => m.index === 0 ? { ...m, plane: '0'.repeat(64) } : m)
  await expect(g.stage({ ...entry, measurements: broken })).rejects.toThrow()
  expect(getSliceViewport('v')).toBeUndefined()
  expect(g.bind).not.toHaveBeenCalled()
  expect(localStorage.getItem(localStorage.key(0)!)).toBe(raw)
})

it('applies the same numeric image guard to a detached anchor as to the displayed frame', async () => {
  const { f, tab, dispose } = await drawOnTwoFrames()
  const saved = await f.staging.captureStack(tab)
  await dispose()
  clearSliceViewports()
  const g = setup()
  g.edit(h => { if (h.metadata.slice_info!.current === 0) h.layers[0].unit = 'source' })
  await expect(g.stage({ ...entry, ...saved! })).rejects.toThrow()
  expect(g.bind).not.toHaveBeenCalled()
  expect(getSliceViewport('v')).toBeUndefined()
})

it.each(['owner', 'abort'])('does not finish measurement capture after %s changes during SOP lookup', async reason => {
  const { f, tab } = await drawOnTwoFrames()
  f.onLookup(() => { if (reason === 'owner') f.owner.workspace = 'other'; else f.ctrl.abort() })
  await expect(f.staging.captureStack(tab, f.ctrl.signal)).rejects.toThrow('workspace-changed')
})

it('refuses a tab overlay even when its ID collides with a local editable line', async () => {
  const { f, tab } = await drawOnTwoFrames()
  tab.measurements![0].points = [{ x: 1, y: 2 }, { x: 3, y: 4 }]
  expect(await f.staging.captureStack(tab)).toBeNull()
})

it('rejects a display-only lease if local measurements arrive during binding', async () => {
  const f = setup()
  f.bind.mockImplementationOnce(async () => {
    applyLocalSliceOperation({ viewId: 'v', opType: 'measurement', actionType: 'end', subOpType: 'line',
      measurementId: 'intervening', points: [{ x: .45, y: .45 }, { x: .55, y: .55 }] })
    return true
  })
  await expect(f.stage()).rejects.toThrow()
  expect(getSliceViewport('v')).toBeUndefined()
  expect(localStorage.length).toBe(1)
})

const anchor = (index: number): NonNullable<StackWorkspaceEntry['measurements']>[number] => ({
  index, id: index.toString(16).padStart(64, '0'), plane: 'a'.repeat(64),
  patient: false, scope: 'image', tool: 'line', points: [[0, 0, 0], [1, 1, 0]]
})

it.each(['anchor count', 'known pixel bytes'])('rejects excessive %s before making a request', async kind => {
  const f = setup()
  Object.assign(f.series, { instanceCount: 100, width: kind === 'anchor count' ? 512 : 4096, height: 4096 })
  const measurements = Array.from({ length: kind === 'anchor count' ? 33 : 2 }, (_, i) => anchor(i))
  await expect(f.stage({ ...entry, measurements })).rejects.toThrow('workspace-measurement-budget')
  expect(f.requests).toEqual([])
})

function drawAdditionalFrames(f: ReturnType<typeof setup>, tab: ViewerTabItem, count: number) {
  const h = getSliceViewport('v')!.frame.header
  f.series.instanceCount = h.metadata.slice_info!.total = count
  tab.sliceLabel = '3 / ' + count
  for (let i = 0; i < count; i++) {
    if (i === 0 || i === 2) continue
    const next = structuredClone(h)
    next.viewId = next.metadata.viewId = 'extra-' + i
    next.frameId = 'frame-' + i
    next.metadata.slice_info!.current = i
    next.metadata.sourceSopInstanceUid = '1.2.3.' + (i + 2)
    acceptSlice(next, new Uint8Array(4))
    applyLocalSliceOperation({ viewId: next.viewId, opType: 'measurement', actionType: 'end', subOpType: 'line',
      measurementId: next.viewId, points: [{ x: .25, y: .25 }, { x: .75, y: .75 }] })
  }
}

it('refuses a 33-frame save before making the SOP lookup', async () => {
  const { f, tab } = await drawOnTwoFrames()
  drawAdditionalFrames(f, tab, 33)
  await expect(f.staging.captureStack(tab, f.ctrl.signal)).rejects.toThrow('workspace-measurement-budget')
  expect(f.requests.some(r => r.url.endsWith('/workspace/frame-indices'))).toBe(false)
})

it.each(['frames', 'bytes'])('counts %s across measured tabs without charging the second capture pass twice', async kind => {
  const { f, tab } = await drawOnTwoFrames()
  if (kind === 'bytes') Object.assign(f.series, { width: 3072, height: 2048 })
  else drawAdditionalFrames(f, tab, 32)
  f.sources.push({ ...f.series, seriesId: 'second', seriesInstanceUid: '1.2.5' })
  const h = structuredClone(getSliceViewport('v')!.frame.header)
  h.viewId = h.metadata.viewId = 'other'
  h.metadata.seriesId = 'second'
  h.metadata.seriesInstanceUid = '1.2.5'
  const other = acceptSlice(h, new Uint8Array(4))!
  f.staging.observeFrame(h)
  applyLocalSliceOperation({ viewId: 'other', opType: 'measurement', actionType: 'end', subOpType: 'line',
    measurementId: 'local-other', points: [{ x: .1, y: .1 }, { x: .7, y: .7 }] })
  f.tabs.push({ ...tab, viewId: 'other', seriesId: 'second', imageSrc: other.source, measurements: slicePresentation(other).measurements })
  const first = await f.staging.captureStack(tab, f.ctrl.signal)
  expect(first?.measurements).toHaveLength(kind === 'bytes' ? 2 : 32)
  expect(await f.staging.captureStack(tab, f.ctrl.signal)).toEqual(first)
  await expect(f.staging.captureStack(f.tabs[1], f.ctrl.signal)).rejects.toThrow('workspace-measurement-budget')
  expect((await f.staging.captureStack(f.tabs[1], new AbortController().signal))?.measurements).toHaveLength(1)
})

it('checks the remaining cumulative byte budget before reading an offscreen response', async () => {
  const f = setup()
  const read = vi.fn()
  f.sliceResponse((bytes, i) => {
    if (i === 2) return new Response(bytes)
    const res = new Response(bytes, { headers: { 'Content-Length': String(64 * 1024 * 1024) } })
    vi.spyOn(res.body!, 'getReader').mockImplementation(read)
    return res
  })
  await expect(f.stage({ ...entry, measurements: [anchor(0)] })).rejects.toThrow('workspace-measurement-budget')
  expect(read).not.toHaveBeenCalled()
  expect(getSliceViewport('v')).toBeUndefined()
  expect(f.bind).not.toHaveBeenCalled()
})

it('starts ROI metric calculation at commit and publishes the worker result to the active workspace tab', async () => {
  const { f, tab, dispose } = await drawOnTwoFrames()
  const saved = await f.staging.captureStack(tab)
  const roi = { ...saved!.measurements!.find(r => r.index === 2)!, tool: 'rect' as const }
  await dispose()
  clearSliceViewports()
  localStorage.clear()
  const g = setup()
  const jobs: number[] = []
  let finish!: () => void
  vi.stubGlobal('Worker', class {
    onmessage!: (event: { data: unknown }) => void
    postMessage({ id }: { id: number }) {
      jobs.push(id)
      finish = () => this.onmessage({ data: { id, metrics: { labels: ['calculated from restored pixels'] } } })
    }
    terminate() {}
  })
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({ ready: false, starting: false, error: null, origin: g.owner.origin })
  const create = stackModule.createStackWorkspaceStaging
  vi.spyOn(stackModule, 'createStackWorkspaceStaging').mockImplementation(o => create({ ...o, enabled: () => true, bind: g.bind }))
  const captureOptions = vi.spyOn(documentModule, 'useWorkspaceDocumentAccess')
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
  try {
    await Promise.resolve()
    workspace.seriesList.value = [g.series]
    const lease = await captureOptions.mock.calls[0][0].stageStack(workspace.seriesList.value[0], { ...entry, measurements: [roi] }, g.ctrl.signal)
    expect(jobs).toEqual([])
    lease.edits!.commit()
    expect(jobs).toHaveLength(1)
    expect(lease.tab.measurements?.[0].toolType).toBe('rect')
    workspace.viewerTabs.value = [lease.tab]
    workspace.activateTab(lease.tab.key)
    finish()
    await Promise.resolve()
    expect(workspace.activeTab.value?.measurements?.[0].labelLines).toContain('calculated from restored pixels')
    await lease.dispose()
  } finally { wrapper.unmount() }
})

it('cancels an oversized chunked response before decoding it', async () => {
  const f = setup(), cancel = vi.fn()
  f.sliceResponse(() => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(64 * 1024 * 1024 + 1)) }, cancel
  })))
  await expect(f.stage({ ...entry, measurements: [anchor(0)] })).rejects.toThrow('workspace-measurement-budget')
  expect(cancel).toHaveBeenCalledOnce()
})

describe('detached workspace Stack', () => {
  it('retires restored pixels without closing the same ID in a replacement process', async () => {
    const f = setup()
    const old = await f.stage()
    f.staging.retire()
    expect(getSliceViewport('v')).toBeUndefined()
    f.bind.mockClear()
    const replacement = await f.stage()
    await old.dispose()
    expect(getSliceViewport('v')).toBeDefined()
    expect(f.requests.filter(request => request.url.endsWith('/close'))).toHaveLength(0)
    await replacement.dispose()
    expect(f.requests.filter(request => request.url.endsWith('/close'))).toHaveLength(1)
  })

  it('ignores an old close receipt while a new detached view has the same ID', async () => {
    const f = setup()
    const old = await f.stage()
    let finish!: () => void
    f.closed(() => new Promise(done => { finish = () => done(Response.json({})) }))
    const closing = old.dispose()
    f.staging.retire()
    f.bind.mockClear()
    const replacement = await f.stage()
    finish()
    await closing
    expect(f.staging.disposer('v')).toBe(replacement.dispose)
    f.closed(async () => Response.json({}))
    await replacement.dispose()
  })

  it('discards an in-flight restore after the owner restarts on the same port', async () => {
    const f = setup()
    const opening = f.stage()
    f.staging.retire()
    await expect(opening).rejects.toThrow()
    expect(f.requests.some(request => request.url.endsWith('/create'))).toBe(false)
    expect(getSliceViewport('v')).toBeUndefined()
  })
  it.each(['CT', 'PT'])('prepares exact %s pixels and display before the tab becomes visible', async modality => {
    const f = setup(modality)
    const { tab, dispose } = await f.stage()
    expect(f.tabs).toEqual([])
    const type = modality === 'PT' ? 'PET' : 'Stack'
    expect(f.requests.find(r => r.url.endsWith('/create'))?.body).toMatchObject({ viewType: type, seriesId: 's' })
    expect(f.requests.find(r => r.url.endsWith('/setSize'))?.body.size).toEqual({ width: 850, height: 450 })
    expect(f.requests.find(r => r.url.endsWith('/slice'))?.body).toMatchObject({ sliceIndex: 2, viewId: 'v' })
    expect(getSliceViewport('v')).toMatchObject({ width: 850, height: 450 })
    expect(tab).toMatchObject({ viewType: type, imageSrc: 'slice:v:frame', sliceLabel: '3 / 3',
      transformState: { zoom: 2, horFlip: true }, currentWindowInfo: { ww: 8, wl: 6 } })
    if (type === 'PET') expect(tab.petInfo).toMatchObject({ petUnit: 'source', petWindowMin: 2, petWindowMax: 10 })
    expect(tab.initialWindowInfo).toEqual(type === 'PET' ? { ww: 20, wl: 10 } : { ww: 400, wl: 50 })
    f.tabs.push(tab)
    const header = getSliceViewport('v')!.frame.header
    expect(acceptSlice({ ...header, metadata: { ...header.metadata, numericNavigationGeneration: 0,
      slice_info: { current: 0, total: 3 } } }, new Uint8Array(4))).toBeNull()
    expect(await f.staging.captureStack(f.tabs[0])).toEqual({ index: 2, display: entry.display })
    f.owner.workspace = 'second'
    f.owner.origin = 'https://other.test'
    expect(await f.staging.captureStack(tab)).toBeNull()
    await dispose()
    await dispose()
    const closes = f.requests.filter(r => r.url.endsWith('/close'))
    expect(closes).toHaveLength(1)
    expect(closes[0].url).toBe('https://original.test/api/v1/view/close')
    expect(new Headers(closes[0].init.headers).get('X-DicomVision-Workspace-Id')).toBe('first')
    expect(getSliceViewport('v')).toBeUndefined()
  })

  it.each([
    (h: SliceHeader) => { h.requestId = 'other' },
    (h: SliceHeader) => { h.metadata.viewId = 'other' },
    (h: SliceHeader) => { h.metadata.seriesInstanceUid = 'other' },
    (h: SliceHeader) => { h.metadata.sourceSopInstanceUid = 'other' },
    (h: SliceHeader) => { h.metadata.slice_info!.current = 1 }
  ])('rejects mismatched frame identity before binding or changing local state', async edit => {
    const f = setup()
    f.edit(edit)
    await expect(f.stage()).rejects.toThrow()
    expect(f.requests.filter(r => r.url.endsWith('/close'))).toHaveLength(1)
    expect(getSliceViewport('v')).toBeUndefined()
    expect(f.bind).not.toHaveBeenCalled()
  })

  it('collects a create response even if cancellation happens during allocation', async () => {
    const f = setup()
    f.onCreate(() => { f.ctrl.abort(); f.owner.workspace = 'second' })
    await expect(f.stage()).rejects.toThrow()
    expect(f.requests.find(r => r.url.endsWith('/create'))?.init.signal).toBeFalsy()
    const close = f.requests.find(r => r.url.endsWith('/close'))!
    expect(close.body).toEqual({ viewId: 'v' })
    expect(new Headers(close.init.headers).get('X-DicomVision-Workspace-Id')).toBe('first')
  })

  it('never stages over an existing tab and releases after a failed silent bind', async () => {
    const f = setup()
    f.tabs.push({ viewId: 'existing' } as ViewerTabItem)
    await expect(f.stage()).rejects.toThrow()
    expect(f.requests).toEqual([])
    f.tabs.pop()
    f.bind.mockResolvedValue(false)
    await expect(f.stage()).rejects.toThrow()
    expect(getSliceViewport('v')).toBeUndefined()
    expect(f.requests.filter(r => r.url.endsWith('/close'))).toHaveLength(1)
  })

  it('unblocks a timed-out create, then closes its late allocation on the original owner', async () => {
    vi.useFakeTimers()
    const f = setup()
    let finish!: (v: Response) => void
    f.created(() => new Promise(resolve => { finish = resolve }))
    const rejected = expect(f.stage()).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(61_000)
    await rejected
    f.owner.workspace = 'second'
    finish(Response.json({ viewId: 'late' }))
    await vi.advanceTimersByTimeAsync(0)
    const close = f.requests.find(r => r.url.endsWith('/close'))!
    expect(close.body).toEqual({ viewId: 'late' })
    expect(new Headers(close.init.headers).get('X-DicomVision-Workspace-Id')).toBe('first')
  })

  it('bounds a stalled release and retains it for teardown retry', async () => {
    vi.useFakeTimers()
    const f = setup()
    const { dispose } = await f.stage()
    f.closed(init => new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(Error('offline')))))
    const rejected = expect(dispose()).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(61_000)
    await rejected
    expect(getSliceViewport('v')).toBeUndefined()
    f.closed(async () => Response.json({}))
    await f.staging.disposeAll()
    expect(f.requests.filter(r => r.url.endsWith('/close'))).toHaveLength(2)
    expect(f.staging.disposer('v')).toBeUndefined()
  })

  it('rolls back the real lease and document refs if final workspace publication throws', async () => {
    const f = setup()
    const scope = effectScope(), fingerprint = 'a'.repeat(64)
    const tabs = ref<ViewerTabItem[]>([]), active = ref(''), selected = ref('')
    const series = ref([f.series])
    const access = scope.run(() => documentModule.useWorkspaceDocumentAccess({
      tabs, active, selected, series, seriesCornerInfoMap: ref({}), externalBusy: ref(false), scope: () => 'owner',
      async identify() { return [{ seriesId: 's', instanceCount: 3, fingerprint }] },
      tags: vi.fn(), locate: vi.fn(), captureStack: f.staging.captureStack,
      stageStack: f.staging.stageStack, resetViewport: () => { throw Error('publication failed') }
    }))!
    try {
      await expect(access.restore(JSON.stringify({ format: 'DicomVisionWorkspace', version: 2,
        sources: [{ fingerprint, instanceCount: 3 }], tabs: [entry], active: 0, selected: 0 }))).rejects.toThrow('publication failed')
      expect(getSliceViewport('v')).toBeUndefined()
      expect(tabs.value).toEqual([])
      expect([selected.value, active.value]).toEqual(['', ''])
      expect(f.requests.filter(r => r.url.endsWith('/close'))).toHaveLength(1)
    } finally { scope.stop(); await f.staging.disposeAll() }
  })

  it('keeps restored PET VOI and source reset VOI through the workspace activation reducer', async () => {
    const f = setup('PT')
    vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({ ready: false, starting: false, error: null, origin: f.owner.origin })
    const create = stackModule.createStackWorkspaceStaging
    vi.spyOn(stackModule, 'createStackWorkspaceStaging').mockImplementation(options =>
      create({ ...options, enabled: () => true, bind: f.bind }))
    const captureOptions = vi.spyOn(documentModule, 'useWorkspaceDocumentAccess')
    let workspace!: ReturnType<typeof useViewerWorkspace>
    const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
    try {
      await Promise.resolve()
      const options = captureOptions.mock.calls[0][0]
      workspace.seriesList.value = [f.series]
      const { tab } = await options.stageStack(workspace.seriesList.value[0], entry, f.ctrl.signal)
      workspace.viewerTabs.value = [tab]
      workspace.activateTab(tab.key)
      resizeSliceViewport(tab.viewId, 400, 300)
      expect(workspace.activeTab.value).toMatchObject({ sliceLabel: '3 / 3', currentWindowInfo: { ww: 8, wl: 6 },
        initialWindowInfo: { ww: 20, wl: 10 }, petInfo: { petUnit: 'source', petWindowMin: 2, petWindowMax: 10 } })
      expect(await options.captureStack(workspace.activeTab.value!, f.ctrl.signal)).toEqual({ index: 2, display: entry.display })
      const closing = workspace.activeTab.value!
      const idChanged = vi.fn()
      const stop = watch(() => closing.viewId, idChanged, { flush: 'sync' })
      const defaultPost = vi.spyOn(typedApi, 'postApi').mockRejectedValue(new Error('unexpected default close'))
      try {
        workspace.closeTab(tab.key)
        await vi.dynamicImportSettled()
        expect(idChanged).not.toHaveBeenCalled()
        expect(closing.viewId).toBe('v')
        expect(defaultPost.mock.calls.filter(([operation]) => operation === 'CloseViewApiV1ViewClosePost')).toEqual([])
      } finally { stop() }
      expect(workspace.viewerTabs.value).toEqual([])
      expect(getSliceViewport('v')).toBeUndefined()
      expect(f.requests.filter(r => r.url.endsWith('/close'))).toHaveLength(1)
    } finally { wrapper.unmount() }
  })

  it('rejects nonportable tab state and remembers annotations after navigating away', async () => {
    const f = setup()
    const { tab, dispose } = await f.stage()
    f.tabs.push(tab)
    for (const change of [{ annotations: [{}] }, { measurements: [{}] }, { mtfState: { items: [{}] } },
      { volumeRenderOptions: { clip: { mode: 'inside' } } }, { showCornerInfo: false }]) {
      const dirty = Object.assign({}, tab, change) as ViewerTabItem
      f.tabs[0] = dirty
      expect(await f.staging.captureStack(dirty)).toBeNull()
    }
    f.tabs[0] = tab
    f.staging.noteAnnotation('v')
    expect(await f.staging.captureStack(tab)).toBeNull()
    await dispose()
  })
})
