import { expect, it } from 'vitest'
import { decodeNoduleReview, encodeNoduleReview, MAX_NODULE_REVIEW_FILE_BYTES, type NoduleReviewSnapshot } from './noduleReviewFile'

const source = { workspace_id: 'private-workspace', series_id: 'local-series', data_revision: 'old-revision', phase_id: null }
const fingerprint = 'ab'.repeat(32)
const phase = null
const id = '38dd3818f62d44d880acc9e516421c41'
const corners = [0, 1].flatMap(x => [0, 1].flatMap(y => [0, 1].map(z => [9 + x - y, -3 + x + y, 2 * z])))
const snapshot: NoduleReviewSnapshot = {
  runs: [{ report: {
    run_id: id, source_key: source, source_fingerprint: fingerprint, model: 'lung_nodule_ct_detection',
    bundle_revision: '9d6622fda0e52be0a4155fed2e0afb9c17bcd80b', bundle_version: '0.6.10',
    config_sha256: 'd8e69c1ac4fa419181d0af3a03d5a6aef7f8f4cb1e46cfecbc4dc6879090cda3',
    checkpoint_sha256: 'b5e79231466adae93a6fe8e8594029e9add142914e223b879aa0343bb2402d01',
    coordinate_system: 'LPS', units: 'mm', score_threshold: .02, nms_threshold: .22, sliding_window_overlap: .25,
    device: 'cpu', infer_patch_size_voxels: [192, 192, 96], sliding_window: true, torch_version: '2.5.1+cpu',
    monai_version: '1.4.0', candidates: [{ edit_ref: 'private-token', score: .8, center_lps_mm: [9, -2, 1],
      box_lps_mm: [8, -3, 0, 10, -1, 2], corners_lps_mm: corners }]
  }, receivedAt: 1730000000000, decisions: ['accepted'] }], selected: id, index: 0, visible: false
}
const encode = () => encodeNoduleReview(snapshot, phase)
const decode = (text: string) => decodeNoduleReview(text, source, fingerprint, phase)
const group = 'c'.repeat(64)
const otherGroup = 'd'.repeat(64)

it.each([null, 'temporary-registration'])('restores a reordered 4D phase read-only (old registration %s)', phaseId => {
  const state = structuredClone(snapshot)
  state.runs[0].report.source_key.phase_id = phaseId
  const text = encodeNoduleReview(state, 'old-display-index', group)
  expect(JSON.parse(text)).toMatchObject({ version: 2, source_fingerprint: fingerprint, stable_phase_key: group })
  for (const secret of ['temporary-registration', 'old-display-index', 'phase_id', 'displayPhase', 'source_key',
    'private-workspace', 'local-series', 'old-revision', 'edit_ref', 'private-token']) expect(text).not.toContain(secret)
  const target = { ...source, phase_id: 'new-registration' }
  const result = decodeNoduleReview(text, target, fingerprint, 'new-display-index', group)
  expect(result.runs[0].report.source_key).toEqual(target)
  expect(result.runs[0].report.candidates[0].edit_ref).toBeUndefined()
  expect(encodeNoduleReview(result, 'new-display-index', group)).toBe(text)
})

it('requires both volume and group identity on the displayed 4D phase', () => {
  const file = encodeNoduleReview(snapshot, '0', group)
  expect(() => decodeNoduleReview(file, source, fingerprint, '0', otherGroup)).toThrow()
  expect(() => decodeNoduleReview(file, source, otherGroup, '0', group)).toThrow()
  expect(() => decode(file)).toThrow()
  for (const display of [null, '']) {
    expect(() => decodeNoduleReview(file, source, fingerprint, display, group)).toThrow()
    expect(() => encodeNoduleReview(snapshot, display, group)).toThrow()
  }
  for (const key of [undefined, null, '', 'x'.repeat(64), group.slice(1)]) {
    expect(() => encodeNoduleReview(snapshot, '0', key)).toThrow()
    expect(() => decodeNoduleReview(file, source, fingerprint, '0', key)).toThrow()
  }
})

