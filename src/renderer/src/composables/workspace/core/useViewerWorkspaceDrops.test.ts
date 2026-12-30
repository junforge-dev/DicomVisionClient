import { mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import { viewerRuntime, type DicomLoadSource } from '../../../platform/runtime'
import { api } from '../../../services/api'
import type { FolderSeriesItem } from '../../../types/viewer'
import { createUniformLayoutTemplate } from '../layout/viewerLayoutTemplates'
import { createLayoutTab } from '../views/viewerWorkspaceTabs'
import { useViewerWorkspace } from './useViewerWorkspace'

const upload: DicomLoadSource = {
  kind: 'files', files: [{ file: new File(['dicom'], 'scan.dcm'), relativePath: 'scan.dcm' }]
}
const slot = { tabKey: 'comparison', slotId: 'right', drop: { files: [] } }
function reply(seriesId: string) {
  const series = { seriesId, seriesInstanceUid: seriesId, studyInstanceUid: 'study', folderPath: '/data',
    modality: 'CT', seriesDescription: seriesId, instanceCount: 3, width: 2, height: 2, isImageSeries: true }
  return { data: { seriesList: [series as FolderSeriesItem] } }
}

type Review = NonNullable<Parameters<typeof useViewerWorkspace>[0]>
const approve: Review = (files, _origin, send, signal) => send(files, { signal })

function setup(review: Review | null = approve) {
  vi.spyOn(viewerRuntime, 'getBackendStatus').mockResolvedValue({
    ready: false, starting: false, error: null, origin: 'http://127.0.0.1:18081'
  })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const resolve = vi.spyOn(viewerRuntime, 'resolveDroppedDicomSources').mockResolvedValue([upload])
  const pick = vi.spyOn(viewerRuntime, 'chooseFolder').mockResolvedValue(upload)
  let workspace!: ReturnType<typeof useViewerWorkspace>
  const wrapper = mount(defineComponent({ setup() { workspace = useViewerWorkspace(review ?? undefined); return () => null } }))
  workspace.connectionState.value = 'connected'
  return { workspace, wrapper, resolve, pick }
}

afterEach(() => vi.restoreAllMocks())

function setupLayout(waitForSidebar?: Promise<void>) {
  const context = setup()
  const { workspace } = context
  const current = reply('sidebar').data.seriesList[0]!
  workspace.seriesList.value = [current]
  const layout = () => createLayoutTab(current, createUniformLayoutTemplate(1, 2))
  const tab = layout()
  workspace.viewerTabs.value = [tab]
  workspace.activeTabKey.value = tab.key
  const right = { tabKey: tab.key, slotId: 'slot-1-2' }
  const opened: string[] = []
  const closed: string[] = []
  let resolveUpload!: () => void
  const response = new Promise<void>(resolve => { resolveUpload = resolve })
  let uploads = 0
  vi.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url === '/dicom/upload') {
      uploads++
      await response
      return reply('external')
    }
    if (url === '/view/create') {
      const { seriesId } = body as { seriesId: string }
      opened.push(seriesId)
      if (seriesId === 'sidebar') await waitForSidebar
      return { data: { viewId: seriesId + '-view' } }
    }
    if (url === '/view/close') closed.push((body as { viewId: string }).viewId)
    return { data: {} }
  })
  const pending = async () => {
    const done = workspace.handleLayoutSlotDicomDrop({ ...right, drop: slot.drop })
    await vi.waitFor(() => expect(uploads).toBe(1))
    return { done }
  }
  return { ...context, current, layout, right, opened, closed, pending, resolveUpload, uploads: () => uploads }
}

