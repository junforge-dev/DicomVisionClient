import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import Overlay from './ViewportMeasurementOverlay.vue'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'

const { move } = vi.hoisted(() => ({ move: vi.fn(() => true) }))
vi.mock('../../../rendering/slice/runtime', () => ({ moveStackMeasurementLabel: move }))
enableAutoUnmount(afterEach)
afterEach(() => { useUiPreferences().linkMeasurementLabelToShape.value = false; move.mockReset(); vi.restoreAllMocks() })

const record = { measurementId: 'roi', toolType: 'rect' as const, labelLines: ['Mean 5 kBq/ml'],
  points: [{ x: 0.1, y: 0.3 }, { x: 0.9, y: 0.8 }], labelMoveToken: 'opaque-frame' }
function setup() {
  const wrapper = mount(Overlay, { props: { labelViewId: 'pet:actual',
    imageFrame: { left: 0, top: 0, width: 400, height: 200 }, measurements: [record] } })
  const el = wrapper.get<HTMLElement>('.w-max').element
  const parent = el.parentElement!
  // The CSS edge clamp has already shifted the auto-placed label left.
  vi.spyOn(parent, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 50, 400, 200))
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(380, 110, 112, 60))
  const capture = vi.fn(), release = vi.fn()
  Object.assign(el, { setPointerCapture: capture, releasePointerCapture: release,
    hasPointerCapture: () => true })
  const pointer = async (type: string, x = 480, y = 150, id = 4) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
    Object.assign(e, { pointerId: id, isPrimary: true })
    el.dispatchEvent(e)
    await nextTick()
  }
  return { wrapper, el, parent, capture, release, pointer }
}

