import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import ViewerCanvasStage from './ViewerCanvasStage.vue'
import { ORGAN_MASKS } from '../../../composables/segmentation/useOrganMasks'

const reference = { confirmationId: 'confirmation', frameId: 'frame', sampleId: 'sample', geometryRevision: 1, maskEpoch: 2 }
const matrix = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]

describe('organ masks on the presented playback frame', () => {
  it.each(['numeric', 'legacy'])('reserves %s brush gestures only for the active, explicitly armed view', async kind => {
    const source = kind === 'numeric' ? 'slice:active' : 'blob:active'
    const stroke = vi.fn()
    const brushMaskId = ref<string | null>(null)
    const canEdit = ref(true), hasFrame = ref(true)
    const frame = { ...reference, width: 16, height: 16, pixelToLps: [
      [1,0,0,0], [0,1,0,0], [0,0,1,0], [0,0,0,1]
    ] }
    let sampled = frame
    const wrapper = mount(ViewerCanvasStage, {
      props: { alt: '', imageSrc: source, viewportKey: 'mpr-ax', placeholder: '', isActive: true,
        cornerInfo: { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [] },
        orientation: { top: null, right: null, bottom: null, left: null, volumeQuaternion: null },
        organViewId: 'ax', organSeriesId: 'ct', organMaskBase: { source, reference, matrix },
        onWheelViewport: () => { canEdit.value = false } },
      global: { provide: { [ORGAN_MASKS as symbol]: { canEdit, frameFor: () => hasFrame.value ? sampled : null, present: vi.fn(), masks: ref([]),
        mode: ref('fill'), opacity: ref(.4), brushMaskId, brushDiameter: ref(3), brushOperation: ref('paint'),
        brushPercent: ref(3), brushRelative: ref(false), brushShape: ref('slice'),
        canUndo: ref(false), canRedo: ref(false), moveHistory: vi.fn(), working: ref(false), stroke, stopBrush: vi.fn() } },
        stubs: { ViewerNumericSlice: true, ViewerPresentedImage: true, ViewportOrganMaskOverlay: true } }
    })
    const rect = new DOMRect(5, 10, 32, 32)
    const stage = wrapper.get('[data-active-render-surface]').element
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(rect)
    if (kind === 'numeric') {
      wrapper.findComponent({ name: 'ViewerNumericSlice' }).vm.$emit('presented', source, {
        reference, matrix: [1,0,0,1,0,0], width: 16, height: 16, geometryIdentity: 'null', renderer: 'canvas2d'
      })
    } else {
      const image = document.createElement('img')
      Object.defineProperties(image, { naturalWidth: { value: 16 }, naturalHeight: { value: 16 } })
      vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(rect)
      wrapper.findComponent({ name: 'ViewerPresentedImage' }).vm.$emit('presented', image, source)
      await new Promise(requestAnimationFrame)
    }
    const surface = '[data-testid="organ-brush-surface"]'
    await wrapper.vm.$nextTick()
    expect(wrapper.find(surface).exists()).toBe(false)
    brushMaskId.value = 'm'
    await wrapper.vm.$nextTick()
    const el = wrapper.get(surface).element
    Object.assign(el, { setPointerCapture: vi.fn(), getBoundingClientRect: () => rect })
    for (const type of ['pointerdown', 'pointermove', 'pointerup'])
      el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true, clientX: 9, clientY: 16 }))
    expect(stroke.mock.calls).toEqual([['ax', frame, [kind === 'legacy' ? [1.5,2.5,0] : [2,3,0]], 3]])
    for (const type of ['click', 'dblclick'])
      await wrapper.get(surface).trigger(type)
    await wrapper.get('[data-testid="organ-brush-options"]').trigger('click')
    await wrapper.get('input[type=number]').trigger('wheel', { deltaY: 12 })
    expect(wrapper.emitted('wheelViewport')).toBeUndefined()
    const pointer = (type: string) => el.dispatchEvent(new PointerEvent(type,
      { bubbles: true, pointerId: 1, isPrimary: true, clientX: 9, clientY: 16 }))
    pointer('pointerdown')
    el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 22 }))
    pointer('pointerup')
    pointer('pointerdown')
    pointer('pointerup')
    expect(stroke).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('wheelViewport')).toEqual([[expect.objectContaining({ viewportKey: 'mpr-ax', deltaY: 22 })]])
    hasFrame.value = false
    await wrapper.vm.$nextTick()
    expect(wrapper.find(surface).exists()).toBe(false)
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'click', 'dblclick'])
      await wrapper.trigger(type)
    for (const event of ['pointerDown', 'pointerMove', 'pointerUp', 'clickViewport', 'doubleClickViewport'])
      expect(wrapper.emitted(event)).toBeUndefined()
    sampled = { ...frame, geometryRevision: 2, frameId: 'next' }
    hasFrame.value = true
    canEdit.value = true
    await wrapper.vm.$nextTick()
    const fresh = wrapper.get(surface).element
    Object.assign(fresh, { setPointerCapture: vi.fn(), getBoundingClientRect: () => rect })
    for (const type of ['pointerdown', 'pointerup'])
      fresh.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true, clientX: 9, clientY: 16 }))
    expect(stroke.mock.calls[1][1]).toEqual(sampled)
    await wrapper.setProps({ isActive: false })
    expect(wrapper.find(surface).exists()).toBe(false)
    await wrapper.trigger('pointerdown')
    expect(wrapper.emitted('pointerDown')).toHaveLength(1)
    wrapper.unmount()
  })
  it.each(['numeric', 'legacy'])('restores the last %s frame on pause without a new base image', async kind => {
    const source = kind === 'numeric' ? 'slice:phase' : 'blob:phase'
    const present = vi.fn()
    const wrapper = mount(ViewerCanvasStage, {
      props: {
        alt: 'MPR', imageSrc: source, viewportKey: 'mpr-ax', placeholder: '',
        cornerInfo: { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [] },
        orientation: { top: null, right: null, bottom: null, left: null, volumeQuaternion: null },
        organViewId: 'ax', organSeriesId: 'phase-series', organMasksEnabled: false,
        organMaskBase: { source, reference, matrix }
      },
      global: {
        provide: { [ORGAN_MASKS as symbol]: { present, frameFor: () => null, masks: ref([]), mode: ref('fill'), opacity: ref(.4) } },
        stubs: { ViewerNumericSlice: true, ViewerPresentedImage: true, ViewportOrganMaskOverlay: true }
      }
    })
    present.mockClear()
    if (kind === 'numeric') {
      wrapper.findComponent({ name: 'ViewerNumericSlice' }).vm.$emit('presented', source, {
        reference, matrix: [1, 0, 0, 1, 0, 0], width: 16, height: 16, geometryIdentity: 'null', renderer: 'canvas2d'
      })
    } else {
      wrapper.findComponent({ name: 'ViewerPresentedImage' }).vm.$emit('presented', document.createElement('img'), source)
    }
    await wrapper.vm.$nextTick()
    expect(present.mock.calls.filter(([plane]) => plane !== null)).toHaveLength(0)
    await wrapper.setProps({ organMasksEnabled: true })
    expect(present).toHaveBeenLastCalledWith({ viewId: 'ax', seriesId: 'phase-series', imageSrc:source, reference })

    // A pause must never restore a frame belonging to the previous phase.
    await wrapper.setProps({ organMasksEnabled: false })
    expect(present).toHaveBeenLastCalledWith(null, 'ax')
    await wrapper.setProps({ organSeriesId: 'different-phase', organMasksEnabled: true })
    expect(present).toHaveBeenLastCalledWith(null, 'ax')
    await wrapper.setProps({ organSeriesId: 'phase-series', imageSrc: `${source}-pending` })
    expect(present).toHaveBeenLastCalledWith(null, 'ax')
    wrapper.unmount()
  })
})
