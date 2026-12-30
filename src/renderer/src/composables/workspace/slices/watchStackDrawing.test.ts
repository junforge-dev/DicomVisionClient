import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, shallowRef } from 'vue'
import type { ViewerTabItem } from '../../../types/viewer'
import { acceptSlice, applyLocalSliceOperation, clearSliceViewports } from '../../../rendering/slice/runtime'
import { useWorkspaceAnnotations } from '../overlays/useWorkspaceAnnotations'
import { watchStackDrawing } from './watchStackDrawing'

afterEach(() => {
  clearSliceViewports()
  vi.useRealTimers()
})

describe('drawings on Stack planes', () => {
  it.each(['MPR', '4D', 'PETCTFusion', 'Layout'] as const)(
    'discards an unfinished angle in %s even when a second frame arrives and returns before Vue paints',
    viewType => {
      const key = viewType === 'PETCTFusion' ? 'fusion-overlay-ax' : viewType === 'Layout' ? 'slot-a' : 'mpr-ax'
      const receive = (frameId: string, viewId = 'active', dataVersion = 'one') => acceptSlice({
        protocol: 'slice-v1', viewId, frameId, requestId: '', generation: 0, dataVersion, byteOrder: 'little',
        geometry: { width: 2, height: 2, spacing: null, frameOfReferenceUid: null, pixelToPatient: null, patientToPixel: null },
        layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 16, unit: 'HU', monochrome1: false }],
        metadata: { viewType: 'MPR', seriesId: 's' }
      }, new Uint8Array(16))!
      receive('first')
      const tab = {
        key: 'tab', viewType, viewportViewIds: { [key]: 'active' }, fusionViewIds: { [key]: 'active' },
        layoutSlots: [{ id: key, viewType: 'MPR', viewId: 'active' }]
      } as unknown as ViewerTabItem
      const state = ref<{ kind: 'idle' } | { viewportKey: string }>({ kind: 'idle' })
      const cancel = vi.fn(() => { state.value = { kind: 'idle' } })
      const scope = effectScope()
      try {
        scope.run(() => watchStackDrawing(() => tab, state, cancel))
        state.value = { viewportKey: key }
        receive('other', 'background')
        receive('first')
        expect(cancel).not.toHaveBeenCalled()
        receive('next')
        receive('first')
        expect(cancel).toHaveBeenCalledWith(key)
        expect(cancel).toHaveBeenCalledTimes(1)
        state.value = { viewportKey: key }
        receive('first', 'active', 'new-study')
        expect(cancel).toHaveBeenCalledTimes(2)
      } finally { scope.stop() }
    }
  )

  it('abandons a draft when navigation starts, before the slow image arrives', () => {
    vi.useFakeTimers()
    const view = acceptSlice({
      protocol: 'slice-v1', viewId: 'v', frameId: 'first', requestId: '', generation: 0,
      dataVersion: 'stable', byteOrder: 'little',
      geometry: { width: 2, height: 2, spacing: null, frameOfReferenceUid: null, pixelToPatient: null, patientToPixel: null },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 16, unit: 'HU', monochrome1: false }],
      metadata: { viewType: 'Stack', seriesId: 's', slice_info: { current: 0, total: 3 } }
    }, new Uint8Array(16))!
    const tab = { key: 'one', viewType: 'Stack', viewId: 'v', imageSrc: view.source } as ViewerTabItem
    const state = ref<{ kind: 'idle' } | { viewportKey: string }>({ kind: 'idle' })
    const cancel = vi.fn(() => { state.value = { kind: 'idle' } })
    const scope = effectScope()
    try {
      scope.run(() => watchStackDrawing(() => tab, state, cancel))
      state.value = { viewportKey: 'single' }
      expect(applyLocalSliceOperation({ viewId: 'v', opType: 'scroll', delta: 1 })).toBe(true)
      expect(view.frame.header.metadata.slice_info?.current).toBe(0)
      expect(view.requestedIndex).toBe(1)
      expect(cancel).toHaveBeenCalledWith('single')
      applyLocalSliceOperation({ viewId: 'v', opType: 'scroll', delta: -1 })
      expect(cancel).toHaveBeenCalledTimes(1)
    } finally {
      scope.stop()
    }
  })

  it('keeps the draft on a stationary Compare pane and drops it when its own source changes', () => {
    const tab = shallowRef({
      key: 'one', viewType: 'CompareStack',
      compareImages: { 'compare-a': 'slice:left:first', 'compare-b': 'slice:right:first' },
      compareViewIds: { 'compare-a': 'left', 'compare-b': 'right' }
    } as ViewerTabItem)
    const state = ref<{ kind: 'idle' } | { viewportKey: string }>({ kind: 'idle' })
    const cancel = vi.fn()
    const scope = effectScope()
    try {
      scope.run(() => watchStackDrawing(() => tab.value, state, cancel))
      state.value = { viewportKey: 'compare-a' }
      tab.value = { ...tab.value, compareImages: { ...tab.value.compareImages, 'compare-b': 'slice:right:next' } }
      expect(cancel).not.toHaveBeenCalled()
      tab.value = { ...tab.value, compareImages: { ...tab.value.compareImages, 'compare-a': 'slice:left:next' } }
      expect(cancel).toHaveBeenCalledWith('compare-a')
    } finally {
      scope.stop()
    }
  })

  it.each([false, true])('discards an unfinished annotation only on plane change (%s)', changed => {
    const activeTab = shallowRef({
      key: 'one', viewId: 'v', viewType: 'Stack', imageSrc: 'blob:first', sliceLabel: '1 / 3'
    } as ViewerTabItem)
    const scope = effectScope()
    const commit = vi.fn()
    const annotations = scope.run(() => useWorkspaceAnnotations({
      activeOperation: ref('annotate:arrow'), activeTab, activeViewportKey: ref('single'),
      emitAnnotationOperation: commit, setActiveViewport: vi.fn()
    }))!
    try {
      const host = document.createElement('div')
      host.className = 'viewer-viewport'
      host.setPointerCapture = vi.fn()
      host.hasPointerCapture = () => false
      const image = host.appendChild(document.createElement('img'))
      image.className = 'viewer-image'
      image.getBoundingClientRect = () => new DOMRect(0, 0, 200, 200)
      const event = (x: number) => ({
        target: image, currentTarget: host, button: 0, pointerId: 1, isPrimary: true,
        clientX: x, clientY: x, preventDefault: vi.fn()
      } as unknown as PointerEvent)
      expect(annotations.handleAnnotationPointerDown(event(10), 'single')).toBe(true)
      annotations.handleAnnotationPointerMove(event(70))
      expect(annotations.getDraftAnnotation('single')).toBeTruthy()
      activeTab.value = { ...activeTab.value, imageSrc: 'blob:second', sliceLabel: changed ? '2 / 3' : '1 / 3' }
      annotations.handleAnnotationPointerUp(event(70))
      expect(commit).toHaveBeenCalledTimes(changed ? 0 : 1)
      if (changed) expect(annotations.getDraftAnnotation('single')).toBeNull()
    } finally {
      scope.stop()
    }
  })
})
