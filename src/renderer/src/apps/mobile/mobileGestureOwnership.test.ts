import { mount } from '@vue/test-utils'
import { nextTick, type Component } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { STACK_OPERATION_PREFIX } from '@shared/viewerConstants'
import { acceptSlice, releaseSliceViewport } from '../../rendering/slice/runtime'
import * as renderer from '../../rendering/slice/renderer'
import MobileStackViewport from './MobileStackViewport.vue'
import MobileMprViewport from './MobileMprViewport.vue'
import MobileCompareStackViewport from './MobileCompareStackViewport.vue'
import MobilePetCtFusionViewport from './MobilePetCtFusionViewport.vue'

const ViewerCanvasStage = {
  props: ['viewportKey'],
  emits: ['pointerDown', 'pointerMove', 'pointerUp'],
  template: `<div :data-pane="viewportKey" :data-viewport-key="viewportKey"
    @pointerdown="$emit('pointerDown', $event, viewportKey)"
    @pointermove="$emit('pointerMove', $event)"
    @pointerup="$emit('pointerUp', $event)" />`
}

const views = [
  { viewType: 'Stack', component: MobileStackViewport, pane: 'single', props: {} },
  { viewType: 'MPR', component: MobileMprViewport, pane: 'mpr-ax', props: { activeMprViewportKey: 'mpr-ax' } },
  { viewType: 'CompareStack', component: MobileCompareStackViewport, pane: 'compare-a', props: { activeCompareViewportKey: 'compare-a' } },
  { viewType: 'PETCTFusion', component: MobilePetCtFusionViewport, pane: 'fusion-ct-ax', props: { activeViewportKey: 'fusion-ct-ax' } }
]

