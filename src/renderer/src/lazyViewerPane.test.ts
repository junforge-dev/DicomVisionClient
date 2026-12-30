import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { lazyViewerDialog, lazyViewerPane } from './lazyViewerPane'

vi.mock('./composables/ui/useUiLocale', () => ({ useUiLocale: () => ({ locale: 'en' }) }))

const View = defineComponent({
  props: { series: { type: String, required: true } },
  emits: ['read'],
  setup(props, { emit }) {
    return () => h('button', { onClick: () => emit('read', props.series) }, props.series)
  }
})

it('only mounts the current study after a shared pending retry, with the current handlers', async () => {
  let finish!: (result: { default: typeof View }) => void
  const importView = vi.fn(() => new Promise<{ default: typeof View }>(resolve => { finish = resolve }))
    .mockRejectedValueOnce(new Error('unavailable'))
  const Wrapper = lazyViewerPane('ExampleView', importView)
  const old = vi.fn()
  const current = vi.fn()
  const a = mount(Wrapper, { props: { series: 'a', onRead: old } })
  await flushPromises()
  await a.get('[data-testid="workspace-view-retry"]').trigger('click')
  await flushPromises()
  a.unmount()
  const b = mount(Wrapper, { props: { series: 'b', onRead: old } })
  await b.setProps({ series: 'c', onRead: current })
  expect(b.findComponent(View).exists()).toBe(false)
  finish({ default: View })
  await flushPromises()
  expect(b.get('button').text()).toBe('c')
  await b.get('button').trigger('click')
  expect(current).toHaveBeenCalledExactlyOnceWith('c')
  expect(old).not.toHaveBeenCalled()
  expect(importView).toHaveBeenCalledTimes(2)
  b.unmount()
})

it('stops when a persistent network failure exhausts the two explicit attempts', async () => {
  const failed = vi.fn(async (): Promise<{ default: typeof View }> => { throw new Error('unavailable') })
  const page = mount(lazyViewerPane('ExampleView', failed, true), { props: { series: 'a' } })
  await flushPromises()
  for (let i = 0; i < 2; i++) {
    await page.get('[data-testid="mobile-pane-retry"]').trigger('click')
    await flushPromises()
  }
  expect(failed).toHaveBeenCalledTimes(3)
  expect(page.find('button').exists()).toBe(false)
  expect(page.text()).toContain('Still unavailable')
  page.unmount()
})

it.each(['cancel', 'close'] as const)('routes the pending dialog back action to %s without confirming an export', async dismiss => {
  const cancel = vi.fn()
  const confirm = vi.fn()
  const Dialog = defineComponent({
    emits: ['cancel', 'close', 'confirm'],
    setup: () => () => h('button', 'Save')
  })
  let finish!: (result: { default: typeof Dialog }) => void
  const loader = () => new Promise<{ default: typeof Dialog }>(resolve => { finish = resolve })
  const Wrapper = lazyViewerDialog('ExportDialog', loader, dismiss)
  const pending = mount(Wrapper, {
    props: { onConfirm: confirm, [dismiss === 'cancel' ? 'onCancel' : 'onClose']: cancel }
  })
  await flushPromises()
  expect(pending.findComponent(Dialog).exists()).toBe(false)
  await pending.get('[data-testid="workspace-dialog-cancel"]').trigger('click')
  expect(cancel).toHaveBeenCalledTimes(1)
  pending.unmount()
  finish({ default: Dialog })
  await flushPromises()
  expect(confirm).not.toHaveBeenCalled()
  const next = mount(Wrapper, { props: { onConfirm: confirm } })
  expect(next.get('button').text()).toBe('Save')
  expect(confirm).not.toHaveBeenCalled()
  next.unmount()
})

it('a new export does not inherit the retry status of a cancelled operation', async () => {
  const Dialog = defineComponent({
    emits: ['cancel', 'confirm'],
    props: { series: String },
    setup: props => () => h('button', props.series)
  })
  const confirm = vi.fn()
  const importer = vi.fn(async () => ({ default: Dialog })).mockRejectedValueOnce(new Error('offline'))
  const Wrapper = lazyViewerDialog('ExportNameDialog', importer, 'cancel')
  const first = mount(Wrapper, { props: { series: 'old', onConfirm: confirm } })
  await flushPromises()
  expect(first.find('[data-testid="workspace-dialog-retry"]').exists()).toBe(true)
  await first.get('[data-testid="workspace-dialog-cancel"]').trigger('click')
  first.unmount()
  const next = mount(Wrapper, { props: { series: 'new', onConfirm: confirm } })
  await flushPromises()
  expect(next.get('button').text()).toBe('new')
  expect(importer).toHaveBeenCalledTimes(2)
  expect(confirm).not.toHaveBeenCalled()
  next.unmount()
})
