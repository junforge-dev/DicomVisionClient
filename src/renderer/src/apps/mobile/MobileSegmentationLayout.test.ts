import { compileStyle, parse } from '@vue/compiler-sfc'
import { expect, it } from 'vitest'
import source from './MobileWorkspaceShell.vue?raw'
import panelSource from '../../components/workspace/MprSegmentationPanel.vue?raw'

it.each(['shell-first', 'panel-first'])('keeps segmentation content in natural flow with both scoped styles (%s)', (order) => {
  const { descriptor } = parse(source)
  const { descriptor: panelDescriptor } = parse(panelSource)
  const shellCss = compileStyle({ source: descriptor.styles[0].content, filename: 'MobileWorkspaceShell.vue', id: 'data-v-shell-test', scoped: true }).code
  const panelCss = compileStyle({ source: panelDescriptor.styles[0].content, filename: 'MprSegmentationPanel.vue', id: 'data-v-panel-test', scoped: true }).code
  const style = document.createElement('style')
  style.textContent = (order === 'shell-first' ? [shellCss, panelCss] : [panelCss, shellCss]).join('\n')
  const sheet = document.createElement('div')
  sheet.className = 'mobile-shell__segmentation-panel'
  sheet.setAttribute('data-v-shell-test', '')
  sheet.innerHTML = `
    <section class="organ-mask-panel" data-v-shell-test></section>
    <section class="mpr-segmentation-panel mpr-segmentation-panel--mobile" data-v-shell-test data-v-panel-test>
      <div data-testid="mpr-segmentation-record-list" data-v-panel-test>
        <div data-v-panel-test>Threshold regions / 0 items</div>
        <div data-v-panel-test>Draw a rectangular region in threshold segmentation mode.</div>
      </div>
      <footer class="mpr-segmentation-panel__footer" data-v-panel-test>Clear regions</footer>
    </section>`
  document.head.append(style)
  document.body.append(sheet)
  try {
    expect(getComputedStyle(sheet).flexDirection).toBe('column')
    expect(getComputedStyle(sheet).overflowY).toBe('auto')
    for (const panel of sheet.children) {
      expect(getComputedStyle(panel).width).toBe('100%')
      expect(getComputedStyle(panel).flexShrink).toBe('0')
      expect(getComputedStyle(panel).height).not.toBe('100%')
    }
    const records = sheet.querySelector('[data-testid="mpr-segmentation-record-list"]')!
    expect(getComputedStyle(records).flexBasis).toBe('auto')
    expect(getComputedStyle(records).flexShrink).toBe('0')
    expect(getComputedStyle(records).overflowY).toBe('visible')
  } finally {
    sheet.remove()
    style.remove()
  }
})
