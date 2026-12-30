import { mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { useViewerWorkspace } from './useViewerWorkspace'

describe('workspace render surfaces', () => {
  it('observes panes that trade places inside a fixed-size mobile host, without resubscribing on each switch', () => {
    const observed = new Set<Element>()
    const observe = vi.fn((node: Element) => observed.add(node))
    const unobserve = vi.fn((node: Element) => observed.delete(node))
    vi.stubGlobal('ResizeObserver', class {
      observe = observe
      unobserve = unobserve
      disconnect() { observed.clear() }
    })
    let viewer!: ReturnType<typeof useViewerWorkspace>
    const wrapper = mount(defineComponent({ setup() { viewer = useViewerWorkspace(); return () => null } }))
    const host = document.createElement('section')
    const ax = document.createElement('div')
    const sag = document.createElement('div')
    const cor = document.createElement('div')
    host.append(ax, sag, cor)
    const panes = { 'mpr-ax': ax, 'mpr-sag': sag, 'mpr-cor': cor }
    try {
      viewer.setViewerStage({ element: host, viewportKey: 'mpr-ax', viewportElements: panes })
      expect(observed).toEqual(new Set([host, ax, sag, cor]))
      viewer.setViewerStage({ element: host, viewportKey: 'mpr-sag', viewportElements: panes })
      expect(observe).toHaveBeenCalledTimes(4)
      expect(unobserve).not.toHaveBeenCalled()
      viewer.setViewerStage({ element: host, viewportKey: 'single', viewportElements: { single: host } })
      expect(observed).toEqual(new Set([host]))
      viewer.setViewerStage({ element: null, viewportKey: 'single' })
      expect(observed.size).toBe(0)
    } finally {
      wrapper.unmount()
      vi.unstubAllGlobals()
    }
  })
})
