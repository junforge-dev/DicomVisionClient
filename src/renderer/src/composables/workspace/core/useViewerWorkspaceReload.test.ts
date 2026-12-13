import { mount } from '@vue/test-utils'
import { defineComponent, h, inject, nextTick } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import { getSeriesThumbnailSrc } from '../../../components/sidebar/seriesThumbnail'
import OrganMaskPanel from '../../../components/workspace/segmentation/OrganMaskPanel.vue'
import { api } from '../../../services/api'
import { organMaskApi } from '../../../services/localAi'
import { viewerRuntime } from '../../../platform/runtime'
import type { FolderSeriesItem, ViewerTabItem } from '../../../types/viewer'
import { ORGAN_MASKS, type OrganMasks } from '../../segmentation/useOrganMasks'
import { createTab } from '../views/viewerWorkspaceTabs'
import { useViewerWorkspace } from './useViewerWorkspace'

function series(id: string): FolderSeriesItem {
  return { seriesId: id, seriesInstanceUid: id, studyInstanceUid: 'study', folderPath: '/data', modality: 'CT',
    seriesDescription: id, instanceCount: 3, width: 2, height: 2, isImageSeries: true } as FolderSeriesItem
}

function tab(id: string, overrides: Partial<ViewerTabItem> = {}): ViewerTabItem {
  return { ...createTab(series(id), 'Tag'), key: id, ...overrides }
}

afterEach(() => vi.restoreAllMocks())

it('retires dependent tabs on a changed or removed registration and preserves a repeated import', async () => {
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
  try {
    const changed = series('changed'), deleted = series('deleted'), kept = series('kept')
    workspace.seriesList.value = [changed, deleted, kept]
    workspace.viewerTabs.value = [
      tab('kept'), tab('changed'), tab('deleted'),
      tab('compare', { viewType: 'CompareStack', seriesId: 'kept', compareSeriesIds: { 'compare-a': 'kept', 'compare-b': 'deleted' } }),
      tab('layout', { viewType: 'Layout', seriesId: 'kept', layoutSlots: [
        { id: 'b', row: 0, column: 1, rowSpan: 1, columnSpan: 1, seriesId: 'changed' }
      ] }),
      tab('temporal', { viewType: '4D', seriesId: 'kept', fourDPhaseItems: [
        { phaseIndex: 0, seriesId: 'deleted', label: '0%' }
      ] })
    ]
    changed.thumbnailUrl = '/api/v1/dicom/thumbnail?seriesId=changed'
    const originalThumbnail = getSeriesThumbnailSrc(changed)
    const untouched = workspace.viewerTabs.value[0]
    await workspace.applyLoadedDicomSeries({ seriesList: [kept] })
    expect(workspace.viewerTabs.value).toHaveLength(6)
    const result = { seriesList: [{ ...changed, instanceCount: 5 }], changedSeriesIds: ['changed'], removedSeriesIds: ['deleted'] }
    await workspace.applyLoadedDicomSeries(result)
    expect(workspace.viewerTabs.value).toEqual([untouched])
    expect(workspace.viewerTabs.value[0]).toBe(untouched)
    expect(workspace.seriesList.value.map(s => [s.seriesId, s.instanceCount])).toEqual([['changed', 5], ['kept', 3]])
    const changedThumbnail = getSeriesThumbnailSrc(workspace.seriesList.value[0])
    expect(new URL(changedThumbnail).search).not.toBe(new URL(originalThumbnail).search)
    await workspace.applyLoadedDicomSeries({ seriesList: result.seriesList, changedSeriesIds: [], removedSeriesIds: [] })
    expect(getSeriesThumbnailSrc(workspace.seriesList.value[0])).toBe(changedThumbnail)
    const emptied = { seriesList: [], removedSeriesIds: ['changed', 'kept'] }
    await workspace.applyLoadedDicomSeries(emptied)
    expect(workspace.viewerTabs.value).toEqual([])
    expect(workspace.seriesList.value).toEqual([])
    expect(workspace.selectedSeriesId.value).toBe('')
  } finally { wrapper.unmount() }
})

