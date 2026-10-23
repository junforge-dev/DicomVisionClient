import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import ViewerCanvasStage from './ViewerCanvasStage.vue'
import { ORGAN_MASKS } from '../../../composables/segmentation/useOrganMasks'

const reference = { confirmationId: 'confirmation', frameId: 'frame', sampleId: 'sample', geometryRevision: 1, maskEpoch: 2 }
const matrix = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]

describe('organ masks on the presented playback frame', () => {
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
    expect(present).toHaveBeenLastCalledWith({ viewId: 'ax', seriesId: 'phase-series', reference })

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
