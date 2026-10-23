import { computed, onScopeDispose, ref, shallowRef, watch, type Ref, type InjectionKey } from 'vue'
import type { LocalAiApplyRequest, LocalAiApplyResponse, LocalAiCapabilitiesResponse, LocalAiJobResponse, LocalAiStartRequest, LocalAiTargetResponse, SourceKeyResponse } from '@shared/generated/backendApi'
import { localAiApi, localAiReason, type LocalAiApi } from '../../services/localAi'

// Display confirmation is client state; data_revision comes only from protected preflight.
export interface LocalAiTarget {
  viewId: string
  seriesId: string
  // Confirmed display phase key, not the API's registered source phase_id.
  phaseId: string | null
  confirmed: boolean
  editing: boolean
}
export const LOCAL_AI_TARGET: InjectionKey<Readonly<Ref<LocalAiTarget | null>>> = Symbol('local-ai-target')

const terminal = new Set<LocalAiJobResponse['state']>(['applied', 'cancelled', 'failed', 'discarded'])
const sameSource = (a: SourceKeyResponse, b: SourceKeyResponse): boolean =>
  a.workspace_id === b.workspace_id && a.series_id === b.series_id && a.phase_id === b.phase_id && a.data_revision === b.data_revision

export function useLocalAi({ target, api = localAiApi }: { target: Readonly<Ref<LocalAiTarget | null>>; api?: LocalAiApi }) {
  const capabilities = shallowRef<LocalAiCapabilitiesResponse | null>(null)
  const descriptor = shallowRef<LocalAiTargetResponse | null>(null)
  const job = shallowRef<LocalAiJobResponse | null>(null)
  const selectedOrgans = ref(['liver', 'spleen', 'kidney_left', 'kidney_right'])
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
  let jobDisplayPhase: string | null = null
  let startInFlight = false
  let startCommand: LocalAiStartRequest | null = null
  let applyCommand: LocalAiApplyRequest | null = null
  let resultCollectionRevision: number | null = null
  let collectionRejected = false

  const identity = computed(() => JSON.stringify([target.value?.viewId, target.value?.seriesId, target.value?.phaseId, target.value?.confirmed]))
  const matchesTarget = computed(() => {
    const t = target.value; const s = descriptor.value?.source_key
    return !!(t?.confirmed && s && descriptor.value?.eligible && t.seriesId === s.series_id)
  })
  const hasPendingJob = computed(() => !!job.value && !terminal.has(job.value.state))
  const expired = computed(() => job.value?.state === 'ready' && job.value.expires_at != null && job.value.expires_at * 1000 <= now.value)
  const sameJobScope = (): boolean => !api.scope || jobScope === api.scope()
  const cleanupErrors = new Set(['cleanup-failed', 'cleanup-pending', 'local_ai_cleanup_failed'])
  const cleanupBlocked = computed(() => !!job.value && (job.value.cleanup_state === 'pending' ||
    job.value.cleanup_state === 'quarantined' || (!job.value.cleanup_state && cleanupErrors.has(job.value.error ?? ''))))
  const reason = computed(() => {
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
    if (hasPendingJob.value) return 'pending-result'
    if (!selectedOrgans.value.length || selectedOrgans.value.some(o => !capabilities.value?.organs.includes(o))) return 'select-organs'
    return null
  })
  const canStart = computed(() => !disposed && !working.value && reason.value === null)
  const canRecoverStart = computed(() => !disposed && !working.value && startUncertain.value && sameJobScope())
  const canApply = computed(() => !disposed && !working.value && !preparing.value && !cancelPending.value &&
    resultCollectionRevision !== null &&
    job.value?.state === 'ready' && sameJobScope() && matchesTarget.value && target.value?.phaseId === jobDisplayPhase && !target.value?.editing &&
    !!descriptor.value?.source_key && sameSource(job.value.source_key, descriptor.value.source_key) &&
    (!expired.value || (applyUncertain.value && applyCommand !== null)))

  function stopPoll(): void { pollVersion++; clearTimeout(timer); timer = undefined }
  function schedulePoll(): void {
    stopPoll()
    if (disposed || !job.value || !sameJobScope() || terminal.has(job.value.state) || (job.value.state === 'ready' && !cancelPending.value)) return
    const version = pollVersion; const id = job.value.id
    timer = setTimeout(async () => {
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
        schedulePoll()
      }
    }, 1000)
  }
  function acceptJob(result: LocalAiJobResponse): void {
    job.value = result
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
    if (disposed) return
    prepared = true
    if (preflightBlocked()) {
      refreshDeferred = true
      if (job.value && timer === undefined) schedulePoll()
      return
    }
    refreshDeferred = false
    const sequence = ++preparation; const key = identity.value; const t = target.value
    descriptor.value = null; capabilities.value = null; preparationError.value = null; preparing.value = true
    error.value = collectionRejected ? 'collection-revision-conflict' : null
    try {
      const caps = await api.capabilities()
      if (disposed || sequence !== preparation || key !== identity.value) return
      capabilities.value = caps
      if (job.value && timer === undefined) schedulePoll()
      if (!t?.confirmed || !caps.model_ready) return
      const result = await api.target(t.viewId)
      if (disposed || sequence !== preparation || key !== identity.value) return
      descriptor.value = result
      if (collectionRejected && job.value && sameJobScope() && t.phaseId === jobDisplayPhase &&
        result.eligible && result.source_key && sameSource(job.value.source_key, result.source_key)) {
        resultCollectionRevision = result.collection_revision
      }
    } catch (e) {
      if (!disposed && sequence === preparation && key === identity.value) preparationError.value = localAiReason(e)
    } finally {
      if (!disposed && sequence === preparation) preparing.value = false
    }
  }
  watch(identity, () => {
    preparation++; descriptor.value = null; preparing.value = false
    if (prepared) void refresh()
  }, { flush: 'sync' })
  if (api.authority) watch(api.authority, () => {
    if (startInFlight) startUncertain.value = true
    preparation++; operation++; stopPoll(); working.value = false; preparing.value = false
    capabilities.value = null; descriptor.value = null; error.value = 'local_ai_unavailable'
  }, { flush: 'sync' })
  if (api.readiness) watch(api.readiness, () => {
    preparation++; preparing.value = false; capabilities.value = null; descriptor.value = null; error.value = 'not_probed'
    if (prepared && api.probing?.value === false) void refresh()
  }, { flush: 'sync' })

  async function start(): Promise<void> {
    if (!canStart.value || !target.value || !descriptor.value?.source_key || !capabilities.value) return
    const key = descriptor.value.source_key
    startCommand = { view_id: target.value.viewId, series_id: key.series_id, phase_id: key.phase_id,
      data_revision: key.data_revision, organs: [...selectedOrgans.value], device: device.value, config_generation: capabilities.value.config_generation,
      submission_id: crypto.randomUUID(), submission_epoch: descriptor.value.submission_epoch }
    resultCollectionRevision = descriptor.value.collection_revision
    jobScope = api.scope?.()
    jobDisplayPhase = target.value.phaseId
    applyCommand = null; applyUncertain.value = false; collectionRejected = false; job.value = null; stopPoll()
    await submitStart(false)
  }
  async function recoverStart(): Promise<void> {
    if (!canRecoverStart.value || !startCommand) return
    await submitStart(true)
  }
  async function submitStart(recovering: boolean): Promise<void> {
    if (!startCommand) return
    const sequence = ++operation
    startInFlight = true; working.value = true; error.value = null
    try {
      const result = await api.start(startCommand)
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
        startUncertain.value = recovering || ['local_ai_request_failed', 'local_ai_unavailable'].includes(error.value)
      }
    } finally {
      if (sequence === operation) {
        startInFlight = false
        if (!disposed) { working.value = false; await refreshIfNeeded() }
      }
    }
  }
  async function jobAction(action: 'cancel' | 'discard'): Promise<void> {
    if (disposed || working.value || !job.value || !sameJobScope()) return
    const sequence = ++operation; const id = job.value.id
    working.value = true; error.value = null; stopPoll()
    if (action === 'cancel') cancelPending.value = true
    try {
      const result = await api[action](id)
      if (!disposed && sequence === operation) acceptJob(result)
    } catch (e) {
      if (!disposed && sequence === operation) { error.value = localAiReason(e); descriptor.value = null; schedulePoll() }
    } finally {
      if (!disposed && sequence === operation) { working.value = false; await refreshIfNeeded() }
    }
  }
  async function applyReady(): Promise<LocalAiApplyResponse | undefined> {
    if (!canApply.value || !job.value || !target.value || resultCollectionRevision === null) return
    // An uncertain reply must retry this exact command, never a refreshed revision/key.
    applyCommand ??= { view_id: target.value.viewId, expected_source_revision: job.value.source_key.data_revision,
      expected_collection_revision: resultCollectionRevision, idempotency_key: crypto.randomUUID() }
    collectionRejected = false
    const sequence = ++operation; const current = job.value
    working.value = true; error.value = null
    // Until resolved, expiry cannot invalidate an exact replay of possible publication.
    applyUncertain.value = true
    try {
      const result = await api.apply(current.id, applyCommand)
      if (disposed || sequence !== operation) return
      applyUncertain.value = false
      acceptJob({ ...current, state: 'applied', stage: 'applied', error: null, expires_at: null })
      // The receipt is authoritative even if preparing the next task fails or stalls.
      void refresh()
      return result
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
  onScopeDispose(() => { disposed = true; preparation++; operation++; stopPoll(); clearTimeout(expiryTimer) })
  return { capabilities, descriptor, job, selectedOrgans, device, error, preparationError, reason, preparing, working,
    cancelPending, startUncertain, canRecoverStart, canStart, canApply, refresh, start, recoverStart,
    cancel: () => jobAction('cancel'), discard: () => jobAction('discard'), applyReady }
}
