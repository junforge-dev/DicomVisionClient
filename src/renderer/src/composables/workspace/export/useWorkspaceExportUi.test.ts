import { computed, nextTick, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { uiMessages } from '../../ui/uiMessages'
import { useWorkspaceExportUi } from './useWorkspaceExportUi'
import { openExportLocation } from '../../../platform/exporting'

vi.mock('../../../platform/exporting', () => ({ openExportLocation: vi.fn() }))

function setup() {
  const input = document.createElement('input')
  const focus = vi.spyOn(input, 'focus')
  const ui = useWorkspaceExportUi(computed(() => uiMessages['en-US'].workspaceExport), ref(input))
  return { ui, focus }
}

it.each([['en-US', /frame.*retry/i], ['zh-CN', /图像.*重试/]] as const)(
  'explains an unconfirmed frame in %s without exposing the internal error code', (locale, message) => {
    const ui = useWorkspaceExportUi(computed(() => uiMessages[locale].workspaceExport), ref(null))
    ui.showExportFailureNotice(new Error('export-frame-unavailable'))
    expect(ui.exportNotice.value?.message).toMatch(message)
  })

it.each([
  ['Export source file changed; reload the series.', '源影像文件已变更。请重新加载序列后再导出。'],
  ['Export frame unavailable; present a new settled frame', '要导出的图像帧已过期。请等当前图像显示完毕，再次导出。'],
])('shows the Chinese recovery instruction for %s', (detail, message) => {
  const ui = useWorkspaceExportUi(computed(() => uiMessages['zh-CN'].workspaceExport), ref(null))
  const data = new Uint8Array(new TextEncoder().encode(JSON.stringify({ detail }))).buffer
  ui.showExportFailureNotice({ isAxiosError: true, response: { data } })
  expect(ui.exportNotice.value?.message).toBe(message)
})

describe('export filename request ownership', () => {
  it('keeps the actual saved path and successful export notice when reveal fails', () => {
    const { ui } = setup()
    const copy = uiMessages['en-US'].workspaceExport
    ui.showExportNotice({ mode:'filesystem', locationDescription:'/actual-2.png', filePath:'/actual-2.png', revealFailed:true }, 'png')
    expect(ui.exportNotice.value?.title).toBe(copy.exportComplete)
    expect(ui.exportNotice.value?.message).toContain('/actual-2.png')
    expect(ui.exportNotice.value?.message).toContain(copy.openLocationFailed)
    ui.cleanupExportUi()
  })

  it('does not overwrite a newer notice when opening the previous path fails', async () => {
    const { ui } = setup()
    let fail!: (value: boolean) => void
    vi.mocked(openExportLocation).mockReturnValueOnce(new Promise(resolve => { fail = resolve }))
    ui.showExportNotice({ mode:'filesystem', locationDescription:'/first.png', filePath:'/first.png' }, 'png')
    const opening = ui.handleOpenExportLocation()
    ui.showExportNotice({ mode:'filesystem', locationDescription:'/next.png', filePath:'/next.png' }, 'png')
    const latest = ui.exportNotice.value
    fail(false)
    await opening
    expect(ui.exportNotice.value).toBe(latest)
    ui.cleanupExportUi()
  })
  it('settles an immediately disposed dialog without focusing a detached input', async () => {
    const { ui, focus } = setup()
    const done = vi.fn()
    void ui.requestExportFileName('png', 'first').then(done)
    ui.cleanupExportUi()
    await nextTick()
    expect(done).toHaveBeenCalledWith(null)
    expect(focus).not.toHaveBeenCalled()
  })

  it('only focuses and confirms the newest same-tick request', async () => {
    const { ui, focus } = setup()
    const cancelled = vi.fn()
    void ui.requestExportFileName('png', 'old').then(cancelled)
    const latest = ui.requestExportFileName('png', 'new')
    await nextTick()
    expect(cancelled).toHaveBeenCalledWith(null)
    expect(focus).toHaveBeenCalledTimes(1)
    ui.confirmExportNameDialog()
    await expect(latest).resolves.toBe('new')
  })
})
