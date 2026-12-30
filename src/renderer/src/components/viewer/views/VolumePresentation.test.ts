import { defineComponent, h, nextTick, ref, type Ref } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { provideVolumePresentation } from '../../../composables/workspace/volume/useVolumePresentation'
import { createVolumeOrientationQuaternion } from '../../../composables/workspace/volume/volumeOrientation'
import ViewerCanvasStage from './ViewerCanvasStage.vue'

let video: Ref<boolean>
const stream = {} as MediaStream
vi.mock('../../../services/threeDWebRtcTransport', () => ({
  threeDTransportMode: { value: 'webrtc' },
  getThreeDWebRtcStream: () => stream,
  getThreeDWebRtcState: () => 'connected',
  getPendingThreeDVideoFrameGeneration: () => null,
  hasPresentedThreeDVideoFrame: () => video.value,
  shouldShowThreeDStillFrame: () => !video.value,
  acquireThreeDWebRtcTransport: vi.fn(),
  releaseThreeDWebRtcTransport: vi.fn(),
  acknowledgeThreeDVideoFrame: vi.fn()
}))

afterEach(() => vi.restoreAllMocks())

it.each(['still', 'stream'])('never publishes unconfirmed volume pixels or pose when %s arrives first', async (first) => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  video = ref(false)
  const face = ref<'A' | 'L' | 'P'>('A')
  const source = ref(first === 'stream' ? '' : 'blob:first')
  const wrapper = mount(defineComponent({
    setup() {
      const read = provideVolumePresentation()
      return () => h('div', [
        h('output', JSON.stringify(read('v', 'volume'))),
        h('span', { id: 'mode' }, [
          read.frame('v', 'volume')?.render3dMode,
          read.frame('v', 'volume')?.blendMode,
          read.frame('v', 'volume')?.volumePreset,
          read.frame('v', 'volume')?.surfacePreset
        ].join('/')),
        h(ViewerCanvasStage, {
          mediaViewId: 'v', viewportKey: 'volume', imageSrc: source.value,
          volumeBlendMode: face.value === 'P' ? 'mip' : 'composite',
          volumePreset: face.value === 'P' ? 'mip' : 'aaa',
          surfacePreset: face.value === 'A' ? 'bone' : 'softTissue',
          render3dMode: face.value === 'A' ? 'surface' : 'volume',
          alt: 'Model', placeholder: 'Preview',
          cornerInfo: { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [] },
          orientation: {
            top: null, right: null, bottom: null, left: null, volumeQuaternion: createVolumeOrientationQuaternion(face.value)
          }
        })
      ])
    }
  }))
  try {
    const cube = () => wrapper.find('.viewer-orientation-cube').text()
    const noIndicator = () => {
      expect(wrapper.find('.viewer-orientation-cube').exists()).toBe(false)
      expect(wrapper.get('output').text()).toBe('null')
      expect(wrapper.get('#mode').text()).toBe('///')
    }
    noIndicator()
    if (first === 'stream') {
      expect(wrapper.get('video').classes()).toContain('viewer-image--transport-hidden')
      expect(wrapper.find('img').exists()).toBe(false)
      source.value = 'blob:first'
      await nextTick()
      noIndicator()
      expect(wrapper.find('img').exists()).toBe(true)
    }
    await wrapper.get('img').trigger('load')
    expect(cube()).toBe('A')
    expect(wrapper.get('#mode').text()).toBe('surface/composite/aaa/bone')
    face.value = 'L'
    await nextTick()
    expect(cube()).toBe('A')
    expect(wrapper.get('#mode').text()).toBe('surface/composite/aaa/bone')
    expect(wrapper.get('output').text()).toBe('[0,0,0,1]')
    video.value = true
    await nextTick()
    noIndicator()
    face.value = 'P'
    await nextTick()
    noIndicator()
    video.value = false
    source.value = 'blob:final'
    await nextTick()
    noIndicator()
    await wrapper.get('img').trigger('load')
    expect(cube()).toBe('P')
    expect(wrapper.get('#mode').text()).toBe('volume/mip/mip/softTissue')
    expect(wrapper.get('output').text()).toBe(JSON.stringify(createVolumeOrientationQuaternion('P')))
    face.value = 'A'
    source.value = 'blob:bad'
    await nextTick()
    await wrapper.get('img.viewer-image-preload').trigger('error')
    expect(cube()).toBe('P')
    expect(wrapper.get('#mode').text()).toBe('volume/mip/mip/softTissue')
    expect(wrapper.get('output').text()).toBe(JSON.stringify(createVolumeOrientationQuaternion('P')))
    source.value = ''
    await nextTick()
    noIndicator()
  } finally {
    wrapper.unmount()
  }
})
