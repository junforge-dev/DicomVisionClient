import { isLocalAiOrigin, type LocalAiDesktopBridge, type LocalAiSessionAccess } from '@shared/localAi'
import { getBackendOrigin, onApiBaseURLChange } from './apiBase'
import { getWorkspaceId, onWorkspaceIdRotation, workspaceHeaders } from './workspaceIdentity'
import { readonly, shallowRef, watch, type Ref } from 'vue'
import { ctAiEnabled } from '../composables/ui/ctAiPreference'
import type { LocalAiCapabilitiesResponse, LocalAiTargetResponse, LocalAiStartRequest, LocalAiJobResponse, LocalAiApplyRequest, LocalAiApplyResponse, LocalAiWithdrawalReceipt } from '@shared/generated/backendApi'
import type { MaskPlaneReference, MaskDescriptorResponse, MaskListResponse, MaskSliceRequest, MaskSliceResponse, MaskStyleRequest, MaskCommandResponse } from '@shared/generated/backendApi'
import type { EditTargetRequest, MaskEditRequest, RadiomicsReport, RadiomicsRuntimeResponse } from '@shared/generated/backendApi'
import type { MaskArchiveExportRequest, MaskArchiveImportResponse } from '@shared/generated/backendApi'
import type { NoduleDetectionReport, NoduleDetectionRequest, NoduleMaskRequest, NoduleMaskResponse, NoduleRuntimeResponse, StrokeRequest } from '@shared/generated/backendApi'

let access: LocalAiSessionAccess | null = null
let revision = 0
const accessRevision = shallowRef(0)
const readinessRevision = shallowRef(0)
const probing = shallowRef(false)
let probeSequence = 0
let backendEpoch = 0
const ctRequests = new Set<AbortController>()
export const MAX_MASK_ARCHIVE_BYTES = 66 * 1024 * 1024
const OCTET_STREAM = 'application/octet-stream'
function abortCtRequests(reason: string): void {
  for (const request of ctRequests) request.abort(reason)
}
watch(ctAiEnabled, enabled => { if (!enabled) abortCtRequests('ct-ai-disabled') }, { flush: 'sync' })

function requireCtAi(): void {
  if (!ctAiEnabled.value) throw new Error('ct-ai-disabled')
}

async function withCtRequest<T>(run: (signal: AbortSignal) => Promise<T>, owner?: AbortSignal): Promise<T> {
  requireCtAi()
  if (owner?.aborted) throw new Error('local_ai_unavailable')
  const controller = new AbortController()
  const abort = () => controller.abort('local_ai_unavailable')
  ctRequests.add(controller)
  owner?.addEventListener('abort', abort, { once: true })
  try {
    const result = await run(controller.signal)
    if (!controller.signal.aborted) return result
    throw new Error('local_ai_unavailable')
  } catch (error) {
    if (controller.signal.reason === 'ct-ai-disabled') throw new Error('ct-ai-disabled')
    throw error
  } finally {
    ctRequests.delete(controller)
    owner?.removeEventListener('abort', abort)
  }
}

