import { computed, ref, shallowRef, watch } from 'vue'
import type { ViewerTabItem } from '../../../types/viewer'
import type { FusionRegistrationExportMode, FusionRegistrationExportResponse } from '../../../services/typedApi'
import type { WorkspaceExportNoticeState } from './useWorkspaceExportUi'
import { useWorkspaceRequestScope } from '../useWorkspaceRequestScope'
import { registrationFailure, exportTabKey, registrationTabKey, registrationTarget, type RegistrationTarget } from './fusionRegistrationSource'

type Options = {
  tab: () => ViewerTabItem | null | undefined
  zh: () => boolean
  web: () => boolean
  sourceName: () => string
  defaultDirectory: () => Promise<string>
  completeTitle: () => string
  notify: (notice: WorkspaceExportNoticeState) => void
  markSaved: (stamp: string) => void
}

function geometryError(cause: unknown) {
  const response = (cause as { response?: { data?: unknown; status?: number } } | null)?.response
  if (response?.status !== 422) return false
  let body = response.data
  // Download routes also return validation messages as binary. Recognize only known codes.
  // Desktop preload and the view can have distinct ArrayBuffer constructors.
  if (Object.prototype.toString.call(body) === '[object ArrayBuffer]' || ArrayBuffer.isView(body)) {
    const bytes = body as ArrayBuffer | ArrayBufferView
    if (bytes.byteLength > 8192) return false
    try { body = JSON.parse(new TextDecoder().decode(bytes)) }
    catch { return false }
  }
  const code = (body as { detail?: { code?: string } } | null)?.detail?.code
  return code === 'fusion-registration-geometry' || code === 'fusion-registration-confirmation-required'
}

