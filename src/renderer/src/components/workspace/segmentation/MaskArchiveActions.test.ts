import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import OrganMaskPanel from './OrganMaskPanel.vue'
import { ORGAN_MASKS } from '../../../composables/segmentation/useOrganMasks'
import { SINGLE_CT_ACTIVITY } from '../../../composables/segmentation/singleCtActivity'
import { LOCAL_AI_TARGET } from '../../../composables/segmentation/useLocalAi'
import * as exporting from '../../../platform/exporting'

const context = { source: { workspace_id: 'w', series_id: 'ct', phase_id: null, data_revision: 'r' },
  fingerprint: 'a'.repeat(64), phase: 'first', phaseKey: 'p', frame: 'frame-1' }

const locale = ref('en-US')
vi.mock('../../../composables/ui/useUiLocale', () => ({ useUiLocale: () => ({ locale }) }))
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); locale.value = 'en-US' })

function setup(closable = false) {
  const apply = vi.fn(async (_file: Blob) => 2)
  const active = ref(false)
  const target = ref({ seriesId: 'ct', phaseId: 'first' })
  const state = {
    reviewAccessKey: ref(0), presentedReviewContext: ref<typeof context | null>({ ...context }),
    canImportMaskArchive: ref(true), canExportMaskArchive: ref(true),
    beginMaskArchiveImport: vi.fn((): typeof apply | null => apply), exportMaskArchive: vi.fn(async () => new Uint8Array([7, 5])),
    canEdit: ref(false), selectedId: ref(null), mode: ref('fill'), opacity: ref(1),
    canUndo: ref(false), canRedo: ref(false), masks: ref([]), error: ref(null)
  }
  const w = mount(OrganMaskPanel, { props: { closable }, global: {
    provide: { [ORGAN_MASKS as symbol]: state, [SINGLE_CT_ACTIVITY as symbol]: active, [LOCAL_AI_TARGET as symbol]: target },
    stubs: { NoduleReviewPanel: true }
  } })
  const get = (id: string) => w.get(`[data-testid="mask-archive-${id}"]`)
  const choose = async (file = new File(['test'], 'masks.dvmask')) => {
    Object.defineProperty(get('input').element, 'files', { configurable: true, value: [file] })
    await get('input').trigger('change')
    await flushPromises()
    return file
  }
  return { w, active, state, apply, get, choose, target }
}

it.each([true, false])('saves archive bytes through a browser download (closable=%s)', async closable => {
  const { w, get, state } = setup(closable)
  const blobUrl = vi.fn((_blob: Blob) => 'blob:archive')
  vi.stubGlobal('URL', class extends URL { static createObjectURL = blobUrl; static revokeObjectURL = vi.fn() })
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  try {
    await get('save').trigger('click'); await flushPromises()
    expect(state.exportMaskArchive).toHaveBeenCalledOnce()
    expect(download.mock.instances[0]).toHaveProperty('download', 'organ-masks.dvmask')
    const reader = new FileReader()
    const read = new Promise(resolve => { reader.onload = () => resolve(Array.from(new Uint8Array(reader.result as ArrayBuffer))) })
    reader.readAsArrayBuffer(blobUrl.mock.calls[0]![0] as Blob)
    expect(await read).toEqual([7, 5])
  } finally { w.unmount() }
})

it('binds before choosing and reports appended masks in either language', async () => {
  const { w, get, state, apply, choose } = setup()
  try {
    const picker = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    expect(get('input').attributes('accept')).toContain('.dvmask')
    await get('open').trigger('click')
    expect(state.beginMaskArchiveImport.mock.invocationCallOrder[0]).toBeLessThan(picker.mock.invocationCallOrder[0]!)
    expect(apply).not.toHaveBeenCalled()
    const file = await choose()
    expect(apply).toHaveBeenCalledWith(file)
    expect(w.get('[role=status]').text()).toMatch(/2.*mask.*append|append.*2.*mask/i)
    locale.value = 'zh-CN'; await nextTick()
    expect(w.get('[role=status]').text()).toMatch(/追加.*2/)
    expect(w.get('[role=status]').text()).toContain('未覆盖')
  } finally { w.unmount() }
})