export const LOCAL_AI_REASONS = new Set([
  'local_ai_unavailable', 'local_ai_request_failed', 'local_ai_busy', 'local_ai_cleanup_failed',
  'local_ai_not_ready', 'local_ai_stale_configuration', 'local_ai_probe_failed', 'local_ai_probe_cancelled',
  'not_probed', 'not-configured', 'runtime-unavailable', 'model-unavailable', 'unsupported-target',
  'unsupported-modality', 'source-not-current', 'source-changed', 'target-mismatch', 'phase-mismatch',
  'phase-required', 'source-unavailable', 'non-hu', 'invalid-calibration', 'unsupported-derived-ct',
  'unsupported-multiframe', 'unsupported-sop-class', 'invalid-geometry', 'missing-geometry',
  'non-orthogonal-grid', 'sheared-grid', 'irregular-spacing', 'duplicate-position', 'not-volume',
  'source-voxel-limit', 'cleanup-pending', 'cleanup-failed', 'result-expired', 'job-not-found',
  'job-not-ready', 'job-failed', 'device-unavailable', 'invalid-organs', 'workspace-released',
  'revision-conflict', 'collection-revision-conflict', 'idempotency-conflict', 'unconfirmed-target',
  'editing', 'select-organs', 'preparing', 'pending-result', 'cancel-pending'
  , 'python_unavailable', 'model_unavailable', 'runtime_unavailable', 'busy', 'probe_timeout',
  'probe_failed', 'invalid_protocol', 'incompatible_api', 'device_unavailable', 'invalid_organs',
  'network_disabled', 'inference_failed', 'invalid_result', 'out_of_memory', 'worker_timeout',
  'invalid_manifest', 'job-retention-limit', 'result-retention-limit', 'start-uncertain',
  'mask-plane-unconfirmed', 'mask-not-current', 'mask-slice-limit', 'projection-unsupported', 'history-empty',
  'invalid-stroke', 'invalid-stroke-plane', 'stroke-path-limit', 'stroke-voxel-limit', 'nodule-history-limit', 'mask-plane-stale',
  'mask-revision-conflict', 'nodule-runtime-unavailable', 'nodule-worker-failed', 'nodule-invalid-result', 'nodule-volume-limit', 'nodule-invalid-hu', 'radiomics-runtime-unavailable', 'radiomics-worker-failed',
  'radiomics-invalid-result', 'radiomics-requires-3d-mask', 'radiomics-invalid-hu',
  'radiomics-bin-limit', 'radiomics-crop-limit', 'radiomics-self-test-failed', 'radiomics-install-failed', 'totalseg-install-failed',
  'nodules-install-failed', 'nodule-self-test-failed', 'ct-ai-disabled',
  'mask-archive-invalid', 'mask-archive-too-large', 'mask-archive-source-mismatch', 'mask-archive-busy', 'invalid-mask-archive',
  'mask-archive-empty', 'mask-count-limit', 'mask-byte-limit', 'history-byte-limit',
  'unsupported-archive-encoding', 'invalid-content-length', 'archive-byte-limit', 'invalid-archive-target'
])

export function localAiReason(value: unknown): string {
  const code = value instanceof Error ? value.message : value
  return typeof code === 'string' && LOCAL_AI_REASONS.has(code) ? code : 'local_ai_request_failed'
}

export function setLocalAiSessionAccess(capability: string | null): void {
  abortCtRequests('local_ai_unavailable')
  access = null
  revision++
  try {
    if (capability === null) return
    const backendOrigin = getBackendOrigin()
    if (!isLocalAiOrigin(backendOrigin) || !/^[a-fA-F0-9]{64}$/.test(capability)) throw new Error('local_ai_unavailable')
    access = { backendOrigin, capability }
  } finally {
    // Synchronous consumers must see installed access, or its immediate revocation on failure.
    accessRevision.value = revision
  }
}

onApiBaseURLChange(() => { backendEpoch++; setLocalAiSessionAccess(null) })
onWorkspaceIdRotation(() => setLocalAiSessionAccess(null))
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => setLocalAiSessionAccess(null))

export async function connectLocalAiDesktop(
  bridge: LocalAiDesktopBridge,
  { preserveIfUnchanged = false } = {}
): Promise<void> {
  if (!preserveIfUnchanged) setLocalAiSessionAccess(null)
  const capturedRevision = revision
  const origin = getBackendOrigin()
  try {
    const result = await bridge.getSessionAccess()
    if (revision !== capturedRevision || result.backendOrigin !== origin || getBackendOrigin() !== origin) {
      throw new Error('local_ai_unavailable')
    }
    // Selecting the already active environment does not restart the service.
    // Keep review data only if the host confirms the exact same session.
    if (preserveIfUnchanged && access?.backendOrigin === origin && access.capability === result.capability) return
    setLocalAiSessionAccess(result.capability)
  } catch (error) {
    if (revision === capturedRevision && access) setLocalAiSessionAccess(null)
    throw error
  }
}