it('keeps the CT brush when rescanning its presentation state and retires it when rescanning the same CT', async () => {
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  const choose = vi.spyOn(viewerRuntime, 'chooseFolder')
  const post = vi.spyOn(api, 'post')
  vi.spyOn(organMaskApi, 'scope').mockReturnValue('workspace')
  const source = series('ct')
  const mask = { id: 'm', organ_code: 'liver', label: 'Liver', color: '#ff0000', visible: true, revision: 1, provenance: {} }
  const descriptor = { source_key: { workspace_id: 'workspace', series_id: 'ct', phase_id: null, data_revision: 'unchanged' },
    collection_revision: 1, mask_epoch: 1, masks: [mask], can_undo: true,
    confirmation_id: 'c', frame_id: 'f', sample_id: 'p', geometry_revision: 1 }
  const describeMasks = vi.spyOn(organMaskApi, 'descriptor').mockResolvedValue(descriptor)
  const sampledPlane = { ...descriptor, width: 2, height: 2, thickness_mm: 1, pixel_to_lps: [] }
  const sample = vi.spyOn(organMaskApi, 'sample').mockResolvedValue({ ...sampledPlane,
    layers: [{ mask_id: 'm', mask_revision: 1, dtype: 'uint8', encoding: 'base64', data_base64: 'AQAAAA==' }] })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  let masks!: OrganMasks
  const MprSidebar = defineComponent({ setup() {
    masks = inject(ORGAN_MASKS)!
    return () => h(OrganMaskPanel, { closable: true })
  } })
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => h(MprSidebar) } }))
  try {
    workspace.connectionState.value = 'connected'
    workspace.seriesList.value = [source]
    workspace.selectedSeriesId.value = source.seriesId
    const view = { ...createTab(source, 'MPR'), viewportViewIds: { 'mpr-ax': 'ax' } }
    workspace.viewerTabs.value = [view]
    workspace.activeTabKey.value = view.key
    const active = workspace.activeTab.value
    masks.present({ viewId: 'ax', seriesId: 'ct', reference: {
      confirmationId: 'c', frameId: 'f', sampleId: 'p', geometryRevision: 1, maskEpoch: 1
    } })
    await masks.idle()
    await nextTick()
    const undo = wrapper.get<HTMLButtonElement>('[data-testid="organ-mask-undo"]')
    expect(undo.element.disabled).toBe(false)
    await wrapper.get('[data-testid="organ-mask-edit"]').trigger('click')
    expect(masks.brushMaskId.value).toBe('m')

    choose.mockResolvedValue({ kind: 'path', path: '/pr' })
    const summary = { seriesList: [source], changedSeriesIds: [], removedSeriesIds: [] }
    post.mockResolvedValue({ data: { ...summary, retiredMaskSeriesIds: ['pr'] } })
    await workspace.chooseFolder()
    expect(post).toHaveBeenCalledWith('/dicom/loadFolder', { folderPath: '/pr' }, expect.anything())
    expect(workspace.activeTab.value).toBe(active)
    expect(masks.brushMaskId.value).toBe('m')
    expect(undo.element.disabled).toBe(false)
    expect(describeMasks).toHaveBeenCalledTimes(1)

    choose.mockResolvedValue({ kind: 'path', path: '/ct' })
    describeMasks.mockResolvedValue({ ...descriptor, masks: [], can_undo: false })
    sample.mockResolvedValue({ ...sampledPlane, layers: [] })
    post.mockResolvedValue({ data: { ...summary, retiredMaskSeriesIds: ['ct'] } })
    await workspace.chooseFolder()
    await masks.idle()
    await nextTick()
    expect(workspace.activeTab.value).toBe(active)
    expect(describeMasks).toHaveBeenCalledTimes(2)
    expect(masks.error.value).toBeNull()
    expect(masks.brushMaskId.value).toBeNull()
    expect(wrapper.find('[data-testid="organ-mask-edit"]').exists()).toBe(false)
    expect(wrapper.find('[data-mask-id="m"]').exists()).toBe(false)
    expect(undo.element.disabled).toBe(true)
  } finally { wrapper.unmount() }
})

it('reports an unavailable source when a newly mounted viewport cannot render its first frame', async () => {
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  const detail = 'The registered source changed. Reload the series.'
  const post = vi.spyOn(api, 'post').mockRejectedValue({ response: { status: 409, data: { detail } } })
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
  const surface = document.createElement('div')
  surface.dataset.activeRenderSurface = 'true'
  surface.dataset.viewportKey = 'single'
  surface.getBoundingClientRect = () => ({ width: 200, height: 200 } as DOMRect)
  document.body.appendChild(surface)
  try {
    const view = { ...createTab(series('source'), 'Stack'), viewId: 'original' }
    workspace.seriesList.value = [series('source')]
    workspace.viewerTabs.value = [view]
    workspace.activeTabKey.value = view.key
    workspace.setViewerStage({ element: surface, viewportKey: 'single', viewportElements: { single: surface } })
    await vi.waitFor(() => expect(post.mock.calls.some(([url]) => url.endsWith('/view/setSize'))).toBe(true))
    await vi.waitFor(() => expect(workspace.message.value).toContain(detail))
  } finally { wrapper.unmount(); surface.remove() }
})
