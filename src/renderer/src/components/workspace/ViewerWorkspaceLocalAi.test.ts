import { flushPromises, shallowMount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, provide } from 'vue'
import ViewerWorkspace from './ViewerWorkspace.vue'
import LocalAiDialog from './segmentation/LocalAiDialog.vue'
import { setCtAiEnabled } from '../../composables/ui/ctAiPreference'
import { useViewerWorkspace } from '../../composables/workspace/core/useViewerWorkspace'
import { createTab } from '../../composables/workspace/views/viewerWorkspaceTabs'
import { viewerRuntime } from '../../platform/runtime'
import { localAiApi, organMaskApi, setLocalAiSessionAccess } from '../../services/localAi'
import { ORGAN_MASKS, useOrganMasks, type OrganMasks } from '../../composables/segmentation/useOrganMasks'
import { resolveLocalAiDisplayTarget } from '../../composables/workspace/views/useViewerWorkspaceViews'

vi.mock('vuetify/components', () => ({ VBtn: { template: '<button><slot /></button>' }, VCard: { template: '<div><slot /></div>' }, VMenu: { template: '<div><slot /></div>' } }))
vi.mock('./asyncWorkspaceViews', () => ({
  StackView: { template: '<div />' }, MontageView: { template: '<div />' }, MprView: { template: '<div />' },
  FourDView: { template: '<div />' }, VolumeView: { template: '<div />' }, DicomTagView: { template: '<div />' },
  PetCtFusionView: { template: '<div />' }, CompareStackView: { template: '<div />' }, LayoutView: { template: '<div />' }
}))