type LocalAiPath = 'capabilities' | 'probe' | 'radiomics/probe' | 'nodules/probe' | 'jobs' | 'submissions/withdraw' | 'submissions/withdraw?receipt=true' | `targets/${string}` | `jobs/${string}`
async function requestLocalAi<T>(path: LocalAiPath, method: 'GET' | 'POST', body?: LocalAiStartRequest | LocalAiApplyRequest): Promise<T> {
  return requestProtected(`ai/${path}`, method, body)
}
type HistoryDirection = 'undo' | 'redo'
type MaskPath = `segmentation/${HistoryDirection}` | `segmentation/descriptor/${string}` | `segmentation/masks/${string}` | 'segmentation/slice' | 'segmentation/style' | 'segmentation/radiomics' | 'segmentation/nodules' | 'segmentation/nodules/mask' | 'segmentation/stroke'
type ArchivePath = 'segmentation/archive/export' | `segmentation/archive/import?${string}`
class ArchiveLimitError extends Error {}

async function readBounded(response: Response, limit: number, valid: () => boolean): Promise<Uint8Array> {
  if (Number(response.headers.get('Content-Length')) > limit) {
    void response.body?.cancel().catch(() => {})
    throw new ArchiveLimitError()
  }
  if (!response.body) throw new Error()
  const reader = response.body.getReader()
  // Grow by bytes, not number of chunks: tiny chunks cannot inflate bookkeeping.
  let buffer = new Uint8Array(0), size = 0
  try {
    for (;;) {
      if (!valid()) throw new Error()
      const {value, done} = await reader.read()
      if (!valid()) throw new Error()
      if (done) return size === buffer.length ? buffer : buffer.slice(0, size)
      const next = size + value.byteLength
      if (next > limit) throw new ArchiveLimitError()
      if (next > buffer.length) {
        const grown = new Uint8Array(Math.min(limit, Math.max(next, buffer.length * 2, 4096)))
        grown.set(buffer)
        buffer = grown
      }
      buffer.set(value, size)
      size = next
    }
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error
  } finally { reader.releaseLock() }
}

async function requestProtected<T>(path: `ai/${LocalAiPath}` | MaskPath | ArchivePath, method: 'GET' | 'POST',
  body?: LocalAiStartRequest | LocalAiApplyRequest | MaskSliceRequest | MaskStyleRequest | NoduleDetectionRequest | EditTargetRequest,
  signal?: AbortSignal, file?: Blob): Promise<T> {
  const exporting = path === 'segmentation/archive/export'
  const importing = path.startsWith('segmentation/archive/import?')
  const captured = access
  const capturedRevision = revision
  const workspace = getWorkspaceId()
  const valid = (): boolean => !signal?.aborted && captured !== null && access === captured && revision === capturedRevision &&
    captured.backendOrigin === getBackendOrigin() && isLocalAiOrigin(captured.backendOrigin) && getWorkspaceId() === workspace
  if (!valid() || !captured) throw new Error('local_ai_unavailable')
  if (file && file.size > MAX_MASK_ARCHIVE_BYTES) throw new Error('mask-archive-too-large')
  let response: Response
  try {
    response = await fetch(`${captured.backendOrigin}/api/v1/${path}`, {
      method, redirect: 'error', credentials: 'omit', cache: 'no-store',
      ...(signal ? { signal } : {}),
      headers: { 'X-DicomVision-AI-Capability': captured.capability, ...workspaceHeaders(workspace, captured.backendOrigin),
        ...(file || body ? { 'Content-Type': file ? OCTET_STREAM : 'application/json' } : {}) },
      body: file ?? (body && JSON.stringify(body))
    })
  } catch { throw new Error(valid() ? 'local_ai_request_failed' : 'local_ai_unavailable') }
  if (!valid()) throw new Error('local_ai_unavailable')
  if (response.redirected || (response.url && new URL(response.url).origin !== captured.backendOrigin)) {
    throw new Error('local_ai_request_failed')
  }
  if (response.status === 403) {
    setLocalAiSessionAccess(null)
    throw new Error('local_ai_unavailable')
  }
  let result: unknown
  try {
    if (exporting && response.ok) {
      if (response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== OCTET_STREAM) {
        void response.body?.cancel().catch(() => {})
        throw new Error()
      }
      result = await readBounded(response, MAX_MASK_ARCHIVE_BYTES, valid)
    } else if (exporting || importing) {
      const bytes = await readBounded(response, response.ok ? MAX_MASK_ARCHIVE_BYTES : 64 * 1024, valid)
      result = JSON.parse(new TextDecoder().decode(bytes))
    } else result = await response.json()
  } catch (error) {
    if (!valid()) throw new Error('local_ai_unavailable')
    throw new Error(response.ok && error instanceof ArchiveLimitError ? 'mask-archive-too-large' : 'local_ai_request_failed')
  }
  if (!valid()) throw new Error('local_ai_unavailable')
  if (!response.ok) {
    const detail = result && typeof result === 'object' && 'detail' in result ? result.detail : null
    throw new Error(localAiReason(detail))
  }
  return result as T
}

