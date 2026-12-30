import { mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { useWorkspaceHotkeys, type WorkspaceHotkeyOptions } from './useWorkspaceHotkeys'
import type { ViewerTabItem } from '../../../types/viewer'

function mountHotkeys(overrides: Partial<WorkspaceHotkeyOptions> = {}) {
  const exportCurrentView = vi.fn()
  const options: WorkspaceHotkeyOptions = {
    activeOperation: ref('stack:window'),
    activeTab: ref({ key: 'tab-1', viewType: 'Stack', sliceLabel: '1 / 10' } as ViewerTabItem),
    activeTabKey: ref('tab-1'),
    activeViewportKey: ref('single'),
    closeActiveTab: vi.fn(),
    cancelMeasurementDraft: vi.fn(() => false),
    copySelectedAnnotation: vi.fn(() => false),
    copySelectedMeasurement: vi.fn(() => false),
    copySelectedMtf: vi.fn(() => false),
    deleteSelectedAnnotation: vi.fn(() => false),
    deleteSelectedMeasurement: vi.fn(() => false),
    deleteSelectedMtf: vi.fn(() => false),
    exportCurrentView,
    finishPointSequenceMeasurement: vi.fn(() => false),
    quickPreviewSelectedSeries: vi.fn(),
    selectedSeriesId: ref(''),
    tagIndexChange: vi.fn(),
    toggleSidebar: vi.fn(),
    viewportWheel: vi.fn(),
    ...overrides
  }

  const wrapper = mount(defineComponent({
    setup() {
      useWorkspaceHotkeys(options)
      return () => null
    }
  }))

  return { exportCurrentView, options, wrapper }
}

function dispatchKey(key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    key
  })
  window.dispatchEvent(event)
  return event
}

