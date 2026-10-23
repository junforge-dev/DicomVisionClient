import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import ViewportOrganMaskOverlay from './ViewportOrganMaskOverlay.vue'
import { sourceIdentity } from '../../../rendering/segmentation/maskFrames'

afterEach(() => vi.restoreAllMocks())
it.each(['webgl2', 'canvas2d'])('reuses prepared mask pixels on local display changes over %s base', async backend => {
  const put = vi.fn(), draw = vi.fn(), transform = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ createImageData: () => ({ data: new Uint8ClampedArray(16) }), putImageData: put, setTransform: transform, clearRect: vi.fn(), drawImage: draw } as never)
  const frame = { sourceIdentity: sourceIdentity({ workspace_id: 'w', series_id: 's', phase_id: null, data_revision: 'r' }), frameId: 'f', geometryRevision: 1, collectionRevision: 1, sampleId: 'p', maskEpoch: 1, width: 2, height: 2, layers: [{ id: 'm', revision: 1, pixels: new Uint8Array([1, 0, 0, 0]) }] }
  const wrapper = mount(ViewportOrganMaskOverlay, { props: { frame, masks: [{ id: 'm', revision: 1, color: '#ff0000', visible: true }], matrix: [2, 0, 0, 2, 10, 20], width: 100, height: 100, mode: 'fill', opacity: .4, baseRenderer: backend } })
  await wrapper.vm.$nextTick()
  expect(put).toHaveBeenCalledTimes(1)
  await wrapper.setProps({ matrix: [4, 0, 0, 4, 20, 30], opacity: .6 })
  expect(put).toHaveBeenCalledTimes(1)
  expect(draw).toHaveBeenLastCalledWith(expect.anything(), -.5, -.5)
  expect(wrapper.attributes('data-frame-id')).toBe('f')
  await wrapper.setProps({ frame: null })
  expect(wrapper.attributes('data-mask-state')).toBe('unconfirmed')
  wrapper.unmount()
})