it('does not upgrade v1 or accept mixed v1/v2 headers or edit references', () => {
  const v1 = JSON.parse(encode())
  expect(v1.version).toBe(1)
  expect(v1).not.toHaveProperty('stable_phase_key')
  expect(() => decodeNoduleReview(encode(), source, fingerprint, '0', group)).toThrow()
  expect(() => decode(JSON.stringify({ ...v1, stable_phase_key: null }))).toThrow()
  const v2 = JSON.parse(encodeNoduleReview(snapshot, '0', group))
  const restore = (doc: unknown) => decodeNoduleReview(JSON.stringify(doc), source, fingerprint, '0', group)
  for (const header of [{ version: 1 }, { phase_id: null }, { displayPhase: '0' }, { stable_phase_key: null }])
    expect(() => restore({ ...v2, ...header })).toThrow()
  v2.runs[0].report.candidates[0].edit_ref = 'forged'
  expect(() => restore(v2)).toThrow()
})

it('round trips ordinary CT and rebinds the report without any edit authority', () => {
  const text = encode()
  expect(JSON.parse(text)).toMatchObject({ phase_id: null, displayPhase: null })
  for (const secret of ['source_key', 'private-workspace', 'local-series', 'old-revision', 'edit_ref', 'private-token'])
    expect(text).not.toContain(secret)
  const target = { ...source, workspace_id: 'new-workspace', series_id: 'another-series', data_revision: 'new-revision' }
  const result = decodeNoduleReview(text, target, fingerprint, phase)
  expect(result.runs[0].report.source_key).toEqual(target)
  expect(result.runs[0].report.candidates[0].edit_ref).toBeUndefined()
  expect(encodeNoduleReview(result, phase)).toBe(text)
})
it('requires a matching ordinary CT fingerprint', () => {
  expect(() => decodeNoduleReview(encode(), source, 'cd'.repeat(32), phase)).toThrow()
})
const phased = [
  [null, '第二期'],
  ['temporary-registration', null],
  ['temporary-registration', '第二期']
] as const
it.each(phased)('refuses export with phase_id=%s and displayPhase=%s', (phase_id, displayPhase) => {
  const state = structuredClone(snapshot)
  state.runs[0].report.source_key.phase_id = phase_id
  expect(() => encodeNoduleReview(state, displayPhase)).toThrow()
})
it.each(phased)('refuses import with phase_id=%s and displayPhase=%s on either side', (phase_id, displayPhase) => {
  const ordinary = encode()
  const file = JSON.stringify({ ...JSON.parse(ordinary), phase_id, displayPhase })
  const target = { ...source, phase_id }
  expect(() => decode(file)).toThrow()
  expect(() => decodeNoduleReview(ordinary, target, fingerprint, displayPhase)).toThrow()
  expect(() => decodeNoduleReview(file, target, fingerprint, displayPhase)).toThrow()
})
it.each([
  ['version', 9], ['index', 1], ['selected', 'missing'], ['visible', 1], ['runs.0.receivedAt', -1],
  ['runs.0.decisions', []], ['runs.0.decisions.0', 'approve'], ['runs.0.report.device', 'auto'],
  ['runs.0.report.bundle_revision', 'main'], ['runs.0.report.config_sha256', 'not-a-hash'],
  ['runs.0.report.source_key', source], ['runs.0.report.candidates.0.edit_ref', 'forged'],
  ['runs.0.report.candidates.0.center_lps_mm.1', 2], ['runs.0.report.candidates.0.box_lps_mm.0', 9],
  ['runs.0.report.candidates.0.corners_lps_mm.3', corners[5]], ['runs.0.report.candidates.0.score', 1.1],
  ['runs.0.report.candidates', Array(301).fill(null)], ['runs', Array(33).fill(null)],
  ['runs.0.report.infer_patch_size_voxels', [4,4,4]], ['runs.0.report.coordinate_system', 'RAS']
] as const)('rejects malformed %s', (path, value) => {
  const doc = JSON.parse(encode())
  const parts = path.split('.')
  const key = parts.pop()!
  parts.reduce((obj, part) => obj[part], doc)[key] = value
  expect(() => decode(JSON.stringify(doc))).toThrow()
})
it('rejects duplicate runs, truncated JSON and oversize UTF-8 input', () => {
  const doc = JSON.parse(encode())
  doc.runs.push(doc.runs[0])
  expect(() => decode(JSON.stringify(doc))).toThrow()
  expect(() => decode(encode().slice(0,-1))).toThrow()
  // Valid JSON padded with multi-byte data; its character count fits but its byte count does not.
  expect(() => decode(JSON.stringify('界'.repeat(Math.ceil(MAX_NODULE_REVIEW_FILE_BYTES / 3)))))
    .toThrow('nodule-review-file-too-large')
})
it('retains 32 runs and 300 candidates in one run, including the last review position', () => {
  const full = structuredClone(snapshot)
  const first = full.runs[0]
  for (let i = 1; i < 32; i++) full.runs.push({
    ...first, report: { ...first.report, run_id: i.toString(16).padStart(32, '0'), candidates: [] }, decisions: []
  })
  first.report.candidates = Array(300).fill(first.report.candidates[0])
  first.decisions = []
  first.decisions[299] = 'dismissed'
  full.index = 299
  const result = decode(encodeNoduleReview(full, phase))
  expect(result.runs).toHaveLength(32)
  expect(result.index).toBe(299)
  expect(result.runs[0].decisions).toEqual([...Array(299).fill('pending'), 'dismissed'])
  full.selected = full.runs[31].report.run_id
  full.index = 0
  expect(decode(encodeNoduleReview(full, phase)).selected).toBe(full.selected)
})
it('refuses export of runs from different live sources', () => {
  const mixed = structuredClone(snapshot)
  const other = structuredClone(mixed.runs[0])
  other.report.run_id = '0'.repeat(32)
  other.report.source_key.series_id = 'another-series'
  mixed.runs.push(other)
  expect(() => encodeNoduleReview(mixed, phase)).toThrow()
})
it('rejects a coplanar candidate even when its bounds and center agree', () => {
  const flat = structuredClone(snapshot)
  const candidate = flat.runs[0].report.candidates[0]
  candidate.corners_lps_mm = [0,1].flatMap(i => [0,1].flatMap(j => [0,1].map(k => [i+k,j+k,i+j+2*k])))
  candidate.center_lps_mm = [1,1,2]
  candidate.box_lps_mm = [0,0,0,2,2,4]
  expect(() => encodeNoduleReview(flat, phase)).toThrow()
})
it('does not coerce nonfinite numbers to null on export', () => {
  const bad = structuredClone(snapshot)
  bad.runs[0].report.candidates[0].score = Infinity
  expect(() => encodeNoduleReview(bad, phase)).toThrow()
})

