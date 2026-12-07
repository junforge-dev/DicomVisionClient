import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { computed, markRaw, ref } from 'vue'
import ViewportOrganBrush from './ViewportOrganBrush.vue'
import type { MaskFrame } from '../../../rendering/segmentation/maskFrames'
import type { Affine2 } from '../../../rendering/slice/geometry'

const frame: MaskFrame = {
  sourceIdentity: 'series', frameId: 'frame', sampleId: 'sample', geometryRevision: 1,
  collectionRevision: 1, maskEpoch: 1, width: 16, height: 16, layers: [],
  pixelToLps: [[0, 3, 0, 10], [2, 0, 0, 20], [1, 0, 1, 30], [0, 0, 0, 1]]
}
function setup() {
  const busy = ref(false)
  const state = { brushMaskId: ref<string | null>('m'), brushOperation: ref<'paint'|'erase'>('paint'),
    brushDiameter: ref(5), brushShape: ref<'slice'|'sphere'>('slice'), brushRelative: ref(false), brushPercent: ref(3),
    canUndo: computed(() => !busy.value), canRedo: computed(() => !busy.value), moveHistory: vi.fn(),
    working: computed(() => busy.value), stroke: vi.fn().mockResolvedValue(true), stopBrush: vi.fn() }
  const wrapper = mount(ViewportOrganBrush, { props: { state: markRaw(state), frame, viewId: 'ax',
    matrix: [0, 2, -1, 0, 20, 4] as Affine2, width: 32, height: 32 } })
  const surface = wrapper.get('[data-testid="organ-brush-surface"]')
  Object.assign(surface.element, { getBoundingClientRect: () => new DOMRect(10, 20, 64, 64),
    setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() })
  const pointer = (type: string, x = 44, id = 1) => surface.element.dispatchEvent(new PointerEvent(type,
    { bubbles: true, pointerId: id, isPrimary: true, clientX: x, clientY: 36, button: 0 }))
  return { wrapper, pointer, state, surface, busy }
}
describe('physical organ brush', () => {
  it('previews the physical footprint and uncommitted path without intercepting input', async () => {
    const { wrapper, pointer, state } = setup()
    await pointer('pointermove')
    await vi.waitFor(() => expect(wrapper.find('circle').exists()).toBe(true))
    const svg = wrapper.get('svg.brush-preview')
    expect(svg.attributes('pointer-events')).toBe('none')
    expect(svg.attributes('viewBox')).toBe('0 0 32 32')
    expect(Number(svg.get('circle').attributes('r'))).toBe(2.5)
    // One mm along the oblique column maps to (0, 2/sqrt(5)) display units;
    // one mm along the row maps to (-1/3, 0), including the local rotation.
    const transform = svg.get('g').element.getAttribute('transform')!.match(/[-+.\deE]+/g)!.map(Number)
    expect(transform).toHaveLength(6)
    ;[0, 2 / Math.sqrt(5), -1/3, 0, 20, 4].forEach((n, i) => expect(transform[i]).toBeCloseTo(n))
    expect(svg.find('polyline').exists()).toBe(false)
    await pointer('pointerdown')
    await pointer('pointermove', 42)
    await vi.waitFor(() => expect(svg.get('polyline').element.getAttribute('points')!.trim().split(' ')).toHaveLength(2))
    expect(Number(svg.get('polyline').attributes('stroke-width'))).toBe(5)
    expect(state.stroke).not.toHaveBeenCalled()
    await pointer('pointercancel')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('polyline').exists()).toBe(false)
    expect(state.stroke).not.toHaveBeenCalled()
  })
  it('captures one pointer and submits continuous pixel centers in patient space', async () => {
    const { pointer, state, surface } = setup()
    await pointer('pointerdown')
    expect((surface.element as HTMLElement).setPointerCapture).toHaveBeenCalledWith(1)
    await pointer('pointerup', 40, 2)
    expect(state.stroke).not.toHaveBeenCalled()
    await pointer('pointermove', 43)
    await pointer('pointerup', 42)
    expect(state.stroke.mock.calls).toEqual([['ax', frame, [[19, 24, 32], [20.5, 24, 32], [22, 24, 32]], 5]])
  })
  it.each(['frame', 'matrix', 'operation', 'diameter', 'shape', 'relative', 'percent', 'mask', 'working', 'wheel', 'pointercancel', 'lostpointercapture', 'outside'])(
    'discards the draft on %s', async reason => {
      const { wrapper, pointer, state, busy } = setup()
      await pointer('pointerdown')
      if (reason === 'frame') await wrapper.setProps({ frame: { ...frame, frameId: 'next' } })
      else if (reason === 'matrix') await wrapper.setProps({ matrix: [1,0,0,1,0,0] })
      else if (reason === 'operation') state.brushOperation.value = 'erase'
      else if (reason === 'diameter') state.brushDiameter.value = 10
      else if (reason === 'shape') state.brushShape.value = 'sphere'
      else if (reason === 'relative') state.brushRelative.value = true
      else if (reason === 'percent') state.brushPercent.value = 15
      else if (reason === 'mask') state.brushMaskId.value = 'other'
      else if (reason === 'working') busy.value = true
      else if (reason === 'wheel') wrapper.get('[data-testid="organ-brush-surface"]').element.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
      else if (reason === 'outside') await pointer('pointermove', 200)
      else await pointer(reason)
      await pointer('pointerup')
      expect(state.stroke).not.toHaveBeenCalled()
    })
  it('exposes labeled editing controls without drawing', async () => {
    const { wrapper, state } = setup()
    await wrapper.findAll('button[aria-pressed]')[1].trigger('click')
    expect(state.brushOperation.value).toBe('erase')
    await wrapper.get('[data-testid="organ-brush-options"]').trigger('click')
    await wrapper.get('input[type=number]').setValue('12')
    expect(state.brushDiameter.value).toBe(12)
    await wrapper.get('[data-testid="organ-brush-done"]').trigger('click')
    expect(state.stopBrush).toHaveBeenCalledOnce()
    expect(state.stroke).not.toHaveBeenCalled()
  })
  it('converts the shorter displayed extent to mm without changing shape', async () => {
    const { wrapper, pointer, state, busy, surface } = setup()
    Object.assign(surface.element, { getBoundingClientRect: () => new DOMRect(10, 20, 64, 128) })
    await wrapper.get('[data-testid="organ-brush-options"]').trigger('click')
    await wrapper.get('input[type=checkbox]').setValue(true)
    expect(state.brushShape.value).toBe('slice')
    await wrapper.get('[data-testid="organ-brush-shape"]').setValue('sphere')
    await pointer('pointerdown')
    await wrapper.vm.$nextTick()
    const mm = 64 * .03 / Math.sqrt(2 / (3 * Math.sqrt(5)) * 2 * 4)
    expect(Number(wrapper.get('circle').attributes('r')) * 2).toBeCloseTo(mm)
    await pointer('pointerup')
    expect(state.stroke.mock.calls[0][3]).toBeCloseTo(mm)
    for (const direction of ['undo', 'redo']) {
      const button = wrapper.get(`[data-testid="organ-brush-${direction}"]`)
      await button.trigger('click')
      expect(state.moveHistory).toHaveBeenLastCalledWith(direction)
    }
    busy.value = true
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="organ-brush-undo"]').attributes('disabled')).toBeDefined()
  })
  it('visibly rejects an invalid percentage or a footprint above 200 mm', async () => {
    const { wrapper, surface, state, pointer } = setup()
    await wrapper.get('[data-testid="organ-brush-options"]').trigger('click')
    await wrapper.get('input[type=checkbox]').setValue(true)
    const input = wrapper.get('input[type=number]')
    await input.setValue('26')
    expect((input.element as HTMLInputElement).value).toBe('26')
    await pointer('pointerdown')
    await pointer('pointerup')
    expect(surface.attributes('aria-disabled')).toBe('true')
    expect(wrapper.get('[role=status]').isVisible()).toBe(true)
    await input.setValue('25')
    await wrapper.setProps({ matrix: [.01,0,0,.01,17,8] })
    await pointer('pointerdown')
    await pointer('pointerup')
    expect(wrapper.get('[role=status]').isVisible()).toBe(true)
    expect(state.stroke).not.toHaveBeenCalled()
    await wrapper.get('input[type=checkbox]').setValue(false)
    await pointer('pointerdown')
    await pointer('pointerup')
    expect(state.stroke).toHaveBeenCalledOnce()
  })
})