it('confirms legacy ownership before appending and never reuses a stale file selection', async () => {
  const {w, get, apply, choose, target} = setup()
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  function archive(signature:string, afterRead = () => {}) {
    const file = new File([signature, new Uint8Array(64)], 'old.dvmask')
    // jsdom does not implement Blob.text().
    vi.spyOn(file, 'slice').mockImplementation((start, end) => ({
      text: async () => { afterRead(); return signature.slice(start, end) }
    } as Blob))
    return file
  }
  try {
    await get('open').trigger('click')
    await choose(archive('DVMSK001'))
    expect(confirm).toHaveBeenCalledOnce()
    expect(apply).not.toHaveBeenCalled()
    expect(get('open').attributes('disabled')).toBeUndefined()
    await get('open').trigger('click')
    await choose(archive('DVMSK002'))
    expect(confirm).toHaveBeenCalledOnce()
    expect(apply).toHaveBeenCalledOnce()
    confirm.mockReturnValue(true)
    await get('open').trigger('click')
    await choose(archive('DVMSK001'))
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(apply).toHaveBeenCalledTimes(2)
    await get('open').trigger('click')
    await choose(archive('DVMSK001', () => { target.value.phaseId = 'second' }))
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(apply).toHaveBeenCalledTimes(2)
  } finally { w.unmount() }
})

it('drops cancelled or invalidated selections, including transient CT activity', async () => {
  const { w, get, active, state, apply, choose } = setup()
  try {
    for (const invalidate of [
      () => get('input').trigger('cancel'),
      () => { active.value = true; active.value = false },
      () => { state.canImportMaskArchive.value = false; state.canImportMaskArchive.value = true }
    ]) {
      await get('open').trigger('click')
      await invalidate()
      await choose()
      expect(apply).not.toHaveBeenCalled()
    }
    active.value = true; await nextTick()
    for (const id of ['open','save']) expect(get(id).attributes('disabled')).toBeDefined()
  } finally { w.unmount() }
})

it('handles a rejected original ticket without retrying with a new one', async () => {
  const { w, get, apply, choose, state } = setup()
  try {
    apply.mockRejectedValueOnce(new Error('source-not-current'))
    await get('open').trigger('click'); await choose()
    expect(w.get('[role=status]').text()).toMatch(/changed|no longer current/i)
    expect(state.beginMaskArchiveImport).toHaveBeenCalledOnce()
  } finally { w.unmount() }
})

it('renders without an injected mask state', () => {
  const w = mount(OrganMaskPanel, { global: { stubs: { NoduleReviewPanel: true } } })
  expect(w.find('[data-testid=mask-archive-open]').exists()).toBe(false)
  w.unmount()
})

it.each(['source', 'fingerprint', 'phase', 'phaseKey', 'access'])('keeps an import receipt across refresh but not a %s change', async field => {
  const { w, get, state, choose, apply } = setup()
  try {
    apply.mockImplementationOnce(async () => { state.presentedReviewContext.value = null; return 2 })
    await get('open').trigger('click'); await choose()
    expect(w.find('[role=status]').exists()).toBe(false)
    state.presentedReviewContext.value = { ...context, frame: 'refreshed' }; await nextTick()
    expect(w.get('[role=status]').text()).toContain('Appended 2')
    if (field === 'access') state.reviewAccessKey.value++
    else if (field === 'source') state.presentedReviewContext.value = { ...context, source: { ...context.source, data_revision: 'new' } }
    else state.presentedReviewContext.value = { ...context, [field]: 'other' }
    state.presentedReviewContext.value = { ...context }
    await nextTick()
    expect(w.find('[role=status]').exists()).toBe(false)
  } finally { w.unmount() }
})

