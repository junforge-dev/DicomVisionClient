import { defineComponent } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeVolumeRenderOptions, type ViewerTabItem } from '../../../types/viewer'
import * as socket from '../../../services/socket'
import { viewerRuntime } from '../../../platform/runtime'
import { createDefaultVolumeRenderConfig, normalizeVolumeRenderConfig } from '../volume/volumeRenderConfig'
import { createDefaultSurfaceRenderConfig } from '../volume/surfaceRenderConfig'
import { useViewerWorkspace } from './useViewerWorkspace'

describe('volume mode routing', () => {
  let workspace: ReturnType<typeof useViewerWorkspace>
  let wrapper: { unmount: () => void }
  const emit = vi.fn()
  const checked = vi.fn<typeof socket.emitViewOperationWithAck>()
  const config = createDefaultVolumeRenderConfig('bone')
  beforeEach(() => {
    vi.spyOn(socket, 'emitViewOperation').mockImplementation(emit)
    checked.mockResolvedValue(true)
    vi.spyOn(socket, 'emitViewOperationWithAck').mockImplementation(checked)
    vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
      ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
    })
    wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(); return () => null } }))
  })
  afterEach(() => {
    wrapper.unmount()
    vi.restoreAllMocks()
    emit.mockClear()
    checked.mockReset()
  })
  const activate = (tab: Partial<ViewerTabItem>) => {
    workspace.viewerTabs.value = [{ key: 'tab', seriesId: 'series', title: '3D', seriesTitle: 'series',
      viewType: '3D', viewId: 'volume', seriesModality: 'PT', render3dMode: 'volume',
      volumeRenderConfig: config, ...tab } as ViewerTabItem]
    workspace.activeTabKey.value = 'tab'
    workspace.setActiveViewportKey('volume')
    emit.mockClear()
    checked.mockClear()
  }

  it.each(['3D', 'MPR', 'Layout'] as const)('sends PET blend changes to the correct %s volume and waits for server state', viewType => {
    activate(viewType === 'Layout' ? {
      viewType, viewId: '', seriesModality: 'CT', volumeRenderConfig: createDefaultVolumeRenderConfig('aaa'),
      layoutSlots: [{ id: 'volume', row: 0, column: 0, rowSpan: 1, columnSpan: 1, viewId: 'volume',
        viewType: '3D', seriesModality: 'PET', volumeRenderConfig: config }]
    } : { viewType })
    workspace.triggerViewAction({ action: 'volumeBlendMode', value: 'volumeBlendMode:mip' })
    workspace.triggerViewAction({ action: 'render3dMode', value: 'render3dMode:volume' })
    workspace.triggerViewAction({ action: 'volumeBlendMode', value: 'volumeBlendMode:composite' })
    expect(emit.mock.calls.map(([p]) => p)).toEqual(['mip', 'composite', 'composite'].map(blendMode => ({
      opType: 'volumeConfig', viewId: 'volume', volumeConfig: { ...config, blendMode }
    })))
    expect(config.blendMode).toBe('composite')
    expect(workspace.viewerTabs.value[0].loadingProgress).toBeFalsy()
  })

  it.each(['PT', 'PET', 'MR', 'MRI'])('refuses CT-only actions on %s even from stale menus', seriesModality => {
    activate({ seriesModality })
    workspace.triggerViewAction({ action: 'render3dMode', value: 'render3dMode:surface' })
    workspace.triggerViewAction({ action: 'surfacePreset', value: 'surfacePreset:bone' })
    workspace.triggerViewAction({ action: 'volumeRenderOptions', enabled: true })
    workspace.triggerViewAction({ action: 'volumePreset', value: 'volumePreset:bone' })
    expect(emit).not.toHaveBeenCalled()
    expect(checked).not.toHaveBeenCalled()
    expect(workspace.viewerTabs.value[0].render3dMode).toBe('volume')
  })

  it('does not send the server capability back with a validated CT action', () => {
    activate({ seriesModality: 'CT', volumeRenderOptions: { supportsRemoveBed: true, removeBed: false } })
    workspace.triggerViewAction({ action: 'volumeRenderOptions', enabled: true })
    expect(checked).toHaveBeenCalledWith({
      viewId: 'volume', opType: 'volumeRenderOptions', volumeRenderOptions: { removeBed: true, clip: null }
    })
    expect(workspace.viewerTabs.value[0].volumeRenderOptions?.supportsRemoveBed).toBe(true)
    expect(workspace.viewerTabs.value[0].volumeRenderOptions?.removeBed).toBe(false)
  })

  it.each(['CBCT', 'CT', 'NM', undefined])('does not enable the CT table filter on a %s volume', seriesModality => {
    activate({ seriesModality })
    workspace.triggerViewAction({ action: 'volumeRenderOptions', enabled: true })
    expect(emit).not.toHaveBeenCalled()
    expect(checked).not.toHaveBeenCalled()
    expect(workspace.viewerTabs.value[0].volumeRenderOptions).toBeUndefined()
  })

  it.each(['CBCT', 'MR', 'PT', undefined])('ignores a conflicting table-filter flag on %s', seriesModality => {
    const volumeRenderOptions = { supportsRemoveBed: true, removeBed: false }
    activate({ seriesModality, volumeRenderOptions })
    workspace.triggerViewAction({ action: 'volumeRenderOptions', enabled: true })
    expect(emit).not.toHaveBeenCalled()
    expect(checked).not.toHaveBeenCalled()
    expect(workspace.viewerTabs.value[0].volumeRenderOptions?.removeBed).toBe(false)
    activate({
      viewType: 'Layout', viewId: '', seriesModality: 'CT', volumeRenderOptions,
      layoutSlots: [{
        id: 'volume', row: 0, column: 0, rowSpan: 1, columnSpan: 1, viewId: 'slot-volume',
        viewType: '3D', seriesModality, volumeRenderOptions
      }]
    })
    workspace.triggerViewAction({ action: 'volumeRenderOptions', enabled: true })
    expect(emit).not.toHaveBeenCalled()
    expect(checked).not.toHaveBeenCalled()
    expect(workspace.viewerTabs.value[0].volumeRenderOptions?.removeBed).toBe(false)
  })

  it.each(['MR', 'MRI', 'CT'])('waits for the %s source-dependent preset when selecting and resetting', seriesModality => {
    const preset = seriesModality === 'CT' ? 'bones' : 'mrDefault'
    const desired = seriesModality === 'CT' ? 'lung' : 'mrMip'
    const original = createDefaultVolumeRenderConfig(preset)
    original.layers[0].wl = .007325
    activate({ seriesModality, volumePreset: 'volumePreset:' + preset, volumeRenderConfig: original })
    workspace.triggerViewAction({ action: 'volumePreset', value: 'volumePreset:' + desired })
    expect(emit).toHaveBeenLastCalledWith({ viewId: 'volume', opType: 'volumePreset', subOpType: desired })
    expect(workspace.viewerTabs.value[0].volumeRenderConfig).toEqual(original)
    workspace.triggerViewAction({ action: 'reset' })
    expect(emit).toHaveBeenLastCalledWith({ viewId: 'volume', opType: 'reset', subOpType: 'view' })
    expect(workspace.viewerTabs.value[0].volumePreset).toBe('volumePreset:' + preset)
    expect(workspace.viewerTabs.value[0].volumeRenderConfig).toEqual(original)
  })

  it('does not redirect a stale table toggle to the first remaining 3D layout slot', () => {
    activate({
      viewType: 'Layout', viewId: '',
      layoutSlots: [{
        id: 'other', row: 0, column: 0, rowSpan: 1, columnSpan: 1, viewId: 'other-volume',
        viewType: '3D', seriesModality: 'CT', volumeRenderOptions: { supportsRemoveBed: true, removeBed: false }
      }]
    })
    workspace.triggerViewAction({ action: 'volumeRenderOptions', enabled: true })
    expect(emit).not.toHaveBeenCalled()
    expect(checked).not.toHaveBeenCalled()
    workspace.setActiveViewportKey('other')
    workspace.triggerViewAction({ action: 'volumeRenderOptions', enabled: true })
    expect(checked).toHaveBeenLastCalledWith({
      viewId: 'other-volume', opType: 'volumeRenderOptions', volumeRenderOptions: { removeBed: true, clip: null }
    })
  })

  it('retains the rendered bed setting after a rejected change and clears its progress', async () => {
    checked.mockResolvedValueOnce(false)
    activate({ seriesModality: 'CT', volumeRenderOptions: { supportsRemoveBed: true, removeBed: false } })
    workspace.triggerViewAction({ action: 'volumeRenderOptions', enabled: true })
    await flushPromises()
    expect(checked).toHaveBeenCalledTimes(1)
    expect(workspace.viewerTabs.value[0].loadingProgress).toBeNull()
    expect(workspace.viewerTabs.value[0].volumeRenderOptions?.removeBed).toBe(false)
    expect(workspace.statusToast.value?.tone).toBe('error')
  })

  it.each([true, false])('keeps the confirmed threshold until a rendered frame even when accepted=%s', async accepted => {
    checked.mockResolvedValueOnce(accepted)
    const surfaceRenderConfig = { ...createDefaultSurfaceRenderConfig(), isoValue: 7677.405 }
    activate({ seriesModality: 'CBCT', render3dMode: 'surface', surfaceRenderConfig })
    const incoming = { ...surfaceRenderConfig, isoValue: accepted ? 7676.5 : 999999 }
    workspace.handleSurfaceConfigChange(incoming, 'volume')
    await flushPromises()
    expect(checked).toHaveBeenCalledWith({ viewId: 'volume', opType: 'surfaceConfig', surfaceConfig: incoming })
    expect(workspace.viewerTabs.value[0].surfaceRenderConfig?.isoValue).toBe(7677.405)
    expect(workspace.statusToast.value?.tone).toBe(accepted ? undefined : 'error')
  })

  it('refuses a source edit after switching views or leaving surface mode', async () => {
    const surfaceRenderConfig = { ...createDefaultSurfaceRenderConfig(), isoValue: 7012.25 }
    activate({ seriesModality: 'CBCT', render3dMode: 'surface', surfaceRenderConfig })
    workspace.handleSurfaceConfigChange({ ...surfaceRenderConfig, isoValue: 6020.5 }, 'old-volume')
    workspace.handleVolumeConfigChange(createDefaultVolumeRenderConfig('lung'), 'old-volume')
    workspace.handleSurfaceConfigChange({ ...surfaceRenderConfig, isoValue: Infinity }, 'volume')
    workspace.handleSurfaceConfigChange({ ...surfaceRenderConfig, isoValue: 1e90 }, 'volume')
    workspace.handleSurfaceConfigChange({ ...surfaceRenderConfig, preset: 'softTissue', isoValue: 6200.5 }, 'volume')
    expect(checked).not.toHaveBeenCalled()
    expect(workspace.viewerTabs.value[0].volumeRenderConfig?.preset).toBe('bone')
    workspace.viewerTabs.value[0].render3dMode = 'volume'
    workspace.handleSurfaceConfigChange({ ...surfaceRenderConfig, isoValue: 6200.5 }, 'volume')
    await flushPromises()
    expect(checked).not.toHaveBeenCalled()
    expect(workspace.viewerTabs.value[0].surfaceRenderConfig?.isoValue).toBe(7012.25)
  })

  it('ignores rejected settings superseded by a later request or a different active source', async () => {
    const surfaceRenderConfig = { ...createDefaultSurfaceRenderConfig(), isoValue: -2040.125 }
    activate({ seriesModality: 'CBCT', render3dMode: 'surface', surfaceRenderConfig })
    checked.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    workspace.handleSurfaceConfigChange({ ...surfaceRenderConfig, isoValue: -2210.5 }, 'volume')
    workspace.handleSurfaceConfigChange({ ...surfaceRenderConfig, isoValue: -2130.625 }, 'volume')
    await flushPromises()
    expect(checked).toHaveBeenCalledTimes(2)
    expect(workspace.statusToast.value).toBeNull()
    checked.mockResolvedValueOnce(false)
    workspace.handleSurfaceConfigChange({ ...surfaceRenderConfig, isoValue: -9999 }, 'volume')
    workspace.viewerTabs.value[0].viewId = 'next'
    await flushPromises()
    expect(workspace.statusToast.value).toBeNull()
  })

  it('rejects a stale CT configuration when the active volume is MR', () => {
    activate({ seriesModality: 'MR', volumeRenderConfig: null })
    workspace.handleVolumeConfigChange(createDefaultVolumeRenderConfig('aaa'))
    expect(workspace.viewerTabs.value[0].volumeRenderConfig).toBeNull()
  })

  it('does not dispatch an unbound PET change, copy a sibling or invent a CT preset', () => {
    activate({ volumeRenderConfig: null })
    workspace.triggerViewAction({ action: 'volumeBlendMode', value: 'volumeBlendMode:mip' })
    activate({ seriesModality: 'CT' })
    workspace.triggerViewAction({ action: 'volumeBlendMode', value: 'volumeBlendMode:mip' })
    expect(emit).not.toHaveBeenCalled()
  })
  it('uses the actual composite response even if the preset began as MIP', () => {
    expect(normalizeVolumeRenderConfig({ preset: 'mrMip', blendMode: 'composite' }).blendMode).toBe('composite')
  })
})

describe('server table-filter capability', () => {
  it('rejects implied eligibility and clears an explicitly removed clip', () => {
    const fallback = normalizeVolumeRenderOptions({
      supportsRemoveBed: true, removeBed: false,
      clip: { mode: 'inside', points: [{x: 0, y: 0}, {x: 1, y: 0}, {x: 1, y: 1}] }
    })
    expect(fallback.supportsRemoveBed).toBe(true)
    expect(fallback.clip?.points).toHaveLength(3)
    expect(normalizeVolumeRenderOptions({ clip: null }, fallback)).toEqual({ removeBed: false, clip: null })
    expect(normalizeVolumeRenderOptions({ supportsRemoveBed: false }, fallback).supportsRemoveBed).toBe(false)
    expect(normalizeVolumeRenderOptions({ supportsRemoveBed: 'true' as unknown as boolean }, fallback).supportsRemoveBed).toBeUndefined()
  })
})