describe('useWorkspaceHotkeys', () => {
  it('keeps an unconfirmed 4D phase inert for shortcuts while preserving cancel, sidebar and close', () => {
    const { options, wrapper } = mountHotkeys({ activeViewportKey: ref('mpr-ax') })
    const first = { 'mpr-ax': 'a', 'mpr-cor': 'b', 'mpr-sag': 'c' }
    const next = { 'mpr-ax': 'd', 'mpr-cor': 'e', 'mpr-sag': 'f' }
    try {
      options.activeTab.value = { ...options.activeTab.value!, viewType: '4D', fourDPhaseIndex: 1,
        fourDPhaseCount: 2, viewportViewIds: first, fourDPhaseViewIds: { '0': first, '1': next } }
      const command = (key: string) => window.dispatchEvent(new KeyboardEvent('keydown', {
        key, metaKey: true, bubbles: true, cancelable: true
      }))
      for (const key of ['F9','F10','PageDown','Home','End','ArrowLeft','Backspace','Delete','Enter']) dispatchKey(key)
      command('c')
      expect(options.exportCurrentView).not.toHaveBeenCalled()
      expect(options.viewportWheel).not.toHaveBeenCalled()
      expect(options.deleteSelectedMeasurement).not.toHaveBeenCalled()
      expect(options.copySelectedAnnotation).not.toHaveBeenCalled()
      expect(options.finishPointSequenceMeasurement).not.toHaveBeenCalled()
      dispatchKey('Escape')
      dispatchKey('Tab')
      command('w')
      expect(options.cancelMeasurementDraft).toHaveBeenCalledOnce()
      expect(options.toggleSidebar).toHaveBeenCalledOnce()
      expect(options.closeActiveTab).toHaveBeenCalledOnce()
      options.activeTab.value.viewportViewIds = next
      dispatchKey('PageDown')
      dispatchKey('F10')
      expect(options.viewportWheel).toHaveBeenCalledOnce()
      expect(options.exportCurrentView).toHaveBeenCalledExactlyOnceWith('dicom')
    } finally { wrapper.unmount() }
  })
  it('routes history to the active brush, but not behind a modal or inside a text field', () => {
    const brush = {brushMaskId:ref<string|null>('m'), canUndo:ref(true), canRedo:ref(true), moveHistory:vi.fn(async()=>true)}
    const air = {canUndo:ref(true),canRedo:ref(true),undo:vi.fn(async()=>{}),redo:vi.fn(async()=>{})}
    const { wrapper } = mountHotkeys({organBrush:brush, airPlacement:air})
    const modal=document.createElement('dialog'), input=document.createElement('input')
    const press=(target:EventTarget,key:string,shiftKey=false)=>target.dispatchEvent(new KeyboardEvent('keydown',
      {key,bubbles:true,cancelable:true,metaKey:true,shiftKey}))
    try {
      press(window,'z'); press(window,'z',true); press(window,'y')
      expect(brush.moveHistory.mock.calls).toEqual([['undo'],['redo'],['redo']])
      brush.canUndo.value=false; press(window,'z')
      document.body.append(input); press(input,'y')
      modal.setAttribute('open','');document.body.append(modal);press(window,'y')
      expect(brush.moveHistory).toHaveBeenCalledTimes(3)
      expect(air.undo).not.toHaveBeenCalled();expect(air.redo).not.toHaveBeenCalled()
      modal.remove();brush.brushMaskId.value=null;press(window,'z');expect(air.undo).toHaveBeenCalledOnce()
    } finally { modal.remove();input.remove();wrapper.unmount() }
  })
  it('cancels without committing on Escape and finishes before quick preview on Enter', () => {
    const { options, wrapper } = mountHotkeys({
      cancelMeasurementDraft: vi.fn(() => true),
      finishPointSequenceMeasurement: vi.fn(() => true),
      selectedSeriesId: ref('selected')
    })
    try {
      expect(dispatchKey('Escape').defaultPrevented).toBe(true)
      expect(options.cancelMeasurementDraft).toHaveBeenCalledOnce()
      expect(options.finishPointSequenceMeasurement).not.toHaveBeenCalled()
      expect(dispatchKey('Enter').defaultPrevented).toBe(true)
      expect(options.finishPointSequenceMeasurement).toHaveBeenCalledOnce()
      expect(options.quickPreviewSelectedSeries).not.toHaveBeenCalled()
      vi.mocked(options.finishPointSequenceMeasurement).mockReturnValue(false)
      dispatchKey('Enter')
      expect(options.quickPreviewSelectedSeries).toHaveBeenCalledOnce()
    } finally { wrapper.unmount() }
  })

  it('does not finish or cancel a viewport draft behind a modal or during IME composition', () => {
    const { options, wrapper } = mountHotkeys({ selectedSeriesId: ref('selected') })
    const modal = document.createElement('div')
    modal.setAttribute('aria-modal','true')
    document.body.append(modal)
    try {
      dispatchKey('Escape')
      dispatchKey('Enter')
      modal.remove()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }))
      expect(options.cancelMeasurementDraft).not.toHaveBeenCalled()
      expect(options.finishPointSequenceMeasurement).not.toHaveBeenCalled()
      expect(options.quickPreviewSelectedSeries).not.toHaveBeenCalled()
    } finally { modal.remove(); wrapper.unmount() }
  })
  it('uses F9/F10 for screenshot export and leaves F11 to the browser', () => {
    const { exportCurrentView, wrapper } = mountHotkeys()

    const pngEvent = dispatchKey('F9')
    const dicomEvent = dispatchKey('F10')
    const browserFullscreenEvent = dispatchKey('F11')

    expect(exportCurrentView).toHaveBeenNthCalledWith(1, 'png')
    expect(exportCurrentView).toHaveBeenNthCalledWith(2, 'dicom')
    expect(exportCurrentView).toHaveBeenCalledTimes(2)
    expect(pngEvent.defaultPrevented).toBe(true)
    expect(dicomEvent.defaultPrevented).toBe(true)
    expect(browserFullscreenEvent.defaultPrevented).toBe(false)

    wrapper.unmount()
  })

  it.each(['native', 'aria'])('leaves export, edit, navigation and focus keys to an open %s dialog', (kind) => {
    const { options, wrapper } = mountHotkeys()
    const modal = document.createElement(kind === 'native' ? 'dialog' : 'div')
    if (kind === 'native') modal.setAttribute('open', '')
    else modal.setAttribute('aria-modal', 'true')
    document.body.append(modal)
    try {
      for (const key of ['F9', 'F10', 'Delete', 'Tab', 'ArrowRight']) {
        expect(dispatchKey(key).defaultPrevented).toBe(false)
      }
      expect(options.exportCurrentView).not.toHaveBeenCalled()
      expect(options.deleteSelectedMeasurement).not.toHaveBeenCalled()
      expect(options.toggleSidebar).not.toHaveBeenCalled()
      expect(options.viewportWheel).not.toHaveBeenCalled()
      modal.remove()
      dispatchKey('F9')
      expect(options.exportCurrentView).toHaveBeenCalledExactlyOnceWith('png')
    } finally { modal.remove(); wrapper.unmount() }
  })
})
