import { computed, onScopeDispose, readonly, ref, shallowRef, watch, type Ref, type InjectionKey } from 'vue'
import type { LocalAiApplyRequest, LocalAiApplyResponse, LocalAiCapabilitiesResponse, LocalAiJobResponse, LocalAiStartRequest, LocalAiTargetResponse, RenalLesionSummary, SourceKeyResponse } from '@shared/generated/backendApi'
import { localAiApi, localAiReason, type LocalAiApi } from '../../services/localAi'
import { ctAiEnabled } from '../ui/ctAiPreference'

// Display confirmation is client state; data_revision comes only from protected preflight.
export interface LocalAiTarget {
  // Re-registering unchanged image files retires backend mask and job handles.
  registration?: number
  fourDSourceSeriesId?: string
  expectedStablePhaseKey?: string
  viewId: string
  seriesId: string
  // Confirmed display phase key, not the API's registered source phase_id.
  phaseId: string | null
  // Local display identity only; never sent as a backend source revision.
  displayFrame?: string | number
  confirmed: boolean
  editing: boolean
}
export const LOCAL_AI_TARGET: InjectionKey<Readonly<Ref<LocalAiTarget | null>>> = Symbol('local-ai-target')

export type AnalysisKind = NonNullable<LocalAiStartRequest['analysis_kind']>
export type RenalReviewStatus = 'pending' | 'accepted' | 'rejected'
export type RenalLesion = RenalLesionSummary
export interface ArchivedRenalRun {
  readonly id: string
  readonly appliedAt: number
  readonly lesions: readonly RenalLesion[]
  readonly reviews: ReadonlyMap<string, RenalReviewStatus>
  readonly selectedLesion: string | null
}
const cystOrgans = ['kidney_cyst_left', 'kidney_cyst_right']

function readLesions(summary: LocalAiJobResponse['result_summary']): readonly RenalLesion[] | null {
  if (!Array.isArray(summary?.renal_lesions)) return null
  const ids = new Set<string>()
  for (const lesion of summary.renal_lesions) {
    if (!lesion || typeof lesion.mask_id !== 'string' || !lesion.mask_id.trim() || ids.has(lesion.mask_id) ||
      !['left','right'].includes(lesion.side) || !Number.isSafeInteger(lesion.number) || lesion.number < 1 ||
      !Array.isArray(lesion.center_lps_mm) || lesion.center_lps_mm.length !== 3 || !lesion.center_lps_mm.every(Number.isFinite) ||
      !Number.isFinite(lesion.volume_ml) || lesion.volume_ml <= 0 || !Number.isSafeInteger(lesion.voxel_count) || lesion.voxel_count < 1) return null
    ids.add(lesion.mask_id)
  }
  return summary.renal_lesions
}

const terminal = new Set<LocalAiJobResponse['state']>(['applied', 'cancelled', 'failed', 'discarded'])
const sameSource = (a: SourceKeyResponse, b: SourceKeyResponse): boolean =>
  a.workspace_id === b.workspace_id && a.series_id === b.series_id && a.phase_id === b.phase_id && a.data_revision === b.data_revision
const matchesManifest = (group: string | undefined, key: string | undefined, display: LocalAiTarget): boolean =>
  group === display.fourDSourceSeriesId && (group === undefined ||
    (key === display.expectedStablePhaseKey && /^[0-9a-f]{64}$/.test(key ?? '')))

