import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import WorkspacePngPreviewDialog from './WorkspacePngPreviewDialog.vue'

const makeBlob = () => new Blob(['synthetic'], { type: 'image/png' })
const createURL = vi.fn(), revokeURL = vi.fn()
const pending: Array<{ img: HTMLImageElement; resolve(): void; reject(): void }> = []
const restore: Array<() => void> = []

function replaceMethod(target: object, name: string, value: Function) {
  const previous = Object.getOwnPropertyDescriptor(target, name)
  Object.defineProperty(target, name, { value, configurable: true })
  restore.push(() => previous ? Object.defineProperty(target, name, previous) : Reflect.deleteProperty(target, name))
}

beforeEach(() => {
  let id = 0
  vi.stubGlobal('URL', class extends URL { static createObjectURL = createURL.mockImplementation(() => 'blob:test-' + ++id); static revokeObjectURL = revokeURL })
  replaceMethod(HTMLImageElement.prototype, 'decode', function(this: HTMLImageElement) {
    return new Promise<void>((resolve, reject) => pending.push({ img: this, resolve, reject }))
  })
  replaceMethod(HTMLDialogElement.prototype, 'showModal', function(this: HTMLDialogElement) { this.open = true })
  replaceMethod(HTMLDialogElement.prototype, 'close', function(this: HTMLDialogElement) { this.open = false })
})
afterEach(() => {
  restore.splice(0).forEach(undo => undo())
  pending.length = 0
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  document.body.replaceChildren()
})
function open(zh = false) {
  return mount(WorkspacePngPreviewDialog, { props: { blob: makeBlob(), zh }, attachTo: document.body })
}
function finish(index: number, width: number, height: number) {
  const {img, resolve} = pending[index]!
  Object.defineProperties(img, { naturalWidth: { value: width }, naturalHeight: { value: height } })
  resolve()
}
const confirm = () => document.querySelector<HTMLButtonElement>('[data-testid=png-preview-confirm]')!

it('requires the visible image to decode before confirming once, and restores focus on close', async () => {
  const opener = document.body.appendChild(document.createElement('button'))
  opener.focus()
  const wrapper = open()
  try {
    await flushPromises()
    const modal = document.querySelector('dialog')!
    expect(modal.open).toBe(true)
    expect(modal.getAttribute('aria-label')).toBe('PNG preview')
    expect(document.activeElement).toBe(modal.querySelector('[data-testid=png-preview-cancel]'))
    expect(modal.textContent).toContain('Loading preview')
    expect(pending[0]?.img).toBe(modal.querySelector('img'))
    pending[0]!.img.dispatchEvent(new Event('load'))
    expect(confirm().disabled).toBe(true)
    confirm().click()
    expect(wrapper.emitted('confirm')).toBeUndefined()
    finish(0, 640, 360)
    await flushPromises()
    expect(modal.querySelector('[data-testid=png-preview-dimensions]')?.textContent).toContain('640 × 360')
    expect(confirm().disabled).toBe(false)
    confirm().click()
    confirm().click()
    expect(wrapper.emitted('confirm')).toHaveLength(1)
  } finally { wrapper.unmount() }
  expect(document.activeElement).toBe(opener)
  expect(revokeURL.mock.calls).toEqual([['blob:test-1']])
})

it('invalidates a replaced image, ignores its late decode, and revokes every URL', async () => {
  const wrapper = open()
  try {
    await flushPromises()
    await wrapper.setProps({ blob: makeBlob() })
    await flushPromises()
    expect(revokeURL.mock.calls).toEqual([['blob:test-1']])
    expect(pending[0]!.img).not.toBe(pending[1]!.img)
    finish(0, 10, 10)
    await flushPromises()
    expect(confirm().disabled).toBe(true)
    finish(1, 220, 80)
    await flushPromises()
    expect(confirm().disabled).toBe(false)
    await wrapper.setProps({ blob: makeBlob() })
    await flushPromises()
    expect(confirm().disabled).toBe(true)
    expect(document.querySelector('[data-testid=png-preview-dimensions]')).toBeNull()
  } finally { wrapper.unmount() }
  finish(2, 320, 180)
  await flushPromises()
  expect(revokeURL.mock.calls).toEqual([['blob:test-1'], ['blob:test-2'], ['blob:test-3']])
  expect(wrapper.emitted('confirm')).toBeUndefined()
})

it.each(['decode failure', 'zero width', 'zero height'])('shows a localized error for %s and Escape cancels', async reason => {
  const wrapper = open(true)
  try {
    await flushPromises()
    if (reason === 'decode failure') pending[0]!.reject()
    else finish(0, reason === 'zero width' ? 0 : 10, reason === 'zero height' ? 0 : 10)
    await flushPromises()
    const modal = document.querySelector('dialog')!
    expect(modal.getAttribute('aria-label')).toBe('PNG 预览')
    expect(modal.querySelector('[role=alert]')?.textContent).toContain('无法显示')
    expect(confirm().disabled).toBe(true)
    modal.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(wrapper.emitted('cancel')).toHaveLength(1)
    expect(wrapper.emitted('confirm')).toBeUndefined()
  } finally { wrapper.unmount() }
})