afterEach(() => { setCtAiEnabled(false); vi.restoreAllMocks(); vi.unstubAllGlobals(); setLocalAiSessionAccess(null) })
describe('workspace Automatic integration', () => {
  it.each(['MPR', '4D'] as const)('opens %s against core confirmed plane context without enabling legacy 4D controls', async (viewType) => {
    vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({ ready: false, starting: false, error: null, origin: 'http://127.0.0.1:8600' })
    let workspace!: ReturnType<typeof useViewerWorkspace>
    let masks!: OrganMasks
    const navigate = vi.fn(async () => true)
    const host = defineComponent({ setup() {
      workspace = useViewerWorkspace()
      masks = useOrganMasks(computed(() => resolveLocalAiDisplayTarget(workspace.activeTab.value,'mpr-ax',false)),organMaskApi,navigate)
      provide(ORGAN_MASKS,masks)
      return () => h(ViewerWorkspace, { activeOperation: 'segmentation:threshold', activeTab: workspace.activeTab.value,
        activeTabKey: workspace.activeTabKey.value, hasSelectedSeries: true, isViewLoading: false,
        message: '', selectedSeriesId: 'ct', showWindowControls: false, viewerPlatform: 'web', viewerTabs: workspace.viewerTabs.value })
    } })
    const source = {workspace_id:'w',series_id:viewType === '4D' ? 'phase0' : 'ct',phase_id:viewType === '4D' ? 'api-phase0' : null,data_revision:'r'}
    const organs = ['kidney_cyst_left','kidney_cyst_right']
    const caps = vi.spyOn(localAiApi,'capabilities').mockResolvedValue({config_generation:1,engine_version:'2',devices:['cpu'],organs,model_ready:true,reason:null})
    const target = vi.spyOn(localAiApi,'target').mockResolvedValue({eligible:true,source_key:source,reason:null,collection_revision:1,submission_epoch:'e'})
    const start = vi.spyOn(localAiApi,'start').mockResolvedValue({id:'renal',workspace_id:'w',source_key:source,state:'ready',stage:'ready',error:null,
      expires_at:null,cleanup_state:'clear',result_summary:{organs,empty_organs:[],renal_lesions:[
        {mask_id:'left',side:'left',number:1,center_lps_mm:[1,2,3],volume_ml:2,voxel_count:2},
        {mask_id:'right',side:'right',number:1,center_lps_mm:[4,5,6],volume_ml:1,voxel_count:1}]}})
    const apply = vi.spyOn(localAiApi,'apply').mockResolvedValue({id:'tx',source_key:source,mask_ids:['left','right']})
    const wrapper = shallowMount(host, { global: { stubs: { ViewerWorkspace: false, LocalAiDialog: false, Teleport:true } } })
    const ids = { 'mpr-ax': 'ax', 'mpr-cor': 'cor', 'mpr-sag': 'sag' }
    workspace.viewerTabs.value = [{ ...createTab({ seriesId: 'ct', modality: 'CT', instanceCount: 20, folderPath: '' }, viewType),
      viewportViewIds: ids, fourDPhaseIndex: 0, fourDPhaseItems: [{ phaseIndex: 0, label: '0%', seriesId: 'phase0' }],
      fourDPhaseViewIds: { '0': ids }, fourDPhaseCache: { '0': { status: 'ready' } } }]
    workspace.activeTabKey.value = workspace.viewerTabs.value[0].key
    await flushPromises()
    expect(wrapper.get('[data-testid=workspace-automatic]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid=workspace-batch]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid=workspace-nodules]').attributes('disabled')).toBeUndefined()
    expect(wrapper.findComponent(LocalAiDialog).exists()).toBe(false)
    setCtAiEnabled(true); await flushPromises()
    await wrapper.get('[data-testid=workspace-batch]').trigger('click'); await flushPromises()
    expect(wrapper.getComponent(LocalAiDialog).props('batchMode')).toBe(true)
    expect(caps).not.toHaveBeenCalled()
    await wrapper.get('.ai-header-actions button:last-child').trigger('click')
    await wrapper.get('[data-testid=workspace-automatic]').trigger('click')
    const dialog = wrapper.findComponent(LocalAiDialog)
    expect(dialog.props('target')).toMatchObject({ viewId: 'ax', seriesId: viewType === '4D' ? 'phase0' : 'ct', confirmed: true, editing: false })
    await flushPromises()
    await dialog.get('[data-testid=ai-task]').setValue('renal_cysts')
    await dialog.get('[data-testid=ai-start]').trigger('click'); await flushPromises()
    await dialog.get('[data-testid=ai-apply]').trigger('click'); await flushPromises()
    setCtAiEnabled(false); await flushPromises()
    expect(dialog.props('isOpen')).toBe(false)
    expect(wrapper.get('[data-testid=workspace-automatic]').attributes('disabled')).toBeDefined()
    const counts = () => [caps,target,start,apply].map(fn => fn.mock.calls.length)
    const before = counts()
    await wrapper.get('[data-testid=workspace-renal-report]').trigger('click')
    const rows = dialog.findAll('[data-testid=ai-renal-lesion]')
    expect(rows).toHaveLength(2); expect(rows[1].isVisible()).toBe(true)
    await rows[1].get('input[type=radio]').setValue(true)
    await rows[1].get('select').setValue('accepted')
    for (const id of ['ai-prepare','ai-task','ai-start','ai-apply']) {
      expect(dialog.find(`[data-testid=${id}]`).exists()).toBe(false)
    }
    await dialog.get('.ai-header-actions button').trigger('click')
    await wrapper.get('[data-testid=workspace-renal-report]').trigger('click')
    const reviewed = dialog.findAll('[data-testid=ai-renal-lesion]')[1]
    expect(reviewed.get('input').element.checked).toBe(true)
    expect(reviewed.get('select').element.value).toBe('accepted')
    expect(dialog.get('[data-testid=ai-renal-edit]').attributes('disabled')).toBeDefined()
    const metadata = {id:'right',organ_code:'kidney_cyst_right',label:'cyst',visible:true,color:'#ff0000',revision:1,provenance:{}}
    const descriptor = {source_key:source,collection_revision:1,mask_epoch:1,masks:[metadata],confirmation_id:'c',frame_id:'f',sample_id:'p',geometry_revision:2}
    vi.spyOn(organMaskApi,'descriptor').mockResolvedValue(descriptor)
    const sample = { ...descriptor,width:1,height:1,thickness_mm:1,pixel_to_lps:[[1,0,0,0],[0,1,0,0],[0,0,1,6],[0,0,0,1]],
      layers:[{mask_id:'right',mask_revision:1,dtype:'uint8' as const,encoding:'base64' as const,data_base64:'AQ=='}]}
    vi.spyOn(organMaskApi,'sample').mockResolvedValue(sample)
    const detect = vi.spyOn(organMaskApi,'nodules'), openMask = vi.spyOn(organMaskApi,'candidateMask')
    workspace.viewerTabs.value[0].viewportImages = {'mpr-ax':'next'}
    await flushPromises()
    expect(wrapper.find('[data-testid=workspace-renal-report]').exists()).toBe(false)
    masks.present({viewId:'ax',seriesId:source.series_id,imageSrc:'next',reference:{confirmationId:'c',geometryRevision:2,frameId:'f',sampleId:'p',maskEpoch:1}})
    await masks.idle(); await flushPromises()
    for (const action of ['locate','edit']) {
      await wrapper.get('[data-testid=workspace-renal-report]').trigger('click')
      await dialog.get(`[data-testid=ai-renal-${action}]`).trigger('click'); await flushPromises()
      expect(dialog.find('[role=dialog]').exists()).toBe(false)
      expect(navigate).toHaveBeenLastCalledWith(expect.objectContaining({patientPoint:[4,5,6],confirmationId:'c',expectedMprSamplingRevision:2}))
    }
    expect(navigate).toHaveBeenCalledTimes(2)
    expect(masks.brushMaskId.value).toBe('right')
    expect(detect).not.toHaveBeenCalled(); expect(openMask).not.toHaveBeenCalled()
    await wrapper.get('[data-testid=workspace-renal-report]').trigger('click')
    expect(counts()).toEqual(before)
    if (viewType === '4D') {
      expect(wrapper.findComponent({ name: 'ViewerToolbarDock' }).exists()).toBe(false)
      workspace.viewerTabs.value[0].fourDIsPlaying = true; await flushPromises()
      expect(dialog.props('target')?.confirmed).toBe(false)
      expect(wrapper.find('[data-testid=workspace-renal-report]').exists()).toBe(false)
      expect(dialog.find('[data-testid=ai-renal-lesion]').exists()).toBe(false)
    } else {
      workspace.viewerTabs.value[0].viewportImages = {'mpr-ax':'next-frame'}
      await flushPromises()
      expect(wrapper.find('[data-testid=workspace-renal-report]').exists()).toBe(false)
      expect(dialog.find('[data-testid=ai-renal-lesion]').exists()).toBe(false)
    }
    expect(counts()).toEqual(before)
    workspace.viewerTabs.value = []; await flushPromises()
    expect(wrapper.findComponent(LocalAiDialog).exists()).toBe(false)
    wrapper.unmount()
  })
})
