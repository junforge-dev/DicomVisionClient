import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import ViewerCanvasStage from './ViewerCanvasStage.vue'
import { getPresentedExportFrame, getPresentedNumericCorners } from '../../../rendering/presentedExportFrame'
import { acceptSlice, applyLocalSliceOperation, releaseSliceViewport } from '../../../rendering/slice/runtime'
import * as sliceRenderer from '../../../rendering/slice/renderer'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import type { CornerInfo, OrientationInfo } from '../../../types/viewer'
import { createRenderedImageUrlRegistry } from '../../../composables/workspace/views/renderedImageUrlRegistry'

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
  ViewportCrosshairOverlay: { template: '<div class="crosshair-overlay-stub" />' },
  ViewportMtfOverlay: imageFrameOverlayStub,
  ViewportMeasurementOverlay: { template: '<div />' },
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
    } finally { stage.unmount(); releaseSliceViewport(id); prefs.setViewportCornerInfoPreference(original) }
    expect(read('B')).toBeNull()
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

  it('shows the 3D direction cube for a layout slot when explicitly enabled', () => {
    const orientation: OrientationInfo = {
      ...emptyOrientation,
      volumeQuaternion: [0, 0, 0, 1]
    }

    const wrapper = mountStage('blob:volume', {
      viewportKey: 'slot-1-1',
      orientation,
      showVolumeOrientationCube: true
    })

    expect(wrapper.find('.volume-orientation-cube-stub').exists()).toBe(true)
    wrapper.unmount()
  })

  it('hides the 3D direction cube when the viewport setting is disabled', () => {
    const orientation: OrientationInfo = {
      ...emptyOrientation,
      volumeQuaternion: [0, 0, 0, 1]
    }

    const wrapper = mountStage('blob:volume', {
      viewportKey: 'volume',
      orientation,
      showVolumeOrientationCube: false
    })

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
