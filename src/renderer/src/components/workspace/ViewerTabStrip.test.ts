import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import ViewerTabStrip from './ViewerTabStrip.vue'
import type { FolderSeriesItem, ViewerTabItem } from '../../types/viewer'
import { buildSeriesTreeGroups } from '../sidebar/seriesGrouping'
import { seriesPositions } from '../sidebar/seriesPositions'
import { createTab as createSeriesTab } from '../../composables/workspace/views/viewerWorkspaceTabs'

vi.mock('../../composables/ui/useUiLocale', () => ({
  useUiLocale: () => ({
    locale: { value: 'en-US' },
    t: (key: string) =>
      ({
        closeView: 'Close View',
        unnamedSeries: 'Unnamed Series',
        scrollTabsLeft: 'Scroll Tabs Left',
        scrollTabsRight: 'Scroll Tabs Right',
        viewerWorkspace: 'Viewer Workspace'
      })[key] ?? key
  })
}))

vi.mock('vuetify/components', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    VBtn: defineComponent({
      name: 'VBtn',
      props: ['disabled'],
      emits: ['click'],
      setup(props, { emit, slots }) {
        return () =>
          h(
            'button',
            {
              class: 'v-btn-stub',
              disabled: props.disabled,
              type: 'button',
              onClick: (event: MouseEvent) => emit('click', event)
            },
            slots.default?.()
          )
      }
    }),
    VMenu: defineComponent({
      name: 'VMenu',
      props: ['modelValue'],
      setup(props, { slots }) {
        return () => (props.modelValue ? h('div', { class: 'v-menu-stub' }, slots.default?.()) : null)
      }
    })
  }
})

const globalStubs = {
  AppIcon: {
    props: ['name'],
    template: '<span class="app-icon-stub">{{ name }}</span>'
  },
  VBtn: {
    props: ['disabled'],
    emits: ['click'],
    template: '<button class="v-btn-stub" :disabled="disabled" type="button" @click="$emit(\'click\', $event)"><slot /></button>'
  },
  VMenu: {
    props: ['modelValue'],
    template: '<div v-if="modelValue" class="v-menu-stub"><slot /></div>'
  }
}

function createTab(key: string, title: string): ViewerTabItem {
  return {
    key,
    seriesId: key,
    seriesTitle: title,
    title,
    viewType: 'Stack',
    viewId: `${key}-view`,
    imageSrc: '',
    sliceLabel: '',
    windowLabel: '',
    orientation: { top: null, right: null, bottom: null, left: null, volumeQuaternion: null },
    transformState: { rotationDegrees: 0, horFlip: false, verFlip: false },
    pseudocolorPreset: 'gray'
  } as ViewerTabItem
}

function mountTabStrip(viewerTabs: ViewerTabItem[]) {
  return mount(ViewerTabStrip, {
    props: {
      activeTabKey: viewerTabs[0]?.key ?? '',
      canScrollTabsLeft: false,
      canScrollTabsRight: false,
      tabStripRef: null,
      viewerTabs
    },
    global: {
      stubs: globalStubs
    }
  })
}

