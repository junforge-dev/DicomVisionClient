import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SidebarSeriesList from './SidebarSeriesList.vue'
import type { FolderSeriesItem } from '../../types/viewer'
import { getApiBaseURL, setApiBaseURL } from '../../services/apiBase'
import { getWorkspaceId, WORKSPACE_HEADER } from '../../services/workspaceIdentity'
import { postDicomDeidentifyJob, getDicomDeidentifyJobArtifact, getDicomDeidentifyJob, type DicomTagModifyJob } from '../../services/typedApi'
import { getDicomJobProgress, waitForDicomJob } from '../../composables/workspace/tasks/dicomJobTask'
import { saveBinaryFile } from '../../platform/exporting'

const postApiMock = vi.hoisted(() => vi.fn())
const copySettings = vi.hoisted(() => ({ locale: 'en-US', fields: [] as string[], directory: '' }))
const dispatchWorkspaceStatusToastMock = vi.hoisted(() => vi.fn())
const resolveBackendErrorDetailMock = vi.hoisted(() => vi.fn())
const clearSeriesStarsMock = vi.hoisted(() => vi.fn())
const getStarredSlicesMock = vi.hoisted(() => vi.fn<(series?: FolderSeriesItem | null) => Array<{ sliceIndex: number; label?: string }>>(() => []))
const getStarredSliceIndexesMock = vi.hoisted(() => vi.fn<(series?: FolderSeriesItem | null) => number[]>(() => []))
const getStarredSliceCountMock = vi.hoisted(() => vi.fn<(series?: FolderSeriesItem | null) => number>(() => 0))
const updateSliceStarLabelMock = vi.hoisted(() => vi.fn())