it('only accepts timestamps that the review UI can format', () => {
  const state = structuredClone(snapshot)
  const max = 8_640_000_000_000_000
  state.runs[0].receivedAt = max
  const doc = JSON.parse(encodeNoduleReview(state, phase))
  expect(decode(JSON.stringify(doc)).runs[0].receivedAt).toBe(max)
  expect(() => new Intl.DateTimeFormat().format(max)).not.toThrow()
  for (const invalid of [max + 1, Number.MAX_SAFE_INTEGER]) {
    state.runs[0].receivedAt = doc.runs[0].receivedAt = invalid
    expect(() => encodeNoduleReview(state, phase)).toThrow()
    expect(() => decode(JSON.stringify(doc))).toThrow()
  }
})

it.each([-1, 1])('enforces the inclusive patient-coordinate limit (sign %i)', sign => {
  const state = structuredClone(snapshot)
  const c = state.runs[0].report.candidates[0]
  function translateX(candidate: typeof c, dx: number) {
    candidate.center_lps_mm[0] += dx
    candidate.box_lps_mm[0] += dx
    candidate.box_lps_mm[3] += dx
    for (const p of candidate.corners_lps_mm) p[0] += dx
  }
  translateX(c, sign * 1e6 - c.box_lps_mm[sign < 0 ? 0 : 3])
  const text = encodeNoduleReview(state, phase)
  expect(decode(text).runs[0].report.candidates[0].box_lps_mm).toEqual(c.box_lps_mm)
  const doc = JSON.parse(text)
  translateX(c, sign)
  translateX(doc.runs[0].report.candidates[0], sign)
  expect(() => encodeNoduleReview(state, phase)).toThrow()
  expect(() => decode(JSON.stringify(doc))).toThrow()
})
