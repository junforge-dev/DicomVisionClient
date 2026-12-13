import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../../../services/api'
import * as exporting from '../../../platform/exporting'
import DicomSegEditor from './DicomSegEditor.vue'

vi.mock('vuetify/components', () => ({ VDialog: { name: 'VDialog', props: ['modelValue'], template: '<div v-if="modelValue"><slot/></div>' } }))
const canvas = defineComponent({
  name: 'DicomSegCanvas',
  props: ['info', 'slice', 'sliceIndex', 'edits'],
  emits: ['drawing', 'stroke', 'invalid-image'],
  template: '<div data-testid="canvas-stub" />'
})
function editor() {
  return mount(DicomSegEditor, {
    props: { seriesId: 'seg', instanceCount: 2 },
    global: { stubs: { VDialog: { props: ['modelValue'], template: '<div v-if="modelValue"><slot/></div>' }, DicomSegCanvas: canvas } }
  })
}
function doc(revision: string) {
  return { revision, instanceCount: 2, initialSlice: 0, slices: 3, segments: [{ number: 1, label: 'ROI' }] }
}
function slice(index: number) {
  return { imagePngBase64: 'image-' + index, segments: [] }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(complete => { resolve = complete })
  return { resolve, promise }
}
afterEach(() => vi.restoreAllMocks())

it('displays only the latest SEG instance and slice when older reads finish late', async () => {
  const oldDoc = deferred<{data: ReturnType<typeof doc>}>()
  const oldSlice = deferred<{data: ReturnType<typeof slice>}>()
  let docSignal: AbortSignal | undefined, sliceSignal: AbortSignal | undefined
  vi.spyOn(api, 'get').mockImplementation(async (path, config) => {
    if (path.endsWith('/open')) {
      if (config?.params.instanceIndex === 0) {
        docSignal = config.signal as AbortSignal
        return oldDoc.promise
      }
      return { data: doc('current') }
    }
    if (config?.params.sliceIndex === 1) {
      sliceSignal = config.signal as AbortSignal
      return oldSlice.promise
    }
    return { data: slice(config?.params.sliceIndex) }
  })
  const wrapper = editor()
  try {
    await wrapper.get('[data-testid="seg-instance"]').setValue('1')
    await flushPromises()
    expect(docSignal?.aborted).toBe(true)
    oldDoc.resolve({ data: doc('stale') })
    await flushPromises()
    expect(wrapper.getComponent(canvas).props('info').revision).toBe('current')
    const slider = wrapper.get<HTMLInputElement>('[data-testid="seg-slice"]')
    slider.element.value = '1'
    await slider.trigger('input')
    slider.element.value = '2'
    await slider.trigger('input')
    await flushPromises()
    expect(sliceSignal?.aborted).toBe(true)
    oldSlice.resolve({ data: slice(1) })
    await flushPromises()
    expect(wrapper.getComponent(canvas).props('slice')).toEqual(slice(2))
  } finally { wrapper.unmount() }
})

it('keeps SEG edits after a failed export or file write, and marks only a successful retry saved', async () => {
  vi.spyOn(api, 'get').mockImplementation(async path => ({ data: path.endsWith('/open') ? doc('r1') : slice(0) }))
  const bytes = new Uint8Array(140)
  bytes.set(new TextEncoder().encode('DICM'), 128)
  const post = vi.spyOn(api, 'post')
    .mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: new TextEncoder().encode('{"detail":"SEG source changed"}').buffer } })
    .mockResolvedValueOnce({ data: new TextEncoder().encode('<html>Not a DICOM response</html>').buffer })
    .mockResolvedValue({ data: bytes.buffer })
  vi.spyOn(exporting, 'captureExportDirectory').mockResolvedValue(null)
  const save = vi.spyOn(exporting, 'saveBinaryFile')
    .mockRejectedValueOnce(new Error('No disk space'))
    .mockResolvedValue({ mode: 'download', locationDescription: null })
  const wrapper = editor()
  try {
    await flushPromises()
    const stroke = [{ segmentNumber: 1, sliceIndex: 0, row: 0, start: 0, end: 0, value: true }]
    wrapper.getComponent(canvas).vm.$emit('stroke', stroke)
    for (let attempt = 1; attempt <= 3; attempt++) {
      await wrapper.get('[data-testid="seg-export"]').trigger('click')
      await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toBeTruthy()
      expect(save).toHaveBeenCalledTimes(attempt < 3 ? 0 : 1)
      await wrapper.get('[data-testid="seg-close"]').trigger('click')
      expect(wrapper.find('[role="alertdialog"]').exists()).toBe(true)
      await wrapper.get('[data-testid="seg-keep"]').trigger('click')
    }
    await wrapper.get('[data-testid="seg-export"]').trigger('click')
    await flushPromises()
    expect(save).toHaveBeenCalledTimes(2)
    expect(post.mock.calls.every(([, body]) => JSON.stringify(body) === JSON.stringify({ instanceIndex: 0, revision: 'r1', edits: stroke }))).toBe(true)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    await wrapper.get('[data-testid="seg-close"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  } finally { wrapper.unmount() }
})
