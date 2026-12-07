import type { ArchivedRenalRun } from '../../composables/segmentation/useLocalAi'

export type RenalFileBinding = { fingerprint: string; phase: string | null; phaseKey: string | null }
export type RenalFileSnapshot = { runs: readonly ArchivedRenalRun[]; selectedId: string }

export const MAX_RENAL_REVIEW_FILE_BYTES = 2 * 1024 * 1024
const format = 'dicomvision.renal-review'
const maxRuns = 33
const maxLesions = 128
const sha256 = /^[a-f0-9]{64}$/
const physicalKeys = ['side', 'number', 'center_lps_mm', 'voxel_count', 'volume_ml']

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('renal-review-invalid')
}

function record(value: unknown, keys: string[], exact = true): Record<string, unknown> {
  check(value !== null && typeof value === 'object' && !Array.isArray(value))
  check(keys.every(k => Object.prototype.hasOwnProperty.call(value, k)))
  check(!exact || Object.keys(value).length === keys.length)
  return value as Record<string, unknown>
}

function list(value: unknown, min: number, max: number): unknown[] {
  check(Array.isArray(value) && value.length >= min && value.length <= max)
  return value
}

function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max)
  return value
}

function runId(id: unknown): string {
  check(typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id))
  return id
}

function fileBinding(value: unknown) {
  const { fingerprint, phaseKey } = record(value, ['fingerprint', 'phaseKey'])
  check(typeof fingerprint === 'string' && sha256.test(fingerprint))
  check(phaseKey === null || (typeof phaseKey === 'string' && sha256.test(phaseKey)))
  return { fingerprint, phaseKey }
}

function portableBinding(value: RenalFileBinding) {
  const { fingerprint, phase, phaseKey } = record(value, ['fingerprint', 'phase', 'phaseKey'], false)
  // A display index confirms a 4D target but can change when the manifest is reordered.
  if (phaseKey === null) check(phase === null)
  else check(typeof phase === 'string' && phase.length <= 128 && phase.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(phase))
  return fileBinding({ fingerprint, phaseKey })
}

function physical(value: Record<string, unknown>) {
  const { side, volume_ml } = value
  check(side === 'left' || side === 'right')
  check(typeof volume_ml === 'number' && Number.isFinite(volume_ml) && volume_ml > 0)
  const point = list(value.center_lps_mm, 3, 3)
  const coordinate = (v: unknown) => {
    check(typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e6)
    return v
  }
  const center_lps_mm: [number, number, number] = [coordinate(point[0]), coordinate(point[1]), coordinate(point[2])]
  return { side, number: integer(value.number, 1), center_lps_mm, voxel_count: integer(value.voxel_count, 1), volume_ml } as const
}

function review(value: unknown) {
  check(value === 'accepted' || value === 'pending' || value === 'rejected')
  return value
}

function selection(runs: readonly { id: string }[], id: unknown): string {
  const ids = new Set(runs.map(r => r.id))
  check(ids.size === runs.length && typeof id === 'string' && ids.has(id))
  return id
}

function encodeRun(value: unknown) {
  const r = record(value, ['id', 'appliedAt', 'lesions', 'reviews', 'selectedLesion'], false)
  const reviews = r.reviews
  check(reviews instanceof Map && reviews.size <= maxLesions)
  const indexes = new Map<string, number>()
  const lesions = Array.from(list(r.lesions, 0, maxLesions), (item, i) => {
    const lesion = record(item, [...physicalKeys, 'mask_id'], false)
    const key = lesion.mask_id
    check(typeof key === 'string' && key.trim().length && !indexes.has(key))
    indexes.set(key, i)
    return { ...physical(lesion), status: reviews.has(key) ? review(reviews.get(key)) : 'pending' }
  })
  for (const key of reviews.keys()) check(indexes.has(key))
  const key = r.selectedLesion
  check(key === null || (typeof key === 'string' && indexes.has(key)))
  return { id: runId(r.id), appliedAt: integer(r.appliedAt, 0, 8640000000000000), lesions,
    selectedIndex: key === null ? null : indexes.get(key)! }
}

function decodeRun(value: unknown, runIndex: number): ArchivedRenalRun {
  const r = record(value, ['id', 'appliedAt', 'lesions', 'selectedIndex'])
  const reviews = new Map<string, ReturnType<typeof review>>()
  const lesions = Array.from(list(r.lesions, 0, maxLesions), (item, i) => {
    const lesion = record(item, [...physicalKeys, 'status'])
    // These keys join review rows within the snapshot; they do not identify masks.
    const mask_id = `renal-file:${runIndex}:${i}`
    reviews.set(mask_id, review(lesion.status))
    return { mask_id, ...physical(lesion) }
  })
  const selectedLesion = r.selectedIndex === null ? null : lesions[integer(r.selectedIndex, 0, lesions.length - 1)].mask_id
  return { id: runId(r.id), appliedAt: integer(r.appliedAt, 0, 8640000000000000), lesions, reviews, selectedLesion }
}

function checkSize(text: string) {
  check(typeof text === 'string')
  if (text.length > MAX_RENAL_REVIEW_FILE_BYTES || new TextEncoder().encode(text).length > MAX_RENAL_REVIEW_FILE_BYTES)
    throw new Error('renal-review-too-large')
}

export function encodeRenalReview(snapshot: RenalFileSnapshot, binding: RenalFileBinding): string {
  const s = record(snapshot, ['runs', 'selectedId'], false)
  const runs = Array.from(list(s.runs, 1, maxRuns), encodeRun)
  const text = JSON.stringify({ format, version: 1, binding: portableBinding(binding), runs, selectedId: selection(runs, s.selectedId) })
  checkSize(text)
  return text
}

export function decodeRenalReview(text: string, binding: RenalFileBinding): RenalFileSnapshot {
  checkSize(text)
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new Error('renal-review-invalid') }
  const doc = record(parsed, ['format', 'version', 'binding', 'runs', 'selectedId'])
  check(doc.format === format && doc.version === 1)
  const source = fileBinding(doc.binding)
  const expected = portableBinding(binding)
  if (source.fingerprint !== expected.fingerprint || source.phaseKey !== expected.phaseKey)
    throw new Error('renal-review-source-mismatch')
  const runs = Array.from(list(doc.runs, 1, maxRuns), decodeRun)
  return { runs, selectedId: selection(runs, doc.selectedId) }
}
