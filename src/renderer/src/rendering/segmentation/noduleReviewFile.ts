import type { NoduleCandidate, NoduleDetectionReport, SourceKeyResponse } from '@shared/generated/backendApi'

type Decision = 'pending' | 'accepted' | 'dismissed'
export interface NoduleReviewSnapshot {
  runs: { report: NoduleDetectionReport; receivedAt: number; decisions: Decision[] }[]
  selected: string
  index: number
  visible: boolean
}

export const MAX_NODULE_REVIEW_FILE_BYTES = 8 * 1024 * 1024
const format = 'dicomvision.nodule-review'
const maxRuns = 32
const maxCandidates = 300
const maxDateMs = 8_640_000_000_000_000
const maxCoordinateMm = 1e6
const sha256 = /^[a-f0-9]{64}$/
const version = /^[0-9][0-9A-Za-z._+\-]{0,63}$/
const reportKeys = [
  'run_id', 'model', 'bundle_revision', 'bundle_version', 'config_sha256', 'checkpoint_sha256',
  'coordinate_system', 'units', 'score_threshold', 'nms_threshold', 'sliding_window_overlap',
  'device', 'infer_patch_size_voxels', 'sliding_window', 'torch_version', 'monai_version', 'candidates'
] as const
const candidateKeys = ['score', 'box_lps_mm', 'center_lps_mm', 'corners_lps_mm'] as const

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error('invalid-nodule-review')
}

function record(value: unknown, keys: readonly string[], exact = true): Record<string, unknown> {
  check(value !== null && typeof value === 'object' && !Array.isArray(value))
  check(keys.every(k => Object.prototype.hasOwnProperty.call(value, k)))
  if (exact) check(Object.keys(value).length === keys.length)
  return value as Record<string, unknown>
}

function list(value: unknown, min: number, max = min): unknown[] {
  check(Array.isArray(value) && value.length >= min && value.length <= max)
  return value
}

function token(value: unknown, pattern: RegExp): string {
  check(typeof value === 'string' && pattern.test(value))
  return value
}

function requireOrdinaryCt(phaseId: unknown, displayPhase: unknown) {
  if (phaseId !== null || displayPhase !== null) throw new Error('nodule-review-phase-unsupported')
}

// The caller supplies a server key paired with the confirmed displayed phase, never a key from the file.
function reviewPhaseKey(source: SourceKeyResponse, displayPhase: string | null, stablePhaseKey?: string | null) {
  if (stablePhaseKey == null) {
    requireOrdinaryCt(source.phase_id, displayPhase)
    return null
  }
  if (typeof displayPhase !== 'string' || !displayPhase.trim()) throw new Error('nodule-review-phase-unsupported')
  return token(stablePhaseKey, sha256)
}

function integer(value: unknown): number {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
  return value
}

function unit(value: unknown): number {
  check(typeof value === 'number' && value >= 0 && value <= 1)
  return value
}

function vector(value: unknown, n: number, limit = maxCoordinateMm): number[] {
  return Array.from(list(value, n), x => {
    check(typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= limit)
    return x
  })
}

function candidate(value: unknown, exact: boolean): NoduleCandidate {
  const c = record(value, candidateKeys, exact)
  const box = vector(c.box_lps_mm, 6)
  const center = vector(c.center_lps_mm, 3)
  const points = Array.from(list(c.corners_lps_mm, 8), p => vector(p, 3))
  // Server order is the Cartesian product of the two endpoints on each voxel axis.
  // LPS axes need not align with the voxel axes.
  const edges = [4, 2, 1].map(i => points[i].map((x, d) => x - points[0][d]))
  const [a,b,cross] = edges.map(e => e.map(x => x / Math.hypot(...e)))
  const volume = a[0]*(b[1]*cross[2]-b[2]*cross[1]) + a[1]*(b[2]*cross[0]-b[0]*cross[2]) +
    a[2]*(b[0]*cross[1]-b[1]*cross[0])
  check(Math.abs(volume) > 1e-9)
  for (let d = 0; d < 3; d++) {
    const axis = points.map(p => p[d])
    const eps = 32 * Number.EPSILON * Math.max(1, ...axis.map(Math.abs))
    const near = (x: number, y: number) => Math.abs(x - y) <= eps
    check(box[d] < box[d+3] && near(box[d], Math.min(...axis)) && near(box[d+3], Math.max(...axis)))
    check(near(center[d], axis.reduce((s,x) => s+x, 0)/8))
    axis.forEach((x,i) => check(near(x, axis[0] + ((i & 4) ? edges[0][d] : 0) +
      ((i & 2) ? edges[1][d] : 0) + ((i & 1) ? edges[2][d] : 0))))
  }
  return { score: unit(c.score), box_lps_mm: box, center_lps_mm: center, corners_lps_mm: points }
}