it('a late save dialog cannot publish or unlock a new source operation', async () => {
  const { w, get, state } = setup()
  const resolvers: Array<() => void> = []
  const dialog = vi.spyOn(exporting, 'saveBinaryFile').mockImplementation(() => new Promise(resolve =>
    resolvers.push(() => resolve({ locationDescription: null, mode: 'filesystem' }))))
  try {
    await get('save').trigger('click'); await flushPromises()
    state.presentedReviewContext.value = { ...context, phaseKey: 'different' }; await nextTick()
    expect(w.find('[role=status]').exists()).toBe(false)
    await get('save').trigger('click'); await flushPromises()
    expect(dialog).toHaveBeenCalledTimes(2)
    resolvers[0]!(); await flushPromises()
    expect(w.get('[role=status]').text()).toContain('Saving')
    expect(get('save').attributes('disabled')).toBeDefined()
    resolvers[1]!(); await flushPromises()
    expect(w.get('[role=status]').text()).toContain('exported')
    state.reviewAccessKey.value++; await nextTick()
    expect(w.find('[role=status]').exists()).toBe(false)
  } finally { w.unmount() }
})

it('drops a late import across an unconfirmed phase switch and return', async () => {
  const { w, get, state, choose, target, apply } = setup()
  let finish!: (count: number) => void
  apply.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  try {
    await get('open').trigger('click'); await choose()
    expect(w.get('[role=status]').text()).toContain('Appending')
    state.presentedReviewContext.value = null
    target.value.phaseId = 'second'; target.value.phaseId = 'first'
    state.presentedReviewContext.value = { ...context }
    finish(2); await flushPromises()
    expect(w.find('[role=status]').exists()).toBe(false)
  } finally { w.unmount() }
})

it.each([['mask-archive-empty', /^Invalid mask archive\.$/], ['mask-archive-busy', /busy/i], ['archive-byte-limit', /limit|large/i],
  ['mask-byte-limit', /workspace.*limit/i], ['history-byte-limit', /workspace.*limit/i], ['mask-count-limit', /workspace.*limit/i],
  ['mask-archive-too-large', /limit|large/i]] as const)('localizes %s on both operations', async (code, message) => {
  const { w, get, state, apply, choose } = setup()
  try {
    state.exportMaskArchive.mockRejectedValueOnce(new Error(code))
    await get('save').trigger('click'); await flushPromises()
    expect(w.get('[role=status]').text()).toMatch(message)
    apply.mockRejectedValueOnce(new Error(code))
    await get('open').trigger('click'); await choose()
    expect(w.get('[role=status]').text()).toMatch(message)
    locale.value = 'zh-CN'; await nextTick()
    expect(w.get('[role=status]').text()).toMatch(code === 'mask-archive-empty' ? /^蒙版归档无效。$/ : /忙|限额|过大/)
  } finally { w.unmount() }
})

it('does not launch a picker after eligibility was lost at click time', async () => {
  const { w, state, get } = setup()
  try {
    const picker = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    state.beginMaskArchiveImport.mockReturnValue(null)
    await get('open').trigger('click')
    expect(picker).not.toHaveBeenCalled()
    expect(w.get('[role=status]').text()).toContain('changed')
  } finally { w.unmount() }
})

it('locks both buttons during export and drops bytes if a CT worker intervened', async () => {
  const { w, active, state, get } = setup()
  try {
    let finish!: (bytes: Uint8Array<ArrayBuffer>) => void
    state.exportMaskArchive.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await get('save').trigger('click')
    for (const id of ['open', 'save']) expect(get(id).attributes('disabled')).toBeDefined()
    active.value = true; active.value = false
    finish(new Uint8Array([1])); await flushPromises()
    expect(download).not.toHaveBeenCalled()
    expect(w.find('[role=status]').exists()).toBe(false)
    expect(get('save').attributes('disabled')).toBeUndefined()
  } finally { w.unmount() }
})