vi.mock('vuetify/components', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    VBtn: defineComponent({
      name: 'VBtn',
      props: ['disabled'],
      emits: ['click'],
      setup(props, { attrs, emit, slots }) {
        return () =>
          h(
            'button',
            {
              ...attrs,
              class: ['v-btn-stub', attrs.class],
              disabled: props.disabled,
              type: 'button',
              onClick: (event: MouseEvent) => emit('click', event)
            },
            slots.default?.()
          )
      }
    }),
    VCard: defineComponent({
      name: 'VCard',
      setup(_, { slots }) {
        return () => h('section', { class: 'v-card-stub' }, slots.default?.())
      }
    }),
    VChip: defineComponent({
      name: 'VChip',
      setup(_, { slots }) {
        return () => h('span', { class: 'v-chip-stub' }, slots.default?.())
      }
    }),
    VDialog: defineComponent({
      name: 'VDialog',
      props: ['modelValue'],
      setup(props, { slots }) {
        return () => (props.modelValue ? h('div', { class: 'v-dialog-stub' }, slots.default?.()) : null)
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

vi.mock('../../services/typedApi', () => ({
  getDicomDeidentifyJob: vi.fn(),
  getDicomDeidentifyJobArtifact: vi.fn(),
  postApi: postApiMock,
  postDicomDeidentifyJob: vi.fn()
}))

vi.mock('../../composables/workspace/tasks/workspaceStatus', () => ({
  dispatchWorkspaceStatusToast: dispatchWorkspaceStatusToastMock,
  resolveBackendErrorDetail: resolveBackendErrorDetailMock
}))

vi.mock('../../composables/workspace/tasks/dicomJobTask', () => ({
  getDicomJobProgress: vi.fn(),
  showDicomJobProgressToast: vi.fn(),
  waitForDicomJob: vi.fn()
}))

vi.mock('../../platform/exporting', () => ({
  saveBinaryFile: vi.fn()
}))

vi.mock('../../composables/workspace/slices/useKeySliceStars', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../composables/workspace/slices/useKeySliceStars')>(),
  useViewerKeySliceStars: () => ({
    hasUnverifiedStars: () => false,
    clearSeriesStars: clearSeriesStarsMock,
    getStarredSlices: getStarredSlicesMock,
    getStarredSliceIndexes: getStarredSliceIndexesMock,
    getStarredSliceCount: getStarredSliceCountMock,
    updateSliceStarLabel: updateSliceStarLabelMock
  })
}))

vi.mock('../../composables/ui/useUiPreferences', async () => {
  const { ref } = await import('vue')
  return {
    useUiPreferences: () => ({
      dicomDeidentifyPreference: ref({
        selectedFieldKeys: copySettings.fields,
        replacementPrefix: 'anon'
      }),
      exportPreference: ref({
        locationMode: copySettings.directory ? 'custom' : 'default',
        desktopDirectory: copySettings.directory
      })
    })
  }
})

vi.mock('../../composables/ui/useUiLocale', async () => {
  const { computed, ref } = await import('vue')
  return {
    useUiLocale: () => ({
      locale: ref(copySettings.locale),
      t: (key: string) =>
        ({
          deleteSeries: 'Remove series from list',
          loadingMoreSeries: 'Loading more series',
          loadingSeries: 'Loading series',
          noSeriesDesc: 'No series',
          quickPreview: 'Quick preview',
          seriesList: 'Series',
          seriesListSubtitle: 'Loaded series',
          unnamedSeries: 'Unnamed series'
        })[key] ?? key,
      viewerCopy: computed(() => ({
        keySliceClearTitle: 'Clear key slices',
        keySliceDialogTitle: 'Key slices',
        keySliceLabel: (sliceNumber: number) => `Slice ${sliceNumber}`,
        keySliceReviewAction: (count: number) => `${count} key slice(s)`,
        keySliceReviewSubtitle: 'Review key slices'
      }))
    })
  }
})

const globalStubs = {
  AppIcon: {
    props: ['name'],
    template: '<span class="app-icon-stub">{{ name }}</span>'
  },
  SeriesListCard: {
    props: ['series', 'selected', 'keySliceCount', 'displayTitle'],
    emits: ['seriesContextMenu'],
    template: `
      <button class="series-card-stub" type="button" @contextmenu.prevent="$emit('seriesContextMenu', $event, series)">
        {{ displayTitle || series.seriesDescription }}
      </button>
    `
  },
  VBtn: {
    props: ['disabled'],
    emits: ['click'],
    template: `
      <button class="v-btn-stub" type="button" :disabled="disabled" @click="$emit('click', $event)">
        <slot />
      </button>
    `
  },
  VCard: {
    template: '<section class="v-card-stub"><slot /></section>'
  },
  VChip: {
    template: '<span class="v-chip-stub"><slot /></span>'
  },
  VDialog: {
    props: ['modelValue'],
    template: '<div v-if="modelValue" class="v-dialog-stub"><slot /></div>'
  },
  VMenu: {
    props: ['modelValue'],
    template: '<div v-if="modelValue" class="v-menu-stub"><slot /></div>'
  }
}

function createSeries(overrides: Partial<FolderSeriesItem> = {}): FolderSeriesItem {
  return {
    seriesId: 'series-1',
    seriesInstanceUid: '1.2.3.series',
    studyInstanceUid: '1.2.3.study',
    patientId: 'PID',
    patientName: 'Patient',
    studyDate: '20260530',
    studyDescription: 'Study',
    accessionNumber: 'ACC',
    modality: 'CT',
    seriesDescription: 'CT RGB',
    instanceCount: 1,
    width: 512,
    height: 512,
    thumbnailSrc: '',
    thumbnailUrl: '',
    folderPath: '.',
    isImageSeries: true,
    standardObjectType: null,
    preferredViewType: null,
    compatibilityIssues: [],
    ...overrides
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve
    reject = promiseReject
  })
  return { promise, reject, resolve }
}

function mountSidebar(seriesList: FolderSeriesItem[] = [createSeries()]) {
  return mount(SidebarSeriesList, {
    props: {
      isLoadingFolder: false,
      selectedSeriesId: '',
      seriesList
    },
    global: {
      stubs: globalStubs
    }
  })
}

async function openCompatibilityAction(wrapper: ReturnType<typeof mountSidebar>) {
  await wrapper.find('.series-card-stub').trigger('contextmenu', {
    clientX: 20,
    clientY: 30
  })
  await nextTick()
  const action = wrapper
    .findAll('button.series-context-menu__item')
    .find((button) => button.text().includes('Compatibility Check') || button.text().includes('CHK'))
  expect(action).toBeTruthy()
  await action!.trigger('click')
  await flushPromises()
}

afterEach(() => {
  Object.assign(copySettings, { locale: 'en-US', fields: [], directory: '' })
  delete (window as Window & { viewerApi?: unknown }).viewerApi
  vi.clearAllMocks()
  getStarredSliceIndexesMock.mockImplementation(() => [])
  getStarredSlicesMock.mockImplementation(() => [])
  getStarredSliceCountMock.mockImplementation(() => 0)
  updateSliceStarLabelMock.mockReset()
  resolveBackendErrorDetailMock.mockReset()
})

const rotations = vi.hoisted(() => new Set<() => void>())
vi.mock('../../services/workspaceIdentity', async importOriginal => ({
  ...await importOriginal<typeof import('../../services/workspaceIdentity')>(),
  onWorkspaceIdRotation: (listener: () => void) => {
    rotations.add(listener)
    return () => rotations.delete(listener)
  }
}))

function switchOwnerAndBack(change: string) {
  if (change.includes('server')) {
    const previous = getApiBaseURL()
    setApiBaseURL('http://127.0.0.1:29999/api/v1')
    setApiBaseURL(previous)
  } else {
    // Same ID again by the time the delayed response arrives.
    rotations.forEach(rotate => rotate())
    rotations.forEach(rotate => rotate())
  }
}

const version = 'volume::' + '1'.repeat(64)
const otherVersion = 'volume::' + '2'.repeat(64)

describe('DICOM metadata copy action', () => {
  const retainedCode = 'A retained DICOM code may contain selected identifying information'
  const secret = '/synthetic/private-source.dcm'
  const problem = { detail: retainedCode, extra: secret }
  const job = { jobId: 'copy', status: 'pending' as const, dataVersion: version, createdAt: '', statusUrl: '' }

  async function copyFailure(locale: string, row = createSeries({ dataVersion: version })) {
    Object.assign(copySettings, { locale, fields: ['patientIdentity'] })
    const wrapper = mountSidebar([row])
    try {
      await wrapper.get('.series-card-stub').trigger('contextmenu')
      await wrapper.get('[data-testid=series-context-deidentify]').trigger('click')
      await flushPromises()
      expect(getDicomDeidentifyJobArtifact).not.toHaveBeenCalled()
      expect(saveBinaryFile).not.toHaveBeenCalled()
      const [message, tone, options] = dispatchWorkspaceStatusToastMock.mock.calls.at(-1)!
      expect(tone).toBe('error')
      expect(options.busy).toBe(false)
      const emitted = JSON.stringify(dispatchWorkspaceStatusToastMock.mock.calls)
      expect(emitted).not.toContain(retainedCode)
      expect(emitted).not.toContain(secret)
      return { message, detail: options.detail }
    } finally { wrapper.unmount() }
  }

  describe.each(['zh-CN', 'en-US'])('retained code refusal (%s)', locale => {
    it.each(['job', 'immediate', 'binary'])('uses a safe explanation for %s', async kind => {
      if (kind === 'job') {
        vi.mocked(postDicomDeidentifyJob).mockResolvedValueOnce(job)
        const failed: DicomTagModifyJob = { ...job, status: 'failed', error: retainedCode, fileName: secret }
        vi.mocked(waitForDicomJob).mockResolvedValueOnce(failed)
      } else {
        const data = kind === 'binary' ? new TextEncoder().encode(JSON.stringify(problem)).buffer : problem
        vi.mocked(postDicomDeidentifyJob).mockRejectedValueOnce({ response: { status: 422, data } })
      }
      const { message } = await copyFailure(locale)
      expect(message).toMatch(locale === 'zh-CN'
        ? /未生成.*技术编码.*身份信息.*核对/
        : /Metadata copy blocked.*DICOM code.*identifying information.*Check/)
    })
  })

  it('reports a source change instead of attributing a late refusal to a replacement series', async () => {
    const row = createSeries({ dataVersion: version })
    vi.mocked(postDicomDeidentifyJob).mockImplementationOnce(async () => {
      row.dataVersion = otherVersion
      throw { response: { status: 422, data: problem } }
    })
    expect(await copyFailure('en-US', row)).toEqual({
      message: 'Could not export the DICOM metadata copy.', detail: expect.stringContaining('Reload')
    })
  })

  it.each(['partial', 'malformed', 'raw', '409', 'cancelled', 'unknown job', 'stale job'])(
    'keeps %s distinct from a retained code refusal', async kind => {
      const submit = vi.mocked(postDicomDeidentifyJob)
      if (kind === 'raw') submit.mockRejectedValueOnce(new Error(retainedCode))
      else if (kind.endsWith('job') || kind === 'cancelled') {
        submit.mockResolvedValueOnce(job)
        const result: DicomTagModifyJob = {
          ...job, status: kind === 'cancelled' ? 'cancelled' : 'failed',
          dataVersion: kind === 'stale job' ? otherVersion : version,
          error: kind === 'unknown job' ? retainedCode + secret : retainedCode
        }
        vi.mocked(waitForDicomJob).mockResolvedValueOnce(result)
      } else {
        const data = kind === 'malformed' ? Uint8Array.of(0, 1) : { detail: kind === 'partial' ? retainedCode + secret : retainedCode }
        submit.mockRejectedValueOnce({ response: { status: kind === '409' ? 409 : 422, data } })
      }
      expect(await copyFailure('en-US')).toEqual({
        message: 'Could not export the DICOM metadata copy.',
        detail: kind === '409' || kind === 'stale job' ? expect.stringContaining('Reload') : undefined
      })
    }
  )

  it.each(['zh-CN', 'en-US'])('shows the pixel and sharing limitations before a one-field export (%s)', async locale => {
    Object.assign(copySettings, { locale, fields: ['datesAndTimes'] })
    const wrapper = mountSidebar([createSeries({ dataVersion: version })])
    try {
      await wrapper.get('.series-card-stub').trigger('contextmenu')
      const action = wrapper.get('[data-testid=series-context-deidentify]')
      expect(action.attributes('disabled')).toBeUndefined()
      expect(action.text()).toContain(locale === 'en-US' ? 'Only selected metadata fields' : '仅处理选中的元数据字段')
      expect(action.text()).toContain(locale === 'en-US' ? 'including embedded text' : '包括嵌入的文字')
      expect(action.text()).toContain(locale === 'en-US' ? 'not an anonymous sharing mode' : '不是匿名分享模式')
    } finally { wrapper.unmount() }
  })

  it.each(['default', 'custom', 'download'])('finishes the one-field job without using a series-derived destination (%s)', async mode => {
    const base = mode === 'custom' ? '/chosen/by-user' : '/default-export'
    Object.assign(copySettings, { fields: ['datesAndTimes'], directory: mode === 'custom' ? base : '' })
    if (mode !== 'download') Object.defineProperty(window, 'viewerApi', { configurable: true,
      value: { saveExportFile: vi.fn(), getDefaultExportDirectory: async () => base } })
    const job = { jobId: 'job', dataVersion: version, status: 'succeeded' as const, createdAt: '', statusUrl: '' }
    vi.mocked(postDicomDeidentifyJob).mockResolvedValue(job)
    vi.mocked(waitForDicomJob).mockResolvedValue(job)
    vi.mocked(getDicomJobProgress).mockReturnValue({ label: '1/1', processed: 1, total: 1, percent: 100, isPackaging: false })
    const fileName = 'instance-00001.dcm'
    vi.mocked(getDicomDeidentifyJobArtifact).mockResolvedValue({ artifactKind: 'dicom', data: Uint8Array.of(42),
      fileName, mediaType: 'application/dicom', modifiedCount: 1, seriesFolder: '', dataVersion: version })
    vi.mocked(saveBinaryFile).mockResolvedValue({ mode: 'download', locationDescription: null })
    const wrapper = mountSidebar([createSeries({ seriesId: 'identifying-series-id', dataVersion: version })])
    try {
      await wrapper.get('.series-card-stub').trigger('contextmenu')
      await wrapper.get('[data-testid=series-context-deidentify]').trigger('click')
      await flushPromises()
      expect(postDicomDeidentifyJob).toHaveBeenCalledWith({ seriesId: 'identifying-series-id', expectedDataVersion: version, replacementPrefix: 'anon', fieldKeys: ['datesAndTimes'] },
        expect.objectContaining({ baseURL: getApiBaseURL(), headers: { [WORKSPACE_HEADER]: getWorkspaceId() }, signal: expect.any(AbortSignal) }))
      expect(saveBinaryFile).toHaveBeenCalledWith(expect.objectContaining({ fileName, data: Uint8Array.of(42),
        preference: expect.objectContaining(mode === 'download' ? { locationMode: 'default' } : { desktopDirectory: base + '/dicom-metadata-copy' }) }))
      expect(dispatchWorkspaceStatusToastMock).toHaveBeenCalledWith(expect.stringContaining('DICOM'), 'success',
        expect.objectContaining({ detail: 'Browser download started: ' + fileName }))
    } finally { wrapper.unmount() }
  })

  it.each([undefined, '', 'volume::' + 'z'.repeat(64), 'volume::' + 'f'.repeat(63)])(
    'requires a complete source version before offering a file (%s)', async dataVersion => {
      Object.assign(copySettings, { fields: ['datesAndTimes'] })
      const wrapper = mountSidebar([createSeries({ dataVersion })])
      try {
        await wrapper.get('.series-card-stub').trigger('contextmenu')
        const action = wrapper.get('[data-testid=series-context-deidentify]')
        expect(action.attributes('disabled')).toBeDefined()
        expect(action.text()).toContain('source version')
        await action.trigger('click')
        expect(postDicomDeidentifyJob).not.toHaveBeenCalled()
      } finally { wrapper.unmount() }
    }
  )

  it.each(['replaced row', 'changed id', 'changed version', 'changed revision', 'other server', 'other workspace'])(
    'rejects a stale open menu after a rescan (%s)', async change => {
      Object.assign(copySettings, { fields: ['datesAndTimes'] })
      const row = createSeries({ dataVersion: version, sourceRevision: 'batch-1' })
      const wrapper = mountSidebar([row])
      try {
        await wrapper.get('.series-card-stub').trigger('contextmenu')
        if (change === 'other server' || change === 'other workspace') switchOwnerAndBack(change)
        if (change === 'changed id') row.seriesId = 'changed'
        if (change === 'changed revision') row.sourceRevision = 'batch-2'
        if (change === 'changed version') row.dataVersion = otherVersion
        if (change === 'replaced row') await wrapper.setProps({ seriesList: [{ ...row }] })
        await wrapper.get('[data-testid=series-context-deidentify]').trigger('click')
        await flushPromises()
        expect(postDicomDeidentifyJob).not.toHaveBeenCalled()
        expect(saveBinaryFile).not.toHaveBeenCalled()
      } finally { wrapper.unmount() }
    }
  )

  it.each([
    'stale server', 'missing receipt', 'empty job id', 'wrong receipt', 'changed job', 'changed progress',
    'missing completion', 'wrong completion', 'cancelled', 'failed', 'missing artifact version',
    'wrong artifact version', 'source replaced during download',
    'server during poll', 'workspace during poll', 'server during download', 'workspace during download'
  ])('discards a mismatched copy before saving and allows a fresh request (%s)', async change => {
    Object.assign(copySettings, { fields: ['datesAndTimes'] })
    const row = createSeries({ dataVersion: version })
    const wrapper = mountSidebar([row])
    const receipt = { jobId: 'selected', status: 'pending' as const, dataVersion: version, createdAt: '', statusUrl: '' }
    const complete = { ...receipt, status: 'succeeded' as const }
    const file = { artifactKind: 'dicom' as const, data: Uint8Array.of(42), fileName: 'copy.dcm',
      mediaType: 'application/dicom', modifiedCount: 1, seriesFolder: '', dataVersion: version }
    const secret = '/patient-folder/name.dcm'
    const submit = vi.mocked(postDicomDeidentifyJob).mockResolvedValue(receipt)
    if (change === 'stale server') {
      resolveBackendErrorDetailMock.mockReturnValue(secret)
      submit.mockRejectedValueOnce({ response: { status: 409, data: { detail: secret } } })
    } else if (change === 'empty job id') submit.mockResolvedValueOnce({ ...receipt, jobId: '' })
    else if (change.endsWith('receipt')) {
      submit.mockResolvedValueOnce({ ...receipt, dataVersion: change === 'missing receipt' ? undefined : otherVersion })
    }
    vi.mocked(waitForDicomJob).mockResolvedValue(complete).mockImplementationOnce(async (_, poll, options) => {
      if (change.endsWith('during poll')) {
        switchOwnerAndBack(change)
        await poll(receipt.jobId, { timeout: 800 })
      }
      if (change === 'changed progress') {
        const otherJob = { ...receipt, dataVersion: otherVersion }
        options.onProgress?.(otherJob)
      }
      if (change === 'changed job') return { ...complete, jobId: 'unrelated' }
      if (change === 'cancelled' || change === 'failed') return { ...complete, status: change, error: secret }
      if (change.endsWith('completion')) {
        return { ...complete, dataVersion: change === 'missing completion' ? undefined : otherVersion }
      }
      return complete
    })
    vi.mocked(getDicomJobProgress).mockReturnValue({ label: '1/1', processed: 1, total: 1, percent: 100, isPackaging: false })
    vi.mocked(getDicomDeidentifyJobArtifact).mockImplementation(async () => {
      if (change === 'server during download' || change === 'workspace during download') switchOwnerAndBack(change)
      if (change === 'source replaced during download') await wrapper.setProps({ seriesList: [{ ...row, dataVersion: otherVersion }] })
      if (change.endsWith('artifact version')) return { ...file, dataVersion: change === 'missing artifact version' ? undefined : otherVersion }
      return file
    })
    const click = async () => {
      await wrapper.get('.series-card-stub').trigger('contextmenu')
      await wrapper.get('[data-testid=series-context-deidentify]').trigger('click')
      await flushPromises()
    }
    try {
      await click()
      expect(saveBinaryFile).not.toHaveBeenCalled()
      expect(dispatchWorkspaceStatusToastMock).toHaveBeenCalledWith(expect.stringContaining('DICOM'), 'error',
        expect.objectContaining({ busy: false }))
      expect(getDicomDeidentifyJob).not.toHaveBeenCalled()
      expect(JSON.stringify(dispatchWorkspaceStatusToastMock.mock.calls)).not.toContain(secret)
      if (change === 'stale server') expect(JSON.stringify(dispatchWorkspaceStatusToastMock.mock.calls)).toContain('Reload')
      await wrapper.setProps({ seriesList: [{ ...row }] })
      vi.mocked(waitForDicomJob).mockReset().mockResolvedValue(complete)
      vi.mocked(getDicomDeidentifyJobArtifact).mockResolvedValue(file)
      vi.mocked(saveBinaryFile).mockResolvedValue({ mode: 'download', locationDescription: null })
      await click()
      expect(submit).toHaveBeenCalledTimes(2)
      expect(saveBinaryFile).toHaveBeenCalledTimes(1)
    } finally { wrapper.unmount() }
  })
})

describe('SidebarSeriesList compatibility check', () => {
  it('warns about a phase conflict on the right-clicked source only', async () => {
    const wrapper = mountSidebar([createSeries(), createSeries({
      seriesId: 'second', viewCapabilities: { '4d': {
        supported: false, blockedCode: 'phase-source-conflict', blockedReason: 'private stamp'
      } }
    })])
    try {
      await wrapper.findAll('.series-card-stub')[1].trigger('contextmenu')
      const item = () => wrapper.get('[data-testid="series-context-4d"]')
      expect(item().text()).toContain('source conflict')
      expect(item().text()).not.toContain('private')
      await item().trigger('click')
      expect(wrapper.emitted('openSeriesView')).toEqual([['second', '4D']])
      await wrapper.findAll('.series-card-stub')[0].trigger('contextmenu')
      expect(item().text()).toContain('Respiratory phase playback')
    } finally { wrapper.unmount() }
  })

  it('uses the same source positions in the tree and picker without printing private identifiers', async () => {
    const rows = ['alpha', 'beta', 'gamma'].map(key => createSeries({
      seriesId: 'private-' + key, seriesDescription: 'Equal', patientGroupId: 'shared',
      studyInstanceUid: '1.2.3', seriesInstanceUid: '1.2.3.8888', instanceCount: 3
    }))
    const wrapper = mountSidebar(rows)
    try {
      await wrapper.findAll('.series-card-stub')[1].trigger('contextmenu')
      await wrapper.get('[data-testid="series-context-compare"]').trigger('click')
      const popup = wrapper.get('.v-dialog-stub')
      expect(popup.text()).toContain('[2] Equal')
      expect(popup.html()).not.toMatch(/private-|8888/)
      const choices = popup.findAll('.series-compare-dialog__candidate')
      expect(choices[0].text()).toContain('[1] Equal')
      expect(choices[1].text()).toContain('[3] Equal')
      await choices[1].trigger('click')
      expect(wrapper.emitted('compareSeries')).toEqual([['private-beta', 'private-gamma']])
    } finally { wrapper.unmount() }
  })

  it('disambiguates identical headers without changing their identity on search, rename or insertion', async () => {
    const a = createSeries({ seriesId: 'a', studyInstanceUid: '1.2.3', patientGroupId: null, seriesDescription: 'Alpha' })
    const b = createSeries({ ...a, seriesId: 'b', studyInstanceUid: '1.2.4', seriesDescription: 'Beta' })
    const wrapper = mountSidebar([a, b])
    const headers = () => wrapper.findAll('.series-tree-group-header')
    try {
      await wrapper.setProps({ selectedSeriesId: 'b' })
      expect(headers()[0].text()).toContain('Group 1 · Patient')
      expect(headers()[1].text()).toContain('Group 2 · Patient')
      await headers()[0].trigger('click')
      const search = wrapper.get('.series-list-search input')
      await search.setValue('Beta')
      expect(headers()).toHaveLength(1)
      expect(headers()[0].text()).toContain('Group 2 · Patient')
      await search.setValue('')
      await wrapper.setProps({ seriesList: [{ ...a, seriesId: 'c' }, b, a] })
      expect(headers()[2].attributes('aria-expanded')).toBe('false')
      expect(wrapper.get('.series-tree-patient--active').text()).toContain('Beta')
      await wrapper.setProps({ seriesList: [{ ...b, patientName: 'Renamed' }, a] })
      expect(headers()[0].text()).toContain('Renamed')
      expect(headers()[0].text()).not.toContain('Group')
      expect(headers()[1].attributes('aria-expanded')).toBe('false')
    } finally { wrapper.unmount() }
  })

  it('numbers only identical studies and series inside their own parent', async () => {
    const a = createSeries({ seriesId: 'a', studyInstanceUid: '1.2.3', patientGroupId: 'local', seriesDescription: 'Scan' })
    const b = { ...a, seriesId: 'b' }
    const c = { ...a, seriesId: 'c', studyInstanceUid: '1.2.4' }
    const d = { ...c, seriesId: 'd', modality: 'MR' }
    const wrapper = mountSidebar([a, b, c, d])
    try {
      const studies = wrapper.findAll('.series-tree-study-header')
      expect(studies[0].text()).toContain('Study 1 ·')
      expect(studies[1].text()).toContain('Study 2 ·')
      expect(wrapper.findAll('.series-card-stub').map(card => card.text())).toEqual(['[1] Scan', '[2] Scan', 'Scan', 'Scan'])
      await studies[0].trigger('click')
      expect(wrapper.findAll('.series-card-stub').map(card => card.text())).toEqual(['Scan', 'Scan'])
    } finally { wrapper.unmount() }
  })

  it('keeps active series and collapsed groups bound to each study across search and reload', async () => {
    const a = createSeries({ seriesId: 'a', studyInstanceUid: '1.2.3', patientId: 'UNKNOWN', patientName: 'One', seriesDescription: 'Alpha' })
    const b = createSeries({ ...a, seriesId: 'b', studyInstanceUid: '1.2.4', patientName: 'Two', seriesDescription: 'Beta' })
    const wrapper = mountSidebar([a, b])
    const rows = () => wrapper.findAll('.series-tree-patient')
    try {
      await wrapper.setProps({ selectedSeriesId: 'b' })
      expect(rows()).toHaveLength(2)
      await rows()[0].get('.series-tree-group-header').trigger('click')
      expect(rows()[0].find('.series-card-stub').exists()).toBe(false)
      expect(wrapper.get('.series-tree-patient--active').text()).toContain('Beta')
      await wrapper.get('.series-list-search input').setValue('Alpha')
      expect(wrapper.get('.series-card-stub').text()).toBe('Alpha')
      await wrapper.get('.series-list-search input').setValue('')
      await wrapper.setProps({ seriesList: [{ ...b }, { ...a }] })
      expect(rows()[1].find('.series-card-stub').exists()).toBe(false)
      await rows()[1].get('.series-tree-group-header').trigger('click')
      await rows()[0].get('.series-tree-study-header').trigger('click')
      expect(wrapper.get('.series-card-stub').text()).toBe('Alpha')
      await rows()[0].get('.series-tree-study-header').trigger('click')
      expect(wrapper.get('.series-tree-study--active').text()).toContain('Beta')
    } finally {
      wrapper.unmount()
    }
  })

  it('does not suggest fusion after an issuer update or an unverified source reload', async () => {
    const ct = createSeries({ seriesId: 'ct', studyInstanceUid: '1.2.3', patientGroupId: 'group-a' })
    const pt = createSeries({ ...ct, seriesId: 'pt', modality: 'PT' })
    const wrapper = mountSidebar([ct, pt])
    const action = '[data-testid="series-context-petctfusion"]'
    try {
      await wrapper.findAll('.series-card-stub')[0].trigger('contextmenu')
      expect(wrapper.find(action).exists()).toBe(true)
      for (const update of [{ patientGroupId: null }, { patientGroupId: 'group-b' }, { studyInstanceUid: '' }]) {
        await wrapper.setProps({ seriesList: [{ ...ct, ...update }, pt] })
        expect(wrapper.find(action).exists()).toBe(false)
        await wrapper.findAll('.series-card-stub')[0].trigger('contextmenu')
        expect(wrapper.find(action).exists()).toBe(false)
      }
      expect(wrapper.emitted('openPetCtFusion')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })

  it('opens compatibility check from the series context menu and renders returned details', async () => {
    const deferred = createDeferred<{
      seriesId: string
      issues: NonNullable<FolderSeriesItem['compatibilityIssues']>
    }>()
    postApiMock.mockReturnValueOnce(deferred.promise)
    const wrapper = mountSidebar()

    await openCompatibilityAction(wrapper)

    expect(postApiMock).toHaveBeenCalledWith('CheckDicomCompatibilityApiV1DicomCompatibilityPost', {
      seriesId: 'series-1'
    })
    expect(wrapper.text()).toContain('Checking series compatibility')

    deferred.resolve({
      seriesId: 'series-1',
      issues: [
        {
          code: 'missing-pixel-spacing',
          title: 'Missing Pixel Spacing',
          detail: 'Pixel Spacing is absent.',
          severity: 'warning',
          affectedInstances: 2
        }
      ]
    })
    await flushPromises()

    expect(wrapper.text()).toContain('Missing Pixel Spacing')
    expect(wrapper.text()).toContain('Pixel Spacing is absent.')
    expect(wrapper.text()).toContain('missing-pixel-spacing')
    expect(wrapper.text()).toContain('2 affected instance(s)')

    wrapper.unmount()
  })

  it('renders an empty compatibility result without reusing series summary issue chips', async () => {
    postApiMock.mockResolvedValueOnce({ seriesId: 'series-1', issues: [] })
    const wrapper = mountSidebar([
      createSeries({
        compatibilityIssues: [
          {
            code: 'legacy-summary-issue',
            title: 'Legacy Summary Issue',
            severity: 'warning',
            affectedInstances: 1
          }
        ]
      })
    ])

    await openCompatibilityAction(wrapper)
    await flushPromises()

    expect(wrapper.text()).toContain('No compatibility notices found')
    expect(wrapper.text()).not.toContain('Legacy Summary Issue')

    wrapper.unmount()
  })

  it('renders compatibility check errors and dispatches a status toast', async () => {
    resolveBackendErrorDetailMock.mockReturnValue('Backend down')
    postApiMock.mockRejectedValueOnce(new Error('network'))
    const wrapper = mountSidebar()

    await openCompatibilityAction(wrapper)
    await flushPromises()

    expect(wrapper.text()).toContain('Backend down')
    expect(dispatchWorkspaceStatusToastMock).toHaveBeenCalledWith('Compatibility check failed', 'error', {
      detail: 'Backend down',
      busy: false,
      durationMs: 8000
    })

    wrapper.unmount()
  })

  it('keeps unsupported MPR, 3D, and 4D context actions clickable so the workspace can explain why', async () => {
    const wrapper = mountSidebar([
      createSeries({
        seriesDescription: 'Dose Report',
        instanceCount: 1,
        width: 675,
        height: 257,
        viewCapabilities: {
          mpr: { supported: false, blockedCode: 'image-pixels-unavailable' },
          '3d': { supported: false, blockedCode: 'image-pixels-unavailable' },
          '4d': { supported: false, blockedCode: 'not-four-d-series' }
        }
      })
    ])

    await wrapper.find('.series-card-stub').trigger('contextmenu', {
      clientX: 20,
      clientY: 30
    })
    await nextTick()

    const actions = wrapper.findAll('button.series-context-menu__item')
    const mprAction = actions.find((button) => button.text().includes('MPR'))
    const volumeAction = actions.find((button) => button.text().includes('Volume rendering'))
    const fourDAction = actions.find((button) => button.text().includes('Respiratory phase playback'))

    expect(mprAction?.attributes('disabled')).toBeUndefined()
    expect(volumeAction?.attributes('disabled')).toBeUndefined()
    expect(fourDAction?.attributes('disabled')).toBeUndefined()

    await mprAction!.trigger('click')
    await wrapper.find('.series-card-stub').trigger('contextmenu', { clientX: 20, clientY: 30 })
    await nextTick()
    await wrapper.get('[data-testid="series-context-3d"]').trigger('click')
    await wrapper.find('.series-card-stub').trigger('contextmenu', { clientX: 20, clientY: 30 })
    await nextTick()
    await wrapper.get('[data-testid="series-context-4d"]').trigger('click')
    expect(wrapper.emitted('openSeriesView')).toEqual([
      ['series-1', 'MPR'],
      ['series-1', '3D'],
      ['series-1', '4D']
    ])

    wrapper.unmount()
  })

  it('does not render a secondary description for the delete series context action', async () => {
    const wrapper = mountSidebar()

    await wrapper.find('.series-card-stub').trigger('contextmenu', {
      clientX: 20,
      clientY: 30
    })
    await nextTick()

    expect(wrapper.text()).toContain('Remove series from list')
    expect(wrapper.text()).not.toContain('Remove this series from the workspace')

    wrapper.unmount()
  })

  it('merges standalone PET into the 2D context action and opens the PET viewer for PET series', async () => {
    const wrapper = mountSidebar([
      createSeries({
        modality: 'PT',
        seriesDescription: 'PET FDG SUV'
      })
    ])

    await wrapper.find('.series-card-stub').trigger('contextmenu', {
      clientX: 20,
      clientY: 30
    })
    await nextTick()

    const actions = wrapper.findAll('button.series-context-menu__item')
    const twoDimensionalAction = actions.find((button) => button.text().includes('Quick preview') || button.text().includes('2D'))
    expect(twoDimensionalAction).toBeTruthy()
    expect(actions.some((button) => button.text().includes('PET view'))).toBe(false)

    await twoDimensionalAction!.trigger('click')

    expect(wrapper.emitted('openSeriesView')).toEqual([['series-1', 'PET']])
    wrapper.unmount()
  })

  it('opens montage directly from the series context menu', async () => {
    const wrapper = mountSidebar([createSeries({ instanceCount: 24 })])

    await wrapper.find('.series-card-stub').trigger('contextmenu', {
      clientX: 20,
      clientY: 30
    })
    await nextTick()

    const montageAction = wrapper
      .findAll('button.series-context-menu__item')
      .find((button) => button.text().includes('Series Montage') || button.text().includes('GRID'))
    expect(montageAction).toBeTruthy()
    expect(montageAction?.attributes('disabled')).toBeUndefined()

    await montageAction!.trigger('click')

    expect(wrapper.emitted('openSeriesView')).toEqual([['series-1', 'Montage']])
    wrapper.unmount()
  })

  it('opens the series source folder from the desktop context menu', async () => {
    const openPathInFileManager = vi.fn().mockResolvedValue(true)
    ;(window as Window & { viewerApi?: unknown }).viewerApi = {
      openPathInFileManager
    } as unknown as Window['viewerApi']

    const wrapper = mountSidebar([
      createSeries({
        folderPath: 'D:/dicom/source'
      })
    ])

    await wrapper.find('.series-card-stub').trigger('contextmenu', {
      clientX: 20,
      clientY: 30
    })
    await nextTick()

    const action = wrapper
      .findAll('button.series-context-menu__item')
      .find((button) => button.text().includes('Open in Explorer') || button.text().includes('DIR'))
    expect(action).toBeTruthy()
    await action!.trigger('click')
    await flushPromises()

    expect(openPathInFileManager).toHaveBeenCalledWith({
      path: 'D:/dicom/source'
    })
    expect(dispatchWorkspaceStatusToastMock).toHaveBeenCalledWith('Opened source folder', 'success', {
      detail: 'D:/dicom/source',
      busy: false,
      durationMs: 5000
    })

    wrapper.unmount()
  })

  it('cancels an unfinished label edit if the same registration changes version', async () => {
    getStarredSlicesMock.mockImplementation(series =>
      series?.dataVersion === version ? [{ sliceIndex: 0, label: 'Original' }] : [{ sliceIndex: 0, label: 'New' }]
    )
    const wrapper = mountSidebar([createSeries({ dataVersion: version })])
    await wrapper.find('[data-testid="series-list-open-all-key-slices"]').trigger('click')
    await wrapper.find('.key-slice-dialog__edit-action').trigger('click')
    const draft = wrapper.find('.key-slice-dialog__label-input')
    await draft.setValue('Uncommitted')
    await wrapper.setProps({ seriesList: [createSeries({ dataVersion: otherVersion })] })
    await draft.trigger('blur')
    expect(updateSliceStarLabelMock).not.toHaveBeenCalled()
    expect(wrapper.find('.key-slice-dialog__label-input').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Original')
    expect(wrapper.text()).toContain('New')
    wrapper.unmount()
  })

  it('shows loaded key slices and opens the selected series slice', async () => {
    getStarredSliceIndexesMock.mockImplementation((series) =>
      series?.seriesId === 'series-1' ? [1] : series?.seriesId === 'series-2' ? [3] : []
    )
    getStarredSlicesMock.mockImplementation((series) =>
      series?.seriesId === 'series-1'
        ? [{ sliceIndex: 1, label: 'Baseline' }]
        : series?.seriesId === 'series-2'
          ? [{ sliceIndex: 3 }]
          : []
    )
    getStarredSliceCountMock.mockImplementation((series) =>
      series?.seriesId === 'series-1' || series?.seriesId === 'series-2' ? 1 : 0
    )
    const wrapper = mountSidebar([
      createSeries({ seriesId: 'series-1', patientName: 'ZHANG^SAN', seriesDescription: 'CT A', dataVersion: version, instanceCount: 16 }),
      createSeries({ seriesId: 'series-2', patientName: 'LI^SI', seriesDescription: 'CT B', dataVersion: version, instanceCount: 16 })
    ])

    const action = wrapper.find('[data-testid="series-list-open-all-key-slices"]')
    expect(action.exists()).toBe(true)
    expect(action.text()).toContain('View key slices 2')

    await action.trigger('click')
    await nextTick()

    expect(wrapper.text()).toContain('ZHANG SAN')
    expect(wrapper.text()).toContain('CT A')
    expect(wrapper.text()).toContain('Baseline')
    expect(wrapper.text()).toContain('LI SI')
    expect(wrapper.text()).toContain('CT B')
    expect(wrapper.text()).toContain('Slice 4')

    await wrapper.findAll('.key-slice-dialog__edit-action')[0]!.trigger('click')
    const input = wrapper.find('.key-slice-dialog__label-input')
    expect(input.exists()).toBe(true)
    await input.setValue('Follow up')
    await input.trigger('keydown.enter')
    expect(updateSliceStarLabelMock).toHaveBeenCalledWith(expect.objectContaining({ seriesId: 'series-1', dataVersion: version }), 1, 'Follow up')

    const clearButton = wrapper.findAll('.v-btn-stub').find((button) => button.text().includes('Clear key slices'))
    expect(clearButton).toBeTruthy()
    await clearButton!.trigger('click')
    expect(clearSeriesStarsMock).toHaveBeenCalledWith(expect.objectContaining({ seriesId: 'series-1', dataVersion: version }))
    expect(clearSeriesStarsMock).toHaveBeenCalledWith(expect.objectContaining({ seriesId: 'series-2', dataVersion: version }))

    await wrapper.findAll('.key-slice-dialog__action')[1]!.trigger('click')

    expect(wrapper.emitted('openKeySlice')).toEqual([['series-2', 3, version]])
    wrapper.unmount()
  })
})
