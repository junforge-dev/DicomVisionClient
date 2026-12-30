import { getCurrentScope, hasInjectionContext, inject, onScopeDispose, shallowReactive, shallowRef, unref, watch, type ComputedRef, type Ref } from 'vue'
import { protectBackendWork } from '../core/backendRestart'
import { viewerDiagnostic } from '../../../services/viewerDiagnostic'
import type {
  AnnotationOverlay,
  CornerInfo,
  MeasurementOverlay,
  ViewerTabItem
} from '../../../types/viewer'
import { applyViewportCornerInfoPreference } from '../../ui/viewportCornerInfo'
import type { WorkspaceExportCopy } from '../../ui/uiMessages'
import { useUiPreferences } from '../../ui/useUiPreferences'
import { isMprLikeViewType, resolveViewIdForTabViewport } from '../views/viewerViewportTargets'
import { MPR_SLAB_READING } from '../views/mprSlabReading'
import { FUSION_READING } from '../views/fusionReading'
import { isFourDReadoutLocked } from '../views/fourDPhaseState'
import { buildExportFileStem, getViewerExportFileExtension, prepareCurrentView, type ViewerExportFormat, type ViewerExportOverlays } from './viewExport'
import { useWorkspaceExportUi } from './useWorkspaceExportUi'

function isCompareStackViewType(viewType: ViewerTabItem['viewType'] | null | undefined): boolean {
  return viewType === 'CompareStack'
}

function isLayoutViewType(viewType: ViewerTabItem['viewType'] | null | undefined): boolean {
  return viewType === 'Layout'
}

function isPetCtFusionViewType(viewType: ViewerTabItem['viewType'] | null | undefined): boolean {
  return viewType === 'PETCTFusion'
}

export function hasExportCornerInfo(cornerInfo: CornerInfo | null | undefined): boolean {
  if (!cornerInfo) {
    return false
  }

  const { viewportCornerInfoPreference } = useUiPreferences()
  const displayCornerInfo = applyViewportCornerInfoPreference(cornerInfo, viewportCornerInfoPreference.value)
  return [displayCornerInfo.topLeft, displayCornerInfo.topRight, displayCornerInfo.bottomLeft, displayCornerInfo.bottomRight].some((lines) =>
    lines.some((line) => line.trim())
  )
}

export interface WorkspaceViewExportOptions {
  activeTab: ComputedRef<ViewerTabItem | null> | Ref<ViewerTabItem | null>
  activeViewportKey: ComputedRef<string> | Ref<string>
  exportNameInputRef: Ref<HTMLInputElement | null>
  getAnnotations: (viewportKey: string) => AnnotationOverlay[]
  getExportMeasurements: (viewportKey: string) => MeasurementOverlay[]
  workspaceExportCopy: ComputedRef<WorkspaceExportCopy>
}