it.each(['resolving', 'uploading'])('preserves the newer sidebar selection while a layout drop is %s', async stage => {
  const { workspace, wrapper, right, current, resolve, opened, closed, resolveUpload, uploads } = setupLayout()
  let resume = () => {}
  if (stage === 'resolving') {
    resolve.mockImplementationOnce(() => new Promise<DicomLoadSource[]>(done => {
      resume = () => done([upload])
    }))
  }
  try {
    const earlier = workspace.handleLayoutSlotDicomDrop({ ...right, drop: slot.drop })
    if (stage === 'uploading') await vi.waitFor(() => expect(uploads()).toBe(1))
    await workspace.handleLayoutSlotSeriesDrop({ ...right, seriesId: current.seriesId })
    const displayed = () => workspace.viewerTabs.value[0]?.layoutSlots?.[1]?.viewId
    expect(displayed()).toBe('sidebar-view')
    if (stage === 'uploading') expect.soft(workspace.statusToast.value?.busy).toBe(true)
    resume()
    resolveUpload()
    await earlier
    expect(displayed()).toBe('sidebar-view')
    expect(opened).toEqual(['sidebar'])
    expect(closed).toEqual([])
    // A request already received by the server can still populate the list.
    expect(uploads()).toBe(stage === 'resolving' ? 0 : 1)
    expect(workspace.seriesList.value.some(s => s.seriesId === 'external')).toBe(stage === 'uploading')
  } finally { resume(); resolveUpload(); wrapper.unmount() }
})

it.each(['close', 'reconfigure'])('does not fill a reused layout cell after %s', async action => {
  const { workspace, wrapper, right, layout, pending, resolveUpload, opened } = setupLayout()
  try {
    const { done } = await pending()
    if (action === 'close') {
      workspace.closeTab(right.tabKey)
      workspace.viewerTabs.value = [layout()]
      workspace.activeTabKey.value = right.tabKey
    } else {
      await workspace.openLayoutView(createUniformLayoutTemplate(2, 2))
    }
    expect(workspace.viewerTabs.value[0]?.key).toBe(right.tabKey)
    const cell = () => workspace.viewerTabs.value[0]?.layoutSlots?.find(s => s.id === right.slotId)
    expect(cell()).toBeDefined()
    expect(cell()?.viewId).toBeFalsy()
    resolveUpload()
    await done
    expect(cell()?.viewId).toBeFalsy()
    expect(opened).not.toContain('external')
  } finally { resolveUpload(); wrapper.unmount() }
})

it('lets a pending external series finish in its own cell after a sidebar drop elsewhere', async () => {
  const { workspace, wrapper, right, current, pending, resolveUpload, closed } = setupLayout()
  try {
    const { done } = await pending()
    await workspace.handleLayoutSlotSeriesDrop({ ...right, slotId: 'slot-1-1', seriesId: current.seriesId })
    expect.soft(workspace.statusToast.value?.busy).toBe(true)
    resolveUpload()
    await done
    expect(workspace.viewerTabs.value[0]?.layoutSlots?.map(s => s.viewId)).toEqual(['sidebar-view', 'external-view'])
    expect(closed).toEqual([])
  } finally { resolveUpload(); wrapper.unmount() }
})

it.each(['nonempty', 'empty'])('handles a %s file drop while creating a sidebar view in the same cell', async input => {
  let release!: () => void
  const wait = new Promise<void>(done => { release = done })
  const { workspace, wrapper, current, right, opened, closed, pending, resolveUpload, resolve } = setupLayout(wait)
  try {
    const opening = workspace.handleLayoutSlotSeriesDrop({ ...right, seriesId: current.seriesId })
    await vi.waitFor(() => expect(opened).toEqual(['sidebar']))
    if (input === 'empty') {
      resolve.mockResolvedValueOnce([])
      await workspace.handleLayoutSlotDicomDrop({ ...right, drop: slot.drop })
      release()
      await opening
      expect(workspace.viewerTabs.value[0]?.layoutSlots?.[1]?.viewId).toBe('sidebar-view')
      expect(closed).toEqual([])
      return
    }
    const { done } = await pending()
    release()
    await opening
    expect.soft(workspace.viewerTabs.value[0]?.layoutSlots?.[1]?.viewId).toBeFalsy()
    expect.soft(workspace.statusToast.value?.busy).toBe(true)
    resolveUpload()
    await done
    expect(workspace.viewerTabs.value[0]?.layoutSlots?.[1]?.viewId).toBe('external-view')
    await vi.waitFor(() => expect(closed).toEqual(['sidebar-view']))
  } finally { release(); resolveUpload(); wrapper.unmount() }
})

