import { effectScope, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { useOrganMasks } from './useOrganMasks'
import type { OrganMaskApi } from '../../services/localAi'

export const source = { workspace_id: 'w', series_id: 's', phase_id: null, data_revision: 'r' }
export const mask = { id: 'm', organ_code: 'liver', label: 'Liver', color: '#ff0000', visible: true, revision: 1, provenance: {} }
export const plane = { viewId: 'ax', seriesId: 's', reference: { confirmationId: 'c', frameId: 'f', sampleId: 'p', geometryRevision: 1, maskEpoch: 1 } }
export const descriptor = { source_key: source, collection_revision: 1, mask_epoch: 1, masks: [mask], confirmation_id: 'c', frame_id: 'f', sample_id: 'p', geometry_revision: 1 }
export const sample = { ...descriptor, width: 2, height: 2, thickness_mm: 1, pixel_to_lps: [], layers: [{ mask_id: 'm', mask_revision: 1, dtype: 'uint8' as const, encoding: 'base64' as const, data_base64: 'AQAAAA==' }] }
const styleReceipt = { id: 'edit', source_key: source, collection_revision: 2, mask_epoch: 2, mask_ids: ['m'], masks: [{ ...mask, label: 'Renamed', revision: 2 }] }
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
export function fixture() {
  const api: OrganMaskApi = { authority: ref(1), scope: () => 'scope', descriptor: vi.fn(async () => descriptor), list: vi.fn(async () => descriptor),
    sample: vi.fn(async () => sample), style: vi.fn(async () => ({ id: 'edit', source_key: source, collection_revision: 2, mask_epoch: 2, mask_ids: ['m'], masks: [{ ...mask, label: 'Renamed', revision: 2 }] })) }
  const target = ref({ viewId: 'ax', seriesId: 's', phaseId: null as string | null, confirmed: true, editing: false })
  const scope = effectScope()
  const state = scope.run(() => useOrganMasks(target, api))!
  return { state, api, target, stop: () => scope.stop() }
}

describe('shared organ state', () => {
  it.each(['source-not-current', 'mask-plane-unconfirmed', 'collection-revision-conflict', 'local_ai_request_failed'])('retains confirmed planes after a style failure without retrying: %s', async code => {
    const { state, api, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      const coronal = { ...plane, viewId: 'cor', reference: { ...plane.reference, frameId: 'cor', sampleId: 'cor' } }
      vi.mocked(api.sample).mockResolvedValue({ ...sample, frame_id: 'cor', sample_id: 'cor' })
      state.present(coronal); await state.idle()
      const axialFrame = state.frameFor('ax'), coronalFrame = state.frameFor('cor')
      const request = deferred<typeof styleReceipt>()
      vi.mocked(api.style).mockReturnValueOnce(request.promise)
      const edit = state.style('m', { label: 'Renamed' })
      request.reject(new Error(code)); await edit
      state.present(plane); state.present(coronal); await state.idle()
      expect(state.frameFor('ax')).toBe(axialFrame)
      expect(state.frameFor('cor')).toBe(coronalFrame)
      expect(state.masks.value).toEqual([mask])
      expect(state.error.value).toBe(code)
      expect(state.canEdit.value).toBe(true)
      expect(api.sample).toHaveBeenCalledTimes(2)
      expect(api.style).toHaveBeenCalledTimes(1)
    } finally { stop() }
  })

  it.each(['resolve', 'reject'])('resamples current planes once when a style receipt supersedes their pending samples: %s', async outcome => {
    const { state, api, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      const editRequest = deferred<typeof styleReceipt>()
      vi.mocked(api.style).mockReturnValueOnce(editRequest.promise)
      const edit = state.style('m', { label: 'Renamed' })
      const coronal = { ...plane, viewId: 'cor', reference: { ...plane.reference, frameId: 'cor', sampleId: 'cor' } }
      const sagittal = { ...plane, viewId: 'sag', reference: { ...plane.reference, frameId: 'sag', sampleId: 'sag' } }
      const corRequest = deferred<typeof sample>(), sagRequest = deferred<typeof sample>()
      const started = deferred<void>()
      vi.mocked(api.sample)
        .mockImplementationOnce(() => corRequest.promise)
        .mockImplementationOnce(() => { started.resolve(); return sagRequest.promise })
        .mockImplementation(async request => ({ ...sample, frame_id: request.frame_id, sample_id: request.frame_id,
          collection_revision: 2, mask_epoch: 2, layers: [{ ...sample.layers[0], mask_revision: 2, data_base64: 'AAAAAA==' }] }))
      state.present(coronal); state.present(sagittal); await started.promise
      editRequest.resolve(styleReceipt); await edit
      expect(state.frameFor('ax')?.collectionRevision).toBe(2)
      expect(state.frameFor('cor')).toBeNull()
      expect(state.frameFor('sag')).toBeNull()
      if (outcome === 'resolve') {
        corRequest.resolve({ ...sample, frame_id: 'cor', sample_id: 'cor' })
        sagRequest.resolve({ ...sample, frame_id: 'sag', sample_id: 'sag' })
      } else {
        corRequest.reject(new Error('collection-revision-conflict'))
        sagRequest.reject(new Error('collection-revision-conflict'))
      }
      await state.idle()
      for (const id of ['cor', 'sag']) {
        expect(state.frameFor(id)).toMatchObject({ frameId: id, collectionRevision: 2 })
        expect(state.frameFor(id)?.layers[0].pixels[0]).toBe(0)
      }
      state.present(coronal); state.present(sagittal); await state.idle()
      expect(api.sample).toHaveBeenCalledTimes(5)
      expect(vi.mocked(api.sample).mock.calls.slice(3).map(([request]) => request.expected_collection_revision)).toEqual([2, 2])
      expect(state.error.value).toBeNull()
    } finally { stop() }
  })

  it.each(['error', 'stale-geometry'])('does not loop when the replacement sample fails: %s', async outcome => {
    const { state, api, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      const pending = deferred<typeof sample>(), started = deferred<void>()
      const coronal = { ...plane, viewId: 'cor', reference: { ...plane.reference, frameId: 'cor', sampleId: 'cor' } }
      const currentSample = { ...sample, frame_id: 'cor', sample_id: 'cor', collection_revision: 2, mask_epoch: 2,
        layers: [{ ...sample.layers[0], mask_revision: 2 }] }
      vi.mocked(api.sample).mockImplementationOnce(() => { started.resolve(); return pending.promise })
      if (outcome === 'error') vi.mocked(api.sample).mockRejectedValueOnce(new Error('mask-plane-unconfirmed'))
      else vi.mocked(api.sample).mockResolvedValueOnce({ ...currentSample, geometry_revision: 99 })
      // Unexpected further retries succeed, making a retry loop fail assertions without hanging.
      vi.mocked(api.sample).mockResolvedValue(currentSample)
      state.present(coronal); await started.promise
      await state.style('m', { label: 'Renamed' })
      pending.resolve({ ...sample, frame_id: 'cor', sample_id: 'cor' }); await state.idle()
      state.present(coronal); await state.idle()
      expect(state.frameFor('cor')).toBeNull()
      expect(state.frameFor('ax')?.collectionRevision).toBe(2)
      expect(state.error.value).toBe(outcome === 'error' ? 'mask-plane-unconfirmed' : 'mask-not-current')
      expect(api.sample).toHaveBeenCalledTimes(3)
    } finally { stop() }
  })

  it.each(['source', 'authority', 'unregister', 'unconfirmed'])('drops a queued style replacement after %s invalidation', async invalidation => {
    const { state, api, target, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      const pending = deferred<typeof sample>(), started = deferred<void>()
      const coronal = { ...plane, viewId: 'cor', reference: { ...plane.reference, frameId: 'cor', sampleId: 'cor' } }
      vi.mocked(api.sample).mockImplementationOnce(() => { started.resolve(); return pending.promise })
      state.present(coronal); await started.promise
      await state.style('m', { label: 'Renamed' })
      if (invalidation === 'source') target.value = { ...target.value, seriesId: 'replacement' }
      if (invalidation === 'authority') {
        vi.mocked(api.descriptor).mockRejectedValue(new Error('local_ai_unavailable'))
        ;(api.authority as { value: number }).value++
      }
      if (invalidation === 'unregister') state.present(null, 'cor')
      if (invalidation === 'unconfirmed') target.value = { ...target.value, confirmed: false }
      pending.resolve({ ...sample, frame_id: 'cor', sample_id: 'cor' }); await state.idle()
      expect(state.frameFor('cor')).toBeNull()
      expect(api.sample).toHaveBeenCalledTimes(2)
      if (invalidation !== 'unregister') expect(state.frameFor('ax')).toBeNull()
      else expect(state.frameFor('ax')?.collectionRevision).toBe(2)
    } finally { stop() }
  })

  it('releases refreshed style work without letting its completion clear a newer operation', async () => {
    const { state, api, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      const receipt = styleReceipt
      let finishOld!: (value: typeof receipt) => void
      let finishNew!: (value: typeof receipt) => void
      vi.mocked(api.style)
        .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
        .mockImplementationOnce(() => new Promise(resolve => { finishNew = resolve }))
      const oldEdit = state.style('m', { label: 'Old' })
      expect(state.working.value).toBe(true)
      state.refresh(); await state.idle()
      expect(state.working.value).toBe(false)
      expect(state.canEdit.value).toBe(true)
      const newEdit = state.style('m', { label: 'Renamed' })
      finishOld({ ...receipt, masks: [{ ...mask, label: 'Old', revision: 2 }] })
      await oldEdit
      expect(state.working.value).toBe(true)
      await state.idle()
      expect(state.masks.value[0].label).toBe('Liver')
      vi.mocked(api.descriptor).mockResolvedValue({ ...descriptor, masks: receipt.masks, collection_revision: 2, mask_epoch: 2 })
      vi.mocked(api.sample).mockResolvedValue({ ...sample, collection_revision: 2, mask_epoch: 2,
        layers: [{ ...sample.layers[0], mask_revision: 2 }] })
      finishNew(receipt); await newEdit
      await state.idle()
      expect(state.working.value).toBe(false)
      expect(state.masks.value[0].label).toBe('Renamed')
    } finally { stop() }
  })

  it('reloads after a style commits later than refresh without applying its stale receipt', async () => {
    const { state, api, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      let finishEdit!: (value: typeof styleReceipt) => void
      vi.mocked(api.style).mockImplementationOnce(() => new Promise(resolve => { finishEdit = resolve }))
      const edit = state.style('m', { label: 'Renamed' })
      state.refresh(); await state.idle()
      expect(state.masks.value[0].revision).toBe(1)
      let finishReload!: (value: typeof descriptor) => void
      vi.mocked(api.descriptor).mockImplementationOnce(() => new Promise(resolve => { finishReload = resolve }))
      vi.mocked(api.sample).mockResolvedValue({ ...sample, collection_revision: 2, mask_epoch: 2,
        layers: [{ ...sample.layers[0], mask_revision: 2, data_base64: 'AAAAAA==' }] })
      finishEdit(styleReceipt); await edit
      expect(state.frameFor('ax')).toBeNull()
      expect(state.masks.value).toEqual([])
      expect(api.descriptor).toHaveBeenCalledTimes(3)
      finishReload({ ...descriptor, masks: [{ ...mask, label: 'From server', revision: 2 }], collection_revision: 2, mask_epoch: 2 })
      await state.idle()
      expect(state.masks.value[0]).toMatchObject({ label: 'From server', revision: 2 })
      expect(state.frameFor('ax')?.layers[0].pixels[0]).toBe(0)
      expect(state.canEdit.value).toBe(true)
      expect(api.descriptor).toHaveBeenCalledTimes(3)
      expect(api.sample).toHaveBeenCalledTimes(3)
    } finally { stop() }
  })

  it.each(['resolve', 'source-not-current', 'mask-plane-unconfirmed'])('retries a current plane when its shared descriptor owner is superseded: %s', async outcome => {
    const { state, api, stop } = fixture()
    try {
      let finish!: (value: typeof descriptor) => void
      let fail!: (error: Error) => void
      vi.mocked(api.descriptor)
        .mockImplementationOnce(() => new Promise((resolve, reject) => { finish = resolve; fail = reject }))
        .mockImplementation(async (_id, reference) => ({ ...descriptor, confirmation_id: reference.confirmationId,
          frame_id: reference.frameId, sample_id: reference.sampleId, geometry_revision: reference.geometryRevision }))
      vi.mocked(api.sample).mockImplementation(async request => ({ ...sample, confirmation_id: request.confirmation_id,
        frame_id: request.frame_id, sample_id: request.frame_id, geometry_revision: request.expected_geometry_revision }))
      const coronal = { ...plane, viewId: 'cor', reference: { ...plane.reference, frameId: 'cor', sampleId: 'cor' } }
      const nextAxial = { ...plane, reference: { ...plane.reference, frameId: 'ax2', sampleId: 'ax2' } }
      state.present(plane)
      state.present(coronal)
      state.present(nextAxial)
      if (outcome === 'resolve') finish(descriptor)
      else fail(new Error(outcome))
      await state.idle()
      expect(state.frameFor('ax')?.frameId).toBe('ax2')
      expect(state.frameFor('cor')?.frameId).toBe('cor')
      state.present(coronal); await state.idle()
      expect(state.frameFor('cor')?.layers[0].pixels[0]).toBe(1)
      expect(state.error.value).toBeNull()
      expect(api.descriptor).toHaveBeenCalledTimes(2)
      expect(api.sample).toHaveBeenCalledTimes(2)
    } finally { stop() }
  })

  it.each(['source-not-current', 'mask-plane-unconfirmed'])('does not retry a shared descriptor error from a current owner: %s', async code => {
    const { state, api, stop } = fixture()
    try {
      // A second call would succeed so an erroneous retry fails assertions rather than looping.
      vi.mocked(api.descriptor).mockRejectedValueOnce(new Error(code))
      state.present(plane)
      const coronal = { ...plane, viewId: 'cor', reference: { ...plane.reference, frameId: 'cor', sampleId: 'cor' } }
      state.present(coronal)
      await state.idle()
      expect(state.error.value).toBe(code)
      expect(state.frameFor('ax')).toBeNull()
      expect(state.frameFor('cor')).toBeNull()
      expect(api.descriptor).toHaveBeenCalledTimes(1)
      expect(api.sample).not.toHaveBeenCalled()
    } finally { stop() }
  })

  it('reconciles a style receipt after same-source plane navigation', async () => {
    const { state, api, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      const receipt = { ...styleReceipt, masks: [{ ...styleReceipt.masks[0], color: '#00ff00', visible: false }] }
      let finish!: (value: typeof receipt) => void
      vi.mocked(api.style).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      const edit = state.style('m', { label: 'Renamed', color: '#00ff00', visible: false })
      vi.mocked(api.sample).mockResolvedValue({ ...sample, frame_id: 'next', sample_id: 'next' })
      state.present({ ...plane, reference: { ...plane.reference, frameId: 'next', sampleId: 'next' } })
      await state.idle()
      const pixels = state.frameFor('ax')!.layers[0].pixels
      finish(receipt); await edit
      expect(state.masks.value[0]).toMatchObject({ label: 'Renamed', color: '#00ff00', visible: false, revision: 2 })
      expect(state.frameFor('ax')).toMatchObject({ frameId: 'next', collectionRevision: 2, maskEpoch: 2 })
      expect(state.frameFor('ax')?.layers[0]).toMatchObject({ revision: 2, pixels })
      expect(state.frameFor('ax')?.layers[0].pixels).toBe(pixels)
      await state.style('m', { visible: false })
      expect(api.style).toHaveBeenLastCalledWith(expect.objectContaining({ frame_id: 'next', expected_mask_revision: 2, expected_collection_revision: 2 }))
    } finally { stop() }
  })

  it.each(['source', 'source-return', 'data', 'phase', 'authority', 'scope', 'dispose'] as const)('discards a style receipt without requery after %s invalidation', async invalidation => {
    const { state, api, target, stop } = fixture()
    try {
      state.present(plane); await state.idle()
      let finish!: (value: typeof styleReceipt) => void
      vi.mocked(api.style).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      const edit = state.style('m', { label: 'Renamed' })
      if (invalidation === 'source' || invalidation === 'source-return') target.value = { ...target.value, seriesId: 'replacement' }
      if (invalidation === 'source-return') {
        target.value = { ...target.value, seriesId: 's' }
        state.present(plane)
      }
      if (invalidation === 'phase') target.value = { ...target.value, phaseId: 'replacement' }
      if (invalidation === 'authority') (api.authority as { value: number }).value++
      if (invalidation === 'scope') { api.scope = () => 'replacement'; state.refresh() }
      if (invalidation === 'data') {
        const source_key = { ...source, data_revision: 'replacement' }
        vi.mocked(api.descriptor).mockResolvedValue({ ...descriptor, source_key })
        vi.mocked(api.sample).mockResolvedValue({ ...sample, source_key })
        state.refresh()
      }
      if (invalidation === 'dispose') stop()
      await state.idle()
      const metadata = state.masks.value
      const frame = state.frameFor('ax')
      const requests = vi.mocked(api.descriptor).mock.calls.length
      finish(styleReceipt); await edit
      await state.idle()
      expect(state.masks.value).toEqual(metadata)
      expect(state.frameFor('ax')).toBe(frame)
      expect(state.masks.value.some(m => m.label === 'Renamed')).toBe(false)
      expect(api.descriptor).toHaveBeenCalledTimes(requests)
    } finally { stop() }
  })

  it('loads without model readiness and reuses display frames and exact style receipt', async () => {
    const { state, api, stop } = fixture()
    state.present(plane); await state.idle()
    expect(state.masks.value).toEqual([mask]); expect(state.frameFor('ax')?.layers[0].pixels[0]).toBe(1)
    state.selectedId.value = 'm'
    for (let i = 0; i < 10; i++) state.present({ ...plane })
    await state.idle()
    expect(api.sample).toHaveBeenCalledTimes(1)
    await state.style('m', { label: 'Renamed' })
    expect(state.masks.value[0].label).toBe('Renamed')
    expect(state.frameFor('ax')?.layers[0].revision).toBe(2)
    expect(api.sample).toHaveBeenCalledTimes(1); expect(state.selectedId.value).toBe('m')
    stop()
  })
  it('hides mismatched planes synchronously and discards stale source completions', async () => {
    const { state, api, target, stop } = fixture()
    state.present(plane); await state.idle()
    let finish!: (value: typeof sample) => void
    vi.mocked(api.sample).mockImplementation(() => new Promise(r => { finish = r }))
    state.present({ ...plane, reference: { ...plane.reference, frameId: 'new', sampleId: 'new', geometryRevision: 2 } })
    expect(state.frameFor('ax')).toBeNull(); expect(state.canEdit.value).toBe(false)
    await Promise.resolve(); await Promise.resolve()
    target.value = { ...target.value, seriesId: 'replacement' }
    finish(sample); await state.idle()
    expect(state.masks.value).toEqual([]); expect(state.frameFor('ax')).toBeNull()
    stop()
  })
  it('revokes cached authority and never rebinds an unsolicited list revision', async () => {
    const { state, api, stop } = fixture()
    state.present(plane); await state.idle()
    vi.mocked(api.descriptor).mockResolvedValue({ ...descriptor, collection_revision: 3, mask_epoch: 3, masks: [{ ...mask, revision: 3 }] })
    vi.mocked(api.sample).mockResolvedValue({ ...sample, collection_revision: 3, mask_epoch: 3, layers: [{ ...sample.layers[0], mask_revision: 3, data_base64: 'AAAAAA==' }] })
    state.refresh(); await state.idle()
    expect(api.sample).toHaveBeenCalledTimes(2)
    expect(state.frameFor('ax')?.layers[0].pixels[0]).toBe(0)
    ;(api.authority as { value: number }).value++
    expect(state.frameFor('ax')).toBeNull(); expect(state.canEdit.value).toBe(false)
    stop()
  })
})
