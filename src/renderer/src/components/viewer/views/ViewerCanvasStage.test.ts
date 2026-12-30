import ViewportVoiOverlay from '../overlays/ViewportVoiOverlay.vue'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { h, nextTick, shallowRef } from 'vue'
import { watchStackDrawing } from '../../../composables/workspace/slices/watchStackDrawing'
import ViewerCanvasStage from './ViewerCanvasStage.vue'
import { repaintVolumeBinding, getPresentedMprDataVersion, getPresentedFrameIdentity, getPresentedExportFrame, getPresentedNumericCorners } from '../../../rendering/presentedExportFrame'
import { acceptSlice, applyLocalSliceOperation, releaseSliceViewport, slicePresentation } from '../../../rendering/slice/runtime'
import * as sliceRenderer from '../../../rendering/slice/renderer'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import type { CornerInfo, OrientationInfo } from '../../../types/viewer'
import { filterWindowTargets } from '../../../composables/workspace/sync/windowSync'
import { createRenderedImageUrlRegistry, invalidateRenderedExportToken } from '../../../composables/workspace/views/renderedImageUrlRegistry'
import { createMprSlabReading, MPR_SLAB_READING } from '../../../composables/workspace/views/mprSlabReading'
import { createFusionReading, FUSION_READING } from '../../../composables/workspace/views/fusionReading'
import { createDefaultMprMipConfig, mprProjectionFrame, type ViewerTabItem } from '../../../types/viewer'

const emptyCornerInfo: CornerInfo = {
  topLeft: [],
  topRight: [],
  bottomLeft: [],
  bottomRight: []
}

const emptyOrientation: OrientationInfo = {
  top: null,
  right: null,
  bottom: null,
  left: null,
  volumeQuaternion: null
}

const imageFrameOverlayStub = {
  props: ['imageFrame'],
  template:
    '<div class="image-frame-overlay-stub" :data-left="imageFrame.left" :data-top="imageFrame.top" :data-width="imageFrame.width" :data-height="imageFrame.height" :data-natural-width="imageFrame.naturalWidth ?? 0" :data-natural-height="imageFrame.naturalHeight ?? 0" />'
}

const annotationOverlayStub = {
  props: ['imageFrame'],
  template:
    '<div class="annotation-overlay-stub" :data-left="imageFrame.left" :data-top="imageFrame.top" :data-width="imageFrame.width" :data-height="imageFrame.height" />'
}

const overlayStubs = {
  VolumeOrientationCube: {
    emits: ['selectFace'],
    template: '<button type="button" class="volume-orientation-cube-stub" @click="$emit(\'selectFace\', \'L\')" />'
  },
  ViewportAnnotationOverlay: annotationOverlayStub,
  ViewportCornerOverlay: {
    props: ['cornerInfo', 'pseudocolorPreset'],
    template:
      '<div class="corner-overlay-stub" :data-top-left="cornerInfo.topLeft[0] ?? \'\'" :data-preset="pseudocolorPreset ?? \'\'" />'
  },
  ViewportCrosshairOverlay: { props: ['mprCrosshair'], template:
    '<div class="crosshair-overlay-stub" :data-x="mprCrosshair?.verticalPosition" :data-y="mprCrosshair?.horizontalPosition" />' },
  ViewportMtfOverlay: imageFrameOverlayStub,
  ViewportMeasurementOverlay: { props: ['imageFrame'], template:
    '<div class="measurement-overlay-stub" :data-left="imageFrame.left" :data-width="imageFrame.width" :data-height="imageFrame.height" />' },
  ViewportOrientationOverlay: { template: '<div class="orientation-overlay-stub" />' },
  ViewportPseudocolorBarOverlay: {
    props: ['pseudocolorPreset', 'windowInfo'],
    template:
      '<div class="pseudocolor-bar-overlay-stub" :data-preset="pseudocolorPreset ?? \'\'" :data-ww="windowInfo?.ww ?? \'\'" :data-wl="windowInfo?.wl ?? \'\'" />'
  },
  ViewportQaWaterOverlay: imageFrameOverlayStub,
  ViewportScaleBarOverlay: { props: ['colorOverride'], template: '<div class="scale-bar-overlay-stub" :data-color-override="colorOverride ?? \'\'" />' },
  ViewportVoiOverlay: imageFrameOverlayStub
}

function mountStage(imageSrc = 'blob:frame-1', props: Record<string, unknown> = {}, realCorners = false, guides = false) {
  return mount(ViewerCanvasStage, {
    props: {
      alt: 'Stack',
      cornerInfo: emptyCornerInfo,
      imageSrc,
      orientation: emptyOrientation,
      placeholder: 'Preview',
      viewportKey: 'single',
      ...props
    },
    global: {
      stubs: { ...overlayStubs, ...(realCorners && { ViewportCornerOverlay: false }),
        ...(guides && { ViewportOrientationOverlay: false, ViewportScaleBarOverlay: false }) }
    }
  })
}

function createPointerMoveEvent(options: { buttons: number; clientX: number; clientY: number }): Event {
  const event = new Event('pointermove', { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    buttons: { value: options.buttons },
    clientX: { value: options.clientX },
    clientY: { value: options.clientY }
  })
  return event
}

function readOverlayFrame(wrapper: ReturnType<typeof mount<typeof ViewerCanvasStage>>) {
  const overlay = wrapper.find('.image-frame-overlay-stub')
  return {
    left: Number(overlay.attributes('data-left')),
    top: Number(overlay.attributes('data-top')),
    width: Number(overlay.attributes('data-width')),
    height: Number(overlay.attributes('data-height')),
    naturalWidth: Number(overlay.attributes('data-natural-width')),
    naturalHeight: Number(overlay.attributes('data-natural-height'))
  }
}