describe('ViewerTabStrip labels', () => {
  const positions = (items: FolderSeriesItem[]) =>
    seriesPositions(buildSeriesTreeGroups(items, 'en-US'), 'Unnamed Series')
  const source = { patientName: 'Synthetic Truth', folderPath: '', instanceCount: 2 }

  it('tracks a repeated series by sidebar position even when opened in reverse or alone', async () => {
    const common = { ...source, studyInstanceUid: '1.2.3', seriesInstanceUid: '1.2.3.987654321',
      patientGroupId: 'shared', patientId: 'Foo', seriesDescription: 'Axial', modality: 'CT' }
    const scout = { ...common, seriesId: 'scout', seriesDescription: 'Scout' }
    const a = { ...common, seriesId: 'private-a' }
    const b = { ...common, seriesId: 'private-b' }
    const first = createSeriesTab(a, 'Stack')
    const second = createSeriesTab(b, 'Stack')
    const wrapper = mountTabStrip([second])
    await wrapper.setProps({ sourcePositions: positions([scout, a, b]) })
    const labels = () => wrapper.findAll('[role="tab"]').map(t => t.attributes('aria-label'))
    expect(labels()).toEqual([expect.stringContaining('Source [3]')])
    await wrapper.setProps({ viewerTabs: [second, first] })
    expect(labels()).toEqual([expect.stringContaining('Source [3]'), expect.stringContaining('Source [2]')])
    for (const tab of wrapper.findAll('[role="tab"]')) {
      expect(tab.attributes('title')).toBe(tab.attributes('aria-label'))
      expect(tab.text() + tab.attributes('title')).not.toMatch(/private|987654321|::Stack/)
    }
    await wrapper.findAll('[role="tab"]')[1]!.trigger('keydown.enter')
    expect(wrapper.emitted('activateTab')).toEqual([[first.key]])
    await wrapper.setProps({ sourcePositions: positions([b, a, scout]), viewerTabs: [first] })
    expect(labels()).toEqual([expect.stringContaining('Source [2]')])
    await wrapper.setProps({ sourcePositions: positions([a, scout]) })
    expect(labels()[0]).not.toContain('Source')
  })

  it('distinguishes equal item positions in separate groups without using an ID for an unnamed tab', async () => {
    const rows = ['a', 'b'].map(key => ({ folderPath: '', instanceCount: 3, seriesId: 'private-' + key,
      studyInstanceUid: '1.2.3', seriesInstanceUid: '1.2.3.44445555', patientGroupId: null }))
    const wrapper = mountTabStrip(rows.map(row => createSeriesTab(row, 'Tag')))
    await wrapper.setProps({ sourcePositions: positions(rows) })
    const labels = wrapper.findAll('[role="tab"]').map(item => item.attributes('title'))
    expect(labels).toEqual([expect.stringContaining('Group 1'), expect.stringContaining('Group 2')])
    expect(wrapper.text()).toContain('Unnamed Series')
    expect(wrapper.text() + labels.join()).not.toMatch(/private|5555|::Tag/)
  })

  it.each(['Tag', 'Stack'] as const)('distinguishes %s series only while their labels collide', async (viewType) => {
    const [first, second] = ['Scout', 'Axial'].map((seriesDescription) =>
      createSeriesTab({ ...source, seriesId: seriesDescription, seriesDescription }, viewType)
    )
    const other = createSeriesTab({ ...source, seriesId: 'other', seriesDescription: 'Other' }, 'MPR')
    const wrapper = mountTabStrip([first!, second!, other])
    const tabs = wrapper.findAll('[role="tab"]')
    for (const [index, description] of ['Scout', 'Axial'].entries()) {
      const tab = tabs[index]!
      expect(tab.text()).toContain(description)
      expect(tab.attributes('title')).toContain(description)
      expect(tab.attributes('aria-label')).toBe(tab.attributes('title'))
      expect(tab.attributes('aria-label')).toContain('Synthetic Truth')
      expect(tab.attributes('aria-label')?.toUpperCase()).toContain(viewType.toUpperCase())
    }
    expect(tabs[2]!.get('.viewer-tab-title').text()).toBe('Synthetic Truth')
    expect(tabs[2]!.text()).not.toContain('Other')
    await wrapper.setProps({ viewerTabs: [second!, other] })
    expect(wrapper.get('[role="tab"]').text()).not.toContain('Axial')
    expect(wrapper.get('.viewer-tab-title').text()).toBe('Synthetic Truth')
  })

  it('uses series numbers when PET and Stack share the same displayed type and description', () => {
    const base = { ...source, seriesDescription: 'Axial' }
    const ct = { ...base, seriesId: 'ct', seriesNumber: 0 }
    const pet = { ...base, seriesId: 'pt', seriesNumber: '12' }
    const wrapper = mountTabStrip([createSeriesTab(ct, 'Stack'), createSeriesTab(pet, 'PET')])
    expect(wrapper.findAll('[role="tab"]').map(tab => tab.text())).toEqual([
      expect.stringContaining('#0'), expect.stringContaining('#12')
    ])
  })

  it('keeps identical metadata distinguishable after reorder and restore with new runtime IDs', async () => {
    const make = (seriesId: string, seriesInstanceUid: string) =>
      createSeriesTab({ ...source, seriesId, seriesInstanceUid, seriesDescription: 'Axial' }, 'Tag')
    const wrapper = mountTabStrip([make('a', '1.2.10000001'), make('b', '1.2.20000001')])
    const labels = () => wrapper.findAll('[role="tab"]').map(tab => tab.text())
    const original = labels()
    expect(new Set(original).size).toBe(2)
    expect(original.join()).not.toContain('000001')
    await wrapper.setProps({ viewerTabs: [make('c', '1.2.20000001'), make('d', '1.2.10000001')] })
    expect(labels()).toEqual(original.reverse())
    const noUid = mountTabStrip([createTab('source-a', 'Axial'), createTab('source-b', 'Axial')])
    expect(new Set(noUid.findAll('[role="tab"]').map(tab => tab.text())).size).toBe(2)
  })
})