export function useFusionRegistrationExport(options: Options) {
  const visible = ref(false)
  const saving = ref(false)
  const mode = ref<FusionRegistrationExportMode>('newDicom')
  const sourceName = ref('')
  const description = ref('')
  const directory = ref('')
  const error = ref<string | null>(null)
  const lastExport = shallowRef<FusionRegistrationExportResponse | null>(null)
  const capture = useWorkspaceRequestScope(close)
  type Session = {
    stamp: string
    owner: ReturnType<typeof capture>
    web: boolean
    display: NonNullable<RegistrationTarget['display']>
    pose: RegistrationTarget['expectedRegistration']
  }
  const session = shallowRef<Session | null>(null)
  const retryKey = ref<string | null>(null)
  const canRetry = computed(() => retryKey.value !== null)
  const confirmed = ref(false)
  const geometryRejected = ref(false)
  const deriveBlock = computed(() => geometryRejected.value ? 'geometry' : session.value?.display.deriveBlock)
  const confirmGeometry = computed(() => Boolean(session.value?.display.confirmGeometry && mode.value === 'newDicom'))
  const reviewed = computed(() => {
    const value = session.value
    if (!value) return null
    const display = value.display.displayedPetSettings ?? value.display.expectedPetDisplay
    return { ...value.pose, ...display, sourceUnit: value.display.sourceUnit }
  })
  watch(mode, () => { confirmed.value = false }, { flush: 'sync' })

  // A late default or earlier file picker cannot replace a typed destination.
  let edit = 0
  const output = computed({
    get: () => directory.value,
    set: (value: string) => { edit++; directory.value = value }
  })

  function close() {
    session.value = null
    retryKey.value = null
    geometryRejected.value = false
    confirmed.value = false
    visible.value = false
    saving.value = false
    lastExport.value = null
    directory.value = description.value = sourceName.value = ''
  }
  function invalidate() {
    session.value = null
    retryKey.value = null
    saving.value = false
    lastExport.value = null
    error.value = registrationFailure('changed', options.zh())
  }
  watch(() => session.value && exportTabKey(options.tab()), (next, previous) => {
    if (session.value && previous && next !== previous) invalidate()
  }, { flush: 'sync' })

  // A retry only reopens the review for the original tab, pair and position.
  // It must never submit an export or automatically follow a different study.
  watch(() => retryKey.value && registrationTabKey(options.tab()), key => {
    if (retryKey.value && retryKey.value !== key) invalidate()
  }, { flush: 'sync' })

  function retry() {
    if (retryKey.value && retryKey.value === registrationTabKey(options.tab())) return open()
  }

  async function open() {
    const tab = options.tab()
    if (saving.value || tab?.viewType !== 'PETCTFusion') return
    close()
    visible.value = true
    sourceName.value = options.sourceName()
    description.value = (sourceName.value + '_Reg').slice(0, 64)
    mode.value = 'newDicom'
    const target = registrationTarget(tab, 'export')
    if (typeof target === 'string') {
      if (target === 'pending') retryKey.value = registrationTabKey(tab)
      error.value = registrationFailure(target, options.zh())
      return
    }
    error.value = null
    if (!target.display) return
    mode.value = target.display.deriveBlock ? 'br' : 'newDicom'
    const current = { stamp: target.stamp, owner: capture(), web: options.web(),
      display: target.display, pose: target.expectedRegistration }
    session.value = current
    if (current.web) return
    const pending = ++edit
    const path = await options.defaultDirectory().catch(() => '')
    if (session.value === current && pending === edit && current.owner.active()) directory.value = path
  }

  async function browse() {
    const current = session.value
    if (!current || current.web || saving.value) return
    const pending = ++edit
    const active = () => session.value === current && current.owner.active() && edit === pending && !saving.value
    try {
      const { chooseCustomExportDirectory } = await import('../../../platform/exporting')
      if (!active()) return
      const selection = await chooseCustomExportDirectory()
      if (!active() || !selection) return
      if (!selection.desktopDirectory) throw new Error('not-local')
      directory.value = selection.desktopDirectory
      error.value = null
    } catch {
      if (active()) error.value = options.zh() ? '请选择本地输出文件夹。' : 'Choose a local output folder.'
    }
  }

  async function save() {
    const current = session.value
    if (!current || saving.value) return
    if (mode.value === 'newDicom' && (deriveBlock.value || (confirmGeometry.value && !confirmed.value))) return
    const outputDirectory = directory.value.trim()
    if (!current.web && !outputDirectory) {
      error.value = options.zh() ? '请选择输出路径。' : 'Choose an output folder.'
      return
    }
    const settings = { mode: mode.value, seriesDescription: description.value.trim() || (sourceName.value + '_Reg').slice(0, 64) }
    const check = () => {
      if (session.value !== current) return null
      const target = registrationTarget(options.tab(), 'export')
      if (!current.owner.active() || options.web() !== current.web ||
          typeof target === 'string' || target.stamp !== current.stamp) {
        invalidate()
        return null
      }
      return target
    }
    saving.value = true
    error.value = null
    ++edit
    try {
      const api = await import('../../../services/typedApi')
      const platform = current.web ? await import('../../../platform/exporting') : null
      const target = check()
      if (!target) return
      const { expectedPetDisplay, displayedPetSettings } = current.display
      const payload = {
        ...settings, viewId: target.viewId, expectedRegistration: target.expectedRegistration,
        expectedPetDisplay, ...(displayedPetSettings && { displayedPetSettings })
      }
      // Both export routes already commit this specific registration on the server.
      if (platform) {
        const artifact = await api.postFusionRegistrationExportArtifact(payload, current.owner.request)
        if (!check()) return
        options.markSaved(target.stamp)
        await platform.saveBinaryFile({
          data: artifact.data,
          fileName: artifact.fileName,
          mimeType: artifact.mediaType,
          preference: { locationMode: 'default' }
        })
        if (!check()) return
        options.notify({
          canOpenLocation: false, filePath: null, title: options.completeTitle(),
          message: options.zh() ? `已生成 ${artifact.fileCount} 个文件并发送到浏览器下载。`
            : 'Registration download started.'
        })
      } else {
        const result = await api.postFusionRegistrationExport({ ...payload, outputDirectory }, current.owner.request)
        if (!check()) return
        options.markSaved(target.stamp)
        lastExport.value = result
        description.value = result.seriesDescription
        options.notify({
          canOpenLocation: Boolean(result.directoryPath && window.viewerApi?.openExportLocation),
          directoryPath: result.directoryPath, filePath: result.filePath ?? null, title: options.completeTitle(),
          message: options.zh() ? `已保存 ${result.fileCount} 个文件到 ${result.directoryPath}`
            : `Registration saved in ${result.directoryPath}`
        })
      }
    } catch (cause) {
      if (session.value !== current) return
      const status = (cause as { response?: { status?: number } } | null)?.response?.status
      if (status === 409 || status === 404) invalidate()
      else if (settings.mode === 'newDicom' && geometryError(cause)) {
        geometryRejected.value = true
        mode.value = 'br'
        error.value = null
      } else error.value = registrationFailure('failed', options.zh())
    } finally {
      if (session.value === current) saving.value = false
    }
  }

  return { canRetry, retry, reviewed, deriveBlock, confirmed, confirmGeometry, visible, saving, mode, sourceName, description, output, error, lastExport,
    blocked: computed(() => !session.value), open, browse, close, save }
}
