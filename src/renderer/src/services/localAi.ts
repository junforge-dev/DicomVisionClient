import { isLocalAiOrigin, type LocalAiDesktopBridge, type LocalAiSessionAccess } from '@shared/localAi'
import { getBackendOrigin, onApiBaseURLChange } from './apiBase'
import { getWorkspaceId, WORKSPACE_HEADER } from './workspaceIdentity'
import { readonly, shallowRef, type Ref } from 'vue'
import type { LocalAiCapabilitiesResponse, LocalAiTargetResponse, LocalAiStartRequest, LocalAiJobResponse, LocalAiApplyRequest, LocalAiApplyResponse } from '@shared/generated/backendApi'
import type { MaskPlaneReference, MaskDescriptorResponse, MaskListResponse, MaskSliceRequest, MaskSliceResponse, MaskStyleRequest, MaskCommandResponse } from '@shared/generated/backendApi'

let access: LocalAiSessionAccess | null = null
let revision = 0
const accessRevision = shallowRef(0)
const readinessRevision = shallowRef(0)
const probing = shallowRef(false)
let probeSequence = 0
let backendEpoch = 0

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
  'mask-plane-unconfirmed', 'mask-not-current', 'mask-slice-limit', 'projection-unsupported'
])

export function localAiReason(value: unknown): string {
  const code = value instanceof Error ? value.message : value
  return typeof code === 'string' && LOCAL_AI_REASONS.has(code) ? code : 'local_ai_request_failed'
}

export function setLocalAiSessionAccess(capability: string | null): void {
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
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => setLocalAiSessionAccess(null))

export async function connectLocalAiDesktop(bridge: LocalAiDesktopBridge): Promise<void> {
  setLocalAiSessionAccess(null)
  const capturedRevision = revision
  const origin = getBackendOrigin()
  const result = await bridge.getSessionAccess()
  if (revision !== capturedRevision || result.backendOrigin !== origin || getBackendOrigin() !== origin) {
    throw new Error('local_ai_unavailable')
  }
  setLocalAiSessionAccess(result.capability)
}

type LocalAiPath = 'capabilities' | 'probe' | 'jobs' | `targets/${string}` | `jobs/${string}`
async function requestLocalAi<T>(path: LocalAiPath, method: 'GET' | 'POST', body?: LocalAiStartRequest | LocalAiApplyRequest): Promise<T> {
  return requestProtected(`ai/${path}`, method, body)
}
type MaskPath = `segmentation/descriptor/${string}` | `segmentation/masks/${string}` | 'segmentation/slice' | 'segmentation/style'
async function requestProtected<T>(path: `ai/${LocalAiPath}` | MaskPath, method: 'GET' | 'POST', body?: LocalAiStartRequest | LocalAiApplyRequest | MaskSliceRequest | MaskStyleRequest): Promise<T> {
  const captured = access
  const capturedRevision = revision
  const workspace = getWorkspaceId()
  const valid = (): boolean => captured !== null && access === captured && revision === capturedRevision &&
    captured.backendOrigin === getBackendOrigin() && isLocalAiOrigin(captured.backendOrigin) && getWorkspaceId() === workspace
  if (!valid() || !captured) throw new Error('local_ai_unavailable')
  let response: Response
  try {
    response = await fetch(`${captured.backendOrigin}/api/v1/${path}`, {
      method, redirect: 'error', credentials: 'omit', cache: 'no-store',
      headers: { 'X-DicomVision-AI-Capability': captured.capability, [WORKSPACE_HEADER]: workspace, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    })
  } catch { throw new Error('local_ai_request_failed') }
  if (!valid()) throw new Error('local_ai_unavailable')
  if (response.redirected || (response.url && new URL(response.url).origin !== captured.backendOrigin)) {
    throw new Error('local_ai_request_failed')
  }
  if (response.status === 403) {
    setLocalAiSessionAccess(null)
    throw new Error('local_ai_unavailable')
  }
  let result: unknown
  try { result = await response.json() } catch { throw new Error('local_ai_request_failed') }
  if (!valid()) throw new Error('local_ai_unavailable')
  if (!response.ok) {
    const detail = result && typeof result === 'object' && 'detail' in result ? result.detail : null
    throw new Error(localAiReason(detail))
  }
  return result as T
}

export const getLocalAiCapabilities = (): Promise<LocalAiCapabilitiesResponse> => requestLocalAi('capabilities', 'GET')
export const probeLocalAi = async (): Promise<LocalAiCapabilitiesResponse> => {
  const sequence = ++probeSequence
  probing.value = true
  readinessRevision.value++
  try {
    const result = await requestLocalAi<LocalAiCapabilitiesResponse>('probe', 'POST')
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
  target: viewId => requestLocalAi(`targets/${encodeURIComponent(viewId)}`, 'GET'),
  start: payload => requestLocalAi('jobs', 'POST', payload),
  get: id => requestLocalAi(`jobs/${encodeURIComponent(id)}`, 'GET'),
  cancel: id => requestLocalAi(`jobs/${encodeURIComponent(id)}/cancel`, 'POST'),
  discard: id => requestLocalAi(`jobs/${encodeURIComponent(id)}/discard`, 'POST'),
  apply: (id, payload) => requestLocalAi(`jobs/${encodeURIComponent(id)}/apply`, 'POST', payload)
}

export interface OrganMaskApi {
  authority: Readonly<Ref<number>>
  scope(): string
  descriptor(viewId: string, reference: MaskPlaneReference): Promise<MaskDescriptorResponse>
  list(viewId: string, revision: string): Promise<MaskListResponse>
  sample(payload: MaskSliceRequest): Promise<MaskSliceResponse>
  style(payload: MaskStyleRequest): Promise<MaskCommandResponse>
}
export const organMaskApi: OrganMaskApi = {
  authority: readonly(accessRevision),
  scope: () => JSON.stringify([backendEpoch, getBackendOrigin(), getWorkspaceId()]),
  descriptor: (id, ref) => requestProtected(`segmentation/descriptor/${encodeURIComponent(id)}?${new URLSearchParams({
    confirmation_id: ref.confirmationId, frame_id: ref.frameId, expected_geometry_revision: String(ref.geometryRevision)
  })}`, 'GET'),
  list: (id, revision) => requestProtected(`segmentation/masks/${encodeURIComponent(id)}?expected_source_revision=${encodeURIComponent(revision)}`, 'GET'),
  sample: payload => requestProtected('segmentation/slice', 'POST', payload),
  style: payload => requestProtected('segmentation/style', 'POST', payload)
}