describe('ViewerTabStrip context menu', () => {
  it('labels standalone PET 2D tabs as STACK while keeping the PET view type', () => {
    const petTab = {
      ...createTab('pet-tab', 'PET Animal'),
      viewType: 'PET' as const
    }
    const wrapper = mountTabStrip([petTab])

    expect(wrapper.get('.viewer-tab-type').text()).toBe('STACK')
    expect(petTab.viewType).toBe('PET')
  })

  it('keeps every tab in the same layout class while changing the active tab', async () => {
    const wrapper = mountTabStrip([createTab('tab-1', 'Series A'), createTab('tab-2', 'Series B')])
    const [firstTab, secondTab] = wrapper.findAll('.viewer-tab-item')

    expect(firstTab!.classes()).toContain('viewer-tab-item--active')
    expect(secondTab!.classes()).toContain('viewer-tab-item--inactive')

    await secondTab!.trigger('click')
    expect(wrapper.emitted('activateTab')).toEqual([['tab-2']])
    expect(firstTab!.classes()).toContain('viewer-tab-item')
    expect(secondTab!.classes()).toContain('viewer-tab-item')
  })

  it('keeps tab navigation at opposite ends of the strip', async () => {
    const wrapper = mountTabStrip([createTab('tab-1', 'Series A'), createTab('tab-2', 'Series B')])
    await wrapper.setProps({ canScrollTabsLeft: true, canScrollTabsRight: true })

    const buttons = wrapper.findAll('.tab-scroll-button.v-btn-stub')
    expect(buttons).toHaveLength(2)
    expect(buttons[0]!.classes()).toContain('tab-scroll-button--left')
    expect(buttons[1]!.classes()).toContain('tab-scroll-button--right')
    expect(buttons[0]!.element.compareDocumentPosition(wrapper.find('.tab-strip-scroll').element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(wrapper.find('.tab-strip-scroll').element.compareDocumentPosition(buttons[1]!.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await buttons[0]!.trigger('click')
    await buttons[1]!.trigger('click')

    expect(wrapper.emitted('scrollTabs')).toEqual([['left'], ['right']])
  })

  it('emits close for the tab selected by right click', async () => {
    const wrapper = mountTabStrip([createTab('tab-1', 'Series A'), createTab('tab-2', 'Series B')])

    await wrapper.find('[data-tab-key="tab-2"]').trigger('contextmenu', { clientX: 50, clientY: 60 })
    await nextTick()
    await wrapper.findAll('.viewer-tab-context-menu__item')[0]!.trigger('click')

    expect(wrapper.emitted('closeTab')).toEqual([['tab-2']])
  })

  it('emits closeOtherTabs for the tab selected by right click', async () => {
    const wrapper = mountTabStrip([createTab('tab-1', 'Series A'), createTab('tab-2', 'Series B')])

    await wrapper.find('[data-tab-key="tab-2"]').trigger('contextmenu', { clientX: 50, clientY: 60 })
    await nextTick()
    await wrapper.findAll('.viewer-tab-context-menu__item')[1]!.trigger('click')

    expect(wrapper.emitted('closeOtherTabs')).toEqual([['tab-2']])
  })

  it('disables close other tabs when there is only one tab', async () => {
    const wrapper = mountTabStrip([createTab('tab-1', 'Series A')])

    await wrapper.find('[data-tab-key="tab-1"]').trigger('contextmenu', { clientX: 50, clientY: 60 })
    await nextTick()

    expect(wrapper.findAll('.viewer-tab-context-menu__item')[1]!.attributes('disabled')).toBeDefined()
  })
})