describe.each(views)('$viewType mobile gesture ownership', ({ viewType, component, pane, props }) => {
  function mountView(action: 'pan' | 'scroll') {
    const tab = (id: string) => ({
      key: id, seriesId: id, viewId: id, viewType, imageSrc: 'blob:image',
      viewportViewIds: { [pane]: id }, compareViewIds: { [pane]: id }, fusionViewIds: { [pane]: id }
    })
    const wrapper = mount(component as Component, {
      props: { ...props, activeOperation: STACK_OPERATION_PREFIX + action, activeTab: tab('a'), isViewLoading: false },
      global: { stubs: { ViewerCanvasStage } }
    })
    const send = async (type: string, y: number, id = 1, x = 40) => {
      const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
        pointerId: id, clientX: x, clientY: y, button: 0, isPrimary: true
      })
      wrapper.get('[data-pane="' + pane + '"]').element.dispatchEvent(event)
      await nextTick()
    }
    return { wrapper, tab, send }
  }

  it('cancels the first finger’s arrow before pinch and accepts a fresh gesture afterwards', async () => {
    const { wrapper, send } = mountView('scroll')
    let drawing = false
    let commits = 0
    let cancelled = 0
    try {
      await wrapper.setProps({
        annotationPointerDown: (event: PointerEvent) => {
          if (event.pointerId !== 1) return false
          drawing = true
          return true
        },
        annotationPointerMove: () => drawing,
        annotationPointerCancel: () => {
          if (!drawing) return false
          drawing = false
          ++cancelled
          return true
        },
        annotationPointerUp: () => {
          if (!drawing) return false
          drawing = false
          ++commits
          return true
        }
      })
      await send('pointerdown', 40, 1, 30)
      await send('pointermove', 40, 1, 70)
      await send('pointerdown', 40, 2, 120)
      await send('pointermove', 40, 2, 145)
      await send('pointermove', 40, 1, 45)
      await send('pointerup', 40, 1, 45)
      await send('pointerup', 40, 2, 145)
      expect({ commits, cancelled }).toEqual({ commits: 0, cancelled: 1 })
      expect(wrapper.emitted('viewportDrag')?.at(-1)?.[0]).toMatchObject({ phase: 'end', opType: 'zoom' })
      await send('pointerdown', 56, 1, 50)
      await send('pointerup', 60, 1, 88)
      expect({ commits, cancelled }).toEqual({ commits: 1, cancelled: 1 })
    } finally {
      wrapper.unmount()
    }
  })

  it.each(['stack:annotate:arrow', 'measure:line'])('keeps both contacts on preview after taking over %s', async activeOperation => {
    // Use the actual canvas stage. A stub cannot exercise its per-pointer frame guard.
    const rect = new DOMRect(0, 0, 360, 600)
    const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect)
    const frames: FrameRequestCallback[] = []
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => frames.push(cb))
    const tab = (imageSrc: string) => ({
      key: 'a', seriesId: 'a', viewType, imageSrc,
      viewportImages: { [pane]: imageSrc }, compareImages: { [pane]: imageSrc }, fusionImages: { [pane]: imageSrc }
    })
    const cancel = vi.fn(() => true)
    const wrapper = mount(component as Component, {
      props: {
        ...props, activeOperation, activeTab: tab('blob:first'), isViewLoading: false,
        annotationPointerDown: () => activeOperation.includes('annotate'), annotationPointerCancel: cancel
      }
    })
    try {
      const target = wrapper.get('[data-viewport-key="' + pane + '"]')
      const image = target.get('img')
      Object.defineProperties(image.element, { naturalWidth: { value: 360 }, naturalHeight: { value: 600 } })
      await image.trigger('load')
      frames.splice(0).forEach(cb => cb(0))
      await nextTick()
      const send = async (type: string, pointerId: number, clientX: number) => {
        target.element.dispatchEvent(new PointerEvent(type, {
          clientX, clientY: 190, pointerId, button: 0, buttons: type === 'pointerup' ? 0 : 1,
          pointerType: 'touch', isPrimary: pointerId === 1, bubbles: true, cancelable: true
        }))
        await nextTick()
      }
      await send('pointerdown', 1, 100)
      await send('pointerdown', 2, 200)
      await send('pointermove', 1, 80)
      await send('pointermove', 2, 220)
      await wrapper.setProps({ activeTab: tab('blob:preview') })
      await send('pointermove', 1, 50)
      await send('pointermove', 2, 230)
      await send('pointerup', 1, 50)
      await send('pointerup', 2, 230)
      const end = wrapper.emitted('viewportDrag')?.at(-1)?.[0] as { deltaY: number; canvasHeight: number }
      expect(end).toMatchObject({ opType: 'zoom', phase: 'end', viewportKey: pane })
      expect(Math.exp(-end.deltaY * 3.2 / end.canvasHeight)).toBeCloseTo(180 / 100, 7)
      expect(cancel).toHaveBeenCalledOnce()
    } finally {
      wrapper.unmount()
      raf.mockRestore()
      bounds.mockRestore()
      context.mockRestore()
    }
  })

  if (viewType === 'Stack' || viewType === 'CompareStack') {
    it('continues two-finger navigation without drawing on the last painted slice while waiting for the next', async () => {
      const viewId = 'pending-' + pane
      const view = acceptSlice({
        protocol: 'slice-v1', byteOrder: 'little', viewId, requestId: '', generation: 0, frameId: 'first', dataVersion: '1',
        geometry: { width: 1, height: 1, spacing: null, pixelToPatient: null, patientToPixel: null, frameOfReferenceUid: null },
        layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4, unit: 'HU', monochrome1: false }],
        metadata: { viewType: 'Stack', slice_info: { current: 0, total: 5 } }
      }, new Float32Array([1]).buffer)!
      const draw = vi.spyOn(renderer, 'drawSlice').mockReturnValue('Canvas2D')
      const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
      vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
      const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 360, 600))
      const frames: FrameRequestCallback[] = []
      const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => frames.push(cb))
      const activeTab = {
        key: 'a', seriesId: 'a', viewType, viewId, imageSrc: view.source,
        compareViewIds: { [pane]: viewId }, compareImages: { [pane]: view.source }
      }
      const wrapper = mount(component as Component, {
        props: { ...props, activeTab, activeOperation: 'measure:rect', isViewLoading: false }
      })
      try {
        frames.splice(0).forEach(cb => cb(0))
        await nextTick()
        view.requestedIndex = 2
        const target = wrapper.get('[data-viewport-key="' + pane + '"]')
        const send = async (type: string, id: number, y: number) => {
          target.element.dispatchEvent(new PointerEvent('pointer' + type, {
            pointerType: 'touch', isPrimary: id === 1, pointerId: id, clientX: 80 * id, clientY: y,
            buttons: type === 'up' ? 0 : 1, button: 0, bubbles: true, cancelable: true
          }))
          await nextTick()
        }
        await send('down', 1, 100)
        await send('move', 1, 150)
        await send('up', 1, 150)
        await send('down', 1, 100)
        await send('cancel', 1, 100)
        expect(wrapper.emitted('viewportWheel')).toBeUndefined()
        await send('down', 1, 100)
        await send('down', 2, 100)
        await send('move', 1, 140)
        await send('move', 2, 140)
        await send('up', 1, 140)
        await send('up', 2, 140)
        expect(wrapper.emitted('measurementCreate')).toBeUndefined()
        expect(wrapper.emitted('viewportWheel')).toEqual([[{ viewportKey: pane, deltaY: 1, exact: true }]])
      } finally {
        wrapper.unmount()
        releaseSliceViewport(viewId)
        raf.mockRestore()
        bounds.mockRestore()
        context.mockRestore()
        draw.mockRestore()
        vi.unstubAllGlobals()
      }
    })
  }

  it('drops a pending move and release when a new study takes over the pane', async () => {
    const { wrapper, tab, send } = mountView('pan')
    await send('pointerdown', 20)
    await send('pointermove', 32)
    const count = wrapper.emitted('viewportDrag')!.length
    await wrapper.setProps({ activeTab: tab('b') })
    await send('pointermove', 70)
    await send('pointerup', 70)
    expect(wrapper.emitted('viewportDrag')).toHaveLength(count)
    await send('pointerdown', 30, 2)
    await send('pointermove', 36, 2)
    await send('pointerup', 36, 2)
    expect(wrapper.emitted('viewportDrag')!.at(-1)![0]).toMatchObject({ phase: 'end', deltaY: 6 })
    wrapper.unmount()
  })

  it('does not scroll the replacement study with an old pointer', async () => {
    const { wrapper, tab, send } = mountView('scroll')
    await send('pointerdown', 20)
    await wrapper.setProps({ activeTab: tab('b') })
    await send('pointermove', 140)
    await send('pointerup', 140)
    expect(wrapper.emitted('viewportWheel')).toBeUndefined()
    await send('pointerdown', 20, 2)
    await send('pointermove', 140, 2)
    await send('pointerup', 140, 2)
    expect(wrapper.emitted('viewportWheel')).toHaveLength(1)
    wrapper.unmount()
  })

  it('ignores a late pointer release while a new drag is active', async () => {
    const { wrapper, tab, send } = mountView('pan')
    await send('pointerdown', 20)
    await wrapper.setProps({ activeTab: tab('b') })
    await send('pointerdown', 30, 2)
    await send('pointerup', 21)
    await send('pointermove', 48, 2)
    await send('pointerup', 48, 2)
    expect(wrapper.emitted('viewportDrag')!.at(-1)![0]).toMatchObject({ phase: 'end', deltaY: 18 })
    wrapper.unmount()
  })

  it.each([
    { height: 690, from: 80, to: 120 },
    { height: 320, from: 136, to: 204 },
    { height: 487, from: 180, to: 120 }
  ])('tracks the finger ratio about the initial midpoint at height $height', async ({ height, from, to }) => {
    const { wrapper, send } = mountView('scroll')
    const stage = wrapper.get('[data-pane="' + pane + '"]').element
    const rect = new DOMRect(12, 48, 360, height)
    for (const el of [wrapper.element, stage, stage.parentElement!]) {
      Object.defineProperty(el, 'getBoundingClientRect', { configurable: true, value: () => rect })
    }
    for (const [type, gap] of [['pointerdown', from], ['pointermove', to], ['pointerup', to]] as const) {
      await send(type, 190, 1, 212 - gap / 2)
      await send(type, 190, 2, 212 + gap / 2)
    }
    const events = wrapper.emitted('viewportDrag')!.map(([payload]) => payload as {
      phase: string; opType: string; deltaY: number; canvasHeight: number
    }).filter(event => event.opType === 'zoom')
    expect(events.map(event => event.phase)).toEqual(['start', 'move', 'end'])
    for (const event of events.slice(1)) {
      expect(event).toMatchObject({ opType: 'zoom', viewportKey: pane, anchorX: 200, anchorY: 142, canvasWidth: 360, canvasHeight: height })
      expect(Math.exp(-event.deltaY * 3.2 / height)).toBeCloseTo(to / from, 9)
    }
    expect(wrapper.emitted('viewportWheel')).toBeUndefined()
    wrapper.unmount()
  })

  it('does not zoom when both fingers move horizontally in small steps', async () => {
    const { wrapper, send } = mountView('pan')
    for (const [type, dx] of [['pointerdown', 0], ['pointermove', 5], ['pointermove', 10], ['pointerup', 10]] as const) {
      await send(type, 40, 1, 20 + dx)
      await send(type, 40, 2, 60 + dx)
    }
    const ops = wrapper.emitted('viewportDrag')!.map(([event]) => (event as { opType: string }).opType)
    expect(ops).not.toContain('zoom')
    expect(wrapper.emitted('viewportWheel')).toBeUndefined()
    wrapper.unmount()
  })

  it('abandons the drag if a pane is rebound inside the same tab', async () => {
    const { wrapper, tab, send } = mountView('pan')
    await send('pointerdown', 20)
    const original = tab('a')
    const replacement = { ...tab('b'), key: original.key, seriesId: original.seriesId }
    if (viewType !== 'Stack') replacement.viewId = original.viewId
    await wrapper.setProps({ activeTab: replacement })
    await send('pointerup', 50)
    expect(wrapper.emitted('viewportDrag')).toHaveLength(1)
    wrapper.unmount()
  })

  it('does not commit a drag to the next view when the old pane is unmounted', async () => {
    const { wrapper, send } = mountView('pan')
    await send('pointerdown', 20)
    const drags = wrapper.emitted('viewportDrag')!
    const count = drags.length
    wrapper.unmount()
    expect(drags).toHaveLength(count)
  })
})