it('does not cancel a pending drop for a sidebar item with a stale source identity', async () => {
  const { workspace, wrapper, current, right, pending, resolveUpload, opened } = setupLayout()
  try {
    const { done } = await pending()
    await workspace.handleLayoutSlotSeriesDrop({ ...right, seriesId: current.seriesId, folderPath: '/moved' })
    resolveUpload()
    await done
    expect(opened).toEqual(['external'])
    expect(workspace.viewerTabs.value[0]?.layoutSlots?.[1]?.viewId).toBe('external-view')
  } finally { resolveUpload(); wrapper.unmount() }
})

it('keeps the upload failure when a layout drop fails without exposing the raw response', async () => {
  const { workspace, wrapper } = setup()
  try {
    vi.spyOn(api, 'post').mockRejectedValue(new Error('incomplete transfer: private.dcm'))
    await workspace.handleLayoutSlotDicomDrop(slot)
    expect(workspace.statusToast.value?.message).toMatch(/未完成上传|Could not complete the upload/)
    expect(workspace.statusToast.value?.message).not.toContain('private.dcm')
    expect(workspace.statusToast.value?.busy).toBe(false)
  } finally { wrapper.unmount() }
})

it('a superseded layout drop cannot overwrite progress of the replacement upload', async () => {
  const { workspace, wrapper } = setup()
  let finishFirst!: () => void
  let finishNext!: () => void
  let progress!: () => void
  let calls = 0
  vi.spyOn(api, 'post').mockImplementation(async (url, _, config) => {
    if (url !== '/dicom/upload') return { data: {} }
    if (++calls === 1) {
      await new Promise<void>(resolve => { finishFirst = resolve })
      return reply('old')
    }
    progress = () => config?.onUploadProgress?.({ lengthComputable: true, loaded: 3, total: 5, bytes: 3 })
    await new Promise<void>(resolve => { finishNext = resolve })
    return reply('new')
  })
  try {
    const first = workspace.handleLayoutSlotDicomDrop(slot)
    await vi.waitFor(() => expect(finishFirst).toBeDefined())
    const next = workspace.chooseFolder()
    await vi.waitFor(() => expect(finishNext).toBeDefined())
    finishFirst()
    await first
    progress()
    expect.soft(workspace.statusToast.value?.progressPercent).toBe(60)
    finishNext()
    await next
    expect(workspace.seriesList.value.map(s => s.seriesId)).toEqual(['new'])
    expect(workspace.statusToast.value).toBeNull()
  } finally { finishFirst?.(); finishNext?.(); wrapper.unmount() }
})

it('does not resume a cancelled batch with its second file and cancel the replacement', async () => {
  const { workspace, wrapper, resolve } = setup()
  resolve.mockResolvedValueOnce([{ kind: 'path', path: '/first' }, { kind: 'path', path: '/stale' }])
  const received: string[] = []
  let release!: () => void
  vi.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url === '/dicom/upload') return reply('new')
    if (url !== '/dicom/loadFolder') return { data: {} }
    const path = (body as {folderPath: string}).folderPath
    received.push(path)
    if (path === '/first') await new Promise<void>(r => { release = r })
    return reply(path)
  })
  try {
    const old = workspace.loadDroppedDicomFiles(slot.drop)
    await vi.waitFor(() => expect(release).toBeDefined())
    await workspace.chooseFolder()
    release()
    await old
    expect(received).toEqual(['/first'])
    expect(workspace.seriesList.value.map(s => s.seriesId)).toEqual(['new'])
  } finally { release?.(); wrapper.unmount() }
})

