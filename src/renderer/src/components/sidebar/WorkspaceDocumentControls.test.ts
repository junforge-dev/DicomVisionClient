import { flushPromises, mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WORKSPACE_DOCUMENT } from '../../composables/workspace/core/workspaceDocumentAccess'
import { saveBinaryFile } from '../../platform/exporting'
import WorkspaceDocumentControls from './WorkspaceDocumentControls.vue'

vi.mock('../../platform/exporting', () => ({ saveBinaryFile: vi.fn() }))

function setup(zh = false) {
  const scope = ref('initial')
  const access = {
    scope: () => scope.value, busy: ref(false), canSave: ref(true),
    save: vi.fn(async () => '{"label":"序列"}'),
    restore: vi.fn(async (_text: string) => {}),
    locate: vi.fn(async () => {}), cancel: vi.fn()
  }
  const wrapper = mount(WorkspaceDocumentControls, {
    props: { zh, platform: zh ? 'web' : 'desktop' },
    global: { provide: { [WORKSPACE_DOCUMENT]: access }, stubs: { AppIcon: true } }
  })
  const selector = (id: string) => `[data-testid="workspace-file-${id}"]`
  const click = (id: string) => wrapper.get(selector(id)).trigger('click')
  async function choose(read = async () => 'private workspace text') {
    await click('open')
    const input = wrapper.get<HTMLInputElement>(selector('input'))
    Object.defineProperty(input.element, 'files', { configurable: true, value: [{ text: read, size: 22 }] })
    await input.trigger('change')
    await flushPromises()
  }
  return { access, wrapper, scope, selector, click, choose }
}

beforeEach(() => vi.clearAllMocks())

