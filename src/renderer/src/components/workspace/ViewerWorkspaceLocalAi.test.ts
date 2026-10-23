import { flushPromises, shallowMount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import ViewerWorkspace from './ViewerWorkspace.vue'
import LocalAiDialog from './segmentation/LocalAiDialog.vue'
import { useViewerWorkspace } from '../../composables/workspace/core/useViewerWorkspace'
import { createTab } from '../../composables/workspace/views/viewerWorkspaceTabs'
import { viewerRuntime } from '../../platform/runtime'
import { setLocalAiSessionAccess } from '../../services/localAi'

vi.mock('vuetify/components', () => ({ VBtn: { template: '<button><slot /></button>' }, VCard: { template: '<div><slot /></div>' }, VMenu: { template: '<div><slot /></div>' } }))
vi.mock('./asyncWorkspaceViews', () => ({
  StackView: { template: '<div />' }, MontageView: { template: '<div />' }, MprView: { template: '<div />' },
  FourDView: { template: '<div />' }, VolumeView: { template: '<div />' }, DicomTagView: { template: '<div />' },
  PetCtFusionView: { template: '<div />' }, CompareStackView: { template: '<div />' }, LayoutView: { template: '<div />' }
}))

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); setLocalAiSessionAccess(null) })
describe('workspace Automatic integration', () => {
  it.each(['MPR', '4D'] as const)('opens %s against core confirmed plane context without enabling legacy 4D controls', async (viewType) => {
    vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({ ready: false, starting: false, error: null, origin: 'http://127.0.0.1:8600' })
    let workspace!: ReturnType<typeof useViewerWorkspace>
    const host = defineComponent({ setup() {
      workspace = useViewerWorkspace()
      return () => h(ViewerWorkspace, { activeOperation: 'segmentation:threshold', activeTab: workspace.activeTab.value,
        activeTabKey: workspace.activeTabKey.value, hasSelectedSeries: true, isViewLoading: false,
        message: '', selectedSeriesId: 'ct', showWindowControls: false, viewerPlatform: 'web', viewerTabs: workspace.viewerTabs.value })
    } })
    const wrapper = shallowMount(host, { global: { stubs: { ViewerWorkspace: false } } })
    const ids = { 'mpr-ax': 'ax', 'mpr-cor': 'cor', 'mpr-sag': 'sag' }
    workspace.viewerTabs.value = [{ ...createTab({ seriesId: 'ct', modality: 'CT', instanceCount: 20, folderPath: '' }, viewType),
      viewportViewIds: ids, fourDPhaseIndex: 0, fourDPhaseItems: [{ phaseIndex: 0, label: '0%', seriesId: 'phase0' }],
      fourDPhaseViewIds: { '0': ids }, fourDPhaseCache: { '0': { status: 'ready' } } }]
    workspace.activeTabKey.value = workspace.viewerTabs.value[0].key
    await flushPromises()
    await wrapper.get('[data-testid=workspace-automatic]').trigger('click')
    const dialog = wrapper.findComponent(LocalAiDialog)
    expect(dialog.props('target')).toMatchObject({ viewId: 'ax', seriesId: viewType === '4D' ? 'phase0' : 'ct', confirmed: true, editing: false })
    if (viewType === '4D') {
      expect(wrapper.findComponent({ name: 'ViewerToolbarDock' }).exists()).toBe(false)
      workspace.viewerTabs.value[0].fourDIsPlaying = true; await flushPromises()
      expect(dialog.props('target')?.confirmed).toBe(false)
    }
    workspace.viewerTabs.value = []; await flushPromises()
    expect(wrapper.findComponent(LocalAiDialog).exists()).toBe(false)
    wrapper.unmount()
  })
})
