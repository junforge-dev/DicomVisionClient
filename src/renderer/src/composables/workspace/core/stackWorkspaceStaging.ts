import type { CornerInfoResponse, DicomTagsResponse, OperationAcceptedResponse, ViewCreateResponse, ViewSize } from '@shared/generated/backendApi'
import isEqual from 'lodash/isEqual'
import { isVolumeDataVersion } from '../../../rendering/presentedExportFrame'
import { decodeHttpSlice, type SliceHeader } from '../../../rendering/slice/protocol'
import { captureStackMeasurements, prepareStackMeasurementMerge } from '../../../rendering/slice/stackWorkspaceMeasurements'
import {
  acceptSlice, applyStackWorkspace, captureStackWorkspace, getSliceViewport, releaseSliceViewport, resizeSliceViewport, slicePresentation, workspaceImageLayer
} from '../../../rendering/slice/runtime'
import type { StackWorkspaceEntry } from '../../../rendering/workspace/workspaceDocument'
import { workspaceHeaders } from '../../../services/workspaceIdentity'
import { randomUuid } from '../../../utils/randomUuid'
import type { FolderSeriesItem, ViewerTabItem } from '../../../types/viewer'
import { isPetSeries } from '../views/seriesViewSupport'
import { createTab, mergeCornerInfo, normalizeCornerInfo, normalizeOrientationInfo, normalizeScaleBarInfo } from '../views/viewerWorkspaceTabs'

interface Owner { origin: string; workspace: string }
interface Options {
  owner: () => Owner
  series: () => readonly FolderSeriesItem[]
  tabs: () => readonly ViewerTabItem[]
  enabled: () => boolean
  bind: (viewId: string) => Promise<boolean>
  stageSize: () => ViewSize | null
}
const sameOwner = (a: Owner | undefined, b: Owner) => a?.origin === b.origin && a.workspace === b.workspace
function check(ok: unknown, code = 'workspace-changed'): asserts ok {
  if (!ok) throw new Error(code)
}

const budgetError = 'workspace-measurement-budget'
const maxMeasuredFrames = 32
const maxMeasuredBytes = 64 * 1024 * 1024
interface SamplingBudget { frames: number; bytes: number }
const registeredFrameBytes = (s: FolderSeriesItem) => (s.width ?? 0) * (s.height ?? 0) * 4
function checkBudget(frames: number, bytes: number) {
  check(frames <= maxMeasuredFrames && bytes <= maxMeasuredBytes, budgetError)
}

// Content-Length can be absent or refer to compressed bytes. Bound the actual
// decoded response stream, including its JSON header, before allocating pixels.
async function measuredPacket(response: Response, budget: SamplingBudget, current: () => void) {
  const limit = maxMeasuredBytes - budget.bytes
  if (Number(response.headers.get('Content-Length')) > limit) {
    void response.body?.cancel().catch(() => {})
    throw new Error(budgetError)
  }
  const reader = response.body?.getReader()
  check(reader, 'workspace-unavailable')
  let bytes = new Uint8Array(0), used = 0
  try {
    while (true) {
      const chunk = await reader.read()
      current()
      if (chunk.done) break
      const next = used + chunk.value.byteLength
      check(chunk.value.byteLength <= maxMeasuredBytes - budget.bytes, budgetError)
      budget.bytes += chunk.value.byteLength
      if (next > bytes.length) {
        const larger = new Uint8Array(Math.min(limit, Math.max(next, bytes.length * 2, 4096)))
        larger.set(bytes); bytes = larger
      }
      bytes.set(chunk.value, used)
      used = next
    }
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error
  } finally { reader.releaseLock() }
  return used === bytes.length ? bytes.buffer : bytes.buffer.slice(0, used)
}

