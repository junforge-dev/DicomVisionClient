import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { createDefaultMprMipConfig, type ViewerTabItem } from '../../../types/viewer'
import * as socket from '../../../services/socket'
import { viewerRuntime } from '../../../platform/runtime'
import { useViewerWorkspace } from './useViewerWorkspace'

describe('workspace rotation reset routing', () => {
  it.each([
    ['Stack', 'single', 0.01, 0.01],
    ['Stack', 'single', 64, 64],
    ['PET', 'single', 40, 40],
    ['MPR', 'mpr-sag', 20, 20],
    ['4D', 'mpr-sag', 0.05, 0.05],
    ['3D', 'single', 20, 2.35],
    ['3D', 'single', 0.1, 0.65],
    ['MPR', 'volume', 2.34, 2.34],
    ['MPR', 'volume', 4, 2.35]
  ] as const)('delivers %s %s zoom %s to the renderer and its selected control', (viewType, pane, requested, expected) => {
    const emit = vi.spyOn(socket, 'emitViewOperation').mockImplementation(() => {})
    const status = vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({ ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081' })
    let workspace!: ReturnType<typeof useViewerWorkspace>
    const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
    try {
      workspace.viewerTabs.value = [{ key: 'zoom', seriesId: 'series', title: 'CT', seriesTitle: 'CT',
        viewType, viewId: 'primary', viewportViewIds: { 'mpr-ax': 'ax', 'mpr-cor': 'cor', 'mpr-sag': 'sag' }
      } as ViewerTabItem]
      workspace.activeTabKey.value = 'zoom'
      workspace.setActiveViewportKey(pane)
      workspace.triggerViewAction({ action: 'transformZoomPreset', transformZoom: requested })
      expect(emit).toHaveBeenCalledExactlyOnceWith({
        viewId: pane === 'mpr-sag' ? 'sag' : 'primary', opType: 'transform2d', zoom: expected
      })
      const tab = workspace.viewerTabs.value[0]
      const value = pane === 'mpr-sag' ? tab.viewportTransformStates?.['mpr-sag'] : tab.transformState
      expect(value?.zoom).toBe(expected)
      if (pane === 'volume') expect(tab.viewportTransformStates?.['mpr-ax']?.zoom ?? 1).toBe(1)
      workspace.triggerViewAction({ action: 'transformZoomPreset', transformZoom: Number.NaN })
      expect(emit).toHaveBeenCalledTimes(1)
    } finally {
      wrapper.unmount()
      emit.mockRestore()
      status.mockRestore()
    }
  })

  it.each(['MPR', '4D'] as const)('sends %s reset to a slice without requiring a volume viewport', (viewType) => {
    const emit = vi.spyOn(socket, 'emitViewOperation').mockImplementation(() => {})
    const status = vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({ ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081' })
    let workspace!: ReturnType<typeof useViewerWorkspace>
    const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
    try {
      workspace.viewerTabs.value = [{ key: 'mpr', seriesId: 'series', title: 'PET', seriesTitle: 'PET',
        viewType, viewId: '', viewportViewIds: { 'mpr-ax': 'ax', 'mpr-cor': 'cor', 'mpr-sag': 'sag' }
      } as ViewerTabItem]
      workspace.activeTabKey.value = 'mpr'
      workspace.setActiveViewportKey('mpr-cor')
      workspace.triggerViewAction({ action: 'rotate3dReset' })
      expect(emit).toHaveBeenCalledWith({ viewId: 'cor', opType: 'reset', subOpType: 'rotate3d' })
    } finally {
      wrapper.unmount()
      emit.mockRestore()
      status.mockRestore()
    }
  })
  it('retries an explicit return to one slice even after the local controls already switched off', () => {
    const emit = vi.spyOn(socket, 'emitViewOperation').mockImplementation(() => {})
    const status = vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
      ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
    })
    let workspace!: ReturnType<typeof useViewerWorkspace>
    const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
    try {
      workspace.viewerTabs.value = [{ key: 'mpr', seriesId: 'series', title: 'CT', seriesTitle: 'CT',
        viewType: 'MPR', viewId: '', viewportViewIds: { 'mpr-ax': 'ax', 'mpr-cor': 'cor', 'mpr-sag': 'sag' },
        mprMipConfig: { ...createDefaultMprMipConfig(), enabled: true }
      } as ViewerTabItem]
      workspace.activeTabKey.value = 'mpr'
      workspace.setActiveViewportKey('mpr-sag')
      const config = createDefaultMprMipConfig()
      workspace.triggerViewAction({ action: 'mprMipConfig', config, actionType: 'end' })
      expect(emit).toHaveBeenCalledTimes(1)
      // No receipt arrived. Repeating the command must reach the server again.
      workspace.triggerViewAction({ action: 'mprMipConfig', config, actionType: 'end' })
      expect(emit).toHaveBeenCalledTimes(2)
      expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({
        viewId: 'sag', actionType: 'end', mprMipConfig: { enabled: false }
      }), undefined, expect.any(Function))
      workspace.triggerViewAction({ action: 'mprMipConfig', config })
      expect(emit).toHaveBeenCalledTimes(2)
    } finally {
      wrapper.unmount()
      emit.mockRestore()
      status.mockRestore()
    }
  })
})
