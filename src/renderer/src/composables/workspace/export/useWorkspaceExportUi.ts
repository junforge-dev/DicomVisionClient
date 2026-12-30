import { computed, nextTick, ref, type ComputedRef, type Ref } from 'vue'
import { isAxiosError } from 'axios'
import { openExportLocation, type ExportedFileResult } from '../../../platform/exporting'
import { viewerRuntime } from '../../../platform/runtime'
import type { WorkspaceExportCopy } from '../../ui/uiMessages'
import { getViewerExportFileExtension, getViewerExportFormatLabel, type ViewerExportFormat } from './viewExportFormat'

export interface WorkspaceExportNoticeState {
  canOpenLocation: boolean
  directoryPath?: string | null
  filePath?: string | null
  message: string
  title: string
}

export function normalizeExportFileNameStem(value: string, format: ViewerExportFormat): string {
  const extensionPattern = { png:/\.png$/i, csv:/\.csv$/i, dcm:/\.(dcm|dicom)$/i }[getViewerExportFileExtension(format)]
  return value
    .trim()
    .replace(extensionPattern, '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\.+$/g, '')
    .trim()
}

export function useWorkspaceExportUi(copy: ComputedRef<WorkspaceExportCopy>, inputRef: Ref<HTMLInputElement | null>) {
  const exportNotice = ref<WorkspaceExportNoticeState | null>(null)
  const isExportNameDialogOpen = ref(false)
  const exportNameDialogFormat = ref<ViewerExportFormat>('png')
  const exportNameInput = ref('')
  const exportNameError = ref('')
  let exportNoticeTimer: ReturnType<typeof setTimeout> | null = null
  let resolveExportNameDialog: ((value: string | null) => void) | null = null

  const exportNameExtension = computed(() => getViewerExportFileExtension(exportNameDialogFormat.value))

  function clearExportNoticeTimer(): void {
    if (!exportNoticeTimer) {
      return
    }

    clearTimeout(exportNoticeTimer)
    exportNoticeTimer = null
  }

  function showExportNotice(result: ExportedFileResult | null, format: ViewerExportFormat): void {
    clearExportNoticeTimer()

    if (!result) {
      exportNotice.value = {
        canOpenLocation: false,
        message: copy.value.unableToExport,
        title: copy.value.exportNotCompleted
      }
      return
    }

    const formatLabel = getViewerExportFormatLabel(format)
    const message = result.mode === 'download'
      ? copy.value.sentToDownloads(formatLabel)
      : copy.value.exportedTo(result.locationDescription ?? result.directoryPath ?? 'the selected location')
    exportNotice.value = {
      canOpenLocation: viewerRuntime.platform === 'desktop' && Boolean(result.filePath || result.directoryPath),
      directoryPath: result.directoryPath,
      filePath: result.filePath,
      message: result.revealFailed ? message + '\n' + copy.value.openLocationFailed : message,
      title: copy.value.exportComplete
    }

    exportNoticeTimer = setTimeout(() => {
      exportNotice.value = null
      exportNoticeTimer = null
    }, 8000)
  }

  async function handleOpenExportLocation(): Promise<void> {
    const notice = exportNotice.value
    if (!notice) {
      return
    }

    const opened = await openExportLocation({
      directoryPath: notice.directoryPath,
      filePath: notice.filePath
    }).catch(() => false)
    if (!opened && exportNotice.value === notice) {
      exportNotice.value = {
        ...notice,
        canOpenLocation: false,
        message: copy.value.exportedTo(notice.filePath ?? notice.directoryPath ?? '') + '\n' + copy.value.openLocationFailed
      }
    }
  }

  function requestExportFileName(format: ViewerExportFormat, defaultFileNameStem: string): Promise<string | null> {
    if (resolveExportNameDialog) {
      resolveExportNameDialog(null)
    }

    return new Promise((resolve) => {
      resolveExportNameDialog = resolve
      exportNameDialogFormat.value = format
      exportNameInput.value = defaultFileNameStem
      exportNameError.value = ''
      isExportNameDialogOpen.value = true
      void nextTick(() => {
        if (resolveExportNameDialog !== resolve) return
        inputRef.value?.focus()
        inputRef.value?.select()
      })
    })
  }

  function closeExportNameDialog(value: string | null): void {
    const resolve = resolveExportNameDialog
    resolveExportNameDialog = null
    isExportNameDialogOpen.value = false
    exportNameError.value = ''
    if (resolve) {
      resolve(value)
    }
  }

  function cancelExportNameDialog(): void {
    closeExportNameDialog(null)
  }

  function confirmExportNameDialog(): void {
    const normalizedName = normalizeExportFileNameStem(exportNameInput.value, exportNameDialogFormat.value)
    if (!normalizedName) {
      exportNameError.value = copy.value.invalidFileName
      return
    }

    closeExportNameDialog(normalizedName)
  }

  function showExportFailureNotice(error?: unknown): void {
    let detail = error instanceof Error ? error.message : undefined
    if (isAxiosError(error) && error.response?.data instanceof ArrayBuffer) {
      try {
        const body = JSON.parse(new TextDecoder().decode(error.response.data))
        if (typeof body.detail === 'string') detail = body.detail
        else if (typeof body.detail?.code === 'string') detail = body.detail.code
      } catch { /* Non-JSON responses use the original error message. */ }
    }
    clearExportNoticeTimer()
    exportNotice.value = {
      canOpenLocation: false,
      message: (detail && copy.value.exportFailureDetails?.get(detail)) || copy.value.exportFailedMessage,
      title: copy.value.exportFailed
    }
  }

  function cleanupExportUi(): void {
    clearExportNoticeTimer()
    closeExportNameDialog(null)
  }

  return {
    cancelExportNameDialog,
    cleanupExportUi,
    confirmExportNameDialog,
    exportNameDialogFormat,
    exportNameError,
    exportNameExtension,
    exportNameInput,
    exportNotice,
    handleOpenExportLocation,
    isExportNameDialogOpen,
    requestExportFileName,
    showExportFailureNotice,
    showExportNotice
  }
}