it('does not start an old folder after a newer drop finishes while its directory is being read', async () => {
  const { workspace, wrapper, resolve } = setup()
  let finish!: () => void
  resolve.mockImplementationOnce(() => new Promise<DicomLoadSource[]>(done => {
    finish = () => done([{ kind: 'path', path: '/old-folder' }])
  }))
  const requests: string[] = []
  vi.spyOn(api, 'post').mockImplementation(async url => {
    if (url === '/dicom/upload' || url === '/dicom/loadFolder') requests.push(url)
    return reply(url)
  })
  try {
    const delayed = workspace.loadDroppedDicomFiles(slot.drop)
    await workspace.loadDroppedDicomFiles(slot.drop)
    finish()
    await delayed
    expect(requests).toEqual(['/dicom/upload'])
    expect(workspace.seriesList.value.map(s => s.seriesId)).toEqual(['/dicom/upload'])
  } finally { finish?.(); wrapper.unmount() }
})

it('closing a picker without choosing files leaves the previous drop active', async () => {
  const { workspace, wrapper, resolve, pick } = setup()
  let finish!: () => void
  resolve.mockImplementationOnce(() => new Promise<DicomLoadSource[]>(done => {
    finish = () => done([upload])
  }))
  pick.mockResolvedValueOnce(null)
  vi.spyOn(api, 'post').mockResolvedValue(reply('kept'))
  try {
    const delayed = workspace.loadDroppedDicomFiles(slot.drop)
    await workspace.chooseFolder()
    finish()
    await delayed
    expect(workspace.seriesList.value.map(s => s.seriesId)).toEqual(['kept'])
  } finally { finish?.(); wrapper.unmount() }
})

it('suppresses the initial progress of an upload cancelled before the connection is ready', async () => {
  const { workspace, wrapper, pick } = setup()
  pick.mockResolvedValueOnce(upload).mockResolvedValueOnce({ kind: 'server-sample' })
  let hadUploadProgress = false
  vi.spyOn(api, 'post').mockImplementation(async url => {
    if (url === '/dicom/loadSample') hadUploadProgress = workspace.statusToast.value?.busy === true
    return reply(url)
  })
  try {
    await Promise.all([workspace.chooseFolder(), workspace.chooseFolder()])
    expect(workspace.seriesList.value.map(s => s.seriesId)).toEqual(['/dicom/loadSample'])
    expect(hadUploadProgress).toBe(false)
  } finally { wrapper.unmount() }
})

it('aborts opened files and ignores late drop results when the workspace is closed', async () => {
  const { workspace, wrapper } = setup()
  let finish!: () => void
  let aborted = false
  vi.spyOn(api, 'post').mockImplementation(async (url, _, config) => {
    if (url !== '/dicom/upload') return { data: {} }
    config?.signal?.addEventListener?.('abort', () => { aborted = true })
    await new Promise<void>(resolve => { finish = resolve })
    return reply('late')
  })
  const pending = workspace.chooseFolder()
  await vi.waitFor(() => expect(finish).toBeDefined())
  wrapper.unmount()
  finish()
  await pending
  expect(aborted).toBe(true)
  expect(workspace.seriesList.value).toHaveLength(0)
  expect(workspace.statusToast.value).toBeNull()
})

it('reports unsupported series only when a slot receives data it cannot display', async () => {
  const { workspace, wrapper } = setup()
  try {
    const nonImage = reply('document')
    nonImage.data.seriesList[0]!.isImageSeries = false
    vi.spyOn(api, 'post').mockResolvedValue(nonImage)
    await workspace.handleLayoutSlotDicomDrop(slot)
    expect(workspace.seriesList.value.map(s => s.seriesId)).toEqual(['document'])
    expect(workspace.statusToast.value?.message).toMatch(/未找到可用序列|No usable series/)
    expect(workspace.isLoadingFolder.value).toBe(false)
  } finally { wrapper.unmount() }
})

it('keeps processing an uninterrupted batch after a failed first source', async () => {
  const { workspace, wrapper, pick } = setup()
  pick.mockResolvedValueOnce(['bad', 'first', 'second'].map(path => ({ kind: 'path' as const, path })))
  vi.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url !== '/dicom/loadFolder') return { data: {} }
    const path = (body as {folderPath: string}).folderPath
    if (path === 'bad') throw new Error('bad directory')
    return reply(path)
  })
  try {
    await workspace.chooseFolder()
    expect(workspace.seriesList.value.map(s => s.seriesId).sort()).toEqual(['first', 'second'])
    expect(workspace.selectedSeriesId.value).toBe('first')
    expect(workspace.statusToast.value?.message).toContain('bad directory')
  } finally { wrapper.unmount() }
})

