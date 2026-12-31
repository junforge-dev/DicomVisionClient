import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resetWorkspaceIdentityForTest, WORKSPACE_HEADER } from '../../services/workspaceIdentity'
import type { postDicomUpload } from '../../services/typedApi'
import { setApiBaseURL } from '../../services/apiBase'
import { acknowledgeRegistration, beginDicomRegistration } from '../../services/dicomRegistration'
import WebUploadReview from './WebUploadReview.vue'

const origin = 'https://example.test/pacs'
const selected = [{ file: new File([new Uint8Array(4096)], 'private.dcm'), relativePath: 'private/private.dcm' }]
const currentServer = vi.hoisted(() => vi.fn())
vi.mock('../../platform/runtime', () => ({ viewerRuntime: { getBackendStatus: currentServer } }))

describe('Web upload confirmation', () => {
  beforeEach(() => {
    currentServer.mockReset().mockResolvedValue({ origin })
    resetWorkspaceIdentityForTest('a')
    setApiBaseURL(origin + '/api/v1')
  })

  const id = '00000000-0000-4000-9000-000000000001'
  it.each([
    [true, false], [false, false], [true, true], [false, true]
  ])('offers an isolated local tab for a source conflict, zh=%s, edits=%s', async (isZh, edits) => {
    const previous = location.href
    history.replaceState(null, '', '/m/?token=private#private')
    const wrapper = mount(WebUploadReview, { props: { isZh } })
    try {
      const error = { response: { status: 409, data: { detail: { code: 'upload-source-conflict', reason: edits ? 'view-edits' : 'private', path: 'private' } } } }
      const send = vi.fn<typeof postDicomUpload>().mockRejectedValue(error)
      const result = wrapper.vm.upload(selected, origin, send).catch(e => e)
      await flushPromises()
      await wrapper.get('[data-testid="web-upload-confirm"]').trigger('click')
      await flushPromises()
      const link = wrapper.get('a')
      expect(link.attributes()).toMatchObject({
        href: location.origin + '/m/', target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer'
      })
      expect(wrapper.text()).toContain(isZh ? '核对' : 'Check')
      expect(link.text()).toContain(isZh ? '在新标签页打开' : 'Open in new tab')
      expect(wrapper.text().includes(isZh ? '测量' : 'measurements')).toBe(edits)
      expect(wrapper.html()).not.toContain('private')
      expect(wrapper.find('[data-testid="web-upload-confirm"]').exists()).toBe(false)
      expect(await result).toBeNull()
      expect(wrapper.vm.isOpen).toBe(true)
      expect(await wrapper.vm.upload(selected, origin, send)).toBeNull()
      await wrapper.get('[data-testid="web-upload-cancel"]').trigger('click')
      expect(wrapper.vm.isOpen).toBe(false)
      expect(send).toHaveBeenCalledTimes(1)
    } finally {
      wrapper.unmount()
      history.replaceState(null, '', previous)
    }
  })

  it.each(['server', 'workspace', 'cancel'])('ignores a late source conflict after %s changes', async change => {
    const wrapper = mount(WebUploadReview, { props: { isZh: false } })
    let fail!: (error: unknown) => void
    const send = vi.fn<typeof postDicomUpload>(() => new Promise((_, reject) => { fail = reject }))
    const result = wrapper.vm.upload(selected, origin, send)
    await flushPromises()
    await wrapper.get('[data-testid="web-upload-confirm"]').trigger('click')
    await flushPromises()
    if (change === 'server') currentServer.mockResolvedValue({ origin: 'https://other.test' })
    if (change === 'workspace') resetWorkspaceIdentityForTest('next')
    if (change === 'cancel') await wrapper.get('[data-testid="web-upload-cancel"]').trigger('click')
    fail({ response: { status: 409, data: { detail: { code: 'upload-source-conflict' } } } })
    await expect(result).resolves.toBeNull()
    expect(wrapper.find('dialog').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each([[409, 'private'], [409, { code: 'stale' }], [422, { code: 'upload-source-conflict' }]])(
    'keeps ordinary upload errors on the standard path (%s, %j)', async (status, detail) => {
      const wrapper = mount(WebUploadReview, { props: { isZh: false } })
      const error = { response: { status, data: { detail } } }
      const send = vi.fn<typeof postDicomUpload>().mockRejectedValue(error)
      const result = expect(wrapper.vm.upload(selected, origin, send)).rejects.toBe(error)
      await flushPromises()
      await wrapper.get('[data-testid="web-upload-confirm"]').trigger('click')
      await result
      expect(wrapper.find('dialog').exists()).toBe(false)
      wrapper.unmount()
    })

  function register(i: number) {
    const data = { seriesId: id, registrationRevision: 'a'.repeat(32) + '.' + i,
      seriesList: [{ seriesId: id, isImageSeries: true, instanceCount: 3, folderPath: 'synthetic' }] }
    beginDicomRegistration(undefined, 'upload').receive(data)
    acknowledgeRegistration(data)
    return data
  }

  it.each([true, false])('requires an explicit review of eligible duplicates, retain=%s', async keep => {
    const data = register(1)
    const groups = [{ seriesIds: [id], viewIds: ['00000000-0000-4000-9000-000000000002'], hasLocalEdits: true }]
    const getUploadViewGroups = vi.fn(() => groups)
    const wrapper = mount(WebUploadReview, { props: { isZh: true, seriesList: data.seriesList, getUploadViewGroups } })
    const send = vi.fn<typeof postDicomUpload>().mockResolvedValue(data)
    const result = wrapper.vm.upload(selected, origin, send)
    await flushPromises()
    const checkbox = wrapper.get<HTMLInputElement>('[data-testid="web-upload-retain"]')
    expect(checkbox.element.checked).toBe(true)
    expect(wrapper.get('#web-upload-replacement').text()).toContain('关闭相关视图')
    expect(wrapper.get('[data-testid="web-upload-confirm"]').attributes('aria-describedby')).toBe('web-upload-replacement')
    expect(wrapper.text()).not.toContain(id)
    expect(wrapper.text()).not.toContain('private')
    if (!keep) await checkbox.setValue(false)
    expect(getUploadViewGroups).not.toHaveBeenCalled()
    await wrapper.get('[data-testid="web-upload-confirm"]').trigger('click')
    await result
    expect(send.mock.calls[0][3]).toEqual(keep ? { revision: data.registrationRevision, seriesIds: [id] } : undefined)
    expect(getUploadViewGroups).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][4]).toEqual(groups)
  })

  it('does not silently replace files when the selected series is removed during the dialog', async () => {
    const data = register(2)
    const wrapper = mount(WebUploadReview, { props: { isZh: false, seriesList: data.seriesList } })
    const send = vi.fn<typeof postDicomUpload>()
    const result = wrapper.vm.upload(selected, origin, send)
    await flushPromises()
    expect(wrapper.get('#web-upload-replacement').text()).toContain('close related views')
    await wrapper.setProps({ seriesList: [] })
    const rejected = expect(result).rejects.toThrow('Upload selection changed')
    await wrapper.get('[data-testid="web-upload-confirm"]').trigger('click')
    await rejected
    expect(send).not.toHaveBeenCalled()
  })

  it.each(['server', 'workspace'])('sends nothing if the %s changed before confirmation', async change => {
    const getUploadViewGroups = vi.fn(() => [])
    const wrapper = mount(WebUploadReview, { props: { isZh: false, getUploadViewGroups } })
    const send = vi.fn<typeof postDicomUpload>()
    const result = wrapper.vm.upload(selected, origin, send)
    await flushPromises()
    const review = wrapper.get('dialog')
    expect(review.text()).toContain(origin)
    expect(review.text()).toContain('1 file · 4.0 KiB')
    expect(review.text()).not.toContain('private')
    const rejected = expect(result).rejects.toThrow('Upload destination changed')
    if (change === 'server') currentServer.mockResolvedValue({ origin: 'https://other.test' })
    else resetWorkspaceIdentityForTest('b')
    await wrapper.get('[data-testid="web-upload-confirm"]').trigger('click')
    await rejected
    expect(send).not.toHaveBeenCalled()
    expect(getUploadViewGroups).not.toHaveBeenCalled()
    expect(wrapper.find('dialog').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each(['server', 'workspace', 'abort', 'unmount', 'success'])('pins the request, progress and receipt to one selection on %s', async change => {
    const wrapper = mount(WebUploadReview, { props: { isZh: true } })
    let finish!: () => void
    const send = vi.fn<typeof postDicomUpload>((_files, _config, progress) => {
      progress?.({ loaded: 1, total: 2, lengthComputable: true })
      return new Promise(resolve => { finish = () => resolve({ seriesId: 'a' }) })
    })
    const result = wrapper.vm.upload(selected, origin, send)
    await flushPromises()
    expect(send).not.toHaveBeenCalled()
    await wrapper.get('[data-testid="web-upload-confirm"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="status"]').text()).toContain('50%')
    expect(send).toHaveBeenCalledTimes(1)
    const config = send.mock.calls[0][1]!
    expect(config.baseURL).toBe(origin + '/api/v1')
    // The confirmation above was for a separate service with a path prefix.
    expect(config.adapter).toBe('fetch')
    expect(config.fetchOptions?.redirect).toBe('error')
    expect(config.headers?.[WORKSPACE_HEADER]).toBe('a')
    expect(config.signal?.aborted).toBe(false)
    if (change === 'server') currentServer.mockResolvedValue({ origin: 'https://other.test' })
    if (change === 'workspace') resetWorkspaceIdentityForTest('b')
    if (change === 'abort') await wrapper.get('[data-testid="web-upload-cancel"]').trigger('click')
    if (change === 'unmount') wrapper.unmount()
    expect(config.signal?.aborted).toBe(['abort', 'unmount'].includes(change))
    finish()
    expect(await result).toEqual(change === 'success' ? { seriesId: 'a' } : null)
    if (change !== 'unmount') wrapper.unmount()
  })

  it.each(['before', 'review', 'sending'])('respects the parent workspace cancellation signal during %s', async stage => {
    const wrapper = mount(WebUploadReview, { props: { isZh: false } })
    const owner = new AbortController()
    let finish!: () => void
    const send = vi.fn<typeof postDicomUpload>(() => new Promise(resolve => {
      finish = () => resolve({ seriesId: 'stale' })
    }))
    if (stage === 'before') owner.abort()
    const result = wrapper.vm.upload(selected, origin, send, owner.signal)
    await flushPromises()
    if (stage === 'sending') {
      await wrapper.get('[data-testid="web-upload-confirm"]').trigger('click')
      await flushPromises()
    }
    owner.abort()
    if (stage === 'sending') {
      expect(send.mock.calls[0]![1]?.signal?.aborted).toBe(true)
      finish()
    } else {
      await flushPromises()
      expect(wrapper.find('dialog').exists()).toBe(false)
      expect(send).not.toHaveBeenCalled()
    }
    await expect(result).resolves.toBeNull()
    expect(wrapper.find('dialog').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each(['https://person:password@example.test', 'https://example.test/?token=secret', 'file:///private'])(
    'rejects destinations that could expose credentials or use a different protocol',
    async target => {
      const wrapper = mount(WebUploadReview, { props: { isZh: true } })
      const send = vi.fn<typeof postDicomUpload>()
      await expect(wrapper.vm.upload(selected, target, send)).rejects.toThrow('Invalid server')
      expect(send).not.toHaveBeenCalled()
      expect(wrapper.find('dialog').exists()).toBe(false)
      wrapper.unmount()
    }
  )
})
