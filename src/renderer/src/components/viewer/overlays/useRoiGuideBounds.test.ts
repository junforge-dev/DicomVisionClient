import { effectScope, nextTick, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { useRoiGuideBounds } from './useRoiGuideBounds'

describe('ROI guide bounds', () => {
  it('tracks the floating reference toggle when it moves without a resize', async () => {
    const stage = document.createElement('div')
    const toggle = document.createElement('button')
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 120, 390, 394))
    const position = vi.spyOn(toggle, 'getBoundingClientRect').mockReturnValue(new DOMRect(368, 218, 36, 36))
    let measure = () => {}
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { measure = callback }
      observe() {}
      disconnect() {}
    })
    const scope = effectScope()
    try {
      const active = ref(true)
      const guides = scope.run(() => useRoiGuideBounds(() => stage, () => '', () => active.value ? toggle : null))!
      measure()
      expect(guides.value).toEqual([{ left: 348, top: 98, width: 36, height: 36 }])
      position.mockReturnValue(new DOMRect(84, 310, 36, 36))
      toggle.style.left = '64px'
      await nextTick()
      expect(guides.value).toEqual([{ left: 64, top: 190, width: 36, height: 36 }])
      active.value = false
      await nextTick()
      measure()
      expect(guides.value).toEqual([])
    } finally {
      scope.stop()
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })

  it('reserves only the displayed text and guide locations in pane coordinates', async () => {
    const stage = document.createElement('div')
    stage.innerHTML = `
      <div class="viewer-corner-block">
        <span class="viewer-corner-line">CT</span><span class="viewer-corner-line">W</span>
        <span class="viewer-corner-detail">Temporary popover</span>
      </div>
      <div data-png-scale></div>
      <div class="viewer-orientation-label">S</div>
      <div data-annotation-label>PT remap</div>
    `
    const show = vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(new DOMRect(101, 303, 460, 427))
    const [heading, detail] = stage.querySelectorAll('.viewer-corner-line')
    vi.spyOn(heading, 'getBoundingClientRect').mockReturnValue(new DOMRect(111, 313, 42, 12))
    vi.spyOn(detail, 'getBoundingClientRect').mockReturnValue(new DOMRect(111, 329, 95, 16))
    const ruler = vi.spyOn(stage.querySelector('[data-png-scale]')!, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(212, 612, 144, 34))
    vi.spyOn(stage.querySelector('[data-annotation-label]')!, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(374, 422, 78, 30))
    const active = ref(false)
    const top = ref(309)
    const disconnect = vi.fn()
    let callback: () => void = () => {}
    vi.stubGlobal('ResizeObserver', class {
      constructor(measure: () => void) { callback = measure }
      observe() {}
      disconnect = disconnect
    })
    const scope = effectScope()
    try {
      const guides = scope.run(() => useRoiGuideBounds(() => active.value ? stage : null, () => String(top.value)))!
      expect(show).not.toHaveBeenCalled()
      active.value = true
      await nextTick()
      callback()
      expect(guides.value).toEqual([
        { left: 10, top: 10, width: 95, height: 32 },
        { left: 111, top: 309, width: 144, height: 34 },
        { left: 273, top: 119, width: 78, height: 30 }
      ])
      top.value = 319
      ruler.mockReturnValue(new DOMRect(212, 622, 144, 34))
      await nextTick()
      expect(disconnect).toHaveBeenCalledOnce()
      callback()
      expect(guides.value[1]?.top).toBe(319)
      active.value = false
      await nextTick()
      expect(disconnect).toHaveBeenCalledTimes(2)
      expect(guides.value).toEqual([])
    } finally {
      scope.stop()
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })
})