describe('workspace document controls', () => {
  it.each([false, true])('describes the supported document versions and exclusions (zh=%s)', zh => {
    const { wrapper, selector } = setup(zh)
    const label = zh ? '工作区文档' : 'Workspace document'
    expect(wrapper.get('summary').text()).toBe(label)
    expect(wrapper.get('section').attributes('aria-label')).toBe(label)
    const hint = wrapper.get('details p').text()
    expect(hint).toContain(zh ? '序列列表' : 'series list')
    expect(hint).toMatch(/v1[^.。]*TAG/)
    expect(hint).toMatch(zh ? /v2[^。]*数值 Stack/ : /v2[^.]*numeric Stack/)
    expect(hint).toContain(zh ? '旧版图像 Stack 和其他视图会阻止保存' : 'Legacy image Stack and other views block saving')
    expect(hint).toContain(zh ? 'v3 还保存可编辑测量' : 'v3 also saves editable measurements')
    expect(hint).toMatch(zh ? /v4[^。]*手动[^。]*标签位置/ : /v4[^.]*manual[^.]*label positions/)
    expect(hint).toContain(zh ? '不支持文字标注' : 'Text annotations are not supported')
    expect(hint).toContain(zh ? '不含原始 DICOM' : 'Original DICOM files are not included')
    expect(hint).toContain(zh ? '关闭所有标签页' : 'Close all tabs')
    for (const [id, name] of [['open', zh ? '打开工作区文档' : 'Open workspace document'],
      ['save', zh ? '保存工作区文档' : 'Save workspace document']]) {
      const button = wrapper.get(selector(id))
      expect(button.attributes('aria-label')).toBe(name)
      expect(button.attributes('title')).toBe(name)
      expect(button.attributes('aria-description')).toBe(hint)
    }
  })

  it.each([false, true])('saves unchanged JSON under a view-neutral name only when allowed (zh=%s)', async zh => {
    const { access, wrapper, selector, click } = setup(zh)
    access.canSave.value = false
    await nextTick()
    expect(wrapper.get(selector('save')).attributes('disabled')).toBeDefined()
    expect(wrapper.get(selector('open')).attributes('disabled')).toBeUndefined()
    access.canSave.value = true
    await nextTick()
    await click('save')
    await flushPromises()
    const [file] = vi.mocked(saveBinaryFile).mock.calls[0]!
    expect(new TextDecoder().decode(file.data)).toBe('{"label":"序列"}')
    expect(file.mimeType).toBe('application/json')
    expect(file.fileName).toBe('dicomvision-workspace.json')
    access.busy.value = true
    await nextTick()
    expect(wrapper.get(selector('open')).attributes('disabled')).toBeDefined()
    expect(wrapper.get(selector('save')).attributes('disabled')).toBeDefined()
  })

  it.each([false, true])('still opens v1 TAG JSON through the picker (zh=%s)', async zh => {
    const { access, wrapper, selector, choose } = setup(zh)
    const input = wrapper.get<HTMLInputElement>(selector('input'))
    expect(input.element.accept.split(',')).toContain('.json')
    const v1 = JSON.stringify({ format: 'DicomVisionWorkspace', version: 1,
      sources: [{ fingerprint: 'a'.repeat(64), instanceCount: 2 }], selected: 0,
      tabs: [{ type: 'TAG', source: 0, index: 1 }], active: 0 })
    await choose(async () => v1)
    expect(access.restore).toHaveBeenCalledWith(v1)
    expect(wrapper.get('[role="status"]').text()).toBe(zh ? '工作区文档已恢复。' : 'Workspace document restored.')
  })
  it.each([true,false])('requires confirmation before writing measurement geometry (accept=%s)',async accept=>{
    const {access,click}=setup()
    const confirm=vi.spyOn(window,'confirm').mockReturnValue(accept)
    try {
      access.save.mockResolvedValue(JSON.stringify({version:3}))
      await click('save');await flushPromises()
      expect(confirm).toHaveBeenCalledOnce()
      expect(confirm.mock.calls[0][0]).toContain('measurement geometry')
      expect(saveBinaryFile).toHaveBeenCalledTimes(accept?1:0)
    } finally {confirm.mockRestore()}
  })
  it.each([true,false])('explains manual label positions before saving v4 (zh=%s)',async zh=>{
    const {access,click}=setup(zh)
    const confirm=vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    try {
      access.save.mockResolvedValue('{"version":4}')
      await click('save');await flushPromises()
      expect(confirm.mock.calls[0]?.[0]).toContain(zh?'标签位置':'label positions')
      expect(confirm.mock.calls[0]?.[0]).toContain(zh?'来源指纹':'source fingerprints')
      expect(saveBinaryFile).not.toHaveBeenCalled()
      await click('save');await flushPromises()
      expect(confirm).toHaveBeenCalledTimes(2)
      expect(saveBinaryFile).toHaveBeenCalledOnce()
    } finally {confirm.mockRestore()}
  })

  it.each([false, true])('locates originals only by permission, then retries on request (zh=%s)', async zh => {
    const { access, wrapper, selector, click, choose } = setup(zh)
    access.restore.mockRejectedValueOnce(new Error('workspace-source-missing'))
    await choose()
    expect(wrapper.text()).toContain(zh ? '确认上传到影像服务器' : 'folder picker')
    expect(wrapper.text()).not.toContain('private workspace text')
    expect(access.locate).not.toHaveBeenCalled()
    await click('locate')
    await flushPromises()
    expect(access.locate.mock.calls).toEqual([[]])
    expect(access.restore.mock.calls).toEqual([['private workspace text']])
    await click('retry')
    await flushPromises()
    expect(access.restore.mock.calls[1]).toEqual(['private workspace text'])
    expect(wrapper.find(selector('retry')).exists()).toBe(false)
  })

  it.each(['discard', 'scope', 'cancel'])('forgets a missing document on %s', async action => {
    const { access, wrapper, scope, selector, click, choose } = setup()
    access.restore.mockRejectedValueOnce(new Error('workspace-source-missing'))
    await choose()
    expect(wrapper.find(selector('retry')).exists()).toBe(true)
    if (action === 'scope') scope.value = 'next'
    else if (action === 'discard') await click('discard')
    else { await click('open'); await wrapper.get(selector('input')).trigger('cancel') }
    await nextTick()
    expect(wrapper.find(selector('retry')).exists()).toBe(false)
    expect(access.restore).toHaveBeenCalledTimes(1)
  })

  it('does not restore a late file read after the scope changes', async () => {
    const { access, scope, choose } = setup()
    let finish!: (text: string) => void
    await choose(() => new Promise(resolve => { finish = resolve }))
    scope.value = 'next'
    finish('old workspace')
    await flushPromises()
    expect(access.restore).not.toHaveBeenCalled()
  })

  it('does not remember a late missing-source error in a new scope', async () => {
    const { access, wrapper, selector, scope, choose } = setup()
    let reject!: (error: Error) => void
    access.restore.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
    await choose()
    scope.value = 'next'
    reject(new Error('workspace-source-missing'))
    await flushPromises()
    expect(wrapper.find(selector('retry')).exists()).toBe(false)
  })

  it('rechecks the current scope on retry even without a reactive notification', async () => {
    const { access, wrapper, selector, click, choose } = setup()
    access.restore.mockRejectedValueOnce(new Error('workspace-source-missing'))
    await choose()
    access.scope = () => 'new origin'
    await click('retry')
    expect(access.restore).toHaveBeenCalledTimes(1)
    expect(wrapper.find(selector('retry')).exists()).toBe(false)
  })

  it('checks a nonreactive scope after both the file picker and the file read', async () => {
    const { access, wrapper, selector, click, choose } = setup()
    await click('open')
    access.scope = () => 'rotated while choosing'
    const input = wrapper.get<HTMLInputElement>(selector('input'))
    const text = vi.fn(async () => 'old workspace')
    Object.defineProperty(input.element, 'files', { configurable: true, value: [{ text, size: 13 }] })
    await input.trigger('change')
    expect(text).not.toHaveBeenCalled()
    let finish!: (text: string) => void
    await choose(() => new Promise(resolve => { finish = resolve }))
    access.scope = () => 'rotated while reading'
    finish('old workspace')
    await flushPromises()
    expect(access.restore).not.toHaveBeenCalled()
  })

  it('does not export text captured before a nonreactive scope change', async () => {
    const { access, click } = setup()
    let finish!: (text: string) => void
    access.save.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await click('save')
    access.scope = () => 'rotated while saving'
    finish('old workspace')
    await flushPromises()
    expect(saveBinaryFile).not.toHaveBeenCalled()
  })

  it('does not locate originals for a stale nonreactive scope', async () => {
    const { access, wrapper, selector, click, choose } = setup()
    access.restore.mockRejectedValueOnce(new Error('workspace-source-missing'))
    await choose()
    access.scope = () => 'rotated before locate'
    await click('locate')
    expect(access.locate).not.toHaveBeenCalled()
    expect(wrapper.find(selector('retry')).exists()).toBe(false)
  })

  it('rejects an oversized document before reading its contents', async () => {
    const { access, wrapper, selector, click } = setup()
    await click('open')
    const input = wrapper.get<HTMLInputElement>(selector('input'))
    const text = vi.fn()
    Object.defineProperty(input.element, 'files', { value: [{ text, size: 2 * 1024 * 1024 + 1 }] })
    await input.trigger('change')
    expect(text).not.toHaveBeenCalled()
    expect(access.restore).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('too large')
  })

  it('discards pending bytes when the originals picker is cancelled', async () => {
    const { access, wrapper, selector, click, choose } = setup()
    access.restore.mockRejectedValueOnce(new Error('workspace-source-missing'))
    access.locate.mockRejectedValueOnce(new DOMException('cancelled', 'AbortError'))
    await choose()
    await click('locate')
    await flushPromises()
    expect(wrapper.find(selector('retry')).exists()).toBe(false)
    expect(access.restore).toHaveBeenCalledTimes(1)
  })

  it.each(['discard', 'unmount', 'scope'])('cancels its active folder request on %s', async action => {
    const { access, wrapper, scope, selector, click, choose } = setup()
    access.restore.mockRejectedValueOnce(new Error('workspace-source-missing'))
    let finish!: () => void
    access.locate.mockImplementationOnce(() => {
      access.busy.value = true
      return new Promise(resolve => { finish = resolve })
    })
    await choose()
    await click('locate')
    if (action === 'discard') await click('discard')
    else if (action === 'scope') scope.value = 'next'
    else wrapper.unmount()
    expect(access.cancel).toHaveBeenCalledTimes(1)
    finish()
    await flushPromises()
    if (action !== 'unmount') expect(wrapper.find(selector('retry')).exists()).toBe(false)
    expect(access.restore).toHaveBeenCalledTimes(1)
  })

  it('does not cancel another instance while reading its own file', async () => {
    const { access, wrapper, choose } = setup()
    let finish!: (text: string) => void
    await choose(() => new Promise(resolve => { finish = resolve }))
    access.busy.value = true
    wrapper.unmount()
    finish('stale')
    await flushPromises()
    expect(access.cancel).not.toHaveBeenCalled()
    expect(access.restore).not.toHaveBeenCalled()
  })

  it.each([
    ['workspace-tabs-open', 'Close all tabs'],
    ['workspace-source-ambiguous', 'more than one'],
    ['workspace-changed', 'workspace changed'],
    ['workspace-busy', 'busy'],
    ['workspace-unavailable', 'unavailable'],
    ['workspace-invalid', 'Invalid'],
    ['workspace-measurement-conflict', 'conflicts with a local measurement'],
    ['workspace-measurement-plane', 'source plane'],
    ['workspace-measurement-storage', 'measurement storage'],
    ['workspace-measurement-budget', 'measurement limit'],
    ['workspace-measurement-rollback', 'local measurements before retrying'],
    ['/private/untrusted', 'unavailable']
  ])('explains %s without retaining a retry', async (error, expected) => {
    const { access, wrapper, selector, choose } = setup()
    access.restore.mockRejectedValue(new Error(error))
    await choose()
    expect(wrapper.text()).toContain(expected)
    expect(wrapper.text()).not.toContain(error)
    expect(wrapper.find(selector('retry')).exists()).toBe(false)
    expect(access.locate).not.toHaveBeenCalled()
  })
})
