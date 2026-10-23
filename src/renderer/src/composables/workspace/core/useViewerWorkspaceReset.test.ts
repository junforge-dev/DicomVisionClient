import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { ViewerTabItem } from '../../../types/viewer'
import * as socket from '../../../services/socket'
import { viewerRuntime } from '../../../platform/runtime'
import { useViewerWorkspace } from './useViewerWorkspace'

describe('workspace rotation reset routing', () => {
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
})
