import { describe, expect, it } from 'vitest'
import type { ArchivedRenalRun } from '../../composables/segmentation/useLocalAi'
import { decodeRenalReview, encodeRenalReview, MAX_RENAL_REVIEW_FILE_BYTES } from './renalReviewFile'

const ct = { fingerprint: 'a'.repeat(64), phase: null, phaseKey: null }
const cine = { ...ct, phase: 'phase-1', phaseKey: 'b'.repeat(64) }
const invalid = 'renal-review-invalid'
function run(id = 'opaque.run-1', n = 2): ArchivedRenalRun {
  return {
    id, appliedAt: 123, selectedLesion: n ? 'private-mask-0' : null,
    reviews: n ? new Map([['private-mask-0', 'accepted']]) : new Map(),
    lesions: Array.from({length:n}, (_, i) => ({
      mask_id: 'private-mask-' + i, side: i % 2 ? 'right' : 'left', number: i+1,
      center_lps_mm: [-2, 3.5, 6], volume_ml: 0.1, voxel_count: 11,
      workspace_id: 'private-workspace', edit_token: 'private-token'
    }))
  }
}
function snapshot(...runs: ArchivedRenalRun[]) { return { runs, selectedId: runs[0].id } }
const file = () => encodeRenalReview(snapshot(run()), ct)

describe('renal review file', () => {
  it('keeps physical observations and opaque run IDs; reconstructs review and selection with local keys', () => {
    const first = run()
    const current = { ...first, selectedLesion: first.lesions[1].mask_id }
    const text = encodeRenalReview(snapshot(current, run('empty', 0)), cine)
    expect(text).not.toMatch(/mask_id|private-|workspace_id|edit_token/)
    const result = decodeRenalReview(text, cine)
    const [restored, empty] = result.runs
    expect(result.selectedId).toBe(current.id)
    expect(restored.id).toBe(current.id)
    expect(restored.appliedAt).toBe(current.appliedAt)
    const keys = restored.lesions.map(l => l.mask_id)
    expect(new Set(keys).size).toBe(2)
    expect(restored.selectedLesion).toBe(keys[1])
    expect(keys.map(k => restored.reviews.get(k))).toEqual(['accepted', 'pending'])
    expect(restored.lesions[1]).toEqual({ mask_id:keys[1], side:'right', number:2,
      center_lps_mm:[-2,3.5,6], volume_ml:0.1, voxel_count:11 })
    expect(empty).toEqual(run('empty', 0))
    expect(encodeRenalReview(result, cine)).toBe(text)
  })

  it('restores the same member after reordering the manifest', () => {
    const text = encodeRenalReview(snapshot(run()), cine)
    const reordered = { ...cine, phase:'phase-2' }
    expect(decodeRenalReview(text, reordered)).toEqual(decodeRenalReview(text, cine))
    expect(encodeRenalReview(snapshot(run()), reordered)).toBe(text)
  })

  it.each([ct, cine])('stores only stable identity and rejects a display phase on disk', binding => {
    const doc = JSON.parse(encodeRenalReview(snapshot(run()), binding))
    expect(doc.binding).toEqual({ fingerprint:binding.fingerprint, phaseKey:binding.phaseKey })
    doc.binding.phase = binding.phase
    expect(() => decodeRenalReview(JSON.stringify(doc), binding)).toThrow(invalid)
  })

  it('requires matching fingerprint and stable key, including CT versus 4D', () => {
    const text = encodeRenalReview(snapshot(run()), cine)
    for (const binding of [ct, {...cine, fingerprint:'c'.repeat(64)},
      {...cine, phaseKey:'c'.repeat(64)}])
      expect(() => decodeRenalReview(text, binding)).toThrow('renal-review-source-mismatch')
    expect(() => decodeRenalReview(file(), cine)).toThrow('renal-review-source-mismatch')
    for (const binding of [{...cine, phase:null}, {...cine, phase:' '}, {...cine, phaseKey:null}, {...ct, fingerprint:'bad'}]) {
      expect(() => encodeRenalReview(snapshot(run()), binding)).toThrow(invalid)
      expect(() => decodeRenalReview(text, binding)).toThrow(invalid)
    }
  })

  it('accepts the full 33 x 128 history, rejects either overflow', () => {
    const runs = Array.from({length:33}, (_, i) => run('id-'+i,128))
    const text = encodeRenalReview(snapshot(...runs), ct)
    expect(decodeRenalReview(text, ct).runs).toHaveLength(33)
    expect(() => encodeRenalReview(snapshot(...runs, run()), ct)).toThrow(invalid)
    expect(() => encodeRenalReview(snapshot(run('id',129)), ct)).toThrow(invalid)
  })

  it('rejects broken runtime references instead of losing decisions on export', () => {
    const r = run()
    for (const bad of [{...r, selectedLesion:'missing'}, {...r, reviews:new Map([['missing','pending' as const]])},
      {...r, lesions:[r.lesions[0], r.lesions[0]]}])
      expect(() => encodeRenalReview(snapshot(bad), ct)).toThrow(invalid)
  })

  it('rejects malformed documents and nested fields, including corruption in a later run', () => {
    const text = encodeRenalReview(snapshot(run(),run('second')), ct)
    for (const mutate of [
      (d: any) => { d.version++ }, (d: any) => { d.format = 'other' }, (d: any) => { d.extra = 0 },
      (d: any) => { d.binding.series_id = 'private' }, (d: any) => { d.runs[1].source = {} },
      (d: any) => { d.runs[1].id = d.runs[0].id }, (d: any) => { d.selectedId = 'absent' },
      (d: any) => { d.runs[1].id = '../path' }, (d: any) => { d.runs[1].id = 'x'.repeat(1024) },
      ...[-1,0.1,8640000000000001].map(n => (d: any) => { d.runs[1].appliedAt = n }),
      ...[-1,2,1.5,'0'].map(n => (d: any) => { d.runs[1].selectedIndex = n }),
      ...Object.entries({ mask_id:'foreign', side:'both', number:-1, status:'unknown', center_lps_mm:[0,null,1],
        volume_ml:0, voxel_count:1.5 }).map(([k,v]) => (d: any) => { d.runs[1].lesions[0][k] = v }),
      (d: any) => { delete d.runs[1].lesions[0].status }
    ]) {
      const doc = JSON.parse(text)
      mutate(doc)
      expect(() => decodeRenalReview(JSON.stringify(doc), ct)).toThrow(invalid)
    }
    expect(() => decodeRenalReview('{', ct)).toThrow(invalid)
  })

  it('checks UTF-8 byte length before parsing', () => {
    const text = '\u00e9'.repeat(Math.floor(MAX_RENAL_REVIEW_FILE_BYTES/2)+1)
    expect(() => decodeRenalReview(text, ct)).toThrow('renal-review-too-large')
  })
})
