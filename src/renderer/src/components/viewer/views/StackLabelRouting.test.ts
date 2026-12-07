import { shallowMount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import type { ViewerTabItem } from '../../../types/viewer'
import StackView from './StackView.vue'
import MobileStackViewport from '../../../apps/mobile/MobileStackViewport.vue'
import { nextTick } from 'vue'

it.each(['desktop PET', 'desktop Stack', 'mobile PET', 'mobile Stack'])('%s routes only the presented numeric view to label interaction', async variant => {
  const viewType = variant.endsWith('PET') ? 'PET' : 'Stack'
  const cornerInfo = { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [] }
  const activeTab = { key: 'tab', viewId: 'local-1', viewType, imageSrc: 'slice:local-1:f1', sliceLabel: '1 / 2',
    orientation: { top: '', right: '', bottom: '', left: '', volumeQuaternion: null } } as ViewerTabItem
  const options = { props: { activeTab, activeOperation: 'stack:window', cornerInfo, isViewLoading: false },
    global: { stubs: { ViewerCanvasStage: false as const, ViewportMeasurementOverlay: {
      props: ['labelViewId'], template: '<div :data-owner="labelViewId"><span data-measurement-label="test" /></div>'
    } } } }
  const w = variant.startsWith('desktop') ? shallowMount(StackView, options) : shallowMount(MobileStackViewport, options)
  try {
    expect(w.find('[data-owner]').exists()).toBe(false)
    w.getComponent({ name: 'ViewerNumericSlice' }).vm.$emit('presented', activeTab.imageSrc, { matrix: [1,0,0,1,0,0] })
    await nextTick()
    expect(w.get('[data-owner]').attributes('data-owner')).toBe('local-1')
    const stage = w.getComponent({ name: 'ViewerCanvasStage' })
    const move = () => new MouseEvent('pointermove', { buttons: 1, bubbles: true })
    const label = w.get('[data-measurement-label]').element
    Object.assign(label, { hasPointerCapture: () => true })
    label.dispatchEvent(move())
    expect(stage.emitted('pointerMove')).toBeUndefined()
    w.get('.viewer-viewport').element.dispatchEvent(move())
    expect(stage.emitted('pointerMove')).toHaveLength(1)
    await w.setProps({ activeTab: { ...activeTab, imageSrc: 'slice:local-1:f2' } })
    expect(w.find('[data-owner]').exists()).toBe(false)
    await w.setProps({ activeTab: { ...activeTab, imageSrc: 'blob:backend' } })
    expect(w.find('[data-owner]').exists()).toBe(false)
  } finally { w.unmount() }
})