export function useWorkspaceViewExport(options: WorkspaceViewExportOptions) {
  const slabReadings = hasInjectionContext() ? inject(MPR_SLAB_READING, null) : null
  const fusionReadings = hasInjectionContext() ? inject(FUSION_READING, null) : null
  const { exportPreference } = useUiPreferences()
  const exportUi = useWorkspaceExportUi(options.workspaceExportCopy, options.exportNameInputRef)
  const pending = shallowReactive(new Set<AbortController>())
  if (hasInjectionContext()) protectBackendWork(() => pending.size > 0)
  let naming: AbortController | undefined
  const pngPreview = shallowRef<Blob | null>(null)
  let review: { request: AbortController; defaultName: boolean; accept?: () => void } | undefined
  let latest: AbortController | undefined
  let disposed = false
  const deferredFailures: { error: unknown, fileName: string }[] = []

  function showDeferredFailure(): void {
    if (disposed || latest || exportUi.exportNotice.value) return
    const failure = deferredFailures.shift()
    if (!failure) return
    exportUi.showExportFailureNotice(failure.error)
    const notice = unref(exportUi.exportNotice)
    if (notice) notice.title += ` (${failure.fileName})`
  }
  const stopNoticeWatch = watch(exportUi.exportNotice, showDeferredFailure)

  function cancelExportNameDialog(): void {
    if (naming !== review?.request) naming?.abort()
    naming = undefined
    exportUi.cancelExportNameDialog()
  }

  function confirmExportNameDialog(): void {
    exportUi.confirmExportNameDialog()
    if (!exportUi.isExportNameDialogOpen.value) {
      if (naming === review?.request) review = undefined
      naming = undefined
    }
  }

  function cancelPngPreview(): void {
    review?.request.abort()
    review = undefined
    pngPreview.value = null
  }

  function confirmPngPreview(): void {
    if (!review?.accept) return
    review.accept()
    review.accept = undefined
    if (review.defaultName) review = undefined
    pngPreview.value = null
  }

  function cleanupExportUi(): void {
    disposed = true
    stopNoticeWatch()
    deferredFailures.length = 0
    cancelPngPreview()
    latest = undefined
    naming = undefined
    for (const request of pending) request.abort()
    pending.clear()
    exportUi.cleanupExportUi()
  }
  if (getCurrentScope()) onScopeDispose(cleanupExportUi)

  async function handleExportCurrentView(format: ViewerExportFormat, viewportKeyOverride?: string, preview = false): Promise<void> {
    if (disposed) return
    if (isFourDReadoutLocked(options.activeTab.value)) {
      exportUi.showExportFailureNotice(new Error('Pause playback and wait for the requested phase before exporting.'))
      return
    }
    // Unanswered prompts are replaceable. Accepted saves finish independently.
    cancelPngPreview()
    if (naming) cancelExportNameDialog()
    const request = new AbortController()
    const { signal } = request
    pending.add(request)
    latest = request
    let stop!: () => void
    const cancelled = new Promise<null>(resolve => { stop = () => resolve(null) })
    signal.addEventListener('abort', stop, { once: true })
    const extension = getViewerExportFileExtension(format)
    let fileName: string = format
    try {
      const activeTab = options.activeTab.value
      if (!activeTab) {
        exportUi.showExportNotice(null, format)
        return
      }

      const shouldUseActiveViewport =
        isMprLikeViewType(activeTab.viewType) ||
        isCompareStackViewType(activeTab.viewType) ||
        isLayoutViewType(activeTab.viewType) ||
        isPetCtFusionViewType(activeTab.viewType)
      const exportViewportKey = viewportKeyOverride ?? (shouldUseActiveViewport ? options.activeViewportKey.value : 'single')
      // CSV can be prepared without ever consulting the presented canvas.
      const viewId = resolveViewIdForTabViewport(activeTab, exportViewportKey)
      if (fusionReadings?.pending(viewId)) {
        exportUi.showExportFailureNotice(new Error('export-frame-unavailable'))
        return
      }
      if (slabReadings?.pending(viewId) != null) {
        exportUi.showExportFailureNotice(new Error('Wait for the requested slice before exporting.'))
        return
      }
      const preference = { ...exportPreference.value }
      const exportFileNameStem = format === 'measurement-csv' ? 'slice-measurements' : buildExportFileStem(activeTab, exportViewportKey)
      fileName = `${exportFileNameStem}.${extension}`
      const defaultFileNameStem =
        format === 'dicom-sr'
          ? `${exportFileNameStem}-measurements-sr`
          : format === 'dicom-gsps'
            ? `${exportFileNameStem}-presentation-state`
            : exportFileNameStem
      const annotations = options.getAnnotations(exportViewportKey)
      const measurements = options.getExportMeasurements(exportViewportKey)
      const exportOverlays: ViewerExportOverlays =
        format === 'png'
          ? {
              annotations: preference.includePngAnnotations ? annotations : [],
              cornerInfo: null, // Captured from the presented pane together with the PNG.
              measurements: preference.includePngMeasurements ? measurements : []
            }
          : format === 'dicom-sr'
            ? { annotations: [], cornerInfo: null, measurements }
            : format === 'dicom-gsps'
              ? { annotations, cornerInfo: null, measurements }
              : {
                  annotations: preference.includeDicomAnnotations ? annotations : [],
                  cornerInfo: null,
                  measurements: preference.includeDicomMeasurements ? measurements : []
                }
      const preparing = prepareCurrentView({
        activeTab,
        activeViewportKey: exportViewportKey,
        exportFormat: format,
        exportPreference: preference,
        overlays: exportOverlays,
        signal
      })
      const requestName = () => {
        naming = request
        return exportUi.requestExportFileName(format, defaultFileNameStem).then(name => {
          if (name) fileName = `${name}.${extension}`
          return name
        })
      }
      const reviewing = preview && format === 'png'
      if (reviewing) review = { request, defaultName: preference.useDefaultFileName }
      const promptNow = !reviewing && !preference.useDefaultFileName && !signal.aborted && latest === request
      const ready = await Promise.race([cancelled, Promise.all([preparing, promptNow ? requestName() : null])])
      if (signal.aborted || !ready) return
      const [prepared, directName] = ready
      if (!prepared) {
        if (latest === request) exportUi.showExportNotice(null, format)
        return
      }
      let name = directName
      if (reviewing) {
        const blob = prepared.pngBlob()
        do {
          if (signal.aborted || review?.request !== request) return
          const accepted = new Promise<void>(resolve => { review!.accept = resolve })
          pngPreview.value = blob
          await Promise.race([accepted, cancelled])
          if (signal.aborted) return
          if (preference.useDefaultFileName) break
          name = await requestName()
          // Cancelling the filename returns to this capture, without another export.
        } while (!name)
      } else if (!preference.useDefaultFileName && !name) return
      const result = await prepared.save(name)
      if (!signal.aborted && latest === request) exportUi.showExportNotice(result, format)
    } catch (error) {
      if (signal.aborted) return
      console.error(viewerDiagnostic('Failed to export current view.', error))
      if (latest === request) {
        if (naming === request) cancelExportNameDialog()
        exportUi.showExportFailureNotice(error)
      } else {
        // Keep an accepted failure visible without replacing another request's prompt or notice.
        deferredFailures.push({ error, fileName })
      }
    } finally {
      signal.removeEventListener('abort', stop)
      pending.delete(request)
      if (review?.request === request) {
        review = undefined
        pngPreview.value = null
      }
      if (naming === request) naming = undefined
      if (latest === request) latest = undefined
      showDeferredFailure()
    }
  }

  return {
    ...exportUi,
    pngPreview,
    confirmPngPreview,
    cancelPngPreview,
    confirmExportNameDialog,
    cancelExportNameDialog,
    cleanupExportUi,
    handleExportCurrentView
  }
}