export type ReportFrameProof = (source: SourceKeyResponse, display: LocalAiTarget) => boolean | null
export function useLocalAi({ target, api = localAiApi, matchesReportFrame }: {
  target: Readonly<Ref<LocalAiTarget | null>>; api?: LocalAiApi; matchesReportFrame?: ReportFrameProof
}) {
  const capabilities = shallowRef<LocalAiCapabilitiesResponse | null>(null)
  const descriptor = shallowRef<LocalAiTargetResponse | null>(null)
  const job = shallowRef<LocalAiJobResponse | null>(null)
  // The receipt proves its original display; a later slice needs its own presented source proof.
  const appliedReport = shallowRef<LocalAiJobResponse | null>(null)
  const receiptDisplayCurrent = ref(false)
  let descriptorFrame: LocalAiTarget['displayFrame']
  const selectedOrgans = ref(['liver', 'spleen', 'kidney_left', 'kidney_right'])
  const analysisKind = ref<AnalysisKind>('organs')
  const requestedOrgans = computed(() => analysisKind.value === 'renal_cysts' ? cystOrgans : selectedOrgans.value)
  const selectedLesion = ref<string | null>(null)
  const reviews = ref(new Map<string, RenalReviewStatus>())
  const device = ref<LocalAiStartRequest['device']>('auto')
  const error = ref<string | null>(null)
  const preparationError = ref<string | null>(null)
  const preparing = ref(false)
  const working = ref(false)
  const cancelPending = ref(false)
  const startUncertain = ref(false)
  const applyUncertain = ref(false)
  const now = ref(Date.now())
  let disposed = false
  let prepared = false
  let refreshDeferred = false
  let preparation = 0
  let operation = 0
  let pollVersion = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let expiryTimer: ReturnType<typeof setTimeout> | undefined
  let jobScope: string | undefined
  let preparedScope: string | undefined
  let jobDisplayPhase: string | null = null
  let jobDisplayGroup: string | undefined
  let jobStablePhaseKey: string | undefined
  let jobRegistration: number | undefined
  const appliedAt = ref<number | null>(null)
  const archive = shallowRef<readonly {
    source: SourceKeyResponse; phase: string | null; group?: string; stablePhaseKey?: string; registration?: number; scope?: string; run: ArchivedRenalRun
  }[]>([])
  const archivedRenalRuns = computed<readonly ArchivedRenalRun[]>(() => {
    const display = target.value
    if (!display?.confirmed) return []
    return archive.value.filter(entry => entry.run.id !== job.value?.id && entry.scope === api.scope?.() &&
      entry.source.series_id === display.seriesId && entry.phase === display.phaseId && entry.registration === display.registration &&
      matchesManifest(entry.group,entry.stablePhaseKey,display) &&
      matchesReportFrame?.(entry.source,display) === true
    ).map(entry => entry.run)
  })
  function resetArchive(): void { appliedAt.value = null; archive.value = [] }
  let startInFlight = false
  let startCommand: LocalAiStartRequest | null = null
  let submittedSource: SourceKeyResponse | null = null
  let needsRenalJobRefresh = false
  let applyCommand: LocalAiApplyRequest | null = null
  let resultCollectionRevision: number | null = null
  let collectionRejected = false
  type Admission = {
    scope: string | undefined; authority: number | undefined; source: SourceKeyResponse
    command: LocalAiStartRequest; retired: boolean; cancelRequested: boolean; withdrawal?: Promise<boolean>
    tracked: boolean; withdrawnJobId?: string
  }
  let admission: Admission | null = null
  let retiring: Admission | null = null
  let retirementTimer: ReturnType<typeof setTimeout> | undefined
  let retirementCheck: Promise<boolean> | undefined
  const batch = shallowRef<{ source: SourceKeyResponse; inspect(): void; interrupt(reason: string): void } | null>(null)
  const sameSession = (a: Admission) => a.scope === api.scope?.() && a.authority === api.authority?.value
  async function cancelRetired(a: Admission, result: LocalAiJobResponse): Promise<void> {
    if (a.cancelRequested || !sameSession(a) || terminal.has(result.state) || !result.id || result.workspace_id !== a.source.workspace_id ||
        !sameSource(a.source,result.source_key)) return
    // Never replay an admission or retry cancellation into a replacement session.
    a.cancelRequested = true
    try { await api.cancel(result.id) } catch { /* The session may already have been revoked. */ }
  }
  function retireAdmission(): void {
    const owner = admission
    if (!owner) return
    admission = null
    owner.retired = true
    if (owner.tracked && (job.value ? !terminal.has(job.value.state) || cleanupBlocked.value :
      startInFlight || startUncertain.value)) {
      owner.withdrawnJobId = job.value?.id
      retiring = owner
      ++operation; startInFlight = false; working.value = false; startUncertain.value = true
      owner.withdrawal = checkRetirement(owner)
    } else if (job.value) void cancelRetired(owner, job.value)
    else if ((startInFlight || startUncertain.value) && sameSession(owner) && api.withdraw) {
      // This command tombstones the submission even if Start hasn't reached the server.
      try { owner.withdrawal = api.withdraw(owner.command).catch(() => false) }
      catch { owner.withdrawal = Promise.resolve(false) }
    }
  }

  async function finishRetirement(): Promise<void> {
    clearTimeout(retirementTimer)
    retiring = null; startCommand = null; startUncertain.value = false; error.value = null
    if (refreshDeferred) await refresh()
  }
  function checkRetirement(owner: Admission): Promise<boolean> {
    if (retirementCheck) return retirementCheck
    clearTimeout(retirementTimer)
    const current = () => !disposed && retiring === owner && sameSession(owner)
    const check = async () => {
      try {
        if (!current() || !api.withdrawReceipt) return false
        const receipt = await api.withdrawReceipt(owner.command)
        if (!current()) return false
        if (receipt?.submission_id !== owner.command.submission_id || typeof receipt.settled !== 'boolean' ||
          !(receipt.job_id === null ? receipt.settled : typeof receipt.job_id === 'string' && !!receipt.job_id) ||
          (owner.withdrawnJobId && owner.withdrawnJobId !== receipt.job_id)) throw new Error('invalid_result')
        if (receipt.job_id) owner.withdrawnJobId = receipt.job_id
        if (receipt.settled) await finishRetirement()
        else if (ctAiEnabled.value)
          retirementTimer = setTimeout(() => { if (current()) void checkRetirement(owner) }, 1000)
        return true
      } catch (e) {
        if (current()) error.value = localAiReason(e)
        return false // Explicit recovery retries withdrawal, never Start.
      }
    }
    const pending = check().finally(() => { if (retirementCheck === pending) retirementCheck = undefined })
    retirementCheck = pending
    return pending
  }

  const displayStablePhaseKey = computed(() => target.value?.fourDSourceSeriesId === undefined
    ? undefined : target.value.expectedStablePhaseKey)
  const identity = computed(() => JSON.stringify([target.value?.viewId, target.value?.seriesId, target.value?.phaseId,
    target.value?.fourDSourceSeriesId, displayStablePhaseKey.value, target.value?.registration, target.value?.confirmed]))
  const sameJobPhase = () => target.value?.phaseId === jobDisplayPhase &&
    target.value?.fourDSourceSeriesId === jobDisplayGroup && displayStablePhaseKey.value === jobStablePhaseKey &&
    target.value?.registration === jobRegistration
  const matchesTarget = computed(() => {
    const t = target.value; const s = descriptor.value?.source_key
    return !!(t?.confirmed && s && descriptor.value?.eligible && t.seriesId === s.series_id)
  })
  const hasPendingJob = computed(() => !!job.value && !terminal.has(job.value.state))
  const expired = computed(() => job.value?.state === 'ready' && job.value.expires_at != null && job.value.expires_at * 1000 <= now.value)
  const sameJobScope = (): boolean => !api.scope || jobScope === api.scope()
  const jobAnalysisKind = computed(() => job.value ? startCommand?.analysis_kind ?? 'organs' : null)
  const jobLesions = computed(() => jobAnalysisKind.value === 'renal_cysts' ? readLesions(job.value?.result_summary ?? null) : null)
  const onJobSource = computed(() => !!job.value && sameJobScope() && matchesTarget.value &&
    sameJobPhase() &&
    !!descriptor.value?.source_key && sameSource(job.value.source_key, descriptor.value.source_key))
  const reportFrameProof = computed(() => {
    const receipt = appliedReport.value, display = target.value
    if (!receipt || receipt !== job.value || !display?.confirmed || !sameJobScope() ||
        display.seriesId !== receipt.source_key.series_id || !sameJobPhase()) return null
    return matchesReportFrame?.(receipt.source_key, display) ?? null
  })
  watch(reportFrameProof, proof => {
    if (proof === false) appliedReport.value = null
  }, {flush:'sync'})
  function snapshotAppliedRun(): ArchivedRenalRun | null {
    if (appliedAt.value === null || job.value?.state !== 'applied' || !jobLesions.value || !sameJobScope()) return null
    const lesions = jobLesions.value.map(lesion => {
      const center: RenalLesion['center_lps_mm'] = [...lesion.center_lps_mm]
      Object.freeze(center)
      return Object.freeze({...lesion, center_lps_mm:center})
    })
    return Object.freeze({id:job.value.id, appliedAt:appliedAt.value, lesions:Object.freeze(lesions),
      reviews:readonly(new Map(reviews.value)), selectedLesion:selectedLesion.value})
  }
  const exportableRenalRuns = computed<readonly ArchivedRenalRun[]>(() => {
    const display = target.value
    const current = display && reportFrameProof.value === true && matchesManifest(jobDisplayGroup,jobStablePhaseKey,display)
      ? snapshotAppliedRun() : null
    return current ? [current, ...archivedRenalRuns.value] : archivedRenalRuns.value
  })
  const renalLesions = computed(() => {
    const verified = ctAiEnabled.value ? onJobSource.value : !!target.value?.confirmed && !!appliedReport.value &&
      appliedReport.value === job.value && sameJobScope() && (reportFrameProof.value === true || receiptDisplayCurrent.value)
    return verified && (job.value?.state === 'ready' || job.value?.state === 'applied') ? jobLesions.value : null
  })
  const selectedRenalMaskId = computed(() => renalLesions.value && job.value?.state === 'applied' ? selectedLesion.value : null)
  function hasCurrentRenalReport(): boolean {
    return !disposed && sameJobScope() && job.value?.state === 'applied' && !!renalLesions.value?.length
  }
  const visibleJob = computed(() => jobAnalysisKind.value === 'renal_cysts' && job.value && !renalLesions.value
    ? { ...job.value, result_summary:null } : job.value)
  function reviewable(id: string): boolean {
    return !disposed && sameJobScope() && job.value?.state === 'applied' && !!renalLesions.value?.some(l => l.mask_id === id)
  }
  function selectRenalLesion(id: string): boolean {
    if (!reviewable(id)) return false
    selectedLesion.value = id
    return true
  }
  function renalReviewStatus(id: string): RenalReviewStatus {
    return reviewable(id) ? reviews.value.get(id) ?? 'pending' : 'pending'
  }
  function reviewRenalLesion(id: string, status: RenalReviewStatus): boolean {
    if (!reviewable(id) || !['pending','accepted','rejected'].includes(status)) return false
    reviews.value.set(id, status)
    return true
  }
  function clearReview(): void { selectedLesion.value = null; reviews.value.clear() }
  const cleanupErrors = new Set(['cleanup-failed', 'cleanup-pending', 'local_ai_cleanup_failed'])
  const cleanupBlocked = computed(() => !!job.value && (job.value.cleanup_state === 'pending' ||
    job.value.cleanup_state === 'quarantined' || (!job.value.cleanup_state && cleanupErrors.has(job.value.error ?? ''))))
  const reason = computed(() => {
    if (!ctAiEnabled.value) return 'ct-ai-disabled'
    if (startUncertain.value) return 'start-uncertain'
    if (error.value) return error.value
    if (preparationError.value) return preparationError.value
    if (job.value && !sameJobScope()) return 'local_ai_unavailable'
    if (cleanupBlocked.value) return 'cleanup-pending'
    if (expired.value && !applyUncertain.value) return 'result-expired'
    if (preparing.value) return 'preparing'
    if (!target.value?.confirmed) return 'unconfirmed-target'
    if (target.value.editing) return 'editing'
    if (!capabilities.value?.model_ready) return localAiReason(capabilities.value?.reason ?? 'not_probed')
    if (!matchesTarget.value) return localAiReason(descriptor.value?.reason ?? 'target-mismatch')
    if (!descriptor.value?.submission_epoch) return 'local_ai_stale_configuration'
    if (cancelPending.value) return 'cancel-pending'
    if (jobAnalysisKind.value === 'renal_cysts' && job.value?.state === 'ready' && onJobSource.value && !jobLesions.value) return 'invalid_result'
    if (hasPendingJob.value) return 'pending-result'
    if (!requestedOrgans.value.length || requestedOrgans.value.some(o => !capabilities.value?.organs.includes(o))) return 'select-organs'
    return null
  })
  const canSubmit = computed(() => !disposed && !working.value && reason.value === null)
  const canStart = computed(() => !batch.value && canSubmit.value)
  const queueBlock = computed(() => {
    if (disposed || !ctAiEnabled.value) return 'ct-ai-disabled'
    if (!target.value?.confirmed || target.value.editing) return 'unconfirmed-target'
    if (startUncertain.value) return 'start-uncertain'
    if (cleanupBlocked.value) return 'cleanup-pending'
    if (hasPendingJob.value || cancelPending.value) return 'pending-result'
    return batch.value || working.value || api.probing?.value ? 'local_ai_busy' : null
  })
  const canQueueRenal = computed(() => queueBlock.value === null)
  const canRecoverStart = computed(() => ctAiEnabled.value && !disposed && !working.value && startUncertain.value && (!!retiring || sameJobScope()))
  const canApply = computed(() => ctAiEnabled.value && !disposed && !batch.value && !working.value && !preparing.value && !cancelPending.value &&
    resultCollectionRevision !== null &&
    job.value?.state === 'ready' && onJobSource.value && !target.value?.editing &&
    (jobAnalysisKind.value !== 'renal_cysts' || !!renalLesions.value?.length) &&
    (!expired.value || (applyUncertain.value && applyCommand !== null)))

  function stopPoll(): void { pollVersion++; clearTimeout(timer); timer = undefined }
  function schedulePoll(): void {
    stopPoll()
    if (!ctAiEnabled.value || disposed || !job.value || !sameJobScope() || terminal.has(job.value.state) || (job.value.state === 'ready' && !cancelPending.value)) return
    const version = pollVersion; const id = job.value.id
    timer = setTimeout(async () => {
      if (!sameJobScope()) { stopPoll(); batch.value?.interrupt('local_ai_unavailable'); return }
      try {
        const result = await api.get(id)
        if (disposed || version !== pollVersion || job.value?.id !== id) return
        error.value = null
        acceptJob(result)
        await refreshIfNeeded()
      } catch (e) {
        if (disposed || version !== pollVersion) return
        error.value = localAiReason(e)
        descriptor.value = null
        // A missing receipt is not evidence that the worker stopped. Leave the
        // known job for explicit refresh/cancel, without advancing the queue.
        if (batch.value) stopPoll()
        else schedulePoll()
      }
    }, 1000)
  }
  function acceptJob(result: LocalAiJobResponse): void {
    if (!sameJobScope() || !submittedSource || !result.id ||
      !sameSource(submittedSource, result.source_key) || result.workspace_id !== submittedSource.workspace_id ||
      (job.value && job.value.id !== result.id)) throw new Error('invalid_result')
    job.value = result
    if (result.state === 'applied' && onJobSource.value && jobLesions.value) {
      receiptDisplayCurrent.value = descriptorFrame === target.value?.displayFrame
      appliedReport.value = result
    }
    if (result.state === 'applied' && jobLesions.value) selectedLesion.value ??= jobLesions.value[0]?.mask_id ?? null
    if (result.state === 'discarded' || result.state === 'cancelled' || result.state === 'failed') clearReview()
    clearTimeout(expiryTimer)
    now.value = Date.now()
    if (result.state === 'ready' && result.expires_at != null) {
      expiryTimer = setTimeout(() => { now.value = Date.now() }, Math.min(2147483647, Math.max(0, result.expires_at * 1000 - Date.now())))
    }
    if (terminal.has(result.state)) cancelPending.value = false
    if (result.error && (!cleanupErrors.has(result.error) || result.cleanup_state !== 'clear')) error.value = localAiReason(result.error)
    schedulePoll()
  }
  function preflightBlocked(): boolean {
    return !!api.probing?.value || startInFlight || startUncertain.value ||
      (sameJobScope() && (cancelPending.value || cleanupBlocked.value ||
        (hasPendingJob.value && job.value?.state !== 'ready')))
  }
  async function refreshIfNeeded(): Promise<void> {
    if (prepared && job.value && sameJobScope() && !preparing.value &&
      (refreshDeferred || !descriptor.value) && !preflightBlocked()) await refresh()
  }
  async function refresh(): Promise<void> {
    if (disposed || !ctAiEnabled.value) return
    prepared = true
    if (preflightBlocked()) {
      refreshDeferred = true
      // Reopening after opt-out resumes the known job's withdrawal receipt.
      if (retiring?.withdrawnJobId && sameSession(retiring)) await checkRetirement(retiring)
      if (job.value && timer === undefined) schedulePoll()
      return
    }
    refreshDeferred = false
    const sequence = ++preparation; const key = identity.value; const t = target.value; const scope = api.scope?.()
    const frame = t?.displayFrame
    const current = () => !disposed && sequence === preparation && key === identity.value && scope === api.scope?.()
    descriptor.value = null; capabilities.value = null; preparationError.value = null; preparing.value = true
    error.value = collectionRejected ? 'collection-revision-conflict' : null
    try {
      const caps = await api.capabilities()
      if (!current()) return
      capabilities.value = caps
      if (job.value && timer === undefined) schedulePoll()
      if (!t?.confirmed || !caps.model_ready) return
      const result = await api.target(t.viewId)
      if (!current()) return
      preparedScope = scope
      descriptorFrame = frame
      descriptor.value = result
      receiptDisplayCurrent.value = target.value?.displayFrame === frame
      appliedReport.value = job.value?.state === 'applied' && jobLesions.value && onJobSource.value ? job.value : null
      if (needsRenalJobRefresh && onJobSource.value && job.value?.state === 'ready') {
        const previous = job.value, command = operation
        const fresh = await api.get(previous.id)
        if (disposed || sequence !== preparation || command !== operation || previous !== job.value || !sameJobScope()) return
        acceptJob(fresh)
        needsRenalJobRefresh = false
      }
      if (collectionRejected && job.value && sameJobScope() && sameJobPhase() &&
        result.eligible && result.source_key && sameSource(job.value.source_key, result.source_key)) {
        resultCollectionRevision = result.collection_revision
      }
    } catch (e) {
      if (!disposed && sequence === preparation && key === identity.value) preparationError.value = localAiReason(e)
    } finally {
      if (!disposed && sequence === preparation) preparing.value = false
    }
  }
  watch(ctAiEnabled, enabled => {
    if (enabled) return
    clearTimeout(retirementTimer)
    preparation++; operation++; stopPoll(); clearTimeout(expiryTimer)
    prepared = false; refreshDeferred = false; preparing.value = false; working.value = false
    retireAdmission()
    if (job.value?.state !== 'applied') { job.value = null; if (!retiring) startCommand = null }
    startInFlight = false; startUncertain.value = !!retiring; cancelPending.value = false
    applyUncertain.value = false; applyCommand = null; resultCollectionRevision = null; collectionRejected = false
    needsRenalJobRefresh = false; descriptor.value = null; capabilities.value = null
    preparationError.value = null; error.value = null
  }, { flush:'sync' })
  watch(identity, () => {
    receiptDisplayCurrent.value = false
    preparation++; descriptor.value = null; preparing.value = false
    if (prepared) void refresh()
  }, { flush: 'sync' })
  watch([() => target.value?.viewId, () => target.value?.seriesId, () => target.value?.phaseId,
    () => target.value?.fourDSourceSeriesId, displayStablePhaseKey],
    () => { appliedReport.value = null }, {flush:'sync'})
  watch(() => target.value?.displayFrame, () => { receiptDisplayCurrent.value = false }, {flush:'sync'})
  watch([() => api.authority?.value, () => api.scope?.()], () => {
    resetArchive()
    appliedReport.value = null
    clearReview()
    if (jobAnalysisKind.value === 'renal_cysts' && job.value) {
      needsRenalJobRefresh = job.value.state === 'ready'
      job.value = { ...job.value, result_summary:null }
    }
    if (startInFlight) startUncertain.value = true
    preparation++; operation++; stopPoll(); working.value = false; preparing.value = false
    capabilities.value = null; descriptor.value = null; error.value = 'local_ai_unavailable'
  }, { flush: 'sync' })
  if (api.readiness) watch(api.readiness, () => {
    preparation++; preparing.value = false; capabilities.value = null; descriptor.value = null; error.value = 'not_probed'
    if (prepared && api.probing?.value === false) void refresh()
  }, { flush: 'sync' })

  async function start(): Promise<void> {
    if (canStart.value) await startPrepared(crypto.randomUUID())
  }
  async function startPrepared(submissionId: string): Promise<void> {
    if (!canSubmit.value || preparedScope !== api.scope?.() || !target.value || !descriptor.value?.source_key || !capabilities.value) return
    const key = descriptor.value.source_key
    const run = snapshotAppliedRun()
    if (run && job.value) {
      const entry = {source:{...job.value.source_key}, phase:jobDisplayPhase, group:jobDisplayGroup,
        stablePhaseKey:jobStablePhaseKey, registration:jobRegistration, scope:jobScope, run}
      archive.value = [entry, ...archive.value.filter(previous => previous.run.id !== run.id)].slice(0,32)
    }
    appliedAt.value = null
    appliedReport.value = null
    submittedSource = key
    needsRenalJobRefresh = false
    clearReview()
    startCommand = { view_id: target.value.viewId, series_id: key.series_id, phase_id: key.phase_id,
      ...(analysisKind.value === 'renal_cysts' ? { analysis_kind:'renal_cysts' } : {}),
      data_revision: key.data_revision, organs: [...requestedOrgans.value], device: device.value, config_generation: capabilities.value.config_generation,
      submission_id: submissionId, submission_epoch: descriptor.value.submission_epoch }
    resultCollectionRevision = descriptor.value.collection_revision
    jobScope = api.scope?.()
    jobDisplayPhase = target.value.phaseId
    jobDisplayGroup = target.value.fourDSourceSeriesId
    jobStablePhaseKey = displayStablePhaseKey.value
    jobRegistration = target.value.registration
    applyCommand = null; applyUncertain.value = false; collectionRejected = false; job.value = null; stopPoll()
    await submitStart(false)
  }
  async function recoverStart(): Promise<void> {
    if (batch.value || !canRecoverStart.value || !startCommand) return
    const owner = retiring
    if (owner) {
      if (sameSession(owner)) {
        const confirmed = await checkRetirement(owner)
        if (confirmed || error.value !== 'workspace-released') return
      }
      {
        // Never replay the cancelled submission into another grant. A fresh
        // protected preflight can prove the old epoch fenced and cleanup clear.
        const t = target.value, scope = api.scope?.(), authority = api.authority?.value
        if (!t?.confirmed) return
        try {
          const fresh = await api.target(t.viewId)
          if (disposed || !ctAiEnabled.value || retiring !== owner || scope !== api.scope?.() ||
              authority !== api.authority?.value || !fresh.eligible || !fresh.submission_epoch ||
              fresh.source_key?.workspace_id !== owner.source.workspace_id) return
          if (fresh.submission_epoch !== owner.command.submission_epoch) {
            if (fresh.withdrawal_idle === true) await finishRetirement()
            return
          }
          if (scope !== owner.scope) return
          owner.authority = authority
        } catch { return }
      }
      await checkRetirement(owner)
      return
    }
    await submitStart(true)
  }
  async function submitStart(recovering: boolean): Promise<void> {
    if (!ctAiEnabled.value || !startCommand || !submittedSource || !sameJobScope()) return
    const owner: Admission = { scope: jobScope, authority: api.authority?.value, source: submittedSource,
      command:startCommand, retired:false, cancelRequested:false,
      tracked:!!api.withdrawReceipt && (typeof descriptor.value?.withdrawal_idle === 'boolean' || !!batch.value) }
    admission = owner
    const sequence = ++operation
    startInFlight = true; working.value = true; error.value = null
    try {
      const result = await api.start(owner.command)
      if (owner.retired) {
        if (retiring === owner && sameSession(owner) && result.id && result.workspace_id === owner.source.workspace_id &&
          sameSource(result.source_key,owner.source)) owner.withdrawnJobId ??= result.id
        if (!await owner.withdrawal) await cancelRetired(owner,result)
        return
      }
      // Target changes do not orphan a job that was admitted for the old source.
      if (!disposed && sequence === operation) {
        startUncertain.value = false
        acceptJob(result)
        if (recovering && result.state === 'ready') refreshDeferred = true
      }
    } catch (e) {
      if (!disposed && sequence === operation) {
        error.value = localAiReason(e); descriptor.value = null
        // Once uncertain, only an authoritative job response reconciles ownership.
        startUncertain.value = recovering || ['invalid_result', 'local_ai_request_failed', 'local_ai_unavailable'].includes(error.value)
      }
    } finally {
      if (sequence === operation) {
        startInFlight = false
        if (!disposed) { working.value = false; await refreshIfNeeded() }
      }
    }
  }
  async function jobAction(action: 'cancel' | 'discard'): Promise<void> {
    if (!ctAiEnabled.value || disposed || working.value || !job.value || !admission || !sameSession(admission)) return
    const sequence = ++operation; const id = job.value.id; const owner = admission
    working.value = true; error.value = null; stopPoll()
    if (action === 'cancel') { cancelPending.value = true; owner.cancelRequested = true }
    try {
      const result = await api[action](id)
      if (!disposed && sequence === operation) acceptJob(result)
    } catch (e) {
      if (action === 'cancel') owner.cancelRequested = false
      if (!disposed && sequence === operation) { error.value = localAiReason(e); descriptor.value = null; schedulePoll() }
    } finally {
      if (!disposed && sequence === operation) { working.value = false; await refreshIfNeeded() }
    }
  }
  async function applyReady(): Promise<LocalAiApplyResponse | undefined> {
    if (!canApply.value || !sameJobScope() || !job.value || !target.value || resultCollectionRevision === null) return
    // An uncertain reply must retry this exact command, never a refreshed revision/key.
    applyCommand ??= { view_id: target.value.viewId, expected_source_revision: job.value.source_key.data_revision,
      expected_collection_revision: resultCollectionRevision, idempotency_key: crypto.randomUUID() }
    collectionRejected = false
    const sequence = ++operation; const current = job.value; const preparedDisplay = preparation
    working.value = true; error.value = null
    // Until resolved, expiry cannot invalidate an exact replay of possible publication.
    applyUncertain.value = true
    try {
      const result = await api.apply(current.id, applyCommand)
      if (disposed || sequence !== operation || current !== job.value) return
      const renal = jobAnalysisKind.value === 'renal_cysts'
      if (renal) {
        const lesions = jobLesions.value
        if (!sameJobScope() || !sameSource(current.source_key,result.source_key) || !lesions ||
          result.mask_ids.length !== lesions.length || !lesions.every(l => result.mask_ids.includes(l.mask_id))) throw new Error('invalid_result')
      }
      applyUncertain.value = false
      acceptJob({ ...current, state: 'applied', stage: 'applied', error: null, expires_at: null })
      if (renal && !disposed && sequence === operation) appliedAt.value ??= Date.now()
      // Publication belongs to the original job; a UI handoff also needs its original display.
      const handoff = jobAnalysisKind.value !== 'renal_cysts' || (onJobSource.value && preparation === preparedDisplay)
      // The receipt is authoritative even if preparing the next task fails or stalls.
      void refresh()
      return handoff ? result : undefined
    } catch (e) {
      if (!disposed && sequence === operation) {
        error.value = localAiReason(e)
        applyUncertain.value = ['local_ai_request_failed', 'local_ai_unavailable'].includes(error.value)
        if (error.value === 'collection-revision-conflict') {
          // Only a definitive rejection permits replacing an idempotent command.
          applyCommand = null; resultCollectionRevision = null; collectionRejected = true
          await refresh()
        }
      }
    } finally { if (!disposed && sequence === operation) working.value = false }
  }
  // Only the caller's own admission can be withdrawn.
  function interruptSubmission(id: string): void {
    const owner = admission
    if (!owner || owner.command.submission_id !== id || (!owner.tracked && !sameSession(owner))) return
    if (job.value) {
      if (!terminal.has(job.value.state) && !owner.cancelRequested) void jobAction('cancel')
      return
    }
    if (!startInFlight && !startUncertain.value) return
    retireAdmission()
    if (!owner.tracked) {
      ++operation; startInFlight = false; working.value = false; startUncertain.value = true
    }
  }

  async function runRenalBatchTask(source: SourceKeyResponse, signal: AbortSignal): Promise<string> {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
    if (disposed || queueBlock.value) throw new Error(queueBlock.value ?? 'local_ai_unavailable')
    const expected = {...source}, display = identity.value, scope = api.scope?.(), authority = api.authority?.value
    const id = crypto.randomUUID()
    let interrupted = false
    let resolve!: (jobId: string) => void, reject!: (error: Error) => void
    const done = new Promise<string>((ok, fail) => { resolve = ok; reject = fail })
    function contextError() {
      if (!ctAiEnabled.value) return 'ct-ai-disabled'
      if (disposed || scope !== api.scope?.() || authority !== api.authority?.value) return 'local_ai_unavailable'
      if (display !== identity.value || target.value?.editing || target.value?.seriesId !== expected.series_id ||
          matchesReportFrame?.(expected,target.value) === false) return 'source-not-current'
      return null
    }
    const task = {
      source: expected,
      interrupt(code: string) {
        if (batch.value !== task || interrupted) return
        interrupted = true
        interruptSubmission(id)
        reject(code === 'aborted' ? new DOMException('Aborted', 'AbortError') : new Error(code))
      },
      inspect() {
        if (batch.value !== task || interrupted) return
        const mismatch = contextError()
        if (mismatch) return task.interrupt(mismatch)
        if (startCommand?.submission_id !== id || working.value || preparing.value) return
        if (startUncertain.value) return reject(new Error('start-uncertain'))
        const result = job.value
        if (cleanupBlocked.value) return reject(new Error('cleanup-pending'))
        if (result && !terminal.has(result.state) && !descriptor.value && error.value)
          return reject(new Error('local_ai_request_failed'))
        if (!result || terminal.has(result.state) || cancelPending.value)
          return reject(new Error(error.value ?? 'job-not-ready'))
        if (descriptor.value && (!descriptor.value.source_key || !sameSource(expected,descriptor.value.source_key)))
          return task.interrupt('source-not-current')
        if (result.state !== 'ready') return
        if (!onJobSource.value || expired.value || error.value || !jobLesions.value)
          return reject(new Error(reason.value ?? 'invalid_result'))
        resolve(result.id)
      }
    }
    const abort = () => task.interrupt('aborted')
    signal.addEventListener('abort', abort, {once:true})
    batch.value = task
    const prepareAndStart = async () => {
      await refresh()
      if (batch.value !== task || interrupted || signal.aborted) return
      const mismatch = contextError()
      if (mismatch) throw new Error(mismatch)
      if (preparationError.value) throw new Error(preparationError.value)
      if (!capabilities.value) throw new Error('local_ai_unavailable')
      if (!capabilities.value.model_ready) throw new Error(localAiReason(capabilities.value.reason ?? 'not_probed'))
      if (!descriptor.value?.eligible || !descriptor.value.source_key || !sameSource(expected, descriptor.value.source_key))
        throw new Error('source-not-current')
      if (api.withdrawReceipt && typeof descriptor.value.withdrawal_idle !== 'boolean') throw new Error('incompatible_api')
      analysisKind.value = 'renal_cysts'
      if (!canSubmit.value || preparedScope !== scope) throw new Error(reason.value ?? 'local_ai_unavailable')
      await startPrepared(id)
      task.inspect()
    }
    try {
      const mismatch = contextError()
      if (mismatch) task.interrupt(mismatch)
      else if (!interrupted) void prepareAndStart().catch(reject)
      const jobId = await done
      const changed = contextError()
      if (signal.aborted || changed) throw new Error(changed ?? 'cancel-pending')
      return jobId
    } finally {
      signal.removeEventListener('abort', abort)
      batch.value = null
    }
  }
  watch([identity, () => target.value?.editing, ctAiEnabled, () => api.authority?.value, () => api.scope?.()],
    () => batch.value?.inspect(), {flush:'sync'})
  watch(() => batch.value && target.value && matchesReportFrame?.(batch.value.source,target.value),
    proof => { if (proof === false) batch.value?.interrupt('source-not-current') }, {flush:'sync'})
  watch([job, descriptor, working, preparing, error, cancelPending], () => batch.value?.inspect(), {flush:'post'})
  onScopeDispose(() => {
    resetArchive()
    batch.value?.interrupt('local_ai_unavailable')
    clearTimeout(retirementTimer)
    appliedReport.value = null
    retireAdmission()
    disposed = true; preparation++; operation++; stopPoll(); clearTimeout(expiryTimer); clearReview()
    if (jobAnalysisKind.value === 'renal_cysts') job.value = null
  })
  return { capabilities, descriptor, job:visibleJob, analysisKind, jobAnalysisKind, renalLesions, archivedRenalRuns, exportableRenalRuns, selectedRenalMaskId,
    hasCurrentRenalReport, reportFrameProof, selectRenalLesion, reviewRenalLesion, renalReviewStatus, selectedOrgans, device, error, preparationError, reason, preparing, working,
    cancelPending, startUncertain, canRecoverStart, canStart, canApply, canQueueRenal, runRenalBatchTask, refresh, start, recoverStart,
    cancel: () => jobAction('cancel'), discard: () => jobAction('discard'), applyReady }
}
