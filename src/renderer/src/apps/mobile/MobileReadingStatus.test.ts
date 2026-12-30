import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import MobileReadingStatus from './MobileReadingStatus.vue'

const notice = {
  id: 1, message: 'The previous slice is still visible.', tone: 'warning',
  detail: 'Decoder details', filePath: '/private/test.dcm'
}

describe('MobileReadingStatus', () => {
  it('replaces the tool caption even when the first notice has id 1', async () => {
    const ui = mount(MobileReadingStatus, { props: { zh: false, notice: null, modality: 'MR', tool: 'Measure' } })
    expect(ui.text()).toContain('Measure')
    await ui.setProps({ notice })
    expect(ui.get('[role="status"]').text()).toBe(notice.message)
    expect(ui.text()).not.toContain('Measure')
    await ui.get('[aria-label="Dismiss message"]').trigger('click')
    expect(ui.emitted('dismiss')).toHaveLength(1)
    await ui.setProps({ notice: null })
    expect(ui.get('.tool-state').text()).toContain('MR')
    ui.unmount()
  })

  it.each([false, true])('preserves only the public text while reading and leaves newer messages alone, sheet=%s', async inSheet => {
    const ui = mount(MobileReadingStatus, { props: { zh: true, notice, inSheet } })
    const dialog = ui.get('dialog')
    Object.defineProperty(dialog.element, 'showModal', { value: vi.fn() })
    await ui.get('[aria-haspopup="dialog"]').trigger('click')
    await ui.setProps({ notice: null })
    expect(ui.get('dialog p').text()).toBe(notice.message)
    expect(ui.html()).not.toContain(notice.detail)
    expect(ui.html()).not.toContain(notice.filePath)
    await ui.setProps({ notice: { ...notice, id: 2, message: 'Newer selection' } })
    await dialog.trigger('close')
    expect(ui.emitted('dismiss')).toBeUndefined()
    expect(ui.get('[role="status"]').text()).toBe('Newer selection')
    await ui.get('[aria-haspopup="dialog"]').trigger('click')
    await dialog.trigger('close')
    expect(ui.emitted('dismiss')).toHaveLength(1)
    ui.unmount()
  })
})