function installQueuedRaf(): { flush: () => void } {
  const callbacks: FrameRequestCallback[] = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    callbacks.push(callback)
    return callbacks.length
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
  return {
    flush: () => {
      const pending = callbacks.splice(0)
      pending.forEach((callback) => callback(0))
    }
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ViewerCanvasStage layout metrics', () => {
  it('discards unfinished normalized points only in the pane that changed size, even between taps', async () => {
    const raf = installQueuedRaf()
    const cancel = vi.fn()
    const keep = vi.fn()
    const stage = mount({
      setup() {
        watchStackDrawing(() => null, shallowRef({ viewportKey: 'compare-a' }), cancel, 'measurement')
        watchStackDrawing(() => null, shallowRef({ viewportKey: 'compare-b' }), keep, 'annotation')
        return () => h(ViewerCanvasStage, {
          alt: 'Stack', cornerInfo: emptyCornerInfo, imageSrc: 'blob:pane', orientation: emptyOrientation,
          placeholder: 'Preview', viewportKey: 'compare-a', draftMeasurementMode: 'draft',
          draftMeasurement: { toolType: 'angle', points: [{ x: 0.2, y: 0.5 }, { x: 0.5, y: 0.5 }] }
        })
      }
    }, { global: { stubs: overlayStubs } })
    try {
      let bounds = new DOMRect(0, 0, 390, 644)
      vi.spyOn(stage.get('[data-active-render-surface]').element, 'getBoundingClientRect').mockImplementation(() => bounds)
      await nextTick()
      raf.flush()
      window.dispatchEvent(new Event('resize'))
      raf.flush()
      expect(cancel).not.toHaveBeenCalled()
      bounds = new DOMRect(0, 0, 844, 247)
      window.dispatchEvent(new Event('resize'))
      raf.flush()
      expect(cancel).toHaveBeenCalledExactlyOnceWith('compare-a')
      expect(keep).not.toHaveBeenCalled()
    } finally { stage.unmount() }
  })

  it('keeps a contained portrait frame calibrated after rotation while the replacement is pending', async () => {
    const raf = installQueuedRaf()
    const stage = mountStage('blob:phone', { scaleBar: { lengthNorm: 100 / 120.75, label: '10 cm' } }, true, true)
    try {
      let bounds = new DOMRect(0, 0, 390, 644)
      vi.spyOn(stage.get('[data-active-render-surface]').element, 'getBoundingClientRect').mockImplementation(() => bounds)
      const image = stage.get('img')
      vi.spyOn(image.element, 'getBoundingClientRect').mockImplementation(() => bounds)
      Object.defineProperties(image.element, { naturalWidth: { value: 390 }, naturalHeight: { value: 644 } })
      await image.trigger('load')
      raf.flush()
      await nextTick()
      const length = () => stage.get<HTMLElement>('[data-png-scale]').element.style.width
      expect(length()).toBe('323px')
      bounds = new DOMRect(0, 0, 844, 247)
      window.dispatchEvent(new Event('resize'))
      await nextTick()
      expect(stage.find('[data-png-scale]').exists()).toBe(false)
      raf.flush()
      await nextTick()
      expect(length()).toBe('124px')
      await stage.setProps({ imageSrc: 'blob:landscape', scaleBar: { lengthNorm: 0.25, label: '5 cm' } })
      raf.flush()
      await nextTick()
      expect(length()).toBe('124px')
      expect(stage.get('[data-png-scale-label]').text()).toBe('10 cm')
      for (const kind of ['measurement', 'annotation']) {
        const overlay = stage.get('.' + kind + '-overlay-stub')
        const width = 247 * 390 / 644
        // Sample zero remains half a bitmap pixel inside the fitted portrait.
        expect(Number(overlay.attributes('data-left'))).toBeCloseTo((844 - width) / 2 + width / (2 * 390))
        expect(Number(overlay.attributes('data-width'))).toBeCloseTo(width)
        expect(Number(overlay.attributes('data-height'))).toBe(247)
      }
    } finally { stage.unmount() }
  })

  it.each(['measure:line', 'stack:annotate:arrow', 'qa:mtf'])('rejects a %s gesture on an old raster and cancels one started before resize', async activeOperation => {
    const raf = installQueuedRaf()
    const stage = mountStage('blob:portrait', { activeOperation })
    try {
      let bounds = new DOMRect(0, 0, 390, 644)
      const surface = stage.get('[data-active-render-surface]').element
      vi.spyOn(surface, 'getBoundingClientRect').mockImplementation(() => bounds)
      const image = stage.get('img')
      vi.spyOn(image.element, 'getBoundingClientRect').mockImplementation(() => bounds)
      Object.defineProperties(image.element, { naturalWidth: { value: 390 }, naturalHeight: { value: 644 } })
      await image.trigger('load')
      raf.flush()
      const target = stage.get('.viewer-viewport')
      const pointer = (type: string) => {
        target.element.dispatchEvent(new PointerEvent(type, { pointerId: 7, isPrimary: true, button: 0 }))
        return nextTick()
      }
      const down = () => pointer('pointerdown')
      await down()
      expect(stage.emitted('pointerDown')).toHaveLength(1)
      bounds = new DOMRect(0, 0, 844, 247)
      window.dispatchEvent(new Event('resize'))
      raf.flush()
      await pointer('pointerup')
      expect(stage.emitted('pointerCancel')).toHaveLength(1)
      expect(stage.emitted('pointerUp')).toBeUndefined()
      await down()
      expect(stage.emitted('pointerDown')).toHaveLength(1)
      await stage.setProps({ activeOperation: 'scroll' })
      await down()
      expect(stage.emitted('pointerDown')).toHaveLength(2)
      bounds = new DOMRect(0, 0, 390, 644)
      window.dispatchEvent(new Event('resize'))
      raf.flush()
      await stage.setProps({ activeOperation })
      await down()
      expect(stage.emitted('pointerDown')).toHaveLength(3)
    } finally { stage.unmount() }
  })

  it('captures only requested and proven DOM guides in the decoded image coordinate system', async () => {
    const raf = installQueuedRaf()
    const urls = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:guide', revokeObjectUrl: () => {} })
    const src = urls.create(new Uint8Array([1]), 'image/png', { viewId: 'guide', exportFrameToken: 'A' })
    const orientation = { ...emptyOrientation, top: 'LP' }
    const opts = { exportViewId: 'guide', orientation, scaleBar: { lengthNorm: 0.25, label: '1 cm' } }
    const get = (directions: boolean, scale: boolean) => getPresentedExportFrame('guide', 'single', { directions, scale })
    const stage = mountStage(src, opts, true, true)
    const box = (el: Element, x: number, y: number, w: number, h: number) =>
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(x,y,w,h))
    try {
      const stageBox = box(stage.get('[data-active-render-surface]').element, 20, 10, 200, 120)
      const img = stage.get('img')
      Object.defineProperties(img.element, { naturalWidth: { value: 200 }, naturalHeight: { value: 100 } })
      const imgBox = box(img.element, 20, 10, 200, 120) // Contained pixels begin at y=20, not y=10.
      await img.trigger('load'); raf.flush(); await nextTick()
      const label = stage.get<HTMLElement>('.viewer-orientation-label')
      label.element.style.cssText = 'font-size:12px;color:rgb(17,34,51)'
      const labelBox = box(label.element, 110, 25, 20, 10)
      const bar = stage.get<HTMLElement>('[data-png-scale-label]')
      bar.element.style.fontSize = '11px'
      box(bar.element, 95, 77, 50, 12)
      const marks = stage.findAll('[data-png-scale-mark]')
      expect(marks).toHaveLength(12)
      marks.forEach((mark,i) => box(mark.element, i ? 94 + (i-1)*5 : 95, i ? 94 : 104, i ? 2 : 50, i ? 12 : 2))
      const proof = get(true,true)?.pngGuides
      expect(proof?.directions).toEqual([{ text:'LP', x:0.5, y:0.1, fontSize:0.12, color:'#112233' }])
      expect(proof?.scale?.label).toMatchObject({ text:'1 cm', x:0.5, y:0.63, fontSize:0.11 })
      expect(proof?.scale?.marks[0]).toMatchObject({ x:0.375, y:0.84, width:0.25, height:0.02 })
      expect(proof?.scale?.marks).toHaveLength(12)
      expect(proof?.scale?.marks.slice(1)).toEqual(marks.slice(1).map((_, i) => ({
        x: (74 + i * 5) / 200, y: 0.74, width: 0.01, height: 0.12,
        color: proof!.scale!.label.color
      })))
      // Backend pixel dimensions are integers; the same pane can lay out at fractional CSS pixels.
      stageBox.mockReturnValue(new DOMRect(20,10,200.375,100))
      imgBox.mockReturnValue(new DOMRect(20,10,200.375,100))
      window.dispatchEvent(new Event('resize')); raf.flush(); await nextTick()
      await stage.setProps({ scaleBar: { lengthNorm: 0.2501, label: '1 cm' } })
      expect(get(false,true)).toBeNull() // Same rounded DOM width, but different metadata for the frozen blob.
      expect(get(true,false)?.pngGuides?.directions).toEqual([
        { text:'LP', x:0.4990625, y:0.2, fontSize:0.12, color:'#112233' }
      ])
      await stage.setProps({ scaleBar: opts.scaleBar })
      expect(get(false,true)?.pngGuides?.scale?.marks).toHaveLength(12)
      stageBox.mockReturnValue(new DOMRect(20,10,210,100))
      imgBox.mockReturnValue(new DOMRect(20,10,210,100))
      window.dispatchEvent(new Event('resize')); raf.flush(); await nextTick()
      expect(get(false,true)).toBeNull()
      stageBox.mockReturnValue(new DOMRect(20,10,200,120))
      imgBox.mockReturnValue(new DOMRect(20,10,200,120))
      window.dispatchEvent(new Event('resize')); raf.flush(); await nextTick()
      bar.element.textContent = 'untrusted'
      expect(get(false,true)).toBeNull()
      expect(get(true,false)?.pngGuides).toEqual({ directions:proof!.directions })
      stageBox.mockClear(); labelBox.mockClear()
      expect(get(false,false)?.pngGuides).toBeUndefined()
      expect(stageBox).not.toHaveBeenCalled(); expect(labelBox).not.toHaveBeenCalled()
      await stage.setProps({ orientation: { ...emptyOrientation, top:'R' } })
      expect(get(true,false)).toBeNull()
      await stage.setProps({ orientation })
      labelBox.mockReturnValue(new DOMRect(110, 10, 20, 9))
      expect(get(true,false)).toBeNull() // In the letterbox; never clamp it onto the pixels.
    } finally { stage.unmount(); urls.revokeAll() }
  })
  it('does not bind guides from a remounted pane to the original cached bitmap', async () => {
    const urls = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:cached-guides', revokeObjectUrl: () => {} })
    const source = urls.create(new Uint8Array([1]), 'image/png', { viewId: 'cached-guides', exportFrameToken: 'A' })
    const opts = { exportViewId: 'cached-guides', showScaleBar: false }
    const first = mountStage(source, { ...opts, orientation: { ...emptyOrientation, left: 'R' } }, true, true)
    await first.get('img').trigger('load')
    first.unmount()
    const next = mountStage(source, { ...opts, orientation: { ...emptyOrientation, volumeQuaternion: [0,0,0,1] } }, true, true)
    try {
      const img = next.get('img')
      Object.defineProperties(img.element, { naturalWidth: { value: 160 }, naturalHeight: { value: 90 } })
      vi.spyOn(img.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(8,4,160,90))
      await img.trigger('load')
      expect(next.find('.volume-orientation-cube-stub').exists()).toBe(true)
      expect(getPresentedExportFrame('cached-guides','single',{ directions:true,scale:false })).toBeNull()
      expect(getPresentedExportFrame('cached-guides','single',{ directions:false,scale:true })?.pngGuides).toEqual({})
    } finally { next.unmount(); urls.revokeAll() }
  })
  it.each(['measure:line', 'annotate:arrow'])('anchors %s to the painted numeric MPR before and after a phase change', async activeOperation => {
    const id = 'changing-mpr'
    const receive = (frameId: string) => acceptSlice({
      protocol: 'slice-v1', byteOrder: 'little', viewId: id, requestId: '', generation: 0, frameId, dataVersion: '1',
      geometry: { width: 1, height: 1, spacing: null, pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4, unit: null, monochrome1: false }],
      metadata: { viewType: 'MPR' }
    }, new Float32Array([1]).buffer)!
    const raf = installQueuedRaf()
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(sliceRenderer, 'drawSlice').mockReturnValue('Canvas2D')
    const stage = mountStage(receive('initial').source, { viewportKey: 'mpr-ax', activeOperation, exportViewId: id })
    try {
      const rect = new DOMRect(0, 0, 390, 465)
      for (const selector of ['canvas.viewer-numeric-slice', '[data-active-render-surface]']) {
        vi.spyOn(stage.get(selector).element, 'getBoundingClientRect').mockReturnValue(rect)
      }
      const paint = async () => {
        window.dispatchEvent(new Event('resize'))
        window.dispatchEvent(new Event('slice-gpu-restored'))
        for (let i = 0; i < 3; i++) { raf.flush(); await nextTick() }
      }
      const target = stage.get('.viewer-viewport')
      const pointer = (type: string, pointerId: number) => {
        target.element.dispatchEvent(new PointerEvent(type, { pointerId, isPrimary: true, button: 0 }))
      }
      await paint()
      pointer('pointerdown', 1)
      expect(stage.emitted('pointerDown')).toHaveLength(1)
      const next = receive('another')
      pointer('pointerup', 1) // Before Vue can even change imageSrc.
      expect(stage.emitted('pointerCancel')).toHaveLength(1)
      expect(stage.emitted('pointerUp')).toBeUndefined()
      await stage.setProps({ imageSrc: next.source })
      pointer('pointerdown', 2)
      expect(stage.emitted('pointerDown')).toHaveLength(1)
      await paint()
      pointer('pointerdown', 3)
      expect(stage.emitted('pointerDown')).toHaveLength(2)
      const last = receive('last')
      await stage.setProps({ imageSrc: last.source })
      await paint()
      pointer('pointerup', 3)
      expect(stage.emitted('pointerCancel')).toHaveLength(2)
      expect(stage.emitted('pointerUp')).toBeUndefined()
      pointer('pointerdown', 4)
      pointer('pointerup', 4)
      expect(stage.emitted('pointerUp')).toHaveLength(1)
    } finally { stage.unmount(); releaseSliceViewport(id) }
  })

  it('keeps remote drawings, zoom anchor and cursor on bitmap centers while VOI and the ruler use edge bounds', async () => {
    const raf = installQueuedRaf()
    const stage = mountStage('blob:pixel', {
      viewportKey: 'mpr-ax', isActive: true, showCrosshair: true,
      mprCrosshair: { centerX: .5, centerY: .25, hitRadius: .1, verticalPosition: .5, horizontalPosition: .25 }
    })
    try {
      const rect = new DOMRect(0, 0, 200, 150)
      const image = stage.get('img')
      const root = stage.get('[data-active-render-surface]')
      const target = stage.get('.viewer-viewport')
      for (const wrapper of [image,root,target]) vi.spyOn(wrapper.element, 'getBoundingClientRect').mockReturnValue(rect)
      Object.defineProperties(image.element, {naturalWidth:{value:400}, naturalHeight:{value:300}})
      await image.trigger('load')
      raf.flush()
      await nextTick()
      expect(readOverlayFrame(stage)).toMatchObject({left:0, top:0, width:200, height:150})
      expect(Number(stage.get('.measurement-overlay-stub').attributes('data-left'))).toBe(.25)
      expect(Number(stage.get('.annotation-overlay-stub').attributes('data-top'))).toBe(.25)
      const cross = stage.get('.crosshair-overlay-stub')
      expect(Number(cross.attributes('data-x'))).toBeCloseTo(100.25 / 200, 9)
      expect(Number(cross.attributes('data-y'))).toBeCloseTo(37.75 / 150, 9)
      target.element.dispatchEvent(new WheelEvent('wheel', { clientX: 101, clientY: 92, ctrlKey: true }))
      expect(stage.emitted('wheelViewport')?.[0][0]).toMatchObject({canvasX:100.75, canvasY:91.75})
    } finally { stage.unmount() }
  })

  it('removes actual letterboxing for loaded remote hover without shifting its outside edge to a sample', async () => {
    const raf = installQueuedRaf()
    const stage = mountStage('blob:letterboxed')
    try {
      const rect = new DOMRect(3, 8, 300, 200)
      const image = stage.get('img')
      const root = stage.get('[data-active-render-surface]')
      const target = stage.get('.viewer-viewport')
      for (const wrapper of [image,root,target]) vi.spyOn(wrapper.element, 'getBoundingClientRect').mockReturnValue(rect)
      Object.defineProperties(image.element, { naturalWidth: {value:400}, naturalHeight:{value:400} })
      await image.trigger('load')
      raf.flush()
      await nextTick()
      const move = (clientX: number) => target.element.dispatchEvent(
        createPointerMoveEvent({ buttons: 0, clientX, clientY: 108 }))
      move(103)
      move(53)
      move(52)
      expect(stage.emitted('hoverViewportChange')).toEqual([
        [{ viewportKey: 'single', x:.25, y:.5 }],
        [{ viewportKey: 'single', x:0, y:.5 }],
        [{ viewportKey: 'single', x:null, y:null }]
      ])
    } finally { stage.unmount() }
  })

  it('keeps the segmentation frame on the painted numeric slice after phone rotation', async () => {
    const id = 'rotated-mpr'
    const view = acceptSlice({
      protocol: 'slice-v1', byteOrder: 'little', viewId: id, requestId: '', generation: 0, frameId: 'same', dataVersion: '1',
      geometry: { width: 1, height: 1, spacing: null, pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4, unit: null, monochrome1: false }],
      metadata: {}
    }, new Float32Array([1]).buffer)!
    const raf = installQueuedRaf()
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(sliceRenderer, 'drawSlice').mockReturnValue('Canvas2D')
    const stage = mountStage(view.source, { viewportKey: 'mpr-ax', exportViewId: id })
    try {
      const canvas = vi.spyOn(stage.get('canvas').element, 'getBoundingClientRect')
      const root = vi.spyOn(stage.get('[data-active-render-surface]').element, 'getBoundingClientRect')
      for (const [width, height] of [[390, 465], [696, 247], [390, 465]]) {
        const rect = new DOMRect(0, 0, width, height)
        canvas.mockReturnValue(rect)
        root.mockReturnValue(rect)
        window.dispatchEvent(new Event('resize'))
        window.dispatchEvent(new Event('slice-gpu-restored'))
        for (let i = 0; i < 3; i++) { raf.flush(); await nextTick() }
        expect(readOverlayFrame(stage)).toEqual({ left: 0, top: 0, width, height, naturalWidth: width, naturalHeight: height })
      }
    } finally { stage.unmount(); releaseSliceViewport(id) }
  })

  it('refuses numeric guides from an old transform, stale layout, or a queued paint', async () => {
    const id = 'guide-paint'
    const unit = [[1,0,0,0], [0,1,0,0], [0,0,1,0], [0,0,0,1]] as const
    const view = acceptSlice({
      protocol:'slice-v1', byteOrder:'little', viewId:id, requestId:'', generation:0, frameId:'one', dataVersion:'1',
      geometry:{ width:1, height:1, spacing:null, pixelToPatient:unit, patientToPixel:unit, frameOfReferenceUid:null },
      layers:[{ key:'image', dtype:'float32', channels:1, byteOffset:0, byteLength:4, unit:null, monochrome1:false }],
      metadata:{}
    }, new Float32Array([1]).buffer)!
    const raf = installQueuedRaf()
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(sliceRenderer,'drawSlice').mockReturnValue('Canvas2D')
    const stage = mountStage(view.source, { exportViewId:id, orientation:{ top:'A', bottom:'P', left:'R', right:'L' },
      showCornerInfo:false }, true,true)
    const get = (directions = true, scale = false) => getPresentedNumericCorners(id,'single','one','1',{ directions,scale })
    try {
      const rect = new DOMRect(2,4,200,100)
      const canvasBox = vi.spyOn(stage.get('canvas').element,'getBoundingClientRect').mockReturnValue(rect)
      vi.spyOn(stage.get('[data-active-render-surface]').element,'getBoundingClientRect').mockReturnValue(rect)
      stage.findAll<HTMLElement>('.viewer-orientation-label').forEach(el=>{
        el.element.style.cssText='color:#778899;font-size:10px'
        vi.spyOn(el.element,'getBoundingClientRect').mockReturnValue(new DOMRect(95,80,10,10))
      })
      expect(get()).toBeNull()
      raf.flush(); await nextTick()
      expect(get()?.pngGuides?.directions?.map(d=>d.text)).toEqual(['A','L','P','R'])
      expect(get(false,true)?.pngGuides).toEqual({}) // No spacing, no fabricated ruler.
      canvasBox.mockReturnValue(new DOMRect(2,4,180,100))
      expect(get()).toBeNull()
      canvasBox.mockReturnValue(rect)
      applyLocalSliceOperation({ viewId:id, opType:'transform2d', hor_flip:true })
      expect(get()).toBeNull()
      raf.flush(); await nextTick()
      expect(get()).toBeNull() // Painted flip, but the old left/right labels are still in the DOM.
      await stage.setProps({ orientation:{ top:'A',bottom:'P',left:'L',right:'R' } })
      expect(get()?.pngGuides?.directions?.map(d=>d.text)).toEqual(['A','R','P','L'])
    } finally { stage.unmount(); releaseSliceViewport(id) }
  })
  it.each(['different view', 'reused view'])('hides the previous stack and its corner text until the first paint of a %s', async change => {
    const raf = installQueuedRaf()
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(sliceRenderer, 'drawSlice').mockReturnValue('Canvas2D')
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 80, 60))
    const install = (viewId: string, seriesId: string, current: number) => acceptSlice({
      protocol: 'slice-v1', byteOrder: 'little', viewId, requestId: '', generation: 0, frameId: 'f' + current, dataVersion: '1',
      geometry: { width: 1, height: 1, spacing: null, pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4, unit: 'HU', monochrome1: false }],
      metadata: { viewType: 'Stack', seriesId, slice_info: { current, total: 10 } }
    }, new Float32Array([current]).buffer)!.source
    const secondId = change === 'different view' ? 'v2' : 'v1'
    const stage = mountStage(install('v1', 'A', 0), { cornerInfo: { ...emptyCornerInfo, topLeft: ['A'] } })
    try {
      // jsdom updates computed visibility only for connected elements.
      document.body.appendChild(stage.element)
      raf.flush()
      await nextTick()
      await stage.setProps({ imageSrc: install('v1', 'A', 1) })
      expect(stage.get('canvas').isVisible()).toBe(true)
      expect(stage.get('.corner-overlay-stub').attributes('data-top-left')).toBe('A')
      await stage.setProps({ imageSrc: install(secondId, 'B', 2), cornerInfo: { ...emptyCornerInfo, topLeft: ['B'] } })
      expect(stage.get('canvas').isVisible()).toBe(false)
      expect(stage.find('.corner-overlay-stub').exists()).toBe(false)
      expect(stage.find('.viewer-loading-card').exists()).toBe(true)
      raf.flush()
      await nextTick()
      expect(stage.get('canvas').isVisible()).toBe(true)
      expect(stage.get('.corner-overlay-stub').attributes('data-top-left')).toBe('B')
      expect(stage.find('.viewer-loading-card').exists()).toBe(false)
    } finally { stage.unmount(); releaseSliceViewport('v1'); releaseSliceViewport('v2') }
  })

  it.each(['stack:measure:line', 'stack:annotate:text', 'qa:mtf', 'qa:ramp', 'segmentation:threshold', 'segmentation:voi'])(
    'gives %s the complete drawing surface, then restores corner actions', async activeOperation => {
      const stage = mountStage('blob:corner', { activeOperation, showCornerInfo: true,
        cornerInfo: { ...emptyCornerInfo, topLeft: ['Im: 11/21'] } }, true)
      try {
        await stage.get('img').trigger('load')
        const corner = stage.get('.viewer-corner-overlay')
        expect(corner.text()).toContain('Im: 11/21')
        expect(corner.classes()).toContain('viewer-corner-overlay--drawing')
        await stage.setProps({ activeOperation: 'stack:pan' })
        expect(corner.classes()).not.toContain('viewer-corner-overlay--drawing')
      } finally { stage.unmount() }
    }
  )

  it.each(['stack:measure:line', 'stack:annotate:text'])('starts %s only on a confirmed, painted Stack plane', async activeOperation => {
    const id = 'editing-stack'
    const install = (current: number) => acceptSlice({
      protocol: 'slice-v1', byteOrder: 'little', viewId: id, requestId: '', generation: 0, frameId: 'f' + current, dataVersion: '1',
      geometry: { width: 1, height: 1, spacing: null, pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4, unit: 'HU', monochrome1: false }],
      metadata: { viewType: 'Stack', slice_info: { current, total: 2 } }
    }, new Float32Array([current]).buffer)!
    const raf = installQueuedRaf()
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(sliceRenderer, 'drawSlice').mockReturnValue('Canvas2D')
    const first = install(0)
    const stage = mountStage(first.source, { activeOperation })
    const down = () => stage.get('.viewer-viewport').trigger('pointerdown')
    const touch = () => stage.get('.viewer-viewport').element.dispatchEvent(
      new PointerEvent('pointerdown', { pointerId: 5, pointerType: 'touch', button: 0 }))
    try {
      vi.spyOn(stage.get('canvas').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 80, 60))
      raf.flush()
      await down()
      expect(stage.emitted('pointerDown')).toHaveLength(1)
      first.requestedIndex = 1
      await down()
      expect(stage.emitted('pendingTouch')).toBeUndefined()
      touch()
      expect(stage.emitted('pendingTouch')).toHaveLength(1)
      expect(stage.emitted('pointerDown')).toHaveLength(1)
      await stage.setProps({ imageSrc: install(1).source })
      await down()
      touch()
      expect(stage.emitted('pendingTouch')).toHaveLength(1)
      expect(stage.emitted('pointerDown')).toHaveLength(1)
      raf.flush()
      await down()
      expect(stage.emitted('pointerDown')).toHaveLength(2)
    } finally { stage.unmount(); releaseSliceViewport(id) }
  })

  it('accepts the next click on a committed ROI without repainting the same pixels', async () => {
    const id = 'numeric-roi'
    const view = acceptSlice({
      protocol: 'slice-v1', byteOrder: 'little', viewId: id, requestId: '', generation: 0, frameId: 'first', dataVersion: '1',
      geometry: { width: 8, height: 8, spacing: [1, 1], pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 256, unit: 'HU', monochrome1: false }],
      metadata: { viewType: 'Stack', slice_info: { current: 0, total: 2 } }
    }, new Float32Array(64).buffer)!
    const raf = installQueuedRaf()
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    const draw = vi.spyOn(sliceRenderer, 'drawSlice').mockReturnValue('Canvas2D')
    const stage = mountStage(view.source, { activeOperation: 'stack:measure:rect' })
    const down = () => stage.get('.viewer-viewport').trigger('pointerdown')
    try {
      vi.spyOn(stage.get('canvas').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 80, 80))
      raf.flush()
      raf.flush()
      draw.mockClear()
      const commit = () => applyLocalSliceOperation({ viewId: id, opType: 'measurement', subOpType: 'rect',
        actionType: 'end', measurementId: 'roi', points: [{ x: .25, y: .25 }, { x: .75, y: .75 }] })
      expect(commit()).toBe(true)
      expect(slicePresentation(view).measurements).toHaveLength(1)
      await down()
      expect(stage.emitted('pointerDown')).toHaveLength(1)
      raf.flush()
      expect(draw).not.toHaveBeenCalled()

      // A measurement refresh must not unlock a pending change to the image.
      applyLocalSliceOperation({ viewId: id, opType: 'transform2d', hor_flip: true })
      applyLocalSliceOperation({ viewId: id, opType: 'measurement', actionType: 'delete', measurementId: 'roi' })
      await down()
      expect(stage.emitted('pointerDown')).toHaveLength(1)
      raf.flush()
      expect(draw).toHaveBeenCalledTimes(1)
      await down()
      expect(stage.emitted('pointerDown')).toHaveLength(2)
    } finally { stage.unmount(); releaseSliceViewport(id) }
  })

  it.each(['AX', 'Stack'])('keeps the %s window and legend on the last paint while the same slice is redrawn', async viewType => {
    const id = 'window-paint'
    const view = acceptSlice({
      protocol: 'slice-v1', byteOrder: 'little', viewId: id, requestId: '', generation: 0, frameId: 'A', dataVersion: '1',
      geometry: { width: 1, height: 1, spacing: null, pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4, unit: 'HU', monochrome1: false }],
      metadata: { viewType, window_info: { ww: 400, wl: 40 }, cornerInfo: { ...emptyCornerInfo, tags: {} } }
    }, new Float32Array([700]).buffer)!
    const raf = installQueuedRaf()
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    const draw = vi.spyOn(sliceRenderer, 'drawSlice').mockReturnValue('WebGL2')
    const caption = () => {
      const { width: ww, center: wl } = view.display.layers.image
      return { cornerInfo: slicePresentation(view).cornerInfo as CornerInfo, pseudocolorWindowInfo: { ww, wl } }
    }
    const stage = mountStage(view.source, { ...caption(), exportViewId: id, activeOperation: 'measure:line', pseudocolorPreset: 'bw' }, true)
    const read = () => getPresentedNumericCorners(id, 'single', 'A', '1')
    const check = (width: number, level: number) => {
      expect(stage.get('.viewer-corner-overlay').text()).toContain('W: ' + width + ' L: ' + level)
      const legend = stage.get('.pseudocolor-bar-overlay-stub')
      expect(legend.attributes('data-ww')).toBe(String(width))
      expect(legend.attributes('data-wl')).toBe(String(level))
    }
    const edit = async (ww: number, wl: number) => {
      applyLocalSliceOperation({ viewId: id, opType: 'window', ww, wl })
      await stage.setProps(caption())
    }
    try {
      const rect = new DOMRect(0, 0, 320, 276)
      for (const selector of ['canvas.viewer-numeric-slice', '[data-active-render-surface]']) {
        vi.spyOn(stage.get(selector).element, 'getBoundingClientRect').mockReturnValue(rect)
      }
      for (let i = 0; i < 3; i++) { raf.flush(); await nextTick() }
      check(400, 40)
      expect(read()).not.toBeNull()
      await edit(0.0147, 700.00049)
      check(400, 40)
      await edit(0.0147, 699.99951)
      check(400, 40)
      expect(read()).toBeNull()
      const down = () => stage.get('.viewer-viewport').element.dispatchEvent(
        new PointerEvent('pointerdown', { pointerId: 1, isPrimary: true, button: 0 }))
      down()
      expect(stage.emitted('pointerDown')).toBeUndefined()
      draw.mockReturnValue('Canvas2D')
      raf.flush()
      expect(read()).toBeNull()
      await nextTick()
      check(0.0147, 699.99951)
      expect(read()?.cornerInfo?.bottomLeft).toContain('W: 0.0147 L: 699.99951')
      await edit(400, 40)
      check(0.0147, 699.99951)
      raf.flush()
      await nextTick()
      check(400, 40)

      // A change to the visible text alone must not wait for a paint that will never come.
      await stage.setProps({ cornerInfo: { ...emptyCornerInfo, tags: { windowLevel: ['WW 400  WL 40'] } } })
      expect(read()?.cornerInfo?.bottomLeft).toContain('WW 400  WL 40')
      down()
      expect(stage.emitted('pointerDown')).toHaveLength(1)
    } finally { stage.unmount(); releaseSliceViewport(id) }
  })

  it('exports the painted numeric pane’s visible corner lines and positions, never a pending paint', async () => {
    const id = 'numeric-export'
    const install = (frameId: string) => acceptSlice({
      protocol: 'slice-v1', byteOrder: 'little', viewId: id, requestId: '', generation: 0, frameId, dataVersion: '1',
      geometry: { width: 1, height: 1, spacing: null, pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4, unit: null, monochrome1: false }],
      metadata: {}
    }, new Float32Array([42]).buffer)!.source
    const raf = installQueuedRaf()
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(sliceRenderer, 'drawSlice').mockReturnValue('Canvas2D')
    const prefs = useUiPreferences(), original = prefs.viewportCornerInfoPreference.value
    prefs.setViewportCornerInfoPreference({ ...original, topLeft: [], topRight: ['transform2dState', 'viewportLocation'],
      bottomLeft: [], bottomRight: [] })
    const lines = ['Rot: 90° / Flip: H', 'Axial 3 mm']
    const stage = mountStage(install('A'), { exportViewId: id, cornerInfo: { ...emptyCornerInfo,
      tags: { transform2dState: [lines[0]], viewportLocation: [lines[1]] } } }, true)
    const read = (frame = 'A') => getPresentedNumericCorners(id, 'single', frame, '1')
    try {
      vi.spyOn(stage.get('canvas.viewer-numeric-slice').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 80, 60))
      expect(read()).toBeNull()
      raf.flush()
      await nextTick()
      expect(stage.findAll('.viewer-corner-block--topRight .viewer-corner-line').map(line => line.text())).toEqual(lines)
      expect(read()?.cornerInfo).toEqual({ ...emptyCornerInfo, topRight: lines })
      applyLocalSliceOperation({ viewId: id, opType: 'transform2d', rotationDegrees: 90, hor_flip: true })
      expect(read()).toBeNull()
      raf.flush()
      expect(read()?.cornerInfo?.topRight).toEqual(lines)
      await stage.setProps({ showCornerInfo: false })
      expect(read()).toEqual({ cornerInfo: null })
      const next = install('B')
      expect(read()).toBeNull()
      const nextLine = 'Rot: 180° / Flip: V'
      await stage.setProps({ imageSrc: next, showCornerInfo: true,
        cornerInfo: { ...emptyCornerInfo, tags: { transform2dState: [nextLine] } } })
      expect(read('B')).toBeNull()
      raf.flush()
      expect(read('B')).toBeNull() // Vue has not committed the new text to the overlay yet.
      await nextTick()
      expect(read()).toBeNull()
      expect(read('B')?.cornerInfo?.topRight).toEqual([nextLine])
      expect(getPresentedFrameIdentity(id,'single')).toMatchObject({ mode:'numeric', frameId:'B', dataVersion:'1' })
    } finally { stage.unmount(); releaseSliceViewport(id); prefs.setViewportCornerInfoPreference(original) }
    expect(read('B')).toBeNull()
  })
  it.each(['same', 'frame', 'version', 'unverified', 'view', 'pending', 'draft'])(
    'permits a completed measurement match only on a verified repaint: %s', async variant => {
      const raf = installQueuedRaf()
      let sequence = 0
      const urls = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:draw' + ++sequence, revokeObjectUrl: () => {} })
      const image = (initial: boolean) => urls.create(new Uint8Array([1]), 'image/png', {
        viewId: !initial && variant === 'view' ? 'other' : 'stage',
        frameId: !initial && variant === 'frame' ? 'B' : 'A',
        dataVersion: !initial && variant === 'version' ? 'study-2' : 'study-1',
        supportsFrameCheck: initial || variant !== 'unverified'
      })
      const source = shallowRef(image(true))
      const cancel = vi.fn()
      const stage = mount({
        setup() {
          watchStackDrawing(() => null, shallowRef({ viewportKey: 'single' }), cancel, 'measurement')
          return () => h(ViewerCanvasStage, {
            alt: 'Stack', cornerInfo: emptyCornerInfo, imageSrc: source.value, orientation: emptyOrientation,
            placeholder: 'Preview', viewportKey: 'single', exportViewId: 'stage',
            draftMeasurementMode: variant === 'draft' ? 'draft' : 'selected',
            draftMeasurement: { measurementId: 'm', toolType: 'line', points: [{ x: .2, y: .5 }, { x: .5, y: .5 }] }
          })
        }
      }, { global: { stubs: overlayStubs } })
      try {
        if (variant !== 'pending') await stage.get('img').trigger('load')
        raf.flush()
        source.value = image(false)
        await nextTick()
        if (variant === 'same') expect(cancel).toHaveBeenCalledExactlyOnceWith('single', true)
        else expect(cancel).toHaveBeenCalledExactlyOnceWith('single')
        if (variant === 'frame') {
          // The intervening B image has not painted. Returning to A must not restore A's selection.
          source.value = image(true)
          await nextTick()
          expect(cancel).toHaveBeenLastCalledWith('single')
        }
      } finally { stage.unmount(); urls.revokeAll() }
    })
  it.each(['measure:line', 'annotate:arrow', 'qa:mtf'])('never completes a %s gesture on a different remote frame, including A to B to A', async activeOperation => {
    const raf = installQueuedRaf()
    const source = createRenderedImageUrlRegistry({ createObjectUrl: vi.fn()
      .mockReturnValueOnce('blob:a1').mockReturnValueOnce('blob:b').mockReturnValueOnce('blob:a2'), revokeObjectUrl: () => {} })
    const image = (frameId: string) => source.create(new Uint8Array([1]), 'image/png', {
      viewId: 'stage', frameId, dataVersion: 'study-1', supportsFrameCheck: true
    })
    const stage = mountStage(image('A'), { exportViewId:'stage', activeOperation })
    const dispatch = (type: string) => stage.get('.viewer-viewport').element.dispatchEvent(
      new PointerEvent(type, { pointerId: 1, isPrimary: true, button: 0 }))
    try {
      await stage.get('img').trigger('load')
      dispatch('pointerdown')
      expect(stage.emitted('pointerDown')).toHaveLength(1)
      for (const id of ['B', 'A']) {
        await stage.setProps({ imageSrc: image(id) })
        await stage.get('img.viewer-image-preload').trigger('load')
        raf.flush()
        raf.flush()
        await nextTick()
      }
      dispatch('pointerup')
      expect(stage.emitted('pointerUp')).toBeUndefined()
      expect(stage.emitted('pointerCancel')).toHaveLength(1)
      dispatch('pointerdown')
      dispatch('pointerup')
      expect(stage.emitted('pointerUp')).toHaveLength(1)
      expect(getPresentedFrameIdentity('stage','single')?.supportsFrameCheck).toBe(true)
    } finally { stage.unmount(); source.revokeAll() }
  })

  it('keeps the previous legend while a fusion recolor is pending and exports only the new confirmed image', async () => {
    const raf = installQueuedRaf()
    let serial = 0
    const urls = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:fusion-' + ++serial, revokeObjectUrl: vi.fn() })
    const key = 'fusion-pet-ax'
    const tab = { key: 'group', viewType: 'PETCTFusion', fusionViewIds: { [key]: 'pet' }, fusionImages: {},
      fusionImageRevisions: {}, fusionPseudocolorPresets: {} } as unknown as ViewerTabItem
    const reading = createFusionReading(() => tab, vi.fn())
    const frame = (revision: number, preset: string) => {
      const imageSrc = urls.create(new Uint8Array([1]), 'image/png', {
        viewId: 'pet', frameId: 'image-' + revision, dataVersion: 'volume', exportFrameToken: 'proof-' + revision
      })
      tab.fusionImages![key] = imageSrc
      tab.fusionImageRevisions![key] = revision
      tab.fusionPseudocolorPresets![key] = preset
      return { imageSrc, pseudocolorPreset: preset }
    }
    const stage = mount(ViewerCanvasStage, {
      props: { ...frame(1, 'bwinverse'), viewportKey: key, exportViewId: 'pet', alt: 'PET', showPseudocolorBar: true,
        cornerInfo: emptyCornerInfo, orientation: emptyOrientation, placeholder: 'Preview' },
      global: { provide: { [FUSION_READING]: reading }, stubs: overlayStubs }
    })
    const legend = () => stage.get('.pseudocolor-bar-overlay-stub').attributes('data-preset')
    try {
      await stage.get('img').trigger('load')
      expect(getPresentedExportFrame('pet', key)?.exportFrameToken).toBe('proof-1')
      const ack = reading.palette(tab, [key], 'rainbow')!
      await nextTick()
      expect(stage.find('[data-testid="fusion-frame-pending"]').exists()).toBe(true)
      expect(legend()).toBe('bwinverse')
      expect(getPresentedFrameIdentity('pet', key)).toBeNull()
      expect(getPresentedExportFrame('pet', key)).toBeNull()
      ack(2)
      await stage.setProps(frame(2, 'rainbow'))
      expect(legend()).toBe('bwinverse')
      expect(getPresentedExportFrame('pet', key)).toBeNull()
      await stage.get('img.viewer-image-preload').trigger('load')
      raf.flush()
      raf.flush()
      await nextTick()
      expect(legend()).toBe('rainbow')
      expect(stage.find('[data-testid="fusion-frame-pending"]').exists()).toBe(false)
      expect(getPresentedExportFrame('pet', key)?.exportFrameToken).toBe('proof-2')
      // This reply was accepted before disconnect, but still in the decoder.
      await stage.setProps(frame(3, 'hotiron'))
      reading.disconnect([tab])
      await nextTick()
      await stage.get('img.viewer-image-preload').trigger('load')
      raf.flush()
      raf.flush()
      await nextTick()
      expect(getPresentedFrameIdentity('pet', key)).toBeNull()
      expect(getPresentedExportFrame('pet', key)).toBeNull()
      const fresh = frame(4, 'hotiron')
      await stage.setProps(fresh)
      reading.received('pet', fresh.imageSrc)
      expect(getPresentedExportFrame('pet', key)).toBeNull()
      await stage.get('img.viewer-image-preload').trigger('load')
      raf.flush()
      raf.flush()
      await nextTick()
      expect(getPresentedExportFrame('pet', key)?.exportFrameToken).toBe('proof-4')
    } finally { stage.unmount(); urls.revokeAll(); reading.clear() }
  })

  it.each([
    ['measure:line', 'slab'], ['annotate:arrow', 'slab'], ['qa:mtf', 'slab'], ['measure:line', 'scroll']
  ])('holds %s and clears the cursor until the requested %s has painted', async (activeOperation, kind) => {
    const raf = installQueuedRaf()
    let serial = 0
    const urls = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:slab' + ++serial, revokeObjectUrl: () => {} })
    const key = 'mpr-sag'
    const config = createDefaultMprMipConfig()
    config.enabled = true
    const tab = { key: 'mpr', seriesId: 'ct', viewType: 'MPR', viewportViewIds: { [key]: 'sag' },
      viewportImages: {}, viewportMprImageRevisions: {}, viewportProjections: {} } as unknown as ViewerTabItem
    const slabs = createMprSlabReading(() => tab, vi.fn())
    const frame = (mm: number, revision: number, preview = false) => {
      config.viewports[key].thickness = mm
      const imageSrc = urls.create(new Uint8Array([1]), 'image/png', {
        viewId: 'sag', frameId: 'frame-' + revision, dataVersion: 'ct', supportsFrameCheck: true
      })
      tab.viewportImages![key] = imageSrc
      tab.viewportMprImageRevisions![key] = revision
      tab.viewportProjections![key] = mprProjectionFrame(imageSrc, key, config, preview)
      return { imageSrc, mprProjection: tab.viewportProjections![key] }
    }
    const stage = mount(ViewerCanvasStage, {
      props: { ...frame(10, 1), viewportKey: key, exportViewId: 'sag', activeOperation, alt: 'MPR',
        cornerInfo: emptyCornerInfo, orientation: emptyOrientation, placeholder: 'Preview' },
      global: { provide: { [MPR_SLAB_READING]: slabs }, stubs: overlayStubs }
    })
    const down = () => stage.get('.viewer-viewport').element.dispatchEvent(
      new PointerEvent('pointerdown', { pointerId: 2, isPrimary: true, button: 0 }))
    try {
      await stage.get('img').trigger('load')
      expect(getPresentedFrameIdentity('sag', key)?.frameId).toBe('frame-1')
      config.viewports[key].thickness = 40
      const receipt = kind === 'scroll' ? slabs.scroll(tab, key)! : slabs.begin(tab, config, 'end')!
      receipt(3)
      down()
      expect(stage.emitted('pointerDown')).toBeUndefined()
      expect(stage.emitted('hoverViewportChange')?.[0][0]).toEqual({ viewportKey: key, x: null, y: null })
      await stage.setProps(frame(16, 2, true))
      await stage.get('img.viewer-image-preload').trigger('load')
      raf.flush()
      raf.flush()
      await nextTick()
      if (kind === 'scroll') {
        expect(stage.get('[role=status]').text()).toMatch(/翻层|requested slice/)
        stage.get('.viewer-viewport').element.dispatchEvent(
          new PointerEvent('pointerdown', { pointerId: 5, pointerType: 'touch', button: 0 }))
        expect(stage.emitted('pendingTouch')).toHaveLength(1)
        expect(stage.emitted('pointerDown')).toBeUndefined()
      } else expect(stage.get('[role=status]').text()).toContain('40 mm')
      expect(stage.find('.measurement-overlay-stub').exists()).toBe(false)
      expect(stage.find('.annotation-overlay-stub').exists()).toBe(false)
      await stage.setProps(frame(40, 3))
      expect(getPresentedFrameIdentity('sag', key)).toBeNull()
      await stage.get('img.viewer-image-preload').trigger('load')
      raf.flush()
      raf.flush()
      await nextTick()
      expect(stage.find('[data-testid=mpr-slab-pending]').exists()).toBe(false)
      expect(getPresentedFrameIdentity('sag', key)?.frameId).toBe('frame-3')
      expect(stage.find('.measurement-overlay-stub').exists()).toBe(true)
      down()
      expect(stage.emitted('pointerDown')).toHaveLength(1)
    } finally { stage.unmount(); slabs.clear(); urls.revokeAll() }
  })

  it.each([
    ['same image', {}, true],
    ['different layer', { index: 2 }, false],
    ['different SOP', { uid: '1.2.4' }, false],
    ['different slice count', { total: 5 }, false],
    ['missing source', { uid: '' }, false],
    ['uncalibrated', { supportsWindowCheck: false }, false],
    ['preview', { supportsFrameCheck: false }, false],
    ['other domain', { windowDomain: '1' }, false],
    ['other unit', { windowUnit: undefined }, false],
    ['reloaded volume', { dataVersion: 'volume::' + 'b'.repeat(64) }, false],
    ['another view', { viewId: 'replacement' }, false]
  ] as const)('restricts window calibration during bitmap refresh: %s', async (_name, changed, allowed) => {
    let next = 0
    const urls = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:stack-' + ++next, revokeObjectUrl: () => {} })
    const source = { dataVersion: 'volume::' + 'a'.repeat(64), domain: '0', unit: 'HU' as const, viewId: 'view' }
    const base = {
      viewId: source.viewId, dataVersion: source.dataVersion, supportsFrameCheck: true,
      supportsWindowCheck: true, windowUnit: 'HU' as const, windowDomain: '0', index: 1, total: 4, uid: '1.2.3'
    }
    const make = (options: Partial<typeof base>) => {
      const frame = { ...base, ...options }
      const metadata = {
        ...frame, frameId: 'f' + next, slice_info: { current: frame.index, total: frame.total },
        mtfPlane: { sliceIndex: frame.index, sopInstanceUid: frame.uid }
      }
      return urls.create(new Uint8Array([1]), 'image/png', metadata)
    }
    const tab = { seriesId: 'series', viewId: 'view', seriesModality: 'CT', viewType: 'Stack',
      initialWindowInfo: { ww: 256, wl: 128, windowSource: source } } as ViewerTabItem
    const targets = () => filterWindowTargets(tab, [{ viewId: 'view', viewportKey: 'single', kind: 'single' }], false)
    const stage = mountStage(make({}), { exportViewId: 'view' })
    try {
      expect(targets()).toEqual([])
      await stage.get('img').trigger('load')
      expect(targets()).toHaveLength(1)
      await stage.setProps({ imageSrc: make(changed) })
      expect(getPresentedFrameIdentity('view', 'single')).toBeNull()
      expect(getPresentedExportFrame('view', 'single')).toBeNull()
      expect(targets()).toHaveLength(allowed ? 1 : 0)
      if (allowed) {
        expect(targets()[0].window?.source).toEqual(source)
        await stage.setProps({ isLoading: true })
        expect(targets()).toEqual([])
        await stage.setProps({ isLoading: false })
        await stage.get('img.viewer-image-preload').trigger('error')
        expect(targets()).toEqual([])
      }
    } finally { stage.unmount(); urls.revokeAll() }
  })

  it('keeps an older server readable without sending it a drawing gesture', async () => {
    const urls = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:legacy', revokeObjectUrl: () => {} })
    const src = urls.create(new Uint8Array([1]),'image/png',{viewId:'legacy', frameId:'f', dataVersion:'1'})
    const stage = mountStage(src, { exportViewId:'legacy',activeOperation:'measure:line' })
    try {
      await stage.get('img').trigger('load')
      const down = () => stage.get('.viewer-viewport').element.dispatchEvent(
        new PointerEvent('pointerdown', { pointerId: 2, isPrimary: true, button: 0 }))
      down()
      expect(stage.emitted('pointerDown')).toBeUndefined()
      await stage.setProps({ activeOperation:'scroll' })
      down()
      expect(stage.emitted('pointerDown')).toHaveLength(1)
      expect(getPresentedFrameIdentity('legacy','single')?.frameId).toBe('f')
    } finally { stage.unmount(); urls.revokeAll() }
  })
  it.each([true, false])('keeps only the proven PET binding while the intermediate bitmap is retired (live=%s)', async live => {
    const raf = installQueuedRaf()
    let serial = 0
    const urls = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:pet' + ++serial, revokeObjectUrl: () => {} })
    const version = 'volume::' + 'd'.repeat(64)
    const source = (frameId?: string) => urls.create(new Uint8Array([1]), 'image/webp', {
      viewId: 'pet', dataVersion: version, frameId, supportsFrameCheck: true, exportFrameToken: frameId
    })
    const first = source('a')
    const stage = mountStage(first, { viewportKey: 'single', exportViewId: 'pet' })
    const retained = () => repaintVolumeBinding({ single: 'pet' })
    try {
      await stage.get('img').trigger('load')
      expect(retained()).toBe(version)
      const intermediate = source(live ? 'b' : undefined)
      await stage.setProps({ imageSrc: intermediate })
      urls.revoke(first)
      await stage.setProps({ imageSrc: source('c') })
      urls.revoke(intermediate)
      await stage.get('img.viewer-image-preload').trigger('load')
      expect(getPresentedFrameIdentity('pet', 'single')).toBeNull()
      expect(getPresentedExportFrame('pet', 'single')).toBeNull()
      expect(retained()).toBe(live ? version : null)
      raf.flush()
      raf.flush()
      await nextTick()
      await stage.get('img.viewer-image-preload').trigger('load')
      expect(getPresentedFrameIdentity('pet', 'single')?.frameId).toBe('c')
    } finally { stage.unmount(); urls.revokeAll() }
  })

  it('preserves only the segmentation picker across a verified same-volume bitmap replacement', async () => {
    let serial = 0
    const urls = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:picker' + ++serial, revokeObjectUrl: () => {} })
    const version = 'volume::' + 'c'.repeat(64)
    const ids = { 'mpr-ax': 'v' }
    const source = (frameId: string, dataVersion = version) => urls.create(new Uint8Array([1]), 'image/webp', {
      viewId: 'v', dataVersion, frameId, supportsFrameCheck: true
    })
    const first = source('A')
    const stage = mountStage(first, { viewportKey: 'mpr-ax', exportViewId: 'v' })
    const choose = () => getPresentedMprDataVersion(ids, 'choose-import')
    try {
      expect(choose()).toBeNull()
      await stage.get('img').trigger('load')
      expect(choose()).toBe(version)
      invalidateRenderedExportToken(first)
      expect(getPresentedMprDataVersion(ids)).toBeNull()
      expect(choose()).toBe(version)
      await stage.setProps({ imageSrc: source('B') })
      expect(choose()).toBe(version)
      expect(getPresentedMprDataVersion(ids)).toBeNull()
      expect(getPresentedFrameIdentity('v', 'mpr-ax')).toBeNull()
      await stage.setProps({ isLoading: true })
      expect(choose()).toBeNull()
      await stage.setProps({ isLoading: false })
      await stage.get('img.viewer-image-preload').trigger('load')
      expect(getPresentedMprDataVersion(ids)).toBe(version)
      await stage.setProps({ imageSrc: source('C', 'volume::' + 'a'.repeat(64)) })
      expect(choose()).toBeNull()
      await stage.setProps({ imageSrc: source('D') })
      expect(choose()).toBeNull()
    } finally { stage.unmount(); urls.revokeAll() }
  })

  it('pins live export to the decoded source independently of the PNG cache', async () => {
    let serial = 0
    const urls = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:live' + ++serial, revokeObjectUrl: () => {} })
    const source = (frameId: string) => urls.create(new Uint8Array([1]), 'image/webp', {
      viewId: 'v', dataVersion: 'volume::test', frameId
    })
    const a = source('A'), b = source('B')
    const stage = mountStage(a, { exportViewId: 'v' })
    const read = () => getPresentedFrameIdentity('v', 'single')
    try {
      expect(read()).toBeNull()
      await stage.get('img').trigger('load')
      expect(read()).toEqual({ mode:'remote', frameId:'A', dataVersion:'volume::test' })
      expect(getPresentedFrameIdentity('v','mpr-cor')).toBeNull()
      expect(getPresentedExportFrame('v','single')).toBeNull()
      await stage.setProps({ imageSrc: b })
      expect(read()).toBeNull()
      await stage.get('img.viewer-image-preload').trigger('load')
      expect(read()?.frameId).toBe('B')
      await stage.setProps({ isLoading: true })
      expect(read()).toBeNull()
      await stage.setProps({ isLoading: false, exportViewId:'other' })
      expect(read()).toBeNull()
      expect(getPresentedFrameIdentity('other','single')).toBeNull()
    } finally { stage.unmount(); urls.revokeAll() }
    expect(read()).toBeNull()
  })
  it('does not rebind cached phase pixels to new corner text after a pane remount', async () => {
    const urls = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:cached-phase', revokeObjectUrl: () => {} })
    const source = urls.create(new Uint8Array([1]), 'image/png', { viewId: 'phase-a', exportFrameToken: 'A' })
    const props = { exportViewId: 'phase-a', viewportKey: 'mpr-ax', cornerInfo: { ...emptyCornerInfo, topRight: ['phase A'] } }
    const get = () => getPresentedExportFrame('phase-a', 'mpr-ax')
    const first = mountStage(source, props)
    await first.get('img').trigger('load')
    expect(get()?.cornerInfo?.topRight).toEqual(['phase A'])
    first.unmount()
    expect(get()).toBeNull()
    const next = mountStage(source, { ...props, cornerInfo: { ...emptyCornerInfo, topRight: ['later'] } })
    try {
      expect(get()).toBeNull()
      await next.get('img').trigger('load')
      expect(get()?.cornerInfo?.topRight).toEqual(['phase A'])
    } finally { next.unmount(); urls.revokeAll() }
  })
  it('requires matching loaded pixels, wire identity and pane overlays for legacy export', async () => {
    let serial = 0
    const urls = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:proof' + ++serial, revokeObjectUrl: () => {} })
    const source = (token?: string) => urls.create(new Uint8Array([1]), 'image/png', { viewId: 'v', exportFrameToken: token })
    const a = source('A'), b = source('B')
    const measurement = (id: string) => ({ measurementId: id, toolType: 'line' as const, points: [], labelLines: [id] })
    const corners = (id: string) => ({ ...emptyCornerInfo, topRight: [id], tags: { patientName: [id] } })
    const stage = mountStage(a, { exportViewId: 'v', measurements: [measurement('A')], cornerInfo: corners('显示 A') })
    const get = () => getPresentedExportFrame('v', 'single')
    try {
      expect(get()).toBeNull()
      await stage.get('img').trigger('load')
      expect(get()).toMatchObject({ exportFrameToken: 'A', measurements: [measurement('A')] })
      expect(get()).toMatchObject({ cornerInfoFrameToken: 'A', cornerInfo: { topRight: ['显示 A'] } })
      await stage.setProps({ cornerInfo: corners('later metadata'), measurements: [measurement('late')] })
      expect(get()).toMatchObject({ cornerInfoFrameToken: 'A', cornerInfo: { topRight: ['显示 A'] }, measurements: [measurement('A')] })
      expect(getPresentedExportFrame('v', 'mpr-ax')).toBeNull()
      await stage.setProps({ imageSrc: b, measurements: [measurement('B')], cornerInfo: corners('显示 B') })
      expect(get()).toBeNull()
      await stage.get('img.viewer-image-preload').trigger('load')
      const proof = get()!
      expect(proof).toMatchObject({ exportFrameToken: 'B', measurements: [measurement('B')] })
      expect(proof).toMatchObject({ cornerInfoFrameToken: 'B', cornerInfo: { topRight: ['显示 B'] } })
      await stage.setProps({ showCornerInfo: false })
      expect(get()).toMatchObject({ cornerInfoFrameToken: null, cornerInfo: null })
      proof.measurements[0]!.labelLines[0] = 'changed'
      expect(get()?.measurements[0]?.labelLines).toEqual(['B'])
      await stage.setProps({ exportViewId: 'other' })
      expect(get()).toBeNull()
      expect(getPresentedExportFrame('other', 'single')).toBeNull()
      await stage.setProps({ exportViewId: 'v', imageSrc: source() })
      expect(get()).toBeNull()
    } finally { stage.unmount(); urls.revokeAll() }
    expect(get()).toBeNull()
  })
  it('preserves trackpad wheel metadata for server-side gesture routing', () => {
    const wrapper = mountStage()
    const viewport = wrapper.get('.viewer-viewport')
    vi.spyOn(viewport.element, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 320,
      bottom: 240,
      width: 320,
      height: 240,
      x: 0,
      y: 0,
      toJSON: () => ({})
    } as DOMRect)

    viewport.element.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      clientX: 80,
      clientY: 60,
      deltaX: 3,
      deltaY: -12,
      deltaMode: WheelEvent.DOM_DELTA_PIXEL
    }))

    expect(wrapper.emitted('wheelViewport')).toEqual([[
      {
        viewportKey: 'single',
        deltaX: 3,
        deltaY: -12,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        ctrlKey: true,
        canvasX: 80,
        canvasY: 60,
        canvasWidth: 320,
        canvasHeight: 240
      }
    ]])
    wrapper.unmount()
  })

  it('moves the 3D cube only below visible right-hand corner labels', async () => {
    const wrapper = mountStage('blob:volume', {
      viewportKey: 'volume',
      cornerInfo: { ...emptyCornerInfo, topLeft: ['longer'], topRight: ['one', 'two'] },
      orientation: { ...emptyOrientation, volumeQuaternion: [0, 0, 0, 1] }
    }, true)
    const top = () => wrapper.get<HTMLElement>('.volume-orientation-cube-stub').element.style.top
    const setHeight = (side: string, value: number) => {
      const panel = wrapper.get('.viewer-corner-block--' + side).element
      Object.defineProperty(panel, 'offsetHeight', { configurable: true, value })
    }
    await wrapper.get('img').trigger('load')
    setHeight('topLeft', 95)
    setHeight('topRight', 54)
    window.dispatchEvent(new Event('resize'))
    await wrapper.vm.$nextTick()
    await wrapper.vm.$nextTick()
    expect(top()).toBe('58px')
    setHeight('topRight', 68)
    window.dispatchEvent(new Event('resize'))
    await wrapper.vm.$nextTick()
    expect(top()).toBe('72px')
    await wrapper.setProps({ showCornerInfo: false })
    await wrapper.vm.$nextTick()
    expect(top()).toBe('14px')
    wrapper.unmount()
  })

  it('shows the 3D direction cube for a layout slot only after that view has presented a raster', async () => {
    const orientation: OrientationInfo = {
      ...emptyOrientation,
      volumeQuaternion: [0, 0, 0, 1]
    }

    const wrapper = mountStage('blob:volume', {
      viewportKey: 'slot-1-1',
      orientation,
      showVolumeOrientationCube: true
    })

    expect(wrapper.find('.volume-orientation-cube-stub').exists()).toBe(false)
    await wrapper.get('img').trigger('load')
    expect(wrapper.find('.volume-orientation-cube-stub').exists()).toBe(true)
    await wrapper.setProps({ mediaViewId: 'other-volume' })
    expect(wrapper.find('.volume-orientation-cube-stub').exists()).toBe(false)
    wrapper.unmount()
  })

  it('hides the 3D direction cube when the viewport setting is disabled', async () => {
    const orientation: OrientationInfo = {
      ...emptyOrientation,
      volumeQuaternion: [0, 0, 0, 1]
    }

    const wrapper = mountStage('blob:volume', {
      viewportKey: 'volume',
      orientation,
      showVolumeOrientationCube: false
    })
    await wrapper.get('img').trigger('load')

    expect(wrapper.find('.volume-orientation-cube-stub').exists()).toBe(false)
    wrapper.unmount()
  })

  it('emits selected anatomical orientation faces from the 3D direction cube', async () => {
    const orientation: OrientationInfo = {
      ...emptyOrientation,
      volumeQuaternion: [0, 0, 0, 1]
    }

    const wrapper = mountStage('blob:volume', {
      viewportKey: 'volume',
      orientation,
      showVolumeOrientationCube: true
    })

    await wrapper.get('img').trigger('load')
    await wrapper.get('.volume-orientation-cube-stub').trigger('click')
    expect(wrapper.emitted('volumeOrientationSelect')).toEqual([['L']])
    wrapper.unmount()
  })

  it('coalesces resize and image changes into one layout measurement per animation frame', async () => {
    let resizeCallback: ResizeObserverCallback = () => undefined
    class ResizeObserverStub {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()

      constructor(callback: ResizeObserverCallback) {
        resizeCallback = callback
      }
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)

    const rafCallbacks: FrameRequestCallback[] = []
    const requestAnimationFrameSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      rafCallbacks.push(callback)
      return rafCallbacks.length
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () =>
        ({
          left: 0,
          top: 0,
          right: 100,
          bottom: 80,
          width: 100,
          height: 80,
          x: 0,
          y: 0,
          toJSON: () => ({})
        }) as DOMRect
    )
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(100)
    vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(80)

    const wrapper = mountStage()
    await nextTick()

    resizeCallback([], {} as ResizeObserver)
    resizeCallback([], {} as ResizeObserver)
    await wrapper.setProps({ imageSrc: 'blob:frame-2' })
    await wrapper.setProps({ imageSrc: 'blob:frame-3' })

    expect(requestAnimationFrameSpy).toHaveBeenCalledTimes(1)

    rafCallbacks.shift()?.(16)
    resizeCallback([], {} as ResizeObserver)

    expect(requestAnimationFrameSpy).toHaveBeenCalledTimes(2)

    wrapper.unmount()
  })

  it('keeps the previous valid image frame while a replacement image is loading', async () => {
    let naturalWidth = 100
    let naturalHeight = 50
    const raf = installQueuedRaf()
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () =>
        ({
          left: 0,
          top: 0,
          right: 200,
          bottom: 100,
          width: 200,
          height: 100,
          x: 0,
          y: 0,
          toJSON: () => ({})
        }) as DOMRect
    )
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockImplementation(() => naturalWidth)
    vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockImplementation(() => naturalHeight)

    const wrapper = mountStage('blob:frame-1')
    await nextTick()
    raf.flush()
    await nextTick()
    expect(readOverlayFrame(wrapper)).toMatchObject({
      left: 0,
      top: 0,
      width: 200,
      height: 100,
      naturalWidth: 100,
      naturalHeight: 50
    })

    naturalWidth = 0
    naturalHeight = 0
    await wrapper.setProps({ imageSrc: 'blob:frame-2' })
    await nextTick()
    expect(wrapper.get('img.viewer-image').attributes('src')).toBe('blob:frame-1')
    expect(wrapper.get('img.viewer-image-preload').attributes('src')).toBe('blob:frame-2')
    raf.flush()
    await nextTick()

    expect(readOverlayFrame(wrapper)).toMatchObject({
      left: 0,
      top: 0,
      width: 200,
      height: 100,
      naturalWidth: 100,
      naturalHeight: 50
    })

    wrapper.unmount()
  })

  it('updates the stable image frame after the new image load completes', async () => {
    let naturalWidth = 100
    let naturalHeight = 50
    const raf = installQueuedRaf()
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () =>
        ({
          left: 0,
          top: 0,
          right: 200,
          bottom: 100,
          width: 200,
          height: 100,
          x: 0,
          y: 0,
          toJSON: () => ({})
        }) as DOMRect
    )
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockImplementation(() => naturalWidth)
    vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockImplementation(() => naturalHeight)

    const wrapper = mountStage('blob:frame-1')
    await nextTick()
    raf.flush()
    await nextTick()

    naturalWidth = 0
    naturalHeight = 0
    await wrapper.setProps({ imageSrc: 'blob:frame-2' })
    await nextTick()
    raf.flush()
    await nextTick()
    expect(readOverlayFrame(wrapper)).toMatchObject({
      width: 200,
      height: 100,
      naturalWidth: 100,
      naturalHeight: 50
    })

    naturalWidth = 50
    naturalHeight = 100
    await wrapper.get('img.viewer-image-preload').trigger('load')
    await nextTick()
    await wrapper.get('img.viewer-image').trigger('load')
    await nextTick()
    raf.flush()
    await nextTick()

    expect(wrapper.get('img.viewer-image').attributes('src')).toBe('blob:frame-2')
    expect(wrapper.find('img.viewer-image-preload').exists()).toBe(false)
    expect(readOverlayFrame(wrapper)).toMatchObject({
      left: 75,
      top: 0,
      width: 50,
      height: 100,
      naturalWidth: 50,
      naturalHeight: 100
    })

    wrapper.unmount()
  })

  it.each(['measure:line', 'annotate:arrow', 'qa:mtf'])('hides the old bitmap and blocks %s across owners, while retaining a pending same-view slice', async activeOperation => {
    let next = 0
    const urls = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:pane-' + ++next, revokeObjectUrl: () => {} })
    const image = (viewId: string, dataVersion: string, frameId?: string) =>
      urls.create(new Uint8Array([1]), 'image/png', { viewId, dataVersion, frameId, supportsFrameCheck: true })
    const a = image('a', 'first', 'a0')
    const queued = image('a', 'first', 'a1')
    const b = image('b', 'second', 'b0')
    const wrapper = mountStage(a, { exportViewId: 'a', activeOperation })
    document.body.appendChild(wrapper.element)
    const draw = () => wrapper.get('.viewer-viewport').element.dispatchEvent(
      new PointerEvent('pointerdown', { button: 0, isPrimary: true, pointerId: 3 }))
    try {
      expect(wrapper.get('img').isVisible()).toBe(false)
      expect(wrapper.get('img').attributes('aria-hidden')).toBe('true')
      expect(wrapper.get('img').attributes('hidden')).toBeDefined()
      await wrapper.get('img').trigger('load')
      expect(wrapper.get('img').isVisible()).toBe(true)
      expect(wrapper.get('img').attributes('hidden')).toBeUndefined()
      expect(wrapper.get('img').attributes('aria-hidden')).toBeUndefined()
      await wrapper.setProps({ imageSrc: queued })
      expect(wrapper.get('img.viewer-image-buffer--active').attributes('src')).toBe(a)
      expect(wrapper.find('.measurement-overlay-stub').exists()).toBe(true)
      const late = wrapper.get('img.viewer-image-preload')
      expect(late.attributes('hidden')).toBeDefined()
      expect(wrapper.get('img.viewer-image-buffer--active').isVisible()).toBe(true)
      await wrapper.setProps({ exportViewId: 'b', imageSrc: b })
      expect(wrapper.findAll('img').map(element => element.attributes('src'))).toEqual([b])
      expect(wrapper.find('.measurement-overlay-stub').exists()).toBe(false)
      expect(wrapper.get('img').isVisible()).toBe(false)
      await late.trigger('load')
      expect(wrapper.get('img').isVisible()).toBe(false)
      expect(getPresentedFrameIdentity('b', 'single')).toBeNull()
      draw()
      expect(wrapper.emitted('pointerDown')).toBeUndefined()
      await wrapper.get('img').trigger('load')
      expect(wrapper.get('img').isVisible()).toBe(true)
      expect(getPresentedFrameIdentity('b', 'single')?.frameId).toBe('b0')
      expect(wrapper.find('.measurement-overlay-stub').exists()).toBe(true)
      await wrapper.setProps({ imageSrc: image('b', 'replacement') })
      expect(wrapper.find('img.viewer-image-preload').exists()).toBe(false)
      expect(wrapper.find('.measurement-overlay-stub').exists()).toBe(false)
      await wrapper.setProps({ imageSrc: a })
      expect(wrapper.find('img').exists()).toBe(false)
      draw()
      expect(wrapper.emitted('pointerDown')).toBeUndefined()
      await wrapper.setProps({ exportViewId: 'a' })
      await wrapper.get('img').trigger('load')
      expect(getPresentedFrameIdentity('a', 'single')?.frameId).toBe('a0')
      await wrapper.setProps({ imageSrc: '' })
      expect(wrapper.find('img').exists()).toBe(false)
      expect(wrapper.find('.measurement-overlay-stub').exists()).toBe(false)
    } finally { wrapper.unmount(); urls.revokeAll() }
  })
  it.each(['registered', 'legacy'])('does not relabel an unchanged %s URL with a different view', async kind => {
    const urls = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:owned', revokeObjectUrl: () => {} })
    const src = kind === 'registered'
      ? urls.create(new Uint8Array([1]), 'image/png', { viewId: 'first' })
      : 'blob:unregistered'
    const wrapper = mountStage(src, { exportViewId: 'first', cornerInfo: { ...emptyCornerInfo, topLeft: ['A'] } })
    try {
      await wrapper.get('img').trigger('load')
      expect(wrapper.get('.corner-overlay-stub').attributes('data-top-left')).toBe('A')
      await wrapper.setProps({ exportViewId: 'second', cornerInfo: { ...emptyCornerInfo, topLeft: ['B'] } })
      expect(wrapper.find('img').exists()).toBe(false)
      expect(wrapper.find('.corner-overlay-stub').exists()).toBe(false)
      expect(wrapper.find('.measurement-overlay-stub').exists()).toBe(false)
      await wrapper.setProps({ imageSrc: 'blob:second' })
      expect(wrapper.find('.corner-overlay-stub').exists()).toBe(false)
      await wrapper.get('img').trigger('load')
      expect(wrapper.get('.corner-overlay-stub').attributes('data-top-left')).toBe('B')
    } finally { wrapper.unmount(); urls.revokeAll() }
  })
  it('decodes a rapid A → B → A return even when the same DOM slot was retiring A', async () => {
    const raf = installQueuedRaf()
    const wrapper = mountStage('blob:A', { sourceSliceIndex: 0 })
    const first = wrapper.get('img')
    await first.trigger('load')
    await wrapper.setProps({ imageSrc: 'blob:B', sourceSliceIndex: 1 })
    await wrapper.get('img.viewer-image-preload').trigger('load')
    await wrapper.setProps({ imageSrc: 'blob:A', sourceSliceIndex: 0 })
    raf.flush()
    raf.flush()
    await nextTick()
    await nextTick()
    const returning = wrapper.get('img.viewer-image-preload')
    expect(returning.element).not.toBe(first.element)
    await returning.trigger('load')
    expect(wrapper.get('img.viewer-image-buffer--active').attributes('src')).toBe('blob:A')
    expect(wrapper.emitted('framePresented')?.at(-1)).toEqual([{ viewportKey: 'single', sourceSliceIndex: 0 }])
    await wrapper.setProps({ imageSrc: 'blob:C', sourceSliceIndex: 2 })
    raf.flush()
    raf.flush()
    await nextTick()
    expect(wrapper.get('img.viewer-image-preload').attributes('src')).toBe('blob:C')
    wrapper.unmount()
  })

  it('finishes the current window frame and then catches up to the latest queued frame', async () => {
    const raf = installQueuedRaf()
    const wrapper = mountStage('blob:frame-1', { sourceSliceIndex: 0 })
    await wrapper.setProps({ imageSrc: 'blob:frame-2', sourceSliceIndex: 1 })
    await nextTick()
    const currentPreload = wrapper.get('img.viewer-image-preload')

    await wrapper.setProps({ imageSrc: 'blob:frame-3', sourceSliceIndex: 2 })
    await wrapper.setProps({ imageSrc: 'blob:frame-4', sourceSliceIndex: 3 })
    await nextTick()
    expect(wrapper.get('img.viewer-image').attributes('src')).toBe('blob:frame-1')
    expect(wrapper.get('img.viewer-image-preload').attributes('src')).toBe('blob:frame-2')

    await currentPreload.trigger('load')
    await nextTick()
    expect(wrapper.get('img.viewer-image').attributes('src')).toBe('blob:frame-2')
    expect(wrapper.emitted('framePresented')?.at(-1)).toEqual([{
      viewportKey: 'single',
      sourceSliceIndex: 1
    }])
    expect(wrapper.findAll('img.viewer-image-buffer').map((image) => image.attributes('src'))).toEqual([
      'blob:frame-2',
      'blob:frame-1'
    ])
    raf.flush()
    await nextTick()
    expect(wrapper.find('img.viewer-image-preload').exists()).toBe(false)
    raf.flush()
    await nextTick()
    expect(wrapper.get('img.viewer-image-preload').attributes('src')).toBe('blob:frame-4')

    await wrapper.get('img.viewer-image-preload').trigger('load')
    await nextTick()
    expect(wrapper.get('img.viewer-image').attributes('src')).toBe('blob:frame-4')
    expect(wrapper.emitted('framePresented')?.at(-1)).toEqual([{
      viewportKey: 'single',
      sourceSliceIndex: 3
    }])
    wrapper.unmount()
  })

  it('keeps displayed and decoding object URLs alive until the replacement is presented', async () => {
    const raf = installQueuedRaf()
    const revokeObjectUrl = vi.fn()
    let objectUrlIndex = 0
    const registry = createRenderedImageUrlRegistry({
      createObjectUrl: vi.fn(() => `blob:leased-frame-${++objectUrlIndex}`),
      revokeObjectUrl
    })
    const frame1 = registry.create(new Uint8Array([1]), 'image/webp')
    const frame2 = registry.create(new Uint8Array([2]), 'image/webp')
    const frame3 = registry.create(new Uint8Array([3]), 'image/webp')
    const wrapper = mountStage(frame1)

    await wrapper.setProps({ imageSrc: frame2 })
    await nextTick()
    registry.revoke(frame1)
    registry.revoke(frame2)
    expect(revokeObjectUrl).not.toHaveBeenCalled()

    await wrapper.get('img.viewer-image-preload').trigger('load')
    await nextTick()
    expect(wrapper.get('img.viewer-image').attributes('src')).toBe(frame2)
    expect(revokeObjectUrl).not.toHaveBeenCalledWith(frame1)
    raf.flush()
    await nextTick()
    expect(revokeObjectUrl).not.toHaveBeenCalledWith(frame1)
    raf.flush()
    await nextTick()
    expect(revokeObjectUrl).toHaveBeenCalledWith(frame1)
    expect(revokeObjectUrl).not.toHaveBeenCalledWith(frame2)

    await wrapper.setProps({ imageSrc: frame3 })
    await nextTick()
    registry.revoke(frame3)
    await wrapper.get('img.viewer-image-preload').trigger('load')
    await nextTick()
    expect(wrapper.get('img.viewer-image').attributes('src')).toBe(frame3)
    expect(revokeObjectUrl).not.toHaveBeenCalledWith(frame2)
    raf.flush()
    await nextTick()
    expect(revokeObjectUrl).not.toHaveBeenCalledWith(frame2)
    raf.flush()
    await nextTick()
    expect(revokeObjectUrl).toHaveBeenCalledWith(frame2)
    expect(revokeObjectUrl).not.toHaveBeenCalledWith(frame3)

    wrapper.unmount()
    expect(revokeObjectUrl).toHaveBeenCalledWith(frame3)
  })

  it('keeps a failed initial image non-interactive until a replacement is presented', async () => {
    const wrapper = mountStage('blob:failed-A', { exportViewId: 'a', activeOperation: 'measure:line' })
    const draw = () => wrapper.get('.viewer-viewport').element.dispatchEvent(
      new PointerEvent('pointerdown', { button: 0, isPrimary: true, pointerId: 9 }))
    try {
      await wrapper.get('img').trigger('error')
      expect(wrapper.find('[role="alert"]').exists()).toBe(true)
      expect(wrapper.find('.measurement-overlay-stub').exists()).toBe(false)
      expect(wrapper.find('.corner-overlay-stub').exists()).toBe(false)
      draw()
      expect(wrapper.emitted('pointerDown')).toBeUndefined()
      expect(wrapper.emitted('framePresented')).toBeUndefined()
      await wrapper.setProps({ imageSrc: 'blob:replacement-A' })
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
      await wrapper.get('img[src="blob:replacement-A"]').trigger('load')
      expect(wrapper.find('.measurement-overlay-stub').exists()).toBe(true)
      expect(wrapper.emitted('framePresented')).toHaveLength(1)
      await wrapper.setProps({ exportViewId: 'b', imageSrc: 'blob:failed-B', isLoading: true })
      await wrapper.get('img').trigger('error')
      expect(wrapper.find('[role="alert"]').exists()).toBe(true)
      expect(wrapper.find('.corner-overlay-stub').exists()).toBe(false)
      draw()
      expect(wrapper.emitted('pointerDown')).toBeUndefined()
      await wrapper.setProps({ imageSrc: 'blob:replacement-B', isLoading: false })
      await wrapper.get('img[src="blob:replacement-B"]').trigger('load')
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
      expect(wrapper.find('.measurement-overlay-stub').exists()).toBe(true)
    } finally { wrapper.unmount() }
  })

  it.each(['load', 'error'] as const)('retries an offline replacement blob once and waits for %s before changing the displayed identity', async outcome => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const registry = createRenderedImageUrlRegistry({
      createObjectUrl: vi.fn().mockReturnValueOnce('blob:original').mockReturnValueOnce('blob:retry'),
      revokeObjectUrl: vi.fn()
    })
    const make = (index: number) => registry.create(new Uint8Array([index]), 'image/png', {
      viewId: 'test', frameId: 'frame-' + index, dataVersion: 'same', supportsFrameCheck: true,
      slice_info: { current: index, total: 3 }, mtfPlane: { sliceIndex: index, sopInstanceUid: '1.2.' + index }
    })
    const first = make(0), second = make(1)
    const stage = mountStage(first, { exportViewId: 'test', sourceSliceIndex: 0, activeOperation: 'measure:line' })
    const identity = () => getPresentedFrameIdentity('test', 'single')
    const draw = () => stage.get('.viewer-viewport').element.dispatchEvent(
      new PointerEvent('pointerdown', { button: 0, pointerId: 1, isPrimary: true }))
    try {
      await stage.get('img').trigger('load')
      expect(identity()?.stackSource?.index).toBe(0)
      await stage.setProps({ imageSrc: second, sourceSliceIndex: 1 })
      const failed = stage.get('img.viewer-image-preload')
      await failed.trigger('error')
      expect(stage.find('img.viewer-image-preload').exists()).toBe(false)
      window.dispatchEvent(new Event('online'))
      await nextTick()
      expect(stage.find('img.viewer-image-preload').exists()).toBe(false)
      online.mockReturnValue(true)
      window.dispatchEvent(new Event('online'))
      await nextTick()
      const retry = stage.get('img.viewer-image-preload')
      expect(retry.element).not.toBe(failed.element)
      expect(retry.attributes('src')).toBe(second)
      await failed.trigger('load')
      expect(identity()).toBeNull()
      expect(stage.get('img.viewer-image-buffer--active').attributes('src')).toBe(first)
      expect(stage.emitted('framePresented')).toHaveLength(1)
      draw()
      expect(stage.emitted('pointerDown')).toBeUndefined()
      if (outcome === 'error') online.mockReturnValue(false)
      await retry.trigger(outcome)
      if (outcome === 'load') {
        expect(identity()?.stackSource).toEqual({ index: 1, total: 3, sopInstanceUid: '1.2.1' })
        expect(stage.emitted('framePresented')?.at(-1)).toEqual([{ viewportKey: 'single', sourceSliceIndex: 1 }])
        draw()
        expect(stage.emitted('pointerDown')).toHaveLength(1)
      } else {
        online.mockReturnValue(true)
        window.dispatchEvent(new Event('online'))
        await nextTick()
        expect(stage.find('img.viewer-image-preload').exists()).toBe(false)
        expect(stage.get('img.viewer-image-buffer--active').attributes('src')).toBe(first)
        expect(identity()).toBeNull()
        expect(stage.emitted('framePresented')).toHaveLength(1)
        draw()
        expect(stage.emitted('pointerDown')).toBeUndefined()
      }
    } finally {
      stage.unmount()
      registry.revoke(first)
      registry.revoke(second)
    }
  })

  it.each(['replace', 'clear', 'unmount'])('releases an offline replacement on %s before reconnecting', async action => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const remove = vi.spyOn(window, 'removeEventListener')
    const revokeObjectUrl = vi.fn()
    const registry = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:waiting', revokeObjectUrl })
    const queued = registry.create(new Uint8Array([2]), 'image/png')
    const stage = mountStage('blob:first')
    let mounted = true
    try {
      await stage.get('img').trigger('load')
      await stage.setProps({ imageSrc: queued })
      await stage.get('img.viewer-image-preload').trigger('error')
      registry.revoke(queued)
      expect(revokeObjectUrl).not.toHaveBeenCalled()
      if (action === 'unmount') {
        stage.unmount()
        mounted = false
      } else {
        await stage.setProps({ imageSrc: action === 'replace' ? 'blob:new' : '' })
      }
      expect(remove.mock.calls.some(([key]) => key === 'online')).toBe(true)
      expect(revokeObjectUrl).toHaveBeenCalledExactlyOnceWith(queued)
      online.mockReturnValue(true)
      window.dispatchEvent(new Event('online'))
      await nextTick()
      if (action === 'replace') {
        expect(stage.get('img.viewer-image-preload').attributes('src')).toBe('blob:new')
        await stage.get('img.viewer-image-preload').trigger('load')
        expect(stage.get('img.viewer-image-buffer--active').attributes('src')).toBe('blob:new')
      } else if (mounted) {
        expect(stage.find('img.viewer-image-buffer').exists()).toBe(false)
      }
    } finally {
      if (mounted) stage.unmount()
    }
  })

  it('skips a failed in-flight preview and continues with the latest frame', async () => {
    const wrapper = mountStage('blob:frame-1')
    await wrapper.setProps({ imageSrc: 'blob:frame-2' })
    await wrapper.setProps({ imageSrc: 'blob:frame-3' })
    await nextTick()

    await wrapper.get('img.viewer-image-preload').trigger('error')
    await nextTick()
    expect(wrapper.get('img.viewer-image').attributes('src')).toBe('blob:frame-1')
    expect(wrapper.get('img.viewer-image-preload').attributes('src')).toBe('blob:frame-3')

    await wrapper.get('img.viewer-image-preload').trigger('load')
    await nextTick()
    expect(wrapper.get('img.viewer-image').attributes('src')).toBe('blob:frame-3')
    wrapper.unmount()
  })

  it('clears the image frame only when the image source is removed', async () => {
    const raf = installQueuedRaf()
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () =>
        ({
          left: 0,
          top: 0,
          right: 200,
          bottom: 100,
          width: 200,
          height: 100,
          x: 0,
          y: 0,
          toJSON: () => ({})
        }) as DOMRect
    )
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(100)
    vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(50)

    const wrapper = mountStage('blob:frame-1')
    await nextTick()
    raf.flush()
    await nextTick()
    expect(readOverlayFrame(wrapper).width).toBe(200)

    await wrapper.setProps({ imageSrc: '' })
    await nextTick()
    raf.flush()
    await nextTick()

    expect(wrapper.find('.image-frame-overlay-stub').exists()).toBe(false)

    wrapper.unmount()
  })

  it('only emits hover coordinates while no pointer button is pressed', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        return {
          left: 0,
          top: 0,
          right: 300,
          bottom: 200,
          width: 300,
          height: 200,
          x: 0,
          y: 0,
          toJSON: () => ({})
        } as DOMRect
      }
    )
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(200)
    vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(200)

    const wrapper = mountStage()
    await nextTick()
    const viewport = wrapper.find('.viewer-viewport')

    viewport.element.dispatchEvent(createPointerMoveEvent({ buttons: 1, clientX: 100, clientY: 50 }))
    await nextTick()
    expect(wrapper.emitted('hoverViewportChange')).toBeUndefined()

    viewport.element.dispatchEvent(createPointerMoveEvent({ buttons: 0, clientX: 100, clientY: 50 }))
    await nextTick()

    expect(wrapper.emitted('hoverViewportChange')).toEqual([
      [
        {
          viewportKey: 'single',
          x: 100 / 300,
          y: 0.25
        }
      ]
    ])

    wrapper.unmount()
  })

  it('emits only canvas-normalized hover coordinates near the image edge', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        return {
          left: 0,
          top: 0,
          right: 300,
          bottom: 200,
          width: 300,
          height: 200,
          x: 0,
          y: 0,
          toJSON: () => ({})
        } as DOMRect
      }
    )
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(200)
    vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(200)

    const wrapper = mountStage()
    await nextTick()

    wrapper.find('.viewer-viewport').element.dispatchEvent(createPointerMoveEvent({ buttons: 0, clientX: 250, clientY: 200 }))
    await nextTick()

    expect(wrapper.emitted('hoverViewportChange')).toEqual([
      [
        {
          viewportKey: 'single',
          x: 250 / 300,
          y: 1
        }
      ]
    ])

    wrapper.unmount()
  })

  it('clears hover coordinates when a pointer drag starts', async () => {
    const wrapper = mountStage()
    await nextTick()

    await wrapper.find('.viewer-viewport').trigger('pointerdown')

    expect(wrapper.emitted('hoverViewportChange')).toEqual([
      [
        {
          viewportKey: 'single',
          x: null,
          y: null
        }
      ]
    ])

    wrapper.unmount()
  })

  it('renders image and overlays without a local transform layer', () => {
    const wrapper = mountStage()

    expect(wrapper.find('.viewer-image-space-layer').exists()).toBe(false)
    expect(wrapper.find('.viewer-image').exists()).toBe(true)
    expect(wrapper.find('.crosshair-overlay-stub').exists()).toBe(true)
    expect(wrapper.find('.corner-overlay-stub').exists()).toBe(true)
    expect(wrapper.find('.orientation-overlay-stub').exists()).toBe(true)
    expect(wrapper.find('.scale-bar-overlay-stub').exists()).toBe(true)
    wrapper.unmount()
  })

  it('hides image overlays while loading without image content', () => {
    const wrapper = mountStage('', {
      isLoading: true,
      orientation: {
        top: 'A',
        right: 'L',
        bottom: 'P',
        left: 'R',
        volumeQuaternion: null
      }
    })

    expect(wrapper.find('.viewer-image').exists()).toBe(false)
    expect(wrapper.find('.crosshair-overlay-stub').exists()).toBe(false)
    expect(wrapper.find('.corner-overlay-stub').exists()).toBe(false)
    expect(wrapper.find('.orientation-overlay-stub').exists()).toBe(false)
    expect(wrapper.find('.scale-bar-overlay-stub').exists()).toBe(false)
    wrapper.unmount()
  })

  it('uses a spinner-only loading state in compact mode', () => {
    const wrapper = mountStage('', {
      compactLoading: true,
      isLoading: true,
      loadingLabel: 'Loading image...'
    })

    expect(wrapper.find('.viewer-loading-spinner').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Loading image')
    wrapper.unmount()
  })

  it('can hide corner info and scale bar overlays independently', () => {
    const wrapper = mountStage('blob:frame-1', {
      showCornerInfo: false,
      showScaleBar: false
    })

    expect(wrapper.find('.corner-overlay-stub').exists()).toBe(false)
    expect(wrapper.find('.scale-bar-overlay-stub').exists()).toBe(false)
    expect(wrapper.find('.crosshair-overlay-stub').exists()).toBe(true)
    expect(wrapper.find('.orientation-overlay-stub').exists()).toBe(true)
    wrapper.unmount()
  })

  it('hides the linear color scale exactly while the painted Stack uses the source VOI table', async () => {
    const viewId = 'lut-legend'
    const view = acceptSlice({
      protocol: 'slice-v1', byteOrder: 'little', viewId, requestId: '', generation: 0, frameId: 'A', dataVersion: '1',
      geometry: { width: 1, height: 1, spacing: null, pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4, unit: 'HU', monochrome1: false }],
      metadata: { viewType: 'Stack', windowFunction: 'LUT', voiLut: { first: 0, values: [255, 10] } }
    }, new Float32Array([1]).buffer)!
    const raf = installQueuedRaf()
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(sliceRenderer, 'drawSlice').mockReturnValue('Canvas2D')
    const stage = mountStage(view.source, { pseudocolorPreset: 'bw', showPseudocolorBar: true })
    const visible = () => stage.find('.pseudocolor-bar-overlay-stub').exists()
    try {
      vi.spyOn(stage.get('canvas').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 300))
      raf.flush(); await nextTick()
      expect(visible()).toBe(false)
      applyLocalSliceOperation({ viewId, opType: 'window', ww: 4, wl: 1 })
      expect(visible()).toBe(false)
      raf.flush(); await nextTick()
      expect(visible()).toBe(true)
      applyLocalSliceOperation({ viewId, opType: 'reset', subOpType: 'window' })
      raf.flush(); await nextTick()
      expect(visible()).toBe(false)
    } finally { stage.unmount(); releaseSliceViewport(viewId) }
  })

  it('hides the linear legend for a remote Stack with a source table', () => {
    const wrapper = mountStage('blob:remote', {
      cornerInfo: { ...emptyCornerInfo, tags: { windowLevel: ['VOI LUT'] } },
      pseudocolorPreset: 'bw',
      pseudocolorWindowInfo: { ww: 7, wl: 3.5 }
    })
    expect(wrapper.find('.pseudocolor-bar-overlay-stub').exists()).toBe(false)
    wrapper.unmount()
  })

  it('renders and hides the pseudocolor bar independently', () => {
    const wrapper = mountStage('blob:frame-1', {
      pseudocolorPreset: 'rainbow',
      pseudocolorWindowInfo: {
        ww: 350,
        wl: 40
      }
    })

    const overlay = wrapper.get('.pseudocolor-bar-overlay-stub')
    expect(overlay.attributes('data-preset')).toBe('rainbow')
    expect(overlay.attributes('data-ww')).toBe('350')
    expect(overlay.attributes('data-wl')).toBe('40')

    void wrapper.setProps({ showPseudocolorBar: false })
    return nextTick().then(() => {
      expect(wrapper.find('.pseudocolor-bar-overlay-stub').exists()).toBe(false)
      wrapper.unmount()
    })
  })

  it('switches pixels and frame metadata atomically after the replacement image loads', async () => {
    const firstCornerInfo: CornerInfo = {
      ...emptyCornerInfo,
      topLeft: ['Slice 1']
    }
    const secondCornerInfo: CornerInfo = {
      ...emptyCornerInfo,
      topLeft: ['Slice 2']
    }
    const wrapper = mountStage('blob:frame-1', {
      cornerInfo: firstCornerInfo,
      pseudocolorPreset: 'bw',
      pseudocolorWindowInfo: { ww: 400, wl: 40 }
    })

    expect(wrapper.get('.corner-overlay-stub').attributes('data-top-left')).toBe('Slice 1')
    expect(wrapper.get('.pseudocolor-bar-overlay-stub').attributes('data-preset')).toBe('bw')

    await wrapper.setProps({
      imageSrc: 'blob:frame-2',
      cornerInfo: secondCornerInfo,
      pseudocolorPreset: 'rainbow',
      pseudocolorWindowInfo: { ww: 800, wl: 80 }
    })

    expect(wrapper.get('img.viewer-image').attributes('src')).toBe('blob:frame-1')
    expect(wrapper.get('.corner-overlay-stub').attributes('data-top-left')).toBe('Slice 1')
    expect(wrapper.get('.pseudocolor-bar-overlay-stub').attributes('data-ww')).toBe('400')

    await wrapper.get('img.viewer-image-preload').trigger('load')
    await nextTick()

    expect(wrapper.get('img.viewer-image').attributes('src')).toBe('blob:frame-2')
    expect(wrapper.get('.corner-overlay-stub').attributes('data-top-left')).toBe('Slice 2')
    expect(wrapper.get('.corner-overlay-stub').attributes('data-preset')).toBe('rainbow')
    expect(wrapper.get('.pseudocolor-bar-overlay-stub').attributes('data-ww')).toBe('800')
    expect(wrapper.get('.pseudocolor-bar-overlay-stub').attributes('data-wl')).toBe('80')
    wrapper.unmount()
  })

  it('does not render the pseudocolor bar for volume panes', () => {
    const wrapper = mountStage('blob:volume-frame', {
      viewportKey: 'volume',
      pseudocolorPreset: 'rainbow',
      pseudocolorWindowInfo: {
        ww: 350,
        wl: 40
      }
    })

    expect(wrapper.find('.pseudocolor-bar-overlay-stub').exists()).toBe(false)
    wrapper.unmount()
  })

  it('uses a dark scale bar override on light PET surfaces', () => {
    const wrapper = mountStage('blob:pet-frame', {
      lightSurface: true
    })

    expect(wrapper.get('.viewer-viewport').classes()).toContain('viewer-viewport--light-overlay')
    expect(wrapper.get('.scale-bar-overlay-stub').attributes('data-color-override')).toBe('#132033')
    wrapper.unmount()
  })

  it('does not pass viewport transforms to annotation overlays', async () => {
    const wrapper = mountStage('blob:frame-1', {
      viewportTransform: {
        rotationDegrees: 90,
        horFlip: false,
        verFlip: false,
        zoom: 2,
        offsetX: 12,
        offsetY: -8
      }
    })
    await nextTick()

    const annotationOverlay = wrapper.find('.annotation-overlay-stub')
    expect(annotationOverlay.attributes('data-zoom')).toBeUndefined()
    expect(annotationOverlay.attributes('data-rotation')).toBeUndefined()
    wrapper.unmount()
  })
})

it('keeps the VOI entry for isolated MPR stages without loading it on normal and comparison images', async () => {
  const stage = mount(ViewerCanvasStage, {
    props: {
      alt: 'Stack', cornerInfo: emptyCornerInfo, imageSrc: 'blob:standalone', orientation: emptyOrientation,
      placeholder: 'Preview', viewportKey: 'single'
    },
    global: { stubs: { ...overlayStubs, ViewportVoiOverlay: false } }
  })
  try {
    await stage.get('img').trigger('load')
    expect(stage.find('.measurement-overlay-stub').exists()).toBe(true)
    expect(stage.findComponent(ViewportVoiOverlay).exists()).toBe(false)
    await stage.setProps({ viewportKey: 'mpr-ax' })
    await vi.waitFor(() => expect(stage.findComponent(ViewportVoiOverlay).exists()).toBe(true))
    await stage.setProps({ viewportKey: 'compare-a' })
    expect(stage.findComponent(ViewportVoiOverlay).exists()).toBe(false)
    expect(stage.find('.measurement-overlay-stub').exists()).toBe(true)
  } finally {
    stage.unmount()
  }
})