describe('numeric Stack/PET measurement label gesture', () => {
  it('keeps the measured card across reprojections and releases it for a manual anchor', async () => {
    let resize!: ResizeObserverCallback
    const disconnect = vi.fn()
    const observe = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { resize = callback }
      observe = observe
      disconnect = disconnect
    })
    try {
      const { wrapper, el } = setup()
      await nextTick()
      resize([{
        target: el, borderBoxSize: [{ inlineSize: 112, blockSize: 60 }],
        contentBoxSize: [], contentRect: new DOMRect(), devicePixelContentBoxSize: []
      }], {} as ResizeObserver)
      await nextTick()
      expect(el.style.translate).toBe('none')
      const points = [{ x: 0.4, y: 0.35 }, { x: 0.6, y: 0.65 }]
      await wrapper.setProps({ measurements: [{ ...record, points }] })
      expect(observe).toHaveBeenCalledOnce()
      expect(disconnect).not.toHaveBeenCalled()
      expect(el.style.translate).toBe('none')
      expect(el.style.left).toBe('252px')
      const guide = { left: 246, top: 40, width: 154, height: 152 }
      await wrapper.setProps({ labelGuides: [guide], focusState: 'context' })
      // The scale is in the usual right hand position. Keep the values fully
      // legible while another tool is active and move only the automatic box.
      const left = Number.parseFloat(el.style.left)
      const top = Number.parseFloat(el.style.top)
      expect(left + 112).toBeLessThanOrEqual(guide.left - 3)
      expect(left + 112 <= 160 || left >= 240 || top + 60 <= 70 || top >= 130).toBe(true)
      expect(el.parentElement?.classList.contains('opacity-[0.48]')).toBe(false)
      expect(observe).toHaveBeenCalledOnce()
      expect(move).not.toHaveBeenCalled()
      await wrapper.setProps({ labelGuides: [] })
      expect(el.style.left).toBe('252px')
      await wrapper.setProps({ labelGuides: [{ left: 100, top: 42, width: 95, height: 117 }] })
      await wrapper.setProps({ measurements: [{ ...record, points, labelPosition: { x: .25, y: .25 } }] })
      expect(disconnect).toHaveBeenCalledOnce()
      expect(el.style.left).toBe('100px')
      expect(el.style.top).toBe('50px')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('does not pin an automatic label when an outward drag is clamped to its displayed start', async () => {
    const { el, pointer, release } = setup()
    const automatic = el.style.left
    await pointer('pointerdown')
    await pointer('pointermove', 530, 150)
    await pointer('pointerup', 600, 150)
    expect(release).toHaveBeenCalledWith(4)
    expect(move).not.toHaveBeenCalled()
    expect(el.style.left).toBe(automatic)
  })

  it('translates the selected outline and handles by the displayed card delta, then commits both anchors', async () => {
    useUiPreferences().linkMeasurementLabelToShape.value = true
    const { wrapper } = setup()
    await wrapper.setProps({ draftMeasurement: record, draftMeasurementMode: 'selected' })
    const label = wrapper.get<HTMLElement>('[data-measurement-label]').element
    vi.spyOn(label, 'getBoundingClientRect').mockReturnValue(new DOMRect(380, 110, 112, 60))
    Object.assign(label, { setPointerCapture: vi.fn(), hasPointerCapture: () => false })
    const send = async (type: string, x: number) => {
      label.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: 150 }),
        { isPrimary: true, pointerId: 1 }))
      await nextTick()
    }
    await send('pointerdown', 480)
    await send('pointermove', 440)
    const group = wrapper.get('svg g[transform="translate(-40 0)"]')
    expect(group.find('rect').exists()).toBe(true)
    const shiftedHandles = wrapper.get('[data-measurement-handles] g[transform="translate(-40 0)"]')
    expect(shiftedHandles.findAll('[data-measurement-handle]')).toHaveLength(4)
    expect(move).not.toHaveBeenCalled()
    await send('pointerup', 400)
    expect(move).toHaveBeenCalledWith('pet:actual', 'roi', 'opaque-frame', { x: .5, y: .3 }, { x: .7, y: .3 })
    expect(wrapper.find('svg g[transform="translate(-80 0)"]').exists()).toBe(true)
    await wrapper.setProps({ measurements: [{ ...record, labelMoveToken: 'new token' }] })
    expect(wrapper.find('svg g[transform^="translate("]').exists()).toBe(false)
  })

  it('aborts both previews on a preference change before a linked release', async () => {
    const pref = useUiPreferences().linkMeasurementLabelToShape
    pref.value = true
    const { wrapper, pointer } = setup()
    await pointer('pointerdown')
    await pointer('pointermove', 420, 160)
    expect(wrapper.find('svg g[transform^="translate("]').exists()).toBe(true)
    pref.value = false
    await nextTick()
    await pointer('pointerup', 400, 180)
    expect(move).not.toHaveBeenCalled()
    expect(wrapper.find('svg g[transform^="translate("]').exists()).toBe(false)
  })

  it.each(['moving', 'draft'] as const)('renders the centroid-shifted card for a %s shape edit only on its captured frame', async mode => {
    const { wrapper } = setup()
    const selected = { ...record, labelPosition: { x: .2, y: .6 } }
    await wrapper.setProps({ measurements: [selected], draftMeasurementMode: mode,
      draftMeasurement: { ...selected, labelPosition: { x: .4, y: .7 } } as typeof selected })
    const card = wrapper.get<HTMLElement>('.w-max').element
    expect([card.style.left, card.style.top]).toEqual(['160px', '140px'])
    await wrapper.setProps({ measurements: [{ ...selected, labelMoveToken: 'replaced' }] })
    expect([card.style.left, card.style.top]).toEqual(['80px', '120px'])
  })
  it('captures the label, preserves the grab offset, and commits the release position once', async () => {
    const { wrapper, el, parent, capture, release, pointer } = setup()
    const shape = wrapper.get('svg').html()
    const viewportGesture = vi.fn()
    for (const type of ['pointerdown', 'pointermove', 'pointerup']) parent.addEventListener(type, viewportGesture)
    await pointer('pointerdown')
    expect(capture).toHaveBeenCalledWith(4)
    await pointer('pointermove', 440, 160)
    expect(el.style.left).toBe('240px')
    expect(el.style.top).toBe('70px')
    await pointer('pointerup', 450, 170, 99)
    expect(move).not.toHaveBeenCalled()
    await pointer('pointerup', 400, 180)
    expect(move.mock.calls).toEqual([['pet:actual', 'roi', 'opaque-frame', { x: 0.5, y: 0.45 }]])
    expect(release).toHaveBeenCalledWith(4)
    expect(wrapper.get('svg').html()).toBe(shape)
    expect(viewportGesture.mock.calls.filter(([e]) => e.pointerId === 4)).toEqual([])
  })

  it('normalizes against the offset measurement frame, not the overlay DOM box', async () => {
    const { wrapper, pointer } = setup()
    await wrapper.setProps({ imageFrame: { left: 40, top: 20, width: 300, height: 150 } })
    await pointer('pointerdown')
    await pointer('pointerup', 400, 180)
    expect(move).toHaveBeenCalledWith('pet:actual', 'roi', 'opaque-frame', { x: 160/300, y: 70/150 })
  })

  it('leaves a secondary touch over a label available to an existing viewport pinch', () => {
    const { el, parent, capture } = setup()
    const viewportDown = vi.fn()
    parent.addEventListener('pointerdown', viewportDown)
    const e = new MouseEvent('pointerdown', { bubbles: true, cancelable: true })
    Object.assign(e, { pointerId: 5, isPrimary: false, pointerType: 'touch' })
    el.dispatchEvent(e)
    expect(capture).not.toHaveBeenCalled()
    expect(viewportDown).toHaveBeenCalledTimes(1)
    expect(e.defaultPrevented).toBe(false)
  })

  it.each(['pointercancel', 'lostpointercapture', 'escape', 'blur', 'frame', 'view', 'deleted'])(
    'drops preview without saving on %s', async reason => {
      const { wrapper, el, pointer, capture } = setup()
      const auto = el.style.left
      await pointer('pointerdown')
      expect(capture).toHaveBeenCalled()
      await pointer('pointermove', 420, 160)
      expect(el.style.left).not.toBe(auto)
      if (reason === 'frame') await wrapper.setProps({ measurements: [{ ...record, labelMoveToken: 'other' }] })
      else if (reason === 'view') await wrapper.setProps({ labelViewId: 'other' })
      else if (reason === 'deleted') await wrapper.setProps({ measurements: [] })
      else if (reason === 'escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      else if (reason === 'blur') window.dispatchEvent(new Event('blur'))
      else await pointer(reason)
      await pointer('pointerup', 410, 165)
      expect(move).not.toHaveBeenCalled()
      if (reason !== 'deleted') expect(el.style.left).toBe(auto)
    }
  )

  it('keeps clicks automatic and rolls a rejected out-of-bounds drop back to the presented anchor', async () => {
    const { el, pointer } = setup()
    const auto = el.style.left
    await pointer('pointerdown')
    await pointer('pointerup')
    expect(move).not.toHaveBeenCalled()
    move.mockReturnValueOnce(false)
    await pointer('pointerdown')
    await pointer('pointermove', 1000, -20)
    await pointer('pointerup', 1000, -20)
    expect(move).toHaveBeenCalledWith('pet:actual', 'roi', 'opaque-frame', { x: 280/400, y: 8/200 })
    expect(el.style.left).toBe(auto)
  })

  it('holds an accepted release position until Vue presents the new record, then follows reprojection', async () => {
    const { wrapper, el, pointer } = setup()
    move.mockReturnValueOnce(true)
    await pointer('pointerdown')
    await pointer('pointermove', 440, 160)
    await pointer('pointerup', 400, 180)
    expect(el.style.left).toBe('200px')
    expect(el.style.top).toBe('90px')
    const accepted = { ...record, labelMoveToken: 'accepted', labelPosition: { x: 0.5, y: 0.45 } }
    await wrapper.setProps({ measurements: [accepted] })
    expect(el.style.left).toBe('200px')
    expect(el.style.top).toBe('90px')
    await wrapper.setProps({ measurements: [{ ...accepted, labelMoveToken: 'panned', labelPosition: { x: 0.3, y: 0.25 } }] })
    expect(el.style.left).toBe('120px')
    expect(el.style.top).toBe('50px')
    expect(move).toHaveBeenCalledTimes(1)
  })

  it('abandons the accepted preview when the view goes stale before publication', async () => {
    const { wrapper, el, pointer } = setup()
    move.mockReturnValueOnce(true)
    const auto = el.style.left
    await pointer('pointerdown')
    await pointer('pointerup', 400, 180)
    expect(el.style.left).toBe('200px')
    await wrapper.setProps({ labelViewId: undefined })
    expect(el.style.left).toBe(auto)
  })

  it('uses runtime-projected positions, including a selected ROI after a zoom or flip', async () => {
    const { wrapper } = setup()
    const positioned = { ...record, labelPosition: { x: 0.25, y: 0.5 } }
    await wrapper.setProps({ measurements: [positioned] })
    const label = () => wrapper.get<HTMLElement>('.w-max').element
    expect(label().style.left).toBe('100px')
    expect(label().style.top).toBe('100px')
    await wrapper.setProps({ draftMeasurement: record, draftMeasurementMode: 'selected',
      viewportTransform: { rotationDegrees: 0, horFlip: true, verFlip: false, zoom: 2 },
      measurements: [{ ...positioned, labelPosition: { x: 0.75, y: 0.25 } }] })
    expect(label().style.left).toBe('300px')
    expect(label().style.top).toBe('50px')
    expect(label().dataset.measurementLabel).toBe('roi')
    expect(move).not.toHaveBeenCalled()
  })

  it('does not claim legacy labels, unfinished drawings, or backend records without a token', async () => {
    const { wrapper, el, pointer, capture } = setup()
    expect(el.dataset.measurementLabel).toBe('roi')
    await wrapper.setProps({ labelViewId: undefined })
    await pointer('pointerdown')
    expect(el.dataset.measurementLabel).toBeUndefined()
    await wrapper.setProps({ labelViewId: 'stack', measurements: [{ ...record, labelMoveToken: undefined }] })
    await pointer('pointerdown')
    expect(el.dataset.measurementLabel).toBeUndefined()
    await wrapper.setProps({ draftMeasurement: { ...record, measurementId: undefined }, draftMeasurementMode: 'draft' })
    expect(wrapper.find('[data-measurement-label]').exists()).toBe(false)
    expect(capture).not.toHaveBeenCalled()
    expect(move).not.toHaveBeenCalled()
  })
})