// The normal API client follows workspace identity changes. A lease, including
// its rollback request, must always address the server and workspace that issued it.
async function post(owner: Owner, path: string, body: unknown, signal?: AbortSignal) {
  const response = await fetch(owner.origin + '/api/v1/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...workspaceHeaders(owner.workspace, owner.origin) },
    body: JSON.stringify(body), signal, redirect: 'error'
  })
  check(response.ok, response.status === 409 ? 'workspace-changed' : 'workspace-unavailable')
  return response
}

function matchesFrame(h: SliceHeader, s: FolderSeriesItem, id: string, type: string, index: number) {
  const m = h.metadata
  return h.viewId === id && m.viewId === id && m.viewType === type && m.seriesId === s.seriesId &&
    !!h.frameId && !!h.dataVersion && !!m.sourceSopInstanceUid && !!s.seriesInstanceUid && !!s.studyInstanceUid &&
    m.seriesInstanceUid === s.seriesInstanceUid && m.studyInstanceUid === s.studyInstanceUid &&
    m.slice_info?.current === index && m.slice_info.total === s.instanceCount &&
    h.layers.length === 1 && h.layers[0].key === 'image' &&
    (!m.petInfo ? !isPetSeries(s) : isPetSeries(s) && m.petInfo.seriesId === s.seriesId)
}

function hasBackendOverlay(h: SliceHeader) {
  const m = h.metadata
  return !!(m.annotations?.length || m.measurements?.length || m.presentationPolylines?.length || m.presentationAnnotations?.length)
}

function portableTab(tab: ViewerTabItem) {
  return !tab.annotations?.length && !tab.mtfState?.items.length &&
    !Object.values(tab.viewportMeasurements ?? {}).some(items => items?.length) &&
    !Object.values(tab.viewportAnnotations ?? {}).some(items => items?.length) &&
    !tab.petSeriesDisplayPending && !tab.volumeRenderOptions?.clip && !tab.volumeRenderOptions?.removeBed &&
    ![tab.showCornerInfo, tab.showScaleBar, tab.showPseudocolorBar, tab.showCrosshair,
      tab.showSliceSlider, tab.showVolumeOrientationCube].includes(false)
}

