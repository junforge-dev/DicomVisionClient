import { computed, onScopeDispose, ref, shallowReactive, shallowRef, watch, type InjectionKey, type Ref } from 'vue'
import type { RadiomicsReport, RenalLesionSummary, SourceKeyResponse } from '@shared/generated/backendApi'
import { useNoduleReview } from './useNoduleReview'
import { encodeNoduleReview, decodeNoduleReview } from '../../rendering/segmentation/noduleReviewFile'
import { ctAiEnabled } from '../ui/ctAiPreference'
import type { MaskMetadata, MaskDescriptorResponse, MaskSliceRequest, MaskStyleRequest } from '@shared/generated/backendApi'
import { organMaskApi, localAiReason, MAX_MASK_ARCHIVE_BYTES, type OrganMaskApi } from '../../services/localAi'
import { acceptMaskFrame, ByteCache, decodeMaskFrame, LatestMaskQueue, sourceIdentity, type MaskFrame, type PresentedMaskPlane } from '../../rendering/segmentation/maskFrames'
import type { LocalAiTarget } from './useLocalAi'
import type { ViewOperationPayload } from '../../services/socket'

export type OrganMasks = ReturnType<typeof useOrganMasks>
export const ORGAN_MASKS: InjectionKey<OrganMasks> = Symbol('organ-masks')
const planeKey = (p: PresentedMaskPlane): string => JSON.stringify([p.seriesId, p.viewId, p.reference])
const frameBytes = (f: MaskFrame): number => f.layers.reduce((n, l) => n + l.pixels.byteLength, 0)
const validPoint = (p: readonly number[]) => p.length === 3 && p.every(n => Number.isFinite(n) && Math.abs(n) <= 1e6)
function distanceToPlane(f: MaskFrame, center: number[]): number {
  const m = f.pixelToLps
  if (m?.length !== 4 || !m.every(row => row.length === 4 && row.every(Number.isFinite))) return NaN
  const normal = m.slice(0, 3).map(row => row[2])
  const length = Math.hypot(...normal)
  return Math.abs(normal.reduce((d, n, i) => d + n * (center[i] - m[i][3]), 0)) / length
}

interface BrushIntent {
  plane: PresentedMaskPlane
  center: number[]
  sameSource: () => boolean
  stage: 'open' | 'locate' | 'validate' | 'armed'
  revision: number
  maskId: string | null
  collectionRevision: number
}