export const getLocalAiCapabilities = (): Promise<LocalAiCapabilitiesResponse> => requestLocalAi('capabilities', 'GET')
export const probeRadiomics = (): Promise<RadiomicsRuntimeResponse> => requestLocalAi('radiomics/probe', 'POST')
export async function probeNodules(): Promise<NoduleRuntimeResponse> {
  const report = await withCtRequest(signal => requestProtected<NoduleRuntimeResponse>('ai/nodules/probe', 'POST', undefined, signal))
  const isVersion = (v: unknown) => typeof v === 'string' && /^[0-9][0-9a-z.+_-]{0,63}$/i.test(v)
  if (report?.model !== 'lung_nodule_ct_detection' || report.bundle_version !== '0.6.10' ||
      !isVersion(report.torch_version) || !isVersion(report.monai_version) || !Array.isArray(report.devices) ||
      !report.devices.length || report.devices.length > 2 || !report.devices.every(d => d === 'cpu' || d === 'cuda') ||
      new Set(report.devices).size !== report.devices.length) throw new Error('nodule-invalid-result')
  const { model, bundle_version, torch_version, monai_version, devices } = report
  return { model, bundle_version, torch_version, monai_version, devices }
}
export const probeLocalAi = async (): Promise<LocalAiCapabilitiesResponse> => {
  requireCtAi()
  const sequence = ++probeSequence
  probing.value = true
  readinessRevision.value++
  try {
    const result = await withCtRequest(signal => requestProtected<LocalAiCapabilitiesResponse>('ai/probe', 'POST', undefined, signal))
    if (sequence === probeSequence) {
      probing.value = false
      readinessRevision.value++
    }
    return result
  } finally {
    if (sequence === probeSequence) probing.value = false
  }
}

export interface LocalAiApi {
  authority?: Readonly<Ref<number>>
  readiness?: Readonly<Ref<number>>
  probing?: Readonly<Ref<boolean>>
  scope?(): string
  capabilities(): Promise<LocalAiCapabilitiesResponse>
  target(viewId: string): Promise<LocalAiTargetResponse>
  start(payload: LocalAiStartRequest): Promise<LocalAiJobResponse>
  withdraw?(payload: LocalAiStartRequest): Promise<boolean>
  withdrawReceipt?(payload: LocalAiStartRequest): Promise<LocalAiWithdrawalReceipt>
  get(jobId: string): Promise<LocalAiJobResponse>
  cancel(jobId: string): Promise<LocalAiJobResponse>
  discard(jobId: string): Promise<LocalAiJobResponse>
  apply(jobId: string, payload: LocalAiApplyRequest): Promise<LocalAiApplyResponse>
}

