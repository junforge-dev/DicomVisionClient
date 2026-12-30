import { defineComponent, h, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { useViewerDialog } from './useViewerDialog'
import ViewerDialogWait from './ViewerDialogWait.vue'

vi.mock('./composables/ui/useUiLocale', () => ({ useUiLocale: () => ({ locale: 'en' }) }))

it('waits for the first open, accepts cancellation and retains just one hidden PACS instance', async () => {
  let finish!: (value: { default: string }) => void
  const request = vi.fn(() => new Promise<{ default: string }>(resolve => { finish = resolve }))
  const dialog = useViewerDialog('PacsBrowserDialog', request)
  await nextTick()
  expect(request).not.toHaveBeenCalled()
  dialog.open.value = true
  await flushPromises()
  expect(request).toHaveBeenCalledTimes(1)
  dialog.open.value = false
  finish({ default: 'pacs' })
  await flushPromises()
  expect(dialog.open.value).toBe(false)
  expect(dialog.component.value).toBe('pacs')
  dialog.open.value = true
  await flushPromises()
  expect(request).toHaveBeenCalledTimes(1)
})

it('keeps recovery controls separate from the real dialog', async () => {
  const show = vi.fn()
  const factory = vi.fn().mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ default: defineComponent(() => { show(); return () => h('span', 'Settings') }) })
  const dialog = useViewerDialog('SidebarSettingsDialog', factory)
  dialog.open.value = true
  await flushPromises()
  expect(dialog.state.value).toBe('failed')
  expect(show).not.toHaveBeenCalled()
  const wait = mount(ViewerDialogWait, {
    props: { state: dialog.state.value, onRetry: dialog.load, onBack: () => { dialog.open.value = false } }
  })
  await wait.get('dialog').trigger('cancel')
  expect(dialog.open.value).toBe(false)
  expect(factory).toHaveBeenCalledTimes(1)
  expect(show).not.toHaveBeenCalled()
  await wait.get('[data-testid="workspace-dialog-retry"]').trigger('click')
  await flushPromises()
  expect(factory).toHaveBeenCalledTimes(2)
  expect(dialog.open.value).toBe(false)
  expect(dialog.component.value).toBeTruthy()
  expect(show).not.toHaveBeenCalled()
  wait.unmount()
})

it('restores the explicit retry allowance only when the user opens a new dialog', async () => {
  const request = vi.fn().mockRejectedValue(new Error('offline'))
  const dialog = useViewerDialog('Settings', request)
  dialog.open.value = true
  await flushPromises()
  await dialog.load()
  await dialog.load()
  await dialog.load()
  expect(dialog.state.value).toBe('exhausted')
  expect(request).toHaveBeenCalledTimes(3)
  request.mockResolvedValue({ default: 'settings' })
  dialog.open.value = false
  await flushPromises()
  expect(request).toHaveBeenCalledTimes(3)
  dialog.open.value = true
  await flushPromises()
  expect(dialog.component.value).toBe('settings')
  expect(request).toHaveBeenCalledTimes(4)
})