export function useOrganMasks(target: Readonly<Ref<LocalAiTarget | null>>, api: OrganMaskApi = organMaskApi,
  navigate?: (operation: ViewOperationPayload) => Promise<boolean>) {
  const collection = shallowRef<MaskDescriptorResponse | null>(null)
  const selectedId = ref<string | null>(null)
  const mode = ref<'fill' | 'outline'>('fill')
  const opacity = ref(.35)
  const error = ref<string | null>(null)
  const styling = ref(false)
  const version = ref(0)
  const planes = new Map<string, PresentedMaskPlane>()
  const confirmedFrames = new Set<string>()
  const awaitingScroll = shallowReactive(new Map<string, number>())
  const cache = new ByteCache<MaskFrame>(32 * 1024 * 1024, 6, frameBytes)
  const composites = new ByteCache<HTMLCanvasElement>(32 * 1024 * 1024, 6, c => c.width * c.height * 4)
  const queue = new LatestMaskQueue(2, 6)
  let generation = 0, sourceGeneration = 0, styleGeneration = 0, disposed = false
  let bootstrap: Promise<MaskDescriptorResponse | null> | null = null
  const identity = computed(() => JSON.stringify([api.scope(), target.value?.seriesId, target.value?.phaseId,target.value?.fourDSourceSeriesId]))
  const masks = computed(() => collection.value?.masks ?? [])
  const report = shallowRef<RadiomicsReport | null>(null)
  const review = useNoduleReview()
  const detecting = ref(false), detectionError = ref<string | null>(null)
  const locating = ref(false)
  const brushMaskId = ref<string | null>(null), brushOperation = ref<'paint'|'erase'>('paint'), brushDiameter = ref(3)
  const pendingWrite = shallowRef<BrushIntent | null>(null)
  const brushShape = ref<'slice'|'sphere'>('slice'), brushRelative = ref(false), brushPercent = ref(3)
  const historyWrite = shallowRef<symbol | null>(null), validating = ref(false)
  const archiveTransfer = shallowRef<AbortController | null>(null)
  const working: Ref<boolean> = computed(() => styling.value || !!pendingWrite.value || !!historyWrite.value || validating.value || !!archiveTransfer.value)
  let navigationEpoch = 0, viewGeneration = 0
  let intent: BrushIntent | null = null, choosingMask = false, selectionEpoch = 0
  function stopBrush() {
    intent = null; brushMaskId.value = null; validating.value = false; selectionEpoch++
  }
  watch([review.detection, review.candidateIndex, identity, api.authority,
    () => target.value?.editing], stopBrush, {flush:'sync'})
  // View IDs are opaque; the display target cannot prove two views share an MPR group.
  watch(() => target.value?.viewId, () => { viewGeneration++; stopBrush() }, {flush:'sync'})
  watch(selectedId, () => { if (!choosingMask) stopBrush() }, {flush:'sync'})
  let detectionRequest: AbortController | null = null
  function cancelDetection() {
    const request = detectionRequest
    detectionRequest = null
    request?.abort()
    detecting.value = false
    detectionError.value = null
  }
  watch(ctAiEnabled, enabled => { if (!enabled) cancelDetection() }, {flush:'sync'})
  const clearSourceOperations = () => {
    navigationEpoch++; locating.value = false; pendingWrite.value = null; historyWrite.value = null
    historySelection = null; minimumRevision = 0
    awaitingScroll.clear()
    cancelDetection(); review.bind(null)
  }
  let knownSource: string | null = null
  let historySelection: string | null = null, minimumRevision = 0
  let collectionScope: string | null = null
  function bindSource(c: MaskDescriptorResponse) {
    const g = sourceGeneration, scope = collectionScope, authority = api.authority.value, key = sourceIdentity(c.source_key)
    return () => !disposed && g === sourceGeneration && scope === api.scope() &&
      authority === api.authority.value && key === knownSource
  }
  watch([identity, api.authority], () => { knownSource = null; clearSourceOperations() }, {flush:'sync'})
  watch([() => api.scope(), api.authority], () => review.clear(), {flush:'sync'})
  watch(collection, c => {
    if (!c) return
    const key = sourceIdentity(c.source_key)
    if (knownSource && key !== knownSource) { sourceGeneration++; stopBrush(); clearSourceOperations() }
    knownSource = key
  }, {flush:'sync'})
  const measuring = ref(false), measurementError = ref<string | null>(null)
  let run = 0
  watch([collection, selectedId, api.authority, identity], () => {
    run++; report.value = null; measurementError.value = null
  }, { flush: 'sync' })
  const current = (p: PresentedMaskPlane): boolean => !disposed && target.value?.confirmed === true &&
    target.value.seriesId === p.seriesId && planeKey(planes.get(p.viewId) ?? p) === planeKey(p) && planes.has(p.viewId)
  const cacheKey = (p: PresentedMaskPlane): string => JSON.stringify([collection.value && sourceIdentity(collection.value.source_key), p.viewId, p.reference.sampleId])
  function frameFor(viewId: string): MaskFrame | null {
    void version.value
    const p = planes.get(viewId), c = collection.value
    if (!p || !c || !current(p) || collectionScope !== api.scope() || !confirmedFrames.has(viewId)) return null
    const f = cache.get(cacheKey(p))
    return f && acceptMaskFrame({ sourceIdentity: sourceIdentity(c.source_key), frameId: p.reference.frameId,
      geometryRevision: p.reference.geometryRevision, collectionRevision: c.collection_revision }, f) &&
      f.sampleId === p.reference.sampleId && f.layers.every(l => c.masks.some(m => m.id === l.id && m.revision === l.revision)) ? f : null
  }
  const editablePlane = computed(() => !target.value?.editing && !!target.value && !!frameFor(target.value.viewId))
  const batchOwner = shallowRef<symbol | null>(null)
  const batchBusy = computed(() => batchOwner.value !== null)
  const canEdit = computed(() => !batchBusy.value && !working.value && editablePlane.value && !awaitingScroll.has(target.value!.viewId))
  const readyForCommand = computed(() => canEdit.value && !locating.value && !detecting.value && !measuring.value)
  const canUndo: Readonly<Ref<boolean>> = computed(() => readyForCommand.value && collection.value?.can_undo === true)
  const canRedo: Readonly<Ref<boolean>> = computed(() => readyForCommand.value && collection.value?.can_redo === true)
  const canEditCandidate = computed(() => !review.restoredRun.value && canEdit.value && !locating.value &&
    !detecting.value && !!review.detection.value?.candidates[review.candidateIndex.value]?.edit_ref)
  let preserveSelectionOnReload = false

  async function ensureCollection(p: PresentedMaskPlane, g: number): Promise<MaskDescriptorResponse | null> {
    if (collection.value && collectionScope === api.scope() && collection.value.mask_epoch >= p.reference.maskEpoch) return collection.value
    if (bootstrap) return bootstrap
    const scope = api.scope(), authority = api.authority.value
    const valid = () => g === generation && scope === api.scope() && authority === api.authority.value && current(p)
    const promise = (async () => {
      const c = await api.descriptor(p.viewId, p.reference)
      if (!valid()) return null
      if (c.source_key.series_id !== p.seriesId || c.frame_id !== p.reference.frameId || c.confirmation_id !== p.reference.confirmationId ||
        c.sample_id !== p.reference.sampleId || c.geometry_revision !== p.reference.geometryRevision) throw new Error('source-not-current')
      if (collection.value && (sourceIdentity(collection.value.source_key) !== sourceIdentity(c.source_key) || collection.value.collection_revision !== c.collection_revision)) cache.clear()
      if (knownSource === sourceIdentity(c.source_key) && c.collection_revision < minimumRevision) throw new Error('mask-not-current')
      collectionScope = scope
      collection.value = c
      if (!c.masks.some(m => m.id === selectedId.value))
        selectedId.value = preserveSelectionOnReload ? null : c.masks[0]?.id ?? null
      if (!selectedId.value && historySelection && c.masks.some(m => m.id === historySelection))
        selectedId.value = historySelection
      if (selectedId.value) historySelection = null
      if (intent?.stage === 'armed' && !c.masks.some(m => m.id === intent?.maskId && m.visible)) stopBrush()
      return c
    })().catch(e => {
      // A rejected descriptor belongs to its initiating plane, not every shared waiter.
      if (!valid()) return null
      throw e
    })
    bootstrap = promise
    try { return await promise } finally { if (bootstrap === promise) bootstrap = null }
  }
  const requestFor = (p: PresentedMaskPlane, c: MaskDescriptorResponse): MaskSliceRequest => ({
    view_id: p.viewId, confirmation_id: p.reference.confirmationId, frame_id: p.reference.frameId,
    expected_geometry_revision: p.reference.geometryRevision, expected_source_revision: c.source_key.data_revision,
    expected_collection_revision: c.collection_revision
  })
  function schedule(p: PresentedMaskPlane): void {
    const g = generation, scope = api.scope(), authority = api.authority.value
    queue.submit(p.viewId, async () => {
      const valid = (): boolean => g === generation && scope === api.scope() && authority === api.authority.value && current(p)
      if (!valid()) return
      try {
        const c = await ensureCollection(p, g)
        if (!valid()) return
        // Another plane can invalidate the shared bootstrap while this one stays current.
        if (!c) { schedule(p); return }
        if (c !== collection.value) return
        const cached = cache.get(cacheKey(p))
        if (cached && cached.sourceIdentity === sourceIdentity(c.source_key) && cached.collectionRevision === c.collection_revision &&
          cached.geometryRevision === p.reference.geometryRevision && cached.maskEpoch === p.reference.maskEpoch) {
          const frame = { ...cached, frameId: p.reference.frameId }
          cache.set(cacheKey(p), frame); confirmedFrames.add(p.viewId); version.value++
          confirmBrush(p, frame); return
        }
        const r = await api.sample(requestFor(p, c))
        if (!valid() || c !== collection.value) return
        const f = decodeMaskFrame(r)
        if (!acceptMaskFrame({ sourceIdentity: sourceIdentity(c.source_key), frameId: p.reference.frameId,
          geometryRevision: p.reference.geometryRevision, collectionRevision: c.collection_revision }, f) ||
          r.confirmation_id !== p.reference.confirmationId || f.sampleId !== p.reference.sampleId ||
          f.layers.length !== c.masks.length || !f.layers.every(l => c.masks.some(m => m.id === l.id && m.revision === l.revision))) throw new Error('mask-not-current')
        cache.set(cacheKey(p), f); confirmedFrames.add(p.viewId); error.value = null; version.value++
        confirmBrush(p, f)
      } catch (e) {
        if (valid()) {
          error.value = localAiReason(e); version.value++
          if (intent?.stage === 'validate' && intent.plane.viewId === p.viewId &&
            !(['mask-plane-stale','mask-plane-unconfirmed'].includes(error.value) &&
              p.reference.geometryRevision === intent.plane.reference.geometryRevision)) stopBrush()
        }
      }
    })
  }
  const frameReviewGroup = computed(()=>{
    const t=target.value, frame=t && frameFor(t.viewId)
    return frame ? JSON.stringify([identity.value, frame.sourceIdentity, frame.stablePhaseKey ?? null]) : null
  })
  watch(frameReviewGroup, key=>{
    if (key && !review.boundTo(key)) { cancelDetection(); review.bind(key) }
  }, {flush:'sync'})
  function confirmedDisplaySource(): SourceKeyResponse | null {
    const t = target.value, c = collection.value
    if (disposed || !t || !c || t.editing || awaitingScroll.has(t.viewId)) return null
    return matchesReportFrame(c.source_key, t) ? c.source_key : null
  }
  const canReserveBatch = computed(() => ctAiEnabled.value && readyForCommand.value &&
    brushMaskId.value === null && !!confirmedDisplaySource())
  const pairedPhaseKey = computed(()=>{
    const t=target.value
    if (!t?.confirmed || t.phaseId == null || !t.expectedStablePhaseKey || !/^[0-9a-f]{64}$/.test(t.expectedStablePhaseKey)) return null
    return frameFor(t.viewId)?.stablePhaseKey === t.expectedStablePhaseKey ? t.expectedStablePhaseKey : null
  })
  const unsupportedReviewPhase = computed(()=>(target.value?.phaseId != null || collection.value?.source_key.phase_id != null ||
    (target.value && frameFor(target.value.viewId)?.stablePhaseKey != null)) && !pairedPhaseKey.value)
  const reviewAccessKey = ref(0)
  watch([() => api.scope(), api.authority], () => { reviewAccessKey.value++ }, {flush:'sync'})
  const presentedReviewContext = computed(() => {
    const t=target.value, source=confirmedDisplaySource(), frame=t && frameFor(t.viewId)
    const fingerprint=frame?.sourceFingerprint
    if (!source || !t || !frame || !fingerprint || !/^[a-f0-9]{64}$/.test(fingerprint) ||
        unsupportedReviewPhase.value || (t.fourDSourceSeriesId != null && !pairedPhaseKey.value)) return null
    return {source,fingerprint,phase:t.phaseId,phaseKey:pairedPhaseKey.value,view:t.viewId,frame:t.displayFrame,
      sample:frame.sampleId,geometry:frame.geometryRevision}
  })
  const reviewFileContext = computed(() => frameReviewGroup.value && review.boundTo(frameReviewGroup.value)
    ? presentedReviewContext.value : null)
  // A picker can outlive an A -> B -> A transition within a single Vue render.
  const reviewPresentationVersion = ref(0)
  watch(() => JSON.stringify(presentedReviewContext.value), () => { reviewPresentationVersion.value++ }, {flush:'sync'})
  const archiveReady = computed(() => !!presentedReviewContext.value && readyForCommand.value && !brushMaskId.value)
  const canImportMaskArchive = computed(() => archiveReady.value && !!api.importArchive)
  const canExportMaskArchive = computed(() => archiveReady.value && !!api.exportArchive && !!masks.value.length)
  watch([reviewPresentationVersion, reviewAccessKey], () => archiveTransfer.value?.abort(), {flush:'sync'})
  onScopeDispose(() => archiveTransfer.value?.abort())
  function archiveTicket() {
    const c = collection.value, p = target.value && planes.get(target.value.viewId)
    if (!c || !p || !archiveReady.value) return null
    const sameSource = bindSource(c), frame = reviewPresentationVersion.value, access = reviewAccessKey.value
    return {c, sameSource, selected:selectedId.value,
      valid:() => sameSource() && frame === reviewPresentationVersion.value && access === reviewAccessKey.value && collection.value === c,
      payload:{...requestFor(p,c), source_key:c.source_key, mask_ids:null, idempotency_key:crypto.randomUUID()}}
  }
  async function exportMaskArchive(): Promise<Uint8Array> {
    const ticket = archiveTicket()
    if (!ticket || !canExportMaskArchive.value || !api.exportArchive) throw new Error('source-not-current')
    const ctrl = new AbortController()
    archiveTransfer.value = ctrl
    try {
      const bytes = await api.exportArchive({...ticket.payload,selected_mask_id:ticket.selected},ctrl.signal)
      if (!ticket.valid() || ctrl.signal.aborted || ticket.selected !== selectedId.value) throw new Error('source-not-current')
      return bytes
    } finally {
      if (archiveTransfer.value === ctrl) archiveTransfer.value = null
    }
  }
  function beginMaskArchiveImport() {
    const ticket = archiveTicket()
    if (!ticket || !canImportMaskArchive.value) return null
    let consumed = false
    return async (file:Blob):Promise<number> => {
      if (consumed || !ticket.valid() || !canImportMaskArchive.value || !api.importArchive) throw new Error('source-not-current')
      consumed = true
      if (!file.size) throw new Error('mask-archive-invalid')
      if (file.size > MAX_MASK_ARCHIVE_BYTES) throw new Error('mask-archive-too-large')
      const ctrl = new AbortController()
      archiveTransfer.value = ctrl
      try {
        const r = await api.importArchive(ticket.payload,file,ctrl.signal)
        if (!ticket.valid() || ctrl.signal.aborted) throw new Error('source-not-current')
        const ids = new Set(r.mask_ids)
        if (sourceIdentity(r.source_key) !== sourceIdentity(ticket.c.source_key) ||
            !Number.isSafeInteger(r.collection_revision) || r.collection_revision <= ticket.c.collection_revision ||
            !ids.size || ids.size !== r.mask_ids.length || r.mask_ids.some(id=>!id) ||
            ticket.c.masks.some(m=>ids.has(m.id)) || r.masks.length !== ids.size ||
            new Set(r.masks.map(m=>m.id)).size !== ids.size || r.masks.some(m=>!ids.has(m.id)) ||
            (r.selected_mask_id !== null && !ids.has(r.selected_mask_id))) throw new Error('mask-not-current')
        minimumRevision = Math.max(minimumRevision,r.collection_revision)
        if (r.selected_mask_id !== null) selectedId.value = r.selected_mask_id
        return ids.size
      } finally {
        if (archiveTransfer.value === ctrl) archiveTransfer.value = null
        // A lost receipt can still mean a commit. Fetch canonical pixels; never retry a write implicitly.
        if (ticket.sameSource()) reload(true)
      }
    }
  }
  const canLoadReview = computed(()=> !!reviewFileContext.value && readyForCommand.value &&
    !brushMaskId.value && !review.detectionRuns.value.length && !review.full.value)
  const canSaveReview = computed(()=> !!reviewFileContext.value && !!review.detection.value)
  let importEpoch=0
  watch(() => JSON.stringify([reviewFileContext.value, canLoadReview.value, api.authority.value]),
    () => { importEpoch++ }, {flush:'sync'})
  function beginReviewImport() {
    const context=reviewFileContext.value, epoch=importEpoch
    if (!context || !canLoadReview.value) return null
    return (text:string) => {
      if (disposed || epoch !== importEpoch || !canLoadReview.value) throw new Error('source-not-current')
      review.restore(decodeNoduleReview(text,context.source,context.fingerprint,context.phase,context.phaseKey))
    }
  }
  function exportReview() {
    const context=reviewFileContext.value, saved=review.snapshot()
    if (!context || !saved.runs.length || !saved.runs.every(r=>r.report.source_fingerprint===context.fingerprint &&
      sourceIdentity(r.report.source_key)===sourceIdentity(context.source))) throw new Error('source-not-current')
    return encodeNoduleReview(saved,context.phase,context.phaseKey)
  }
  function reserveBatch(): (()=>void) | null {
    if (!canReserveBatch.value || intent) return null
    const token = Symbol()
    batchOwner.value = token
    return () => { if (batchOwner.value === token) batchOwner.value = null }
  }
  async function performDetection(source:SourceKeyResponse, signal?:AbortSignal): Promise<string> {
    const c = collection.value, p = target.value && planes.get(target.value.viewId)
    if (signal?.aborted || !ctAiEnabled.value) throw new Error('ct-ai-disabled')
    if (!p || !c || sourceIdentity(c.source_key) !== sourceIdentity(source) || !confirmedDisplaySource()) throw new Error('source-not-current')
    if (detecting.value || working.value || locating.value || measuring.value) throw new Error('local_ai_busy')
    if (review.full.value) { detectionError.value = 'nodule-history-limit'; throw new Error(detectionError.value) }
    stopBrush()
    const request = new AbortController(), scope = api.scope()
    detectionRequest = request
    const abort = () => request.abort()
    signal?.addEventListener('abort',abort,{once:true})
    const valid = () => !disposed && detectionRequest === request && scope === api.scope()
    detecting.value = true; detectionError.value = null
    try {
      const result = await api.nodules({view_id:p.viewId, confirmation_id:p.reference.confirmationId,
        frame_id:p.reference.frameId, expected_geometry_revision:p.reference.geometryRevision,
        source_key:c.source_key, expected_source_revision:c.source_key.data_revision}, request.signal)
      if (!valid() || request.signal.aborted) throw new Error('source-not-current')
      if (sourceIdentity(result.source_key) !== sourceIdentity(c.source_key)) throw new Error('source-not-current')
      review.record(result)
      return result.run_id
    } catch(e) {
      if (valid() && !request.signal.aborted) detectionError.value = localAiReason(e)
      throw e
    }
    finally {
      signal?.removeEventListener('abort',abort)
      if (detectionRequest === request) { detectionRequest = null; detecting.value = false }
    }
  }
  async function detectNodules(): Promise<void> {
    const source = confirmedDisplaySource()
    if (!source || !ctAiEnabled.value || !readyForCommand.value) return
    try { await performDetection(source) } catch { /* The originating panel observes detectionError. */ }
  }
  async function runNoduleBatchTask(source:SourceKeyResponse, signal:AbortSignal) {
    if (!batchBusy.value) throw new Error('local_ai_busy')
    return performDetection(source,signal)
  }
  const canChooseCandidate = computed(() => {
    const report = review.detection.value, shown = confirmedDisplaySource()
    return !!(navigate && readyForCommand.value && shown && report &&
      sourceIdentity(shown) === sourceIdentity(report.source_key))
  })
  async function locateCandidate(index = review.candidateIndex.value): Promise<boolean> {
    const point = review.detection.value?.candidates[index]?.center_lps_mm
    if (!canChooseCandidate.value || !Number.isSafeInteger(index) || !point || !validPoint(point)) return false
    stopBrush()
    review.candidateIndex.value = index
    return navigateToCandidate()
  }
  const canLocateReviewPoint = computed(() => !!navigate && !!presentedReviewContext.value &&
    readyForCommand.value && !brushMaskId.value)
  async function locateReviewPoint(expected: NonNullable<typeof presentedReviewContext.value>, point: readonly number[]) {
    if (!canLocateReviewPoint.value || expected !== presentedReviewContext.value || !validPoint(point)) return false
    const plane = planes.get(expected.view), c = collection.value
    if (!plane || !c) return false
    const current = bindSource(c), navigation = ++navigationEpoch
    locating.value = true
    try {
      const ok = await locatePoint(plane,point)
      const t = target.value
      return !!ok && current() && navigation === navigationEpoch && t?.viewId === expected.view &&
        t.phaseId === expected.phase && (t.expectedStablePhaseKey ?? null) === expected.phaseKey
    } catch { return false }
    finally { if (navigation === navigationEpoch) locating.value = false }
  }
  function locatePoint(p: PresentedMaskPlane, point: readonly number[]) {
    return navigate?.({viewId:p.viewId, opType:'crosshair', subOpType:'locatePatient',
      coordinateSpace:'patient-lps', patientPoint:[point[0],point[1],point[2]],
      confirmationId:p.reference.confirmationId, expectedMprSamplingRevision:p.reference.geometryRevision})
  }
  function matchesReportFrame(source: SourceKeyResponse, display: LocalAiTarget): boolean | null {
    const t = target.value, p = planes.get(display.viewId), f = frameFor(display.viewId)
    if (!display.confirmed || !t?.confirmed || !p || !f || display.viewId !== t.viewId ||
        display.phaseId !== t.phaseId || display.seriesId !== p.seriesId || display.displayFrame == null ||
        (display.displayFrame !== f.frameId && display.displayFrame !== p.imageSrc)) return null
    if (display.fourDSourceSeriesId !== t.fourDSourceSeriesId ||
        display.expectedStablePhaseKey !== t.expectedStablePhaseKey) return false
    if ((t.expectedStablePhaseKey || f.stablePhaseKey) && !pairedPhaseKey.value) return false
    return f.sourceIdentity === sourceIdentity(source)
  }
  function canLocateRenalLesion(source: SourceKeyResponse, lesion: RenalLesionSummary, edit: boolean): boolean {
    const p=target.value && planes.get(target.value.viewId), c=collection.value
    const mask=c?.masks.find(m=>m.id===lesion.mask_id)
    return !!(readyForCommand.value && navigate && p && c && mask && (!edit || mask.visible) &&
        sourceIdentity(source)===sourceIdentity(c.source_key) && validPoint(lesion.center_lps_mm))
  }
  async function locateRenalLesion(source: SourceKeyResponse, lesion: RenalLesionSummary, edit: boolean, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted || !canLocateRenalLesion(source,lesion,edit)) return false
    const c=collection.value!, p=planes.get(target.value!.viewId)!
    stopBrush()
    selectedId.value=lesion.mask_id
    const sameSource=bindSource(c), epoch=selectionEpoch, navigation=++navigationEpoch
    const pending: BrushIntent = {plane:p, center:[...lesion.center_lps_mm], sameSource, stage:'locate',
      revision:p.reference.geometryRevision, maskId:lesion.mask_id, collectionRevision:c.collection_revision}
    if (edit) intent=pending
    locating.value=true
    const cancel = () => {
      if (intent === pending) stopBrush()
      if (navigation === navigationEpoch) { navigationEpoch++; locating.value = false }
    }
    signal?.addEventListener('abort',cancel,{once:true})
    try {
      if (!await locatePoint(p,pending.center) || signal?.aborted || !sameSource() || epoch!==selectionEpoch) return false
      if (edit) {
        pending.stage='validate'; validating.value=true
        // The new image can precede the navigation acknowledgement.
        const shown=planes.get(p.viewId), frame=frameFor(p.viewId)
        if (shown && frame) confirmBrush(shown,frame)
        return intent===pending
      }
      return true
    } catch (e) {
      if (!signal?.aborted && sameSource() && epoch===selectionEpoch) error.value=localAiReason(e)
      return false
    } finally {
      if (intent===pending && pending.stage==='locate') stopBrush()
      signal?.removeEventListener('abort',cancel)
      if (navigation===navigationEpoch) locating.value=false
    }
  }
  async function navigateToCandidate(): Promise<boolean> {
    const result = review.detection.value, index = review.candidateIndex.value
    const point = result?.candidates[index]?.center_lps_mm
    const p = target.value && planes.get(target.value.viewId), c = collection.value
    if (!navigate || locating.value || styling.value || !editablePlane.value || !p || !current(p) || !result || !c ||
        sourceIdentity(result.source_key) !== sourceIdentity(c.source_key) ||
        point?.length !== 3 || !point.every(Number.isFinite)) return false
    const scope = api.scope(), authority = api.authority.value, epoch = selectionEpoch
    const valid = () => !disposed && epoch === selectionEpoch && scope === api.scope() && authority === api.authority.value &&
      review.detection.value === result && review.candidateIndex.value === index
    const navigation = ++navigationEpoch
    locating.value = true; detectionError.value = null
    try {
      const ok = await locatePoint(p,point)
      if (!valid()) return false
      if (!ok) { detectionError.value = 'mask-plane-unconfirmed'; return false }
      review.showCandidate.value = true
      return true
    } catch (e) {
      if (valid()) detectionError.value = localAiReason(e)
      return false
    } finally { if (navigation === navigationEpoch) locating.value = false }
  }
  function confirmBrush(p: PresentedMaskPlane, frame: MaskFrame) {
    const beforeScroll = awaitingScroll.get(p.viewId)
    if (beforeScroll !== undefined && frame.geometryRevision > beforeScroll) awaitingScroll.delete(p.viewId)
    const edit = intent
    if (!edit || (edit.stage !== 'validate' && edit.stage !== 'armed') || edit.plane.viewId !== p.viewId) return
    if (!edit.sameSource() || frame.collectionRevision < edit.collectionRevision ||
        !frame.layers.some(l => l.id === edit.maskId) || !collection.value?.masks.some(m => m.id === edit.maskId && m.visible)) {
      stopBrush(); detectionError.value = 'mask-not-current'; return
    }
    if (edit.stage === 'armed') return
    const distance = distanceToPlane(frame, edit.center)
    if (!Number.isFinite(distance) || distance > 1e-5) {
      // With an offset initial slice, the socket ACK can precede the new display.
      if (!Number.isFinite(distance) || frame.geometryRevision !== edit.plane.reference.geometryRevision) {
        stopBrush(); detectionError.value = 'mask-plane-unconfirmed'
      }
      return
    }
    choosingMask = true
    try { selectedId.value = edit.maskId } finally { choosingMask = false }
    edit.stage = 'armed'; edit.revision = frame.geometryRevision
    brushMaskId.value = edit.maskId
    validating.value = false
  }
  function beginBrushScroll(viewId: string): boolean {
    if (intent?.stage !== 'armed') {
      if (intent) stopBrush()
      return true
    }
    const frame = frameFor(viewId)
    if (!intent.sameSource() || !readyForCommand.value || !frame ||
        viewId !== target.value?.viewId || viewId !== intent.plane.viewId) return false
    awaitingScroll.set(viewId, frame.geometryRevision)
    return true
  }
  function startBrushOnSelection(): boolean {
    const c = collection.value, p = target.value && planes.get(target.value.viewId)
    const m = c?.masks.find(m => m.id === selectedId.value && m.visible)
    if (!readyForCommand.value || !c || !p || !m || !frameFor(p.viewId)?.layers.some(l => l.id === m.id && l.revision === m.revision)) return false
    stopBrush()
    intent = { plane:p, stage:'armed', center:[], revision:p.reference.geometryRevision,
      sameSource:bindSource(c), maskId:m.id, collectionRevision:c.collection_revision }
    brushMaskId.value = m.id
    return true
  }
  async function editCandidate(): Promise<boolean> {
    const c = collection.value, p = target.value && planes.get(target.value.viewId)
    const result = review.detection.value, candidate = result?.candidates[review.candidateIndex.value]
    if (!canEditCandidate.value || !p || !c || !navigate || !candidate?.edit_ref ||
        !validPoint(candidate.center_lps_mm) || !result || sourceIdentity(result.source_key) !== sourceIdentity(c.source_key)) return false
    stopBrush()
    const sameSource = bindSource(c)
    if (!sameSource()) return false
    const edit: BrushIntent = { plane:p, center:[...candidate.center_lps_mm], sameSource,
      stage:'open', revision:p.reference.geometryRevision, maskId:null, collectionRevision:c.collection_revision }
    intent = edit; pendingWrite.value = edit; detectionError.value = null
    let accepted = false
    try {
      const r = await api.candidateMask({...requestFor(p,c), mask_ids:null, source_key:c.source_key,
        idempotency_key:crypto.randomUUID(), edit_ref:candidate.edit_ref, label:`Nodule ${review.candidateIndex.value + 1}`})
      if (intent !== edit || !sameSource() || !current(p)) return false
      if (sourceIdentity(r.source_key) !== sourceIdentity(c.source_key) || !r.mask_id ||
          !Number.isSafeInteger(r.collection_revision) || r.collection_revision < c.collection_revision) throw new Error('mask-not-current')
      edit.stage = 'locate'; edit.maskId = r.mask_id; edit.collectionRevision = r.collection_revision
      if (!await navigateToCandidate() || intent !== edit || !sameSource()) return false
      edit.stage = 'validate'; validating.value = true; accepted = true
      return true
    } catch (e) {
      if (intent === edit && sameSource()) detectionError.value = localAiReason(e)
      return false
    } finally {
      if (!accepted && intent === edit) stopBrush()
      // An obsolete intent or lost reply can still have committed to this collection.
      if (sameSource()) reload(true)
      if (pendingWrite.value === edit) pendingWrite.value = null
    }
  }
  async function stroke(viewId: string, frame: MaskFrame, points: number[][], diameterMm?: number): Promise<boolean> {
    const edit = intent, p = planes.get(viewId), c = collection.value, id = brushMaskId.value
    if (!edit || edit.stage !== 'armed' || !edit.sameSource() || !canEdit.value || !p || !c || !id ||
        viewId !== target.value?.viewId || viewId !== edit.plane.viewId || frameFor(viewId) !== frame ||
        edit.maskId !== id || selectedId.value !== id) return false
    const m = c.masks.find(mask => mask.id === id)
    if (!m?.visible || frame.collectionRevision < edit.collectionRevision || !frame.layers.some(l => l.id === id && l.revision === m.revision)) return false
    const diameter = diameterMm === undefined && !brushRelative.value ? brushDiameter.value : diameterMm
    if (diameter === undefined || !Number.isFinite(diameter) || !(diameter > 0 && diameter <= 200) ||
        !['slice','sphere'].includes(brushShape.value) || !['paint','erase'].includes(brushOperation.value) || !points.length ||
        points.length > 2048 || !points.every(validPoint)) { error.value = 'invalid-stroke'; return false }
    pendingWrite.value = edit
    let failure: string | null = null
    try {
      const r = await api.stroke({...requestFor(p,c), source_key:c.source_key, mask_ids:null,
        idempotency_key:crypto.randomUUID(), mask_id:id, expected_mask_revision:m.revision,
        operation:brushOperation.value, brush_shape:brushShape.value, diameter_mm:diameter, points_lps:points})
      if (intent !== edit || !edit.sameSource() || !current(p)) return false
      if (sourceIdentity(r.source_key) !== sourceIdentity(c.source_key) || !Number.isSafeInteger(r.collection_revision) ||
          r.collection_revision < c.collection_revision || r.mask_ids.some(changed => changed !== id) ||
          r.masks.some(changed => changed.id !== id)) throw new Error('mask-not-current')
      edit.collectionRevision = r.collection_revision
      minimumRevision = Math.max(minimumRevision, r.collection_revision)
      return true
    } catch (e) {
      if (intent === edit && edit.sameSource()) { failure = localAiReason(e); stopBrush() }
      return false
    } finally {
      if (edit.sameSource()) { reload(true); if (failure) error.value = failure }
      if (pendingWrite.value === edit) pendingWrite.value = null
    }
  }
  async function moveHistory(direction: 'undo'|'redo'): Promise<boolean> {
    const c = collection.value, p = target.value && planes.get(target.value.viewId)
    if (!(direction === 'undo' ? canUndo.value : direction === 'redo' && canRedo.value) ||
        !c || !p || !frameFor(p.viewId)) return false
    const sameSource = bindSource(c), operation = Symbol(), g = generation, view = viewGeneration
    const selection = selectedId.value
    preserveSelectionOnReload = true
    historyWrite.value = operation
    let failure: string | null = null
    try {
      const r = await api.moveHistory(direction, { ...requestFor(p,c), mask_ids:null, source_key:c.source_key,
        idempotency_key:crypto.randomUUID() })
      if (!sameSource()) return false
      if (sourceIdentity(r.source_key) !== sourceIdentity(c.source_key) || !Number.isSafeInteger(r.collection_revision) ||
          r.collection_revision <= c.collection_revision) throw new Error('mask-not-current')
      minimumRevision = Math.max(minimumRevision, r.collection_revision)
      if (g !== generation || view !== viewGeneration) return false
      historySelection = selectedId.value ?? selection ?? historySelection ?? r.masks[0]?.id ?? null
      return true
    } catch (e) {
      failure = localAiReason(e)
      return false
    } finally {
      // Even a lost reply can represent a commit. Never replay it or reuse its old pixels.
      if (sameSource()) {
        reload(true)
        if (failure) error.value = failure
      }
      if (historyWrite.value === operation) historyWrite.value = null
    }
  }
  async function measure(): Promise<void> {
    const c = collection.value, p = target.value && planes.get(target.value.viewId)
    const m = c?.masks.find(item => item.id === selectedId.value)
    if (!canEdit.value || measuring.value || !p || !m || !c) return
    const id = ++run, scope = api.scope()
    const valid = (): boolean => !disposed && id === run && scope === api.scope()
    measuring.value = true; measurementError.value = null; report.value = null
    try {
      const r = await api.radiomics({ ...requestFor(p, c), source_key: c.source_key, mask_ids: null,
        idempotency_key: crypto.randomUUID(), mask_id: m.id, expected_mask_revision: m.revision })
      if (!valid()) return
      if (sourceIdentity(r.source_key) !== sourceIdentity(c.source_key) || r.mask_id !== m.id ||
          r.mask_revision !== m.revision) throw new Error('mask-not-current')
      report.value = r
    } catch (e) {
      if (valid()) measurementError.value = localAiReason(e)
    } finally { measuring.value = false }
  }
  function present(p: PresentedMaskPlane | null, viewId?: string): void {
    const id = p?.viewId ?? viewId
    if (!id) return
    const previous = planes.get(id)
    const changed = !previous || !p || planeKey(previous) !== planeKey(p)
    if (changed) confirmedFrames.delete(id)
    if (intent && id === intent.plane.viewId && (intent.stage !== 'armed' || pendingWrite.value)) {
      const moving = intent.stage === 'locate' || intent.stage === 'validate'
      const nextLocatePlane = moving && p?.reference.geometryRevision === intent.plane.reference.geometryRevision + 1 &&
        intent.revision === intent.plane.reference.geometryRevision
      const unexpectedLocatePlane = p && !nextLocatePlane && (p.reference.geometryRevision !== intent.revision ||
        (previous && previous.reference.sampleId !== p.reference.sampleId))
      if (moving ? unexpectedLocatePlane : changed) stopBrush()
      else if (p && intent) intent.revision = p.reference.geometryRevision
    }
    if (!p) { planes.delete(id); queue.cancel(id); version.value++; return }
    planes.set(id, p)
    if (planes.size > 6) { const oldest = planes.keys().next().value!; planes.delete(oldest); confirmedFrames.delete(oldest); queue.cancel(oldest) }
    version.value++
    if (current(p) && changed) schedule(p)
  }
  function reload(preserveSelection = false): void {
    confirmedFrames.clear()
    preserveSelectionOnReload = preserveSelection
    generation++; bootstrap = null; collection.value = null; cache.clear(); composites.clear(); queue.clear(); error.value = null; version.value++
    for (const p of planes.values()) if (current(p)) schedule(p)
  }
  function refresh(): void {
    stopBrush()
    styleGeneration++; styling.value = false; reload()
  }
  async function style(id: string, patch: Pick<MaskStyleRequest, 'label' | 'color' | 'visible'>): Promise<void> {
    const c = collection.value, p = target.value && planes.get(target.value.viewId)
    const mask = c?.masks.find(m => m.id === id)
    if (!canEdit.value || !c || !p || !mask) return
    const g = generation, scope = api.scope(), authority = api.authority.value
    const sourceG = sourceGeneration, operation = ++styleGeneration
    styling.value = true; error.value = null
    try {
      const r = await api.style({ ...requestFor(p, c), mask_ids: null, source_key: c.source_key, idempotency_key: crypto.randomUUID(),
        mask_id: id, expected_mask_revision: mask.revision, ...patch })
      // Style receipts belong to the protected collection, not the plane that submitted them.
      if (disposed || sourceG !== sourceGeneration || scope !== api.scope() || authority !== api.authority.value) return
      if (g !== generation) {
        // Refresh may have sampled before this commit. Requery without trusting stale receipt pixels.
        if (!collection.value || sourceIdentity(collection.value.source_key) === sourceIdentity(c.source_key)) reload()
        return
      }
      if (collection.value !== c) return
      if (sourceIdentity(r.source_key) !== sourceIdentity(c.source_key) || r.collection_revision < c.collection_revision ||
        r.mask_ids.some(changed => changed !== id) || r.masks.some(changed => changed.id !== id)) throw new Error('mask-not-current')
      const metadata: MaskMetadata[] = c.masks.map(m => r.masks.find(next => next.id === m.id) ?? m)
      // Only this exact protected style receipt certifies that these binary pixels did not change.
      for (const key of cache.keys()) {
        const f = cache.get(key)!
        if (f.sourceIdentity !== sourceIdentity(c.source_key) || f.collectionRevision !== c.collection_revision) continue
        cache.set(key, { ...f, collectionRevision: r.collection_revision, maskEpoch: r.mask_epoch,
          layers: f.layers.map(l => ({ ...l, revision: metadata.find(m => m.id === l.id)!.revision })) })
      }
      const effective = r.collection_revision > c.collection_revision && r.mask_ids.length > 0
      collection.value = { ...c, masks: metadata, collection_revision: r.collection_revision, mask_epoch: r.mask_epoch,
        ...(effective ? { can_undo:true, can_redo:false } : {}) }
      if (brushMaskId.value === id && !metadata.find(m => m.id === id)?.visible) stopBrush()
      version.value++
      // Requeue missing planes once; in-flight samples still belong to the previous collection.
      for (const plane of planes.values()) if (current(plane) && !frameFor(plane.viewId)) schedule(plane)
    } catch (e) {
      if (g === generation) { error.value = localAiReason(e); version.value++ }
    } finally { if (operation === styleGeneration) styling.value = false }
  }
  watch(identity, () => { sourceGeneration++; planes.clear(); selectedId.value = null; refresh() }, { flush: 'sync' })
  watch(() => target.value?.registration, () => {
    sourceGeneration++
    knownSource = null
    clearSourceOperations()
    review.clear()
    selectedId.value = null
    refresh()
  }, { flush: 'sync' })
  watch(() => target.value?.confirmed, confirmed => {
    if (!confirmed) {
      confirmedFrames.clear()
      if (intent?.stage === 'open' || (intent?.stage === 'armed' && pendingWrite.value)) stopBrush()
    }
    version.value++
    if (confirmed) for (const p of planes.values()) if (current(p)) schedule(p)
  }, { flush: 'sync' })
  watch(api.authority, refresh, { flush: 'sync' })
  onScopeDispose(() => { disposed = true; cancelDetection(); review.clear(); stopBrush(); generation++; queue.clear(); planes.clear(); cache.clear(); composites.clear(); collection.value = null })
  return { masks, selectedId, mode, opacity, error, working, canEdit, version, composites, present, frameFor, refresh, style,
    canImportMaskArchive, canExportMaskArchive, beginMaskArchiveImport, exportMaskArchive,
    batchSource:confirmedDisplaySource,batchBusy,canReserveBatch,reserveBatch,runNoduleBatchTask,
    canLoadReview,canSaveReview,beginReviewImport,exportReview,unsupportedReviewPhase,presentedReviewContext,reviewAccessKey,
    canLocateReviewPoint,locateReviewPoint,reviewPresentationVersion,
    measure, report, measuring, measurementError, detecting, detectionError, detectNodules, locating, canChooseCandidate, locateCandidate,
    editCandidate, canEditCandidate, matchesReportFrame, canLocateRenalLesion, locateRenalLesion, brushMaskId, brushOperation, brushDiameter, brushShape, brushRelative, brushPercent,
    stroke, stopBrush, startBrushOnSelection, beginBrushScroll, canUndo, canRedo, moveHistory,
    detection:review.detection, detectionRuns:review.detectionRuns, detectionRunOptions:review.runOptions,restoredRun:review.restoredRun,
    selectDetection:review.selectDetection, removeDetection:review.remove,hasLiveDetection:review.hasLiveRun,
    canClearInactiveDetections:review.canClearInactive, clearInactiveDetections:review.clearInactive,
    candidateIndex:review.candidateIndex, candidateReview:review.candidateReview, reviewCandidate:review.reviewCandidate,
    showCandidate:review.showCandidate, idle: () => queue.idle() }
}