function portableReport(value: unknown, exact: boolean): Omit<NoduleDetectionReport, 'source_key' | 'source_fingerprint'> {
  const r = record(value, reportKeys, exact)
  check(r.model === 'lung_nodule_ct_detection' && r.bundle_version === '0.6.10')
  check(r.coordinate_system === 'LPS' && r.units === 'mm')
  check((r.device === 'cpu' || r.device === 'cuda') && typeof r.sliding_window === 'boolean')
  const patch = vector(r.infer_patch_size_voxels, 3, 192)
  check(patch.every((n,i) => n > 0 && n <= [192,192,96][i] && n % [16,16,8][i] === 0))
  return {
    run_id: token(r.run_id, /^[0-9a-f]{32}$/), model: r.model, bundle_version: r.bundle_version,
    bundle_revision: token(r.bundle_revision, /^[0-9a-f]{40}$/), config_sha256: token(r.config_sha256, sha256),
    checkpoint_sha256: token(r.checkpoint_sha256, sha256), coordinate_system: r.coordinate_system, units: r.units,
    score_threshold: unit(r.score_threshold), nms_threshold: unit(r.nms_threshold),
    sliding_window_overlap: unit(r.sliding_window_overlap), device: r.device, sliding_window: r.sliding_window,
    infer_patch_size_voxels: patch, torch_version: token(r.torch_version, version), monai_version: token(r.monai_version, version),
    candidates: Array.from(list(r.candidates, 0, maxCandidates), c => candidate(c, exact))
  }
}

function run(value: unknown, exact: boolean) {
  const r = record(value, ['report', 'receivedAt', 'decisions'])
  const report = portableReport(r.report, exact)
  const n = report.candidates.length
  // Live history may omit pending decisions. On disk every decision is explicit.
  const input = list(r.decisions, exact ? n : 0, n)
  const decisions = Array.from({ length: n }, (_, i): Decision => {
    const d = !exact && !(i in input) ? 'pending' : input[i]
    check(d === 'pending' || d === 'accepted' || d === 'dismissed')
    return d
  })
  const receivedAt = integer(r.receivedAt)
  check(receivedAt <= maxDateMs)
  return { report, receivedAt, decisions }
}

function selection(runs: ReturnType<typeof run>[], selected: unknown, index: unknown, visible: unknown) {
  check(new Set(runs.map(r => r.report.run_id)).size === runs.length)
  const active = runs.find(r => r.report.run_id === selected)
  check(typeof selected === 'string' && active && typeof visible === 'boolean')
  const i = integer(index)
  check(i < Math.max(1, active.report.candidates.length))
  return { selected, index: i, visible }
}

function checkSize(text: string) {
  if (typeof text !== 'string' || text.length > MAX_NODULE_REVIEW_FILE_BYTES ||
      new TextEncoder().encode(text).byteLength > MAX_NODULE_REVIEW_FILE_BYTES)
    throw new Error('nodule-review-file-too-large')
}

export function encodeNoduleReview(snapshot: NoduleReviewSnapshot, displayPhase: string | null, stablePhaseKey?: string | null): string {
  list(snapshot.runs, 1, maxRuns)
  const { source_key: source, source_fingerprint } = snapshot.runs[0].report
  const key = reviewPhaseKey(source, displayPhase, stablePhaseKey)
  token(source_fingerprint, sha256)
  const runs = Array.from(snapshot.runs, entry => {
    const key = entry.report.source_key
    check(entry.report.source_fingerprint === source_fingerprint && key.phase_id === source.phase_id &&
      key.workspace_id === source.workspace_id && key.series_id === source.series_id && key.data_revision === source.data_revision)
    return run(entry, false)
  })
  const header = key === null ? { version: 1, source_fingerprint, phase_id: null, displayPhase: null } :
    { version: 2, source_fingerprint, stable_phase_key: key }
  const text = JSON.stringify({ format, ...header, runs, ...selection(runs, snapshot.selected, snapshot.index, snapshot.visible) })
  checkSize(text)
  return text
}

export function decodeNoduleReview(text: string, source: SourceKeyResponse, fingerprint: string,
  displayPhase: string | null, stablePhaseKey?: string | null): NoduleReviewSnapshot {
  checkSize(text)
  const key = reviewPhaseKey(source, displayPhase, stablePhaseKey)
  const phaseFields = key === null ? ['phase_id', 'displayPhase'] : ['stable_phase_key']
  const doc = record(JSON.parse(text), ['format','version','source_fingerprint',...phaseFields,'runs','selected','index','visible'])
  check(doc.format === format && doc.version === (key === null ? 1 : 2))
  if (key === null) requireOrdinaryCt(doc.phase_id, doc.displayPhase)
  else if (token(doc.stable_phase_key, sha256) !== key) throw new Error('nodule-review-source-mismatch')
  if (token(doc.source_fingerprint, sha256) !== fingerprint) throw new Error('nodule-review-source-mismatch')
  const runs = Array.from(list(doc.runs, 1, maxRuns), entry => run(entry, true))
  return { ...selection(runs, doc.selected, doc.index, doc.visible), runs: runs.map(entry => ({
    ...entry, report: { ...entry.report, source_key: { ...source }, source_fingerprint: fingerprint }
  })) }
}