export const localAiApi: LocalAiApi = {
  authority: readonly(accessRevision),
  readiness: readonly(readinessRevision),
  probing: readonly(probing),
  scope: () => JSON.stringify([backendEpoch, getBackendOrigin(), getWorkspaceId()]),
  capabilities: getLocalAiCapabilities,
  target: async viewId => { requireCtAi(); return requestLocalAi(`targets/${encodeURIComponent(viewId)}`, 'GET') },
  // The owner needs this receipt to cancel a job admitted just before opt-out.
  start: async payload => { requireCtAi(); return requestLocalAi('jobs', 'POST', payload) },
  withdraw: payload => requestLocalAi('submissions/withdraw', 'POST', payload),
  withdrawReceipt: payload => requestProtected('ai/submissions/withdraw?receipt=true', 'POST', payload, AbortSignal.timeout(10000)),
  get: id => requestLocalAi(`jobs/${encodeURIComponent(id)}`, 'GET'),
  cancel: id => requestLocalAi(`jobs/${encodeURIComponent(id)}/cancel`, 'POST'),
  discard: id => requestLocalAi(`jobs/${encodeURIComponent(id)}/discard`, 'POST'),
  apply: (id, payload) => requestLocalAi(`jobs/${encodeURIComponent(id)}/apply`, 'POST', payload)
}

export interface OrganMaskApi {
  authority: Readonly<Ref<number>>
  scope(): string
  descriptor(viewId: string, reference: MaskPlaneReference): Promise<MaskDescriptorResponse>
  moveHistory(direction: HistoryDirection, payload: EditTargetRequest): Promise<MaskCommandResponse>
  list(viewId: string, revision: string): Promise<MaskListResponse>
  sample(payload: MaskSliceRequest): Promise<MaskSliceResponse>
  style(payload: MaskStyleRequest): Promise<MaskCommandResponse>
  radiomics(payload: MaskEditRequest): Promise<RadiomicsReport>
  nodules(payload: NoduleDetectionRequest, signal?: AbortSignal): Promise<NoduleDetectionReport>
  candidateMask(payload: NoduleMaskRequest): Promise<NoduleMaskResponse>
  stroke(payload: StrokeRequest): Promise<MaskCommandResponse>
  exportArchive?(payload: MaskArchiveExportRequest, signal?: AbortSignal): Promise<Uint8Array>
  importArchive?(payload: EditTargetRequest, file: Blob, signal?: AbortSignal): Promise<MaskArchiveImportResponse>
}
export const organMaskApi: OrganMaskApi = {
  authority: readonly(accessRevision),
  scope: () => JSON.stringify([backendEpoch, getBackendOrigin(), getWorkspaceId()]),
  descriptor: (id, ref) => requestProtected(`segmentation/descriptor/${encodeURIComponent(id)}?${new URLSearchParams({
    confirmation_id: ref.confirmationId, frame_id: ref.frameId, expected_geometry_revision: String(ref.geometryRevision)
  })}`, 'GET'),
  list: (id, revision) => requestProtected(`segmentation/masks/${encodeURIComponent(id)}?expected_source_revision=${encodeURIComponent(revision)}`, 'GET'),
  sample: payload => requestProtected('segmentation/slice', 'POST', payload),
  style: payload => requestProtected('segmentation/style', 'POST', payload),
  moveHistory: (direction, payload) => requestProtected(`segmentation/${direction}`, 'POST', payload),
  radiomics: payload => requestProtected('segmentation/radiomics', 'POST', payload),
  nodules: (payload, owner) => withCtRequest(signal => requestProtected('segmentation/nodules', 'POST', payload, signal), owner),
  candidateMask: payload => requestProtected('segmentation/nodules/mask', 'POST', payload),
  stroke: payload => requestProtected('segmentation/stroke', 'POST', payload),
  exportArchive: (payload, signal) => requestProtected('segmentation/archive/export', 'POST', payload, signal),
  importArchive: (payload, file, signal) => requestProtected(`segmentation/archive/import?${new URLSearchParams({
    target: JSON.stringify(payload)
  })}`, 'POST', undefined, signal, file)
}
