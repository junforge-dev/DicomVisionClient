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

it.each(['zh-CN','en-US'] as const)('only shows recognized export details in %s', locale => {
  const copy = uiMessages[locale].workspaceExport
  const ui = useWorkspaceExportUi(computed(() => copy), ref(null))
  try {
    for (const message of ['EACCES /SYNTHETIC/1.dcm', 'Export source file changed; reload the series. /SYNTHETIC/']) {
      ui.showExportFailureNotice(new Error(message))
      expect(ui.exportNotice.value?.message).toBe(copy.exportFailedMessage)
    }
    ui.showExportFailureNotice(new Error('Export source file changed; reload the series.'))
    expect(ui.exportNotice.value?.message).toBe(locale === 'zh-CN'
      ? '源影像文件已变更。请重新加载序列后再导出。'
      : 'Export source file changed; reload the series.')
    ui.showExportFailureNotice(new Error('No measurements on the current slice.'))
    expect(ui.exportNotice.value?.message).toContain(locale === 'zh-CN' ? '当前图像没有可导出的测量' : 'No measurements on this image')
    ui.showExportFailureNotice(new Error('Cannot confirm the projection of the current measurements.'))
    expect(ui.exportNotice.value?.message).toContain(locale === 'zh-CN' ? '投影方式' : 'projection')
    ui.showExportFailureNotice(new Error('Corner information does not fit this image.'))
    expect(ui.exportNotice.value?.message).toBe(locale === 'zh-CN'
      ? '图像放不下完整的角落信息。请扩大视窗或减少角落信息后重试。'
      : 'The corner text does not fit. Enlarge the viewport or select fewer corner labels and retry.')
    ui.showExportFailureNotice(new Error('Corner information does not fit this image. /SYNTHETIC/'))
    expect(ui.exportNotice.value?.message).toBe(copy.exportFailedMessage)
    ui.showExportFailureNotice(new Error('No measurements on the current slice. /SYNTHETIC/'))
    expect(ui.exportNotice.value?.message).toBe(copy.exportFailedMessage)
  } finally {
    ui.cleanupExportUi()
  }
})

it.each([
  ['No measurements available for DICOM SR export', /先完成测量/],
  ['No annotations or measurements available for DICOM GSPS export', /标注或测量/],
  ['Cannot export GSPS with ambiguous patient ID qualifiers.', /患者 ID/],
  ['MPR SR requires valid patient geometry and FrameOfReferenceUID.', /患者坐标/],
  ['Quantitative DICOM export is currently limited to the original PET Source unit. Use a screenshot/Secondary Capture export or switch to Source before exporting.', /PET.*Source/]
] as const)('explains a safe structured export failure without echoing any appended data (%s)', (detail, message) => {
  for (const locale of ['zh-CN', 'en-US'] as const) {
    const copy = uiMessages[locale].workspaceExport
    const ui = useWorkspaceExportUi(computed(() => copy), ref(null))
    const reject = (reason: string) => {
      const data = new Uint8Array(new TextEncoder().encode(JSON.stringify({ detail: reason }))).buffer
      ui.showExportFailureNotice({ isAxiosError: true, response: { data } })
      return ui.exportNotice.value?.message
    }
    try {
      if (locale === 'en-US') expect(reject(detail)).toBe(detail)
      else expect(reject(detail)).toMatch(message)
      expect(reject(detail + ' SYNTHETIC')).toBe(copy.exportFailedMessage)
    } finally {
      ui.cleanupExportUi()
    }
  }
})

it.each(['fusion-sr-requires-derived-reference', 'sr-requires-derived-reference', 'gsps-requires-grayscale',
  'drawing-outside-source', 'export-source-unverified'])('localizes a verified geometry error by code only (%s)', code => {
  for (const language of ['zh-CN', 'en-US'] as const) {
    const copy = uiMessages[language].workspaceExport
    const ui = useWorkspaceExportUi(computed(() => copy), ref(null))
    const show = (key: string) => {
      const data = new Uint8Array(new TextEncoder().encode(JSON.stringify({detail:{code:key,message:'SYNTHETIC'}}))).buffer
      ui.showExportFailureNotice({ isAxiosError:true, response:{data} })
      return ui.exportNotice.value?.message
    }
    try {
      expect(show(code)).toContain(language === 'zh-CN' ? '二次采集' : 'Secondary Capture')
      expect(show(code)).not.toContain('SYNTHETIC')
      expect(show(code + ' SYNTHETIC')).toBe(copy.exportFailedMessage)
    } finally { ui.cleanupExportUi() }
  }
})

it.each([['zh-CN', /统计.*重试/], ['en-US', /statistics.*retry/i]] as const)(
  'asks the user to wait for the ROI statistics before retrying a PNG in %s', (locale, hint) => {
    const ui = useWorkspaceExportUi(computed(() => uiMessages[locale].workspaceExport), ref(null))
    ui.showExportFailureNotice(new Error('export-roi-pending'))
    expect(ui.exportNotice.value?.message).toMatch(hint)
    ui.cleanupExportUi()
  })