it('does not open a launch tab for a batch replaced during a later file', async () => {
  const { workspace, wrapper } = setup()
  vi.spyOn(viewerRuntime, 'resolveDicomPathSources').mockResolvedValue([
    { kind: 'path', path: 'earlier' }, { kind: 'path', path: 'delayed' }
  ])
  let release!: () => void
  const opened: string[] = []
  vi.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url === '/dicom/upload') return reply('replacement')
    if (url === '/dicom/loadFolder') {
      const path = (body as {folderPath: string}).folderPath
      if (path === 'delayed') await new Promise<void>(resolve => { release = resolve })
      return reply(path)
    }
    opened.push(url)
    return {data: {}}
  })
  try {
    const batch = workspace.loadDicomPaths(['earlier', 'delayed'])
    await vi.waitFor(() => expect(release).toBeDefined())
    await workspace.chooseFolder()
    release()
    await batch
    expect(workspace.seriesList.value.map(s => s.seriesId).sort()).toEqual(['earlier', 'replacement'])
    expect(workspace.viewerTabs.value).toHaveLength(0)
    expect(opened.filter(url => url.startsWith('/view/'))).toEqual([])
  } finally { release?.(); wrapper.unmount() }
})

it.each(['declined', 'missing', 'dismissed'])('does not submit Web files when the review is %s', async reason => {
  const review = vi.fn<Review>().mockResolvedValue(null)
  const { workspace, wrapper } = setup(reason === 'missing' ? null : review)
  const post = vi.spyOn(api, 'post').mockResolvedValue(reply('unexpected'))
  try {
    if (reason === 'dismissed') {
      await workspace.loadDroppedDicomFiles(slot.drop)
    } else {
      await workspace.chooseFolder()
    }
    if (reason !== 'missing') expect(review).toHaveBeenCalledTimes(1)
    expect(post.mock.calls.filter(([url]) => url === '/dicom/upload')).toHaveLength(0)
    expect(workspace.seriesList.value).toHaveLength(0)
    expect(workspace.isLoadingFolder.value).toBe(false)
    expect(workspace.statusToast.value?.busy).not.toBe(true)
  } finally { wrapper.unmount() }
})

it('does not send or display upload progress while waiting for review or after replacement', async () => {
  let proceed!: () => void
  const review = vi.fn<Review>(async (...args) => {
    await new Promise<void>(resolve => { proceed = resolve })
    return approve(...args)
  })
  const { workspace, wrapper, pick } = setup(review)
  const requests: string[] = []
  vi.spyOn(api, 'post').mockImplementation(async url => {
    requests.push(url)
    return reply(url)
  })
  try {
    const pending = workspace.chooseFolder()
    await vi.waitFor(() => expect(proceed).toBeDefined())
    expect(workspace.statusToast.value?.busy).not.toBe(true)
    expect(requests).not.toContain('/dicom/upload')
    pick.mockResolvedValue({ kind: 'server-sample' })
    await workspace.chooseFolder()
    proceed()
    await pending
    expect(review.mock.calls[0]![3].aborted).toBe(true)
    expect(requests).toEqual(['/dicom/loadSample'])
    expect(workspace.seriesList.value.map(row => row.seriesId)).toEqual(['/dicom/loadSample'])
  } finally { proceed?.(); wrapper.unmount() }
})

it('does not expose file names, response bodies or raw errors from a Web upload', async () => {
  const { workspace, wrapper } = setup()
  const error = new Error('test-private-file-name')
  vi.spyOn(api, 'post').mockRejectedValue(error)
  try {
    await workspace.chooseFolder()
    expect(workspace.statusToast.value?.tone).toBe('error')
    expect(workspace.statusToast.value?.message).not.toContain('test-private')
    expect(console.error).not.toHaveBeenCalledWith(error)
  } finally { wrapper.unmount() }
})