export function createStackWorkspaceStaging(options: Options) {
  const owners = new Map<string, Owner>()
  const budgets = new WeakMap<AbortSignal, SamplingBudget>()
  const captureBudgets = new WeakMap<AbortSignal, Map<string, SamplingBudget>>()
  const disposers = new Map<string, () => Promise<void>>()
  let revision = 0
  function retire(): void {
    revision++
    for (const id of disposers.keys()) if (owners.has(id)) releaseSliceViewport(id)
    disposers.clear()
    owners.clear()
    annotated.clear()
  }
  // Server annotations can be image-scoped: an empty current overlay is not
  // evidence that earlier frames are clean after an edit.
  const annotated = new Set<string>()
  function noteAnnotation(viewId: string) { annotated.add(viewId) }
  function observeFrame(header: SliceHeader) {
    if (header.metadata.viewType !== 'Stack' && header.metadata.viewType !== 'PET') return
    if (!owners.has(header.viewId)) owners.set(header.viewId, { ...options.owner() })
    if (hasBackendOverlay(header)) noteAnnotation(header.viewId)
  }
  function forget(viewId: string) {
    owners.delete(viewId)
    annotated.delete(viewId)
  }
  async function captureStack(tab: ViewerTabItem, signal?: AbortSignal): Promise<Omit<StackWorkspaceEntry, 'source' | 'type'> | null> {
    const id = tab.viewId, owner = { ...options.owner() }
    const sources = () => options.series().filter(s => s.seriesId === tab.seriesId)
    const s = sources()[0], view = getSliceViewport(id)
    if (!s || !view) return null
    const h = view.frame.header, index = h.metadata.slice_info?.current
    const current = () => !signal?.aborted && options.enabled() && ['Stack', 'PET'].includes(tab.viewType) &&
      sameOwner(owners.get(id), owner) && sameOwner(owner, options.owner()) && options.tabs().includes(tab) &&
      sources().length === 1 && sources()[0] === s && s.isImageSeries !== false && !annotated.has(id) && portableTab(tab) &&
      tab.viewId === id && getSliceViewport(id) === view && view.frame.header === h && view.source === tab.imageSrc &&
      index != null && matchesFrame(h, s, id, tab.viewType, index) && tab.sliceLabel === `${index + 1} / ${s.instanceCount}` &&
      !hasBackendOverlay(h)
    if (!current()) return null
    const strict = captureStackWorkspace(id)
    if (strict) {
      if (signal) captureBudgets.get(signal)?.delete(id)
      return tab.measurements?.length ? null : strict
    }
    const snapshot = captureStackWorkspace(id, 'editable')
    if (!snapshot) return null
    const overlaysMatch = () => !tab.measurements?.length ||
      isEqual(tab.measurements, slicePresentation(view).measurements)
    if (!overlaysMatch()) return null
    // Save captures twice with one signal. Replace this view's reservation;
    // never charge the verification pass as a second document.
    const estimates = signal && (captureBudgets.get(signal) ?? new Map<string, SamplingBudget>())
    if (estimates) captureBudgets.set(signal!, estimates)
    const frameBytes = Math.max(view.frame.byteLength, registeredFrameBytes(s)) +
      4 + new TextEncoder().encode(JSON.stringify(h)).byteLength
    const estimate = (frames: number) => {
      const bytes = frames * frameBytes
      let totalFrames = frames, totalBytes = bytes
      for (const [other, cost] of estimates ?? []) {
        if (other !== id) { totalFrames += cost.frames; totalBytes += cost.bytes }
      }
      checkBudget(totalFrames, totalBytes)
      return { frames, bytes }
    }
    const measurements = await captureStackMeasurements(h, async sopInstanceUids => {
      check(current())
      estimate(sopInstanceUids.length + 1)
      const response = await post(owner, 'workspace/frame-indices', { seriesId: s.seriesId, sopInstanceUids }, signal)
      check(current())
      const body = await response.json()
      check(current())
      check(body?.seriesId === s.seriesId && Array.isArray(body.indices) && body.indices.length === sopInstanceUids.length &&
        new Set(body.indices).size === body.indices.length &&
        body.indices.every((i: number) => Number.isSafeInteger(i) && i >= 0 && i < s.instanceCount))
      return body.indices
    })
    if (!current() || !measurements.length || !overlaysMatch() ||
        !isEqual(snapshot, captureStackWorkspace(id, 'editable'))) return null
    const cost = estimate(new Set([index, ...measurements.map(m => m.index)]).size)
    estimates?.set(id, cost)
    return { ...snapshot, measurements }
  }

  async function stageStack(series: FolderSeriesItem, entry: StackWorkspaceEntry, signal: AbortSignal) {
    const issued = revision
    const registered = series.dataVersion
    const owner = { ...options.owner() }
    const current = () => {
      check(issued === revision && !signal.aborted && options.enabled() && sameOwner(owner, options.owner()) && !options.tabs().length &&
        options.series().includes(series) && series.dataVersion === registered)
    }
    current()
    check(options.enabled() && series.isImageSeries !== false && Number.isSafeInteger(entry.index) &&
      entry.index >= 0 && entry.index < series.instanceCount, 'workspace-unavailable')
    const type = isPetSeries(series) ? 'PET' : 'Stack'
    const indices = new Set([entry.index, ...(entry.measurements ?? []).map(m => m.index)])
    let budget: SamplingBudget | undefined
    if (entry.measurements?.length) {
      budget = budgets.get(signal) ?? { frames: 0, bytes: 0 }
      checkBudget(budget.frames + indices.size, budget.bytes + registeredFrameBytes(series) * indices.size)
      check([...indices].every(i => Number.isSafeInteger(i) && i >= 0 && i < series.instanceCount))
      budget.frames += indices.size
      budgets.set(signal, budget)
    }
    async function expectedSop(index: number) {
      current()
      check(Number.isSafeInteger(index) && index >= 0 && index < series.instanceCount)
      const response = await post(owner, 'dicom/tags', { seriesId: series.seriesId, index }, signal)
      current()
      const tags: DicomTagsResponse = await response.json()
      current()
      check(tags.seriesId === series.seriesId && tags.index === index &&
        tags.total === series.instanceCount && !!tags.sopInstanceUid)
      return tags.sopInstanceUid
    }
    const sop = await expectedSop(entry.index)
    current()
    // Do not abort allocation in flight: obtain its ID even if the caller has
    // cancelled, then close it before rejecting.
    let installed = false
    let abandoned = false
    let timeout: ReturnType<typeof setTimeout> | undefined
    const allocation = (async () => {
      const created: ViewCreateResponse = await (await post(owner, 'view/create', {
        seriesId: series.seriesId, viewType: type, ...(registered && { expectedDataVersion: registered })
      })).json()
      check(issued === revision)
      const id = created.viewId
      check(typeof id === 'string' && id.trim() && !owners.has(id) && !disposers.has(id) && !getSliceViewport(id) &&
        !options.tabs().some(t => t.viewId === id))
      let closing: Promise<void> | undefined
      const dispose = () => closing ??= (async () => {
        if (issued !== revision) return
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 10_000)
        try {
          if (installed) {
            installed = false
            releaseSliceViewport(id)
          }
        } finally {
          forget(id)
          try {
            await post(owner, 'view/close', { viewId: id }, ctrl.signal)
            if (issued === revision) disposers.delete(id)
          } finally { clearTimeout(timer) }
        }
      })().catch(error => { closing = undefined; throw error })
      owners.set(id, owner)
      disposers.set(id, dispose)
      if (abandoned) await dispose()
      return { id, dispose }
    })()
    const deadline = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => { abandoned = true; reject(new Error('workspace-unavailable')) }, 30_000)
    })
    const { id, dispose } = await Promise.race([allocation, deadline]).finally(() => clearTimeout(timeout))
    try {
      current()
      // The server requires a viewport for a render snapshot. Size before
      // binding so the resize notification cannot redraw a bootstrap frame.
      const size = options.stageSize() ?? { width: series.width || 512, height: series.height || 512 }
      const resized: OperationAcceptedResponse = await (await post(owner, 'view/setSize', {
        opType: 'setSize', viewId: id, size
      }, signal)).json()
      current()
      check(resized.viewId === id && resized.success !== false)
      const generation = 1
      async function sample(index: number, expected: string) {
        current()
        const requestId = randomUuid()
        const response = await post(owner, 'view/slice', {
          protocol: 'slice-v1', viewId: id, requestId, generation, sliceIndex: index
        }, signal)
        current()
        const packet = budget ? await measuredPacket(response, budget, current) : await response.arrayBuffer()
        current()
        const frame = decodeHttpSlice(packet), h = frame.header
        check(h.requestId === requestId && h.generation === generation && matchesFrame(h, series, id, type, index) &&
          h.metadata.sourceSopInstanceUid === expected && workspaceImageLayer(frame) && !hasBackendOverlay(h))
        return { frame, packet }
      }
      const { frame, packet } = await sample(entry.index, sop), h = frame.header
      current()
      // The frame only contains per-slice labels. Keep the series metadata
      // private until the whole document has passed its final source check.
      const response = await post(owner, 'dicom/cornerInfo', { seriesId: series.seriesId }, signal)
      current()
      const version = response.headers.get('X-DicomVision-Data-Version')
      // Older servers provide neither a registered version nor the header.
      if (registered !== undefined || version !== null) {
        check(isVolumeDataVersion(version) && version === h.dataVersion &&
          (registered === undefined || registered === version))
      }
      const payload: CornerInfoResponse = await response.json()
      current()
      check(payload?.cornerInfo && typeof payload.cornerInfo === 'object' && !Array.isArray(payload.cornerInfo), 'workspace-unavailable')
      const seriesCornerInfo = normalizeCornerInfo(payload.cornerInfo)
      const headers = new Map([[entry.index, h]])
      for (const index of indices) {
        if (headers.has(index)) continue
        check(budget && (indices.size - headers.size) * frame.byteLength <= maxMeasuredBytes - budget.bytes, budgetError)
        const anchor = (await sample(index, await expectedSop(index))).frame.header
        current()
        check(anchor.dataVersion === h.dataVersion && anchor.geometry.frameOfReferenceUid === h.geometry.frameOfReferenceUid)
        headers.set(index, anchor)
      }
      const merge = entry.measurements?.length ? await prepareStackMeasurementMerge(h, entry.measurements, async index => {
        current()
        const anchor = headers.get(index)
        check(anchor)
        return anchor
      }) : undefined
      current()
      check(!getSliceViewport(id))
      installed = true
      const view = acceptSlice(h, new Uint8Array(packet, packet.byteLength - frame.byteLength))
      check(view)
      resizeSliceViewport(id, size.width, size.height)
      const { width: ww, center: wl } = view.display.layers.image
      const mode = merge ? 'editable' : 'strict'
      check(applyStackWorkspace(id, entry.index, entry.display, mode), 'workspace-unavailable')
      // HTTP sampling uses a server snapshot. Reject an unsolicited generation
      // zero render until a business operation confirms our navigation context.
      view.navigationGeneration = generation
      const window = { ww: entry.display.width, wl: entry.display.center }
      const tab: ViewerTabItem = {
        ...createTab(series, type), viewId: id, imageSrc: view.source,
        sliceLabel: `${entry.index + 1} / ${series.instanceCount}`, currentWindowInfo: window, initialWindowInfo: { ww, wl },
        windowLabel: `W: ${window.ww} L: ${window.wl}`, pseudocolorPreset: entry.display.preset,
        transformState: {
          rotationDegrees: entry.display.rotation, horFlip: entry.display.flipX, verFlip: entry.display.flipY,
          zoom: entry.display.zoom, offsetX: entry.display.panX, offsetY: entry.display.panY
        }
      }
      const updatePresentation = () => {
        const p = slicePresentation(view)
        check((merge || !p.measurements?.length) && !p.annotations?.length, 'workspace-unavailable')
        Object.assign(tab, { petInfo: p.petInfo ?? null, cornerInfo: mergeCornerInfo(seriesCornerInfo, normalizeCornerInfo(p.cornerInfo)),
          orientation: normalizeOrientationInfo(p.orientation), scaleBar: normalizeScaleBarInfo(p.scaleBar),
          mtfPlane: p.mtfPlane, ...(merge && { measurements: p.measurements }) })
      }
      if (!merge) updatePresentation()
      const checkView = () => {
        current()
        check(getSliceViewport(id) === view && view.frame.header === h && !annotated.has(id) &&
          isEqual(captureStackWorkspace(id, mode), { index: entry.index, display: entry.display }))
      }
      current()
      check(await options.bind(id), 'workspace-unavailable')
      checkView()
      const edits = merge && {
        commit() {
          checkView()
          merge.commit()
          updatePresentation()
        },
        rollback() {
          merge.rollback()
          tab.measurements = undefined
        }
      }
      return { tab, seriesCornerInfo, dispose, ...(edits && { edits }) }
    } catch (error) {
      await dispose()
      throw error
    }
  }
  return { stageStack, captureStack, observeFrame, noteAnnotation, forget, retire,
    disposer: (id: string) => disposers.get(id),
    disposeAll: () => Promise.allSettled(Array.from(disposers.values(), dispose => dispose())) }
}
