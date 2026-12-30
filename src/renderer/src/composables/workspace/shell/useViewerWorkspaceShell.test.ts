import { computed, defineComponent, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { ViewerTabItem, WorkspaceReadyPayload } from '../../../types/viewer'
import { useViewerWorkspaceShell } from './useViewerWorkspaceShell'
import * as socket from '../../../services/socket'

function createFusionTab(): ViewerTabItem {
  return {
    key: 'fusion-tab',
    title: 'PET/CT',
    viewType: 'PETCTFusion',
    seriesId: 'ct-series',
    seriesTitle: 'CT',
    viewId: '',
    imageSrc: '',
    sliceLabel: '',
    windowLabel: '',
    cornerInfo: { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [] },
    orientation: { top: null, right: null, bottom: null, left: null },
    pseudocolorPreset: 'gray',
    transformState: {
      rotationDegrees: 0,
      horFlip: false,
      verFlip: false,
      zoom: 1,
      offsetX: 0,
      offsetY: 0
    },
    fusionViewIds: {
      'fusion-ct-ax': 'ct-view',
      'fusion-pet-ax': 'pet-view',
      'fusion-overlay-ax': 'overlay-view',
      'fusion-pet-cor-mip': 'mip-view'
    },
    fusionImages: {
      'fusion-ct-ax': '',
      'fusion-pet-ax': '',
      'fusion-overlay-ax': '',
      'fusion-pet-cor-mip': ''
    }
  } as ViewerTabItem
}

describe('useViewerWorkspaceShell', () => {
  it.each(['mouse', 'touch', 'pen'])('keeps the tool menu open for %s presses inside SVGs and closes outside', async pointerType => {
    const tab = ref(createFusionTab())
    const closeMenus = vi.fn()
    const wrapper = mount(defineComponent({
      setup() {
        useViewerWorkspaceShell({
          activeTab: computed(() => tab.value),
          activeTabKey: computed(() => tab.value.key),
          activeViewportKey: ref('fusion-ct-ax'),
          viewerTabs: computed(() => [tab.value]),
          viewportHostRef: ref(null),
          cleanupPointerInteractions: vi.fn(),
          closeMenus,
          emitWorkspaceReady: vi.fn(),
          isViewLoading: computed(() => false),
          updateDraftMeasurementLabelLines: vi.fn()
        })
      },
      template: `
        <div>
          <div data-tool-menu-root>
            <button><svg><g><path /></g></svg><span>Zoom</span></button>
          </div>
          <button class="outside"><svg><path /></svg></button>
        </div>
      `
    }), { attachTo: document.body })

    try {
      for (const selector of ['button', 'span', 'svg', 'path']) {
        await wrapper.get(`[data-tool-menu-root] ${selector}`).trigger('pointerdown', { pointerType })
        expect(closeMenus).not.toHaveBeenCalled()
      }
      await wrapper.get('.outside path').trigger('pointerdown', { pointerType })
      expect(closeMenus).toHaveBeenCalledTimes(1)
      await wrapper.get('.outside').trigger('pointerdown', { pointerType })
      expect(closeMenus).toHaveBeenCalledTimes(2)
    } finally {
      wrapper.unmount()
    }
  })

  it('rejects an old draft after switching to another tab with the same pane key', () => {
    const listen = vi.spyOn(socket, 'onMeasurementDraft').mockImplementation(() => {})
    const tab = ref(createFusionTab())
    const update = vi.fn()
    const wrapper = mount(defineComponent({
      setup() {
        useViewerWorkspaceShell({
          activeTab: computed(() => tab.value), activeTabKey: computed(() => tab.value.key),
          activeViewportKey: ref('fusion-ct-ax'), viewerTabs: computed(() => [tab.value]), viewportHostRef: ref(null),
          cleanupPointerInteractions: vi.fn(), closeMenus: vi.fn(), emitWorkspaceReady: vi.fn(),
          isViewLoading: computed(() => false), updateDraftMeasurementLabelLines: update
        })
        return () => null
      }
    }))
    try {
      const draft = listen.mock.calls[0][0]
      const data = { viewId: 'ct-view', viewportKey: 'fusion-ct-ax', toolType: 'rect' as const, labelLines: ['420 HU'] }
      draft(data)
      tab.value = { ...createFusionTab(), key: 'new', fusionViewIds: { ...tab.value.fusionViewIds!, 'fusion-ct-ax': 'next' } }
      draft(data)
      draft({ ...data, viewId: 'next', labelLines: ['730 HU'] })
      expect(update.mock.calls.map(([, lines]) => lines)).toEqual([['420 HU'], ['730 HU']])
    } finally { wrapper.unmount(); listen.mockRestore() }
  })

  it('reports PET/CT fusion as a multi-viewport host', async () => {
    const readyPayloads: WorkspaceReadyPayload[] = []
    const activeTab = ref<ViewerTabItem | null>(createFusionTab())
    const activeViewportKey = ref('fusion-overlay-ax')

    const Harness = defineComponent({
      setup() {
        const viewportHostRef = ref<HTMLElement | null>(null)
        useViewerWorkspaceShell({
          activeTab: computed(() => activeTab.value),
          activeTabKey: computed(() => activeTab.value?.key ?? ''),
          activeViewportKey,
          cleanupPointerInteractions: vi.fn(),
          closeMenus: vi.fn(),
          emitWorkspaceReady: (payload) => readyPayloads.push(payload),
          isViewLoading: computed(() => false),
          updateDraftMeasurementLabelLines: vi.fn(),
          viewerTabs: computed(() => activeTab.value ? [activeTab.value] : []),
          viewportHostRef
        })
        return { viewportHostRef }
      },
      template: `
        <div ref="viewportHostRef">
          <div data-active-render-surface="true" data-viewport-key="fusion-ct-ax"></div>
          <div data-active-render-surface="true" data-viewport-key="fusion-pet-ax"></div>
          <div data-active-render-surface="true" data-viewport-key="fusion-overlay-ax"></div>
          <div data-active-render-surface="true" data-viewport-key="fusion-pet-cor-mip"></div>
        </div>
      `
    })

    const wrapper = mount(Harness)
    await nextTick()

    const latestPayload = readyPayloads.at(-1)
    expect(latestPayload?.element).toBe(wrapper.element)
    expect(Object.keys(latestPayload?.viewportElements ?? {}).sort()).toEqual([
      'fusion-ct-ax',
      'fusion-overlay-ax',
      'fusion-pet-ax',
      'fusion-pet-cor-mip'
    ])

    wrapper.unmount()
  })

  it('reports a dedicated imaging stage instead of 4D peripheral controls', async () => {
    const readyPayloads: WorkspaceReadyPayload[] = []
    const activeTab = ref<ViewerTabItem | null>({
      ...createFusionTab(),
      key: 'four-d-tab',
      viewType: '4D'
    } as ViewerTabItem)
    const activeViewportKey = ref('mpr-ax')

    const Harness = defineComponent({
      setup() {
        const viewportHostRef = ref<HTMLElement | null>(null)
        useViewerWorkspaceShell({
          activeTab: computed(() => activeTab.value),
          activeTabKey: computed(() => activeTab.value?.key ?? ''),
          activeViewportKey,
          cleanupPointerInteractions: vi.fn(),
          closeMenus: vi.fn(),
          emitWorkspaceReady: (payload) => readyPayloads.push(payload),
          isViewLoading: computed(() => false),
          updateDraftMeasurementLabelLines: vi.fn(),
          viewerTabs: computed(() => activeTab.value ? [activeTab.value] : []),
          viewportHostRef
        })
        return { viewportHostRef }
      },
      template: `
        <div ref="viewportHostRef">
          <div data-imaging-stage="true">
            <div data-active-render-surface="true" data-viewport-key="mpr-ax"></div>
          </div>
          <div data-testid="timeline"></div>
        </div>
      `
    })

    const wrapper = mount(Harness)
    await nextTick()

    expect(readyPayloads.at(-1)?.element).toBe(wrapper.find('[data-imaging-stage="true"]').element)
    expect(readyPayloads.at(-1)?.viewportElements?.['mpr-ax']).toBeDefined()
    wrapper.unmount()
  })
})
