import { viewerDiagnostic } from '../../../services/viewerDiagnostic'
import { threeDTransportMode } from '../../../services/threeDWebRtcTransport'
import { matchesMontageSource } from '../../../rendering/montageSource'
import { getPresentedFrameIdentity, isVolumeDataVersion, stackWindowCalibration } from '../../../rendering/presentedExportFrame'
import { validDicomUid } from '../../../utils/patientIdentity'
import { resolvePresentedTagSource, resolveTagSeries, resolveTagSource, type PresentedTagSource } from './tagSource'
import {
  formatPetWindowNumber,
  formatWindowBounds,
  formatWindowNumber,
  readWindowValues,
  windowLabelParts
} from '../../../utils/windowValue'
import { imagingModeController } from '../../../rendering/modes/imagingMode'
import { getCurrentScope, nextTick, onScopeDispose, watch, type ComputedRef, type Ref } from 'vue'
import type { LocalAiTarget } from '../../segmentation/useLocalAi'
import { VIEW_OPERATION_TYPES } from '@shared/viewerConstants'
import { copySliceDisplays, getSliceViewport, hasLocalSliceEdits, invalidateCachedSeries, resizeSliceViewport } from '../../../rendering/slice/runtime'
import { isUploadViewId, type UploadViewGroup } from '../../../services/dicomRegistration'
import { getBackendOrigin, onApiBaseURLChange, resolveBackendAssetUrl } from '../../../services/apiBase'
import { getWorkspaceId, onWorkspaceIdRotation, pinWorkspaceRequest, workspaceHeaders } from '../../../services/workspaceIdentity'
import { stripVolumeCornerInfo } from '../../ui/viewportCornerInfo'
import { changedSeriesMessage, isChangedSeries, sourcesOfView } from './changedSeries'
import {
  bindInitialViewWithAck,
  FIRST_STACK_TRANSFER_LIMIT_MS,
  getSocket,
  isReceivingBinaryEvent,
  supportsConditionalFirstFrame,
  requestInitialStackFrame,
  bindView,
  bindViewSilently,
  bindViewSilentlyWithAck,
  emitViewOperationWithAck,
  type FirstFrameSync,
  type ViewOperationPayload,
  VIEWER_IMAGE_TRANSPORT_FORMAT
} from '../../../services/socket'
import {
  COMPARE_STACK_PANE_KEYS,
  COMPARE_STACK_SOURCE_PANE_KEY,
  COMPARE_STACK_TARGET_PANE_KEY,
  buildTabTitle,
  createComparePaneRecord,
  createCompareStackTabKey,
  createDefaultFusionInfo,
  createDefaultPetInfo,
  createEmptyCompareCornerInfos,
  createEmptyCompareCurrentWindowInfos,
  createEmptyCompareImages,
  createEmptyCompareInitialWindowInfos,
  createEmptyCompareOrientations,
  createEmptyComparePseudocolorPresets,
  createEmptyCompareScaleBars,
  createEmptyCompareSliceLabels,
  createEmptyCompareTransformStates,
  createEmptyCompareViewIds,
  createEmptyCompareWindowLabels,
  createEmptyCornerInfo,
  createEmptyFusionComposites,
  createEmptyFusionCornerInfos,
  createEmptyFusionImages,
  createEmptyFusionInitialWindowInfos,
  createEmptyFusionLayerImages,
  createEmptyFusionLoadingProgress,
  createEmptyFusionOrientations,
  createEmptyFusionProjections,
  createEmptyFusionPseudocolorPresets,
  createEmptyFusionScaleBars,
  createEmptyFusionSliceLabels,
  createEmptyFusionTransformStates,
  createEmptyFusionWindowLabels,
  createEmptyMprCornerInfos,
  createEmptyMprCrosshairs,
  createEmptyMprCurrentWindowInfos,
  createEmptyMprImages,
  createEmptyMprInitialWindowInfos,
  createEmptyMprOrientations,
  createEmptyMprPlanes,
  createEmptyMprPseudocolorPresets,
  createEmptyMprScaleBars,
  createEmptyMprSegmentationOverlays,
  createEmptyMprSliceLabels,
  createEmptyMprTransformStates,
  createEmptyMprViewIds,
  createEmptyOrientationInfo,
  createDefaultTransformInfo,
  createLayoutTab,
  createPetCtFusionTabKey,
  createTab,
  createTabKey,
  FUSION_CT_AXIAL_PANE_KEY,
  FUSION_OVERLAY_AXIAL_PANE_KEY,
  FUSION_PANE_KEYS,
  FUSION_PET_AXIAL_PANE_KEY,
  FUSION_PET_CORONAL_MIP_PANE_KEY,
  getSeriesDisplayName,
  getViewTypeDisplayLabel,
  isCompareStackPaneKey,
  isFusionPaneKey,
  isMprViewportKey,
  mergeCornerInfo,
  normalizeCornerInfo,
  normalizeFusionProjectionInfo,
  normalizeMprCursorInfo,
  normalizeMprFrameInfo,
  normalizeMprPlaneInfo,
  normalizeOrientationInfo,
  normalizeScaleBarInfo,
  resolveFusionPaneSeriesId
} from './viewerWorkspaceTabs'
import { cloneViewerLayoutTemplate } from '../layout/viewerLayoutTemplates'
import {
  createSeededLayoutSlots,
  getOwnedLayoutSlotImageSrcs,
  transferLayoutDrawings
} from '../layout/viewerLayoutSlotSeeds'
import { getDistinctFourDPhaseSeriesIds, resolveFourDPhaseSeriesId } from './fourDPhaseMetadata'
import {
  getSeriesViewAvailability,
  isFourDSourceConflict,
  isPetSeries,
  isSeriesViewSupported,
  resolvePrimaryTwoDimensionalViewType
} from './seriesViewSupport'
import {
  FourDPhaseRenderTracker,
  MPR_VIEWPORT_KEYS,
  clampFourDPhaseIndex,
  countDistinctFourDPhaseSeriesIds,
  createFourDPhaseCache,
  createFourDPhaseCacheSeed,
  findFourDPhaseViewportByViewId,
  getFourDPhaseBackendViewIds,
  getFourDPhaseByKey,
  getFourDPhaseDisplayState,
  getFourDPhaseItems,
  getFourDPhaseKey,
  getFourDPhaseSeriesId,
  hasCompleteMprViewportImages,
  hasCompleteMprViewportViewIds,
  hasFourDPhaseImage,
  hasReadyFourDPhaseCache,
  isFourDPhaseDisplayed,
  resolveFourDInitialPhaseIndex
} from './fourDPhaseState'
import {
  mergeFourDManifestIntoSeriesList,
  normalizeFourDManifestResponse,
  resolveFourDPhasePlan
} from './fourDPhaseManifest'
import {
  DEFAULT_FUSION_PET_WINDOW_MAX,
  DEFAULT_FUSION_PET_WINDOW_MIN,
  DEFAULT_FUSION_PET_PSEUDOCOLOR_PRESET,
  DEFAULT_FUSION_PET_STANDALONE_PSEUDOCOLOR_PRESET,
  DEFAULT_PSEUDOCOLOR_PRESET,
  normalizeFusionPetPseudocolorPresetKey,
  normalizePseudocolorPresetKey
} from '../../../constants/pseudocolor'
import {
  createDefaultVolumeRenderOptions,
  createDefaultMprMipConfig,
  createDefaultMprSegmentationConfig,
  createDefaultMprSegmentationPanelState,
  isStaleMprSegmentationPreviewConfig,
  isFourDSeriesItem,
  mergeMprSegmentationPreviewConfig,
  mprProjectionFrame,
  normalizeMprMipConfig,
  normalizeMprSegmentationConfig,
  normalizeMprThresholdRegionBox,
  normalizeVolumeRenderOptions
} from '../../../types/viewer'
import {
  createDefaultVolumeRenderConfig,
  normalizeVolumePresetKey,
  normalizeVolumeRenderConfig
} from '../volume/volumeRenderConfig'
import {
  createDefaultSurfaceRenderConfig,
  normalizeRender3DMode,
  normalizeSurfaceRenderConfig
} from '../volume/surfaceRenderConfig'
import { createRenderTabScheduler } from './renderTabScheduler'
import { createRenderedImageUrlRegistry, invalidateRenderedExportToken } from './renderedImageUrlRegistry'
import { COMPARE_SYNC_DEFAULTS } from '../sync/viewSyncConfig'
import {
  resolveMprCrosshairForImageUpdate,
  shouldCompleteMprCrosshairSettling,
  shouldSuppressMprCrosshairPreviewImageUpdate,
  type ActiveMprCrosshairDragLock,
  type IncomingMprViewportUpdate
} from './mprInteractionGuard'
import { createViewSizeUpdateDeduper } from './viewSizeUpdateDeduper'
import { segmentationRejected } from '../segmentation/mprSegmentationDelivery'
import { maskGeometryIdentity } from '../../../rendering/segmentation/maskFrames'
import { parseSliceLabel } from '../slices/useKeySliceStars'

import type { ViewCreateRequest } from '@shared/generated/backendApi'

let typedApiModulePromise: Promise<typeof import('../../../services/typedApi')> | null = null

function loadTypedApi() {
  typedApiModulePromise ??= import('../../../services/typedApi')
  return typedApiModulePromise
}
import { useUiPreferences } from '../../ui/useUiPreferences'
import { resolveBackendErrorDetail } from '../tasks/workspaceStatus'
import { createKeyedLatestRequestGuard } from '../requests/latestRequest'
import type {
  BackendCreateViewType,
  AnnotationOverlay,
  CompareStackPaneKey,
  CornerInfo,
  OrientationInfo,
  DicomTagItem,
  FolderSeriesItem,
  FusionInfo,
  FusionCompositeInfo,
  FusionPaneKey,
  FusionLayerImages,
  FourDPhaseCacheItem,
  FourDPhaseItem,
  FourDPhasesResponse,
  MeasurementOverlay,
  MprPlaneInfo,
  MprSegmentationOverlay,
  MprThresholdRegionBox,
  MprViewportKey,
  PetInfo,
  ViewImageResponse,
  ViewProgressInfo,
  ViewTransformInfo,
  ViewerLayoutSlot,
  ViewerLayoutTemplate,
  ViewerTabItem,
  ViewUnavailableNotice,
  ViewType,
  WindowLevelInfo
} from '../../../types/viewer'
import type { HoverCornerSample } from '../hover/useViewerWorkspaceHover'

interface ViewerWorkspaceViewsOptions {
  activeTabKey: Ref<string>
  activeViewportKey: Ref<string>
  activeMprCrosshairDragLock: Ref<ActiveMprCrosshairDragLock | null>
  isViewLoading: Ref<boolean>
  message: Ref<string>
  onViewUnavailable?: (notice: ViewUnavailableNotice) => void
  onBackgroundRenderError?: (message: string, changedSources?: readonly string[]) => void
  ensureBackendConnection?: () => Promise<void>
  onBeforeCloseTab?: (tab: ViewerTabItem) => void
  onLayoutReset?: (tabKey: string) => void
  // A staged workspace view must be closed through the backend that created it.
  onReleaseView?: (viewId: string) => boolean
  selectedSeries: ComputedRef<FolderSeriesItem | null>
  selectedSeriesId: Ref<string>
  seriesCornerInfoMap: Ref<Record<string, CornerInfo>>
  seriesList: Ref<FolderSeriesItem[]>
  viewportElements: Ref<Partial<Record<string, HTMLElement | null>>>
  viewerStage: Ref<HTMLElement | null>
  viewerTabs: Ref<ViewerTabItem[]>
  clearPendingVolumeConfig: (viewId: string) => void
  completeActiveMprCrosshairDragLock: (update: IncomingMprViewportUpdate) => void
  clearActiveMprCrosshairDragLock?: () => void
  ensureSeriesCornerInfo: (seriesId: string) => Promise<CornerInfo>
  stripHoverCornerInfo: (cornerInfo: CornerInfo) => CornerInfo
  getLastHoverSample?: (viewId: string | null | undefined) => HoverCornerSample | null
  refreshRemoteHover?: (viewId: string) => void
  withHoverCornerInfo: (cornerInfo: CornerInfo, sample?: HoverCornerSample | null) => CornerInfo
}

interface SetFourDPhaseOptions {
  interactive?: boolean
}

interface MprViewSizeUpdate {
  viewportKey: MprViewportKey
  viewId: string
  size: {
    width: number
    height: number
  }
}

interface ViewSizeUpdate {
  viewId: string
  size: {
    width: number
    height: number
  }
}

const FIRST_STACK_FRAME_TIMEOUT_MS = 15_000
const UNCONFIRMED_STACK_RESIZE_MS = 3_000
const INITIAL_CONFIG_RECONNECT_TIMEOUT_MS = 8_000

interface InitialViewBinding {
  ack: Promise<boolean>
  rebound?: boolean
  resume?: () => void
}

interface ViewSizeRequests {
  generation: number
  deduper: ReturnType<typeof createViewSizeUpdateDeduper>
  pendingStack?: {
    clientSlices: boolean
    sent: ViewSizeUpdate['size']
    latest: ViewSizeUpdate['size']
    reconnectAttempt?: { acknowledgement?: Promise<void>; sync?: FirstFrameSync; deadline: number }
    retried?: boolean
    retryOnActivation?: boolean
    timeout?: ReturnType<typeof window.setTimeout>
  }
}

interface MontageDisplayConfigPayload {
  sourceVoiLut?: boolean
  seriesId: string
  modality: string
  windowInfo: WindowLevelInfo
  petInfo?: unknown
}

interface PendingMprFrameBatchEntry {
  payload: Partial<ViewImageResponse>
  imageBinary: ArrayBuffer | Uint8Array
  extraImageBinaries: Record<string, ArrayBuffer | Uint8Array>
  viewportKey: MprViewportKey
}

interface PendingMprFrameBatch {
  id: string
  tabKey: string
  scopeKey: string
  phaseKey: string | null
  interactionId: string | null
  revision: number | null
  final: boolean
  expectedViewportKeys: MprViewportKey[]
  entries: Map<MprViewportKey, PendingMprFrameBatchEntry>
  prepared?: Map<MprViewportKey, string>
  timeout: ReturnType<typeof window.setTimeout>
}

function confirmedMprPetUnit(
  tab: ViewerTabItem, viewId: string | undefined, pet: PetInfo | null, config: NonNullable<ViewerTabItem['mprSegmentationConfig']>
): ViewerTabItem['pendingMprPetUnit'] {
  const pending = tab.pendingMprPetUnit
  if (!pending || !viewId || pet?.petUnit !== pending.unit || !pending.views.includes(viewId)) return pending
  const hasMeasurements = config.thresholdRegions.length > 0 || config.voiSpheres.length > 0
  if (hasMeasurements && config.intensityContext?.unit !== pending.unit) return pending
  const views = pending.views.filter(id => id !== viewId)
  return views.length ? { unit: pending.unit, views } : null
}

function confirmedFusionPetUnit(
  tab: ViewerTabItem, viewId: string | undefined, rawFusionInfo: unknown, petInfo: PetInfo | null
): ViewerTabItem['pendingFusionPetUnit'] {
  const pending = tab.pendingFusionPetUnit
  if (!pending || !viewId || !pending.views.includes(viewId)) return pending
  // Normalization may have borrowed the unit from another pane.
  const raw = rawFusionInfo as Record<string, unknown> | null
  if ((raw?.petUnit ?? raw?.pet_unit) !== pending.unit) return pending
  if (petInfo && petInfo.petUnit !== pending.unit) return pending
  const views = pending.views.filter(id => id !== viewId)
  return views.length ? { unit: pending.unit, views } : null
}

function getMprSegmentationConfigPayload(payload: Partial<ViewImageResponse>) {
  return payload.mprSegmentationConfig ?? (payload as { mpr_segmentation_config?: ViewImageResponse['mprSegmentationConfig'] | null }).mpr_segmentation_config
}

function normalizeMprRevision(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function maxMprRevision(...values: Array<number | null | undefined>): number | null {
  return values.reduce<number | null>((maxValue, value) => {
    const revision = normalizeMprRevision(value)
    if (revision == null) {
      return maxValue
    }
    return maxValue == null ? revision : Math.max(maxValue, revision)
  }, null)
}

function mergeViewportMprRevision(
  revisions: Partial<Record<MprViewportKey, number>> | undefined,
  viewportKey: MprViewportKey,
  revision: number | null
): Partial<Record<MprViewportKey, number>> | undefined {
  if (revision == null) {
    return revisions
  }
  return {
    ...(revisions ?? {}),
    [viewportKey]: Math.max(revisions?.[viewportKey] ?? revision, revision)
  }
}

// Crosshair previews can omit guides and intensity samples. Those values
// belong to the source sampling plane, independent of the screen transform.
function retainMprOverlay(
  tab: ViewerTabItem,
  key: MprViewportKey,
  nextPlane: MprPlaneInfo | null
): MprSegmentationOverlay | null {
  const overlay = tab.viewportSegmentationOverlays?.[key]
  if (!overlay) return null
  if (nextPlane && maskGeometryIdentity(nextPlane) !== maskGeometryIdentity(tab.viewportPlanes?.[key])) return null
  return overlay
}

function getMprSegmentationOverlayPayload(payload: Partial<ViewImageResponse>) {
  return payload.mprSegmentationOverlay ?? (payload as { mpr_segmentation_overlay?: ViewImageResponse['mprSegmentationOverlay'] | null }).mpr_segmentation_overlay
}

function hasMprSegmentationOverlayPayload(payload: Partial<ViewImageResponse>): boolean {
  return Object.prototype.hasOwnProperty.call(payload, 'mprSegmentationOverlay') ||
    Object.prototype.hasOwnProperty.call(payload, 'mpr_segmentation_overlay')
}

function getMprSegmentationDisplayBoxesByRegionId(
  overlay: MprSegmentationOverlay | null | undefined
): Map<string, MprThresholdRegionBox> | undefined {
  const regions = overlay?.regions ?? []
  if (!regions.length) {
    return undefined
  }
  const boxesByRegionId = new Map<string, MprThresholdRegionBox>()
  regions.forEach((region) => {
    const displayBox = normalizeMprThresholdRegionBox(region.displayBox)
    if (displayBox) {
      boxesByRegionId.set(region.regionId, displayBox)
    }
  })
  return boxesByRegionId.size > 0 ? boxesByRegionId : undefined
}

function getMprCrosshairPayload(payload: Partial<ViewImageResponse>) {
  return payload.mpr_crosshair ?? ((payload as { mprCrosshair?: ViewImageResponse['mpr_crosshair'] | null }).mprCrosshair ?? null)
}

function hasMprCrosshairPayload(payload: Partial<ViewImageResponse>): boolean {
  return Object.prototype.hasOwnProperty.call(payload, 'mpr_crosshair') ||
    Object.prototype.hasOwnProperty.call(payload, 'mprCrosshair')
}

function hasImageUpdatePayloadField(payload: Partial<ViewImageResponse>, key: keyof ViewImageResponse): boolean {
  return Object.prototype.hasOwnProperty.call(payload, key)
}

type ImageUpdateRenderIntent = NonNullable<ViewImageResponse['renderIntent']>

interface ImageUpdateLayerPolicy {
  geometry: boolean
  pixelCornerTags: boolean
  projectedOverlay: boolean
  semanticOverlay: boolean
}

const IMAGE_UPDATE_LAYER_POLICIES: Record<ImageUpdateRenderIntent, ImageUpdateLayerPolicy> = {
  'pixel-only': {
    geometry: false,
    pixelCornerTags: true,
    projectedOverlay: false,
    semanticOverlay: false
  },
  'geometry-preview': {
    geometry: true,
    pixelCornerTags: true,
    projectedOverlay: true,
    semanticOverlay: false
  },
  'overlay-preview': {
    geometry: true,
    pixelCornerTags: true,
    projectedOverlay: true,
    semanticOverlay: true
  },
  full: {
    geometry: true,
    pixelCornerTags: true,
    projectedOverlay: true,
    semanticOverlay: true
  }
}

function mergePixelCornerTags(
  current: CornerInfo | null | undefined,
  nextWindowLabel: string | null,
  fallback: CornerInfo
): CornerInfo {
  const base = current ?? fallback
  if (!nextWindowLabel) {
    return base
  }
  return {
    ...base,
    tags: {
      ...(base.tags ?? {}),
      windowLevel: [nextWindowLabel]
    }
  }
}

function normalizeImageCornerInfo(payload: Partial<ViewImageResponse>): CornerInfo {
  const corner = normalizeCornerInfo(payload.cornerInfo)
  // Bitmap captions can be rounded to six significant digits. Only the
  // matching frame can disambiguate levels in a narrow window.
  const values = readWindowValues(payload.window_info?.ww, payload.window_info?.wl)
  if (!values) return corner
  const restore = (line: string) => windowLabelParts(line, values)?.join('') ?? line
  if (corner.tags?.windowLevel) corner.tags.windowLevel = corner.tags.windowLevel.map(restore)
  corner.bottomLeft = corner.bottomLeft.map(restore)
  return corner
}

function formatWindowInfoValue(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(Number(value))) {
    return '-'
  }
  return formatWindowNumber(Number(value))
}

function formatWindowInfoLabel(ww: number | null | undefined, wl: number | null | undefined): string | null {
  if (ww == null && wl == null) {
    return null
  }
  return `WW ${formatWindowInfoValue(ww)}  WL ${formatWindowInfoValue(wl)}`
}

function normalizeTransformRotationDegrees(value: number | null | undefined): number {
  const numeric = Number(value ?? 0)
  if (!Number.isFinite(numeric)) {
    return 0
  }
  const normalized = Math.round(numeric) % 360
  return normalized < 0 ? normalized + 360 : normalized
}

function formatTransformCornerInfoLabel(transform: ViewTransformInfo | null | undefined): string {
  const rotation = normalizeTransformRotationDegrees(transform?.rotationDegrees)
  const flipParts = [
    transform?.horFlip ? 'H' : '',
    transform?.verFlip ? 'V' : ''
  ].filter(Boolean)
  return `Rot:${rotation}° / Flip:${flipParts.join('') || '-'}`
}

function stripTransformCornerInfoTag(cornerInfo: CornerInfo): CornerInfo {
  const tags = { ...(cornerInfo.tags ?? {}) }
  delete tags.transform2dState
  return {
    ...cornerInfo,
    tags
  }
}

function mergeTransformCornerInfoTag(
  cornerInfo: CornerInfo,
  transform: ViewTransformInfo | null | undefined,
  includeTransform = true
): CornerInfo {
  if (!includeTransform) {
    return stripTransformCornerInfoTag(cornerInfo)
  }
  return {
    ...cornerInfo,
    tags: {
      ...(cornerInfo.tags ?? {}),
      transform2dState: [formatTransformCornerInfoLabel(transform)]
    }
  }
}

function preserveMeasurementScopeMetadata(
  incoming: MeasurementOverlay[],
  current: MeasurementOverlay[] | null | undefined
): MeasurementOverlay[] {
  const currentById = new Map((current ?? []).map((item) => [item.measurementId, item]))
  return incoming.map((item) => {
    const previous = currentById.get(item.measurementId)
    const scope = item.scope ?? previous?.scope
    const sliceIndex = item.sliceIndex ?? previous?.sliceIndex
    return {
      ...item,
      ...(scope != null ? { scope } : {}),
      ...(sliceIndex !== undefined ? { sliceIndex } : {})
    }
  })
}

function preserveAnnotationScopeMetadata(
  incoming: AnnotationOverlay[],
  current: AnnotationOverlay[] | null | undefined
): AnnotationOverlay[] {
  const currentById = new Map((current ?? []).map((item) => [item.annotationId, item]))
  return incoming.map((item) => {
    const previous = currentById.get(item.annotationId)
    const scope = item.scope ?? previous?.scope
    const sliceIndex = item.sliceIndex ?? previous?.sliceIndex
    return {
      ...item,
      ...(scope != null ? { scope } : {}),
      ...(sliceIndex !== undefined ? { sliceIndex } : {})
    }
  })
}

function normalizeWindowLevelInfo(ww: number | null | undefined, wl: number | null | undefined): WindowLevelInfo | null {
  const width = Number(ww)
  const level = Number(wl)
  return Number.isFinite(width) && width > 0 && Number.isFinite(level)
    ? {
        ww: width,
        wl: level
      }
    : null
}

function rememberInitialWindowInfo(
  current: WindowLevelInfo | null | undefined,
  ww: number | null | undefined,
  wl: number | null | undefined
): WindowLevelInfo | null | undefined {
  return current ?? normalizeWindowLevelInfo(ww, wl) ?? current
}

function rememberStackWindow(
  initial: WindowLevelInfo | null | undefined,
  displayed: WindowLevelInfo | null | undefined,
  previousLabel: string | null | undefined,
  source: Partial<ViewImageResponse>
): WindowLevelInfo | null | undefined {
  const incoming = normalizeWindowLevelInfo(source.window_info?.ww, source.window_info?.wl)
  // A domain number belongs to one version of one series. A → B → A
  // starts a fresh reset baseline, even when the units have the same label.
  if (source.windowDomain !== undefined || source.windowLayerUnit !== undefined || source.windowUnit !== undefined) {
    const sourceKey = JSON.stringify([source.viewId, source.dataVersion, source.windowDomain, source.windowUnit,
      source.windowLayerUnit, source.supportsWindowCheck])
    if (initial?.sourceKey === sourceKey) return initial
    const calibration = stackWindowCalibration(source)
    const windowSource = calibration && source.viewId && isVolumeDataVersion(source.dataVersion)
      ? { ...calibration, viewId: source.viewId, dataVersion: source.dataVersion }
      : undefined
    return incoming && { ...incoming, sourceKey, windowSource }
  }
  if (initial?.sourceKey) return incoming
  // Older bitmap servers omit calibration. Do not reapply a preset if the
  // server chose a different window on the newly displayed slice.
  const slice = source.slice_info
  if (slice && previousLabel && previousLabel !== `${slice.current + 1} / ${slice.total}` && incoming && displayed &&
      (incoming.ww !== displayed.ww || incoming.wl !== displayed.wl)) return incoming
  return initial ?? incoming ?? initial
}

function resolveCurrentWindowInfo(
  current: WindowLevelInfo | null | undefined,
  initial: WindowLevelInfo | null | undefined,
  ww: number | null | undefined,
  wl: number | null | undefined
): WindowLevelInfo | null {
  return normalizeWindowLevelInfo(ww, wl) ?? current ?? initial ?? null
}

function getImageUpdateMetadataMode(payload: Partial<ViewImageResponse>): string {
  const raw = payload.metadataMode ?? (payload as { metadata_mode?: unknown }).metadata_mode
  return typeof raw === 'string' ? raw : ''
}

function getImageMimeType(imageFormat: string | null | undefined): string {
  if (imageFormat === 'jpeg') {
    return 'image/jpeg'
  }
  if (imageFormat === 'webp') {
    return 'image/webp'
  }
  return 'image/png'
}

export function normalizeImageUpdateRenderIntent(payload: Partial<ViewImageResponse>): ImageUpdateRenderIntent {
  const rawIntent = payload.renderIntent ?? (payload as { render_intent?: unknown }).render_intent
  if (
    rawIntent === 'pixel-only' ||
    rawIntent === 'geometry-preview' ||
    rawIntent === 'overlay-preview' ||
    rawIntent === 'full'
  ) {
    return rawIntent
  }

  const metadataMode = getImageUpdateMetadataMode(payload)
  if (metadataMode === 'stack-pixel-preview' || metadataMode === 'mpr-pixel-preview') {
    return 'pixel-only'
  }
  if (
    metadataMode === 'stack-geometry-preview' ||
    metadataMode === 'stack-zoom-preview' ||
    metadataMode === 'mpr-pan-zoom-preview' ||
    metadataMode === 'mpr-zoom-preview' ||
    metadataMode === 'mpr-crosshair-preview' ||
    metadataMode === 'stack-preview-lite' ||
    metadataMode === 'fusion-zoom-preview'
  ) {
    return 'geometry-preview'
  }
  if (
    metadataMode === 'mpr-segmentation-preview' ||
    metadataMode === 'mpr-model-rotate-preview' ||
    metadataMode === 'fusion-registration-layer-preview'
  ) {
    return 'overlay-preview'
  }

  const rawFastPreview = payload.fastPreview ?? ((payload as { fast_preview?: unknown }).fast_preview ?? null)
  if (rawFastPreview === true || payload.imageFormat === 'jpeg') {
    return 'geometry-preview'
  }
  return 'full'
}

export function getImageUpdateRenderRevision(payload: Partial<ViewImageResponse>): number | null {
  const raw = payload.renderRevision ?? (payload as { render_revision?: unknown }).render_revision ?? null
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null
}

function renderedImageContext(payload: Partial<ViewImageResponse>) {
  // Retain ownership even for previews, without granting export or drawing rights.
  return Array.isArray(payload.annotations) && Array.isArray(payload.measurements) && payload.cornerInfo != null &&
    !payload.fastPreview && payload.imageTransport !== 'webrtc' &&
    payload.mprBatchFinal !== false && normalizeImageUpdateRenderIntent(payload) === 'full' &&
    !getImageUpdateMetadataMode(payload).includes('preview') ? payload :
    { viewId: payload.viewId, dataVersion: payload.dataVersion }
}

function updateImageUpdateRevisions(
  item: ViewerTabItem,
  viewId: string | undefined,
  renderRevision: number | null
): Record<string, number> | undefined {
  if (!viewId || renderRevision == null) {
    return item.imageUpdateRevisions
  }
  return {
    ...(item.imageUpdateRevisions ?? {}),
    [viewId]: renderRevision
  }
}

// A returned overlay is a snapshot. Its sampleRevision describes geometry,
// not the threshold, pixel values or data source. Only updates that omit the
// overlay entirely may retain it (for example a window-only preview).
function hasMprSegmentationOverlayRenderablePayload(overlay: MprSegmentationOverlay | null | undefined): boolean {
  return Boolean(overlay?.regions?.some((region) =>
    Boolean(region.samples?.points?.length) ||
    Boolean(region.guideWorldPoints?.length && region.guideWorldPoints.length >= 3) ||
    Boolean(region.contourWorldPoints?.some((contour) => contour.length >= 3))
  ))
}

interface CompareViewSizeUpdate {
  viewportKey: CompareStackPaneKey
  viewId: string
  size: {
    width: number
    height: number
  }
}

interface FusionViewSizeUpdate {
  viewportKey: FusionPaneKey
  viewId: string
  size: {
    width: number
    height: number
  }
}

interface LayoutViewSizeUpdate {
  slotId: string
  viewId: string
  size: {
    width: number
    height: number
  }
}

const VIEWPORT_LAYOUT_WAIT_FRAMES = 60

export function resolveLocalAiDisplayTarget(tab: ViewerTabItem | null, viewportKey: string, loading: boolean): LocalAiTarget | null {
  if (!tab || (tab.viewType !== 'MPR' && tab.viewType !== '4D')) return null
  const plane = isMprViewportKey(viewportKey) ? viewportKey : 'mpr-ax'
  const viewId = tab.viewportViewIds?.[plane] ?? ''
  const phaseId = tab.viewType === '4D' ? getFourDPhaseKey(tab.fourDPhaseIndex ?? 0) : null
  const phase = phaseId === null ? null : getFourDPhaseByKey(tab, phaseId)
  const confirmed = !!viewId && !loading && !tab.fourDIsPlaying &&
    (phaseId === null || (!!phase?.seriesId && isFourDPhaseDisplayed(tab, phaseId) && tab.fourDPhaseCache?.[phaseId]?.status === 'ready'))
  const base = tab.viewportMaskBases?.[plane], image = tab.viewportImages?.[plane]
  const displayFrame = base && base.source === image ? base.reference.frameId : image ?? tab.viewportMprImageRevisions?.[plane]
  return { viewId, seriesId: phase?.seriesId ?? tab.seriesId, phaseId, confirmed, editing: false, displayFrame,
    ...(phaseId !== null ? {fourDSourceSeriesId:tab.seriesId} : {}),
    ...(confirmed && phase?.stablePhaseKey ? {expectedStablePhaseKey:phase.stablePhaseKey} : {}) }
}

export function useViewerWorkspaceViews(options: ViewerWorkspaceViewsOptions) {
  const viewSizeCache = new Map<string, string>()
  const viewSizeRequests = new Map<string, ViewSizeRequests>()
  // The server never reuses an expired view ID. Retrying its initial
  // bind or size on every layout pass cannot recover it.
  const staleSourceViews = new Set<string>()
  const initialViewBindings = new Map<string, InitialViewBinding>()
  const initialPanePresets = new Map<string, string>()
  let disposed = false
  let pendingFusion: { tabKey: string; cancel: () => void } | undefined
  onScopeDispose(() => {
    pendingFusion?.cancel()
    disposed = true
    // Disposing the shell bypasses closeTab. Other workspaces can still be mounted.
    for (const viewId of new Set(options.viewerTabs.value.flatMap(getTabViewIds))) options.onReleaseView?.(viewId)
    viewSizeRequests.forEach(clearPendingStack)
    viewSizeRequests.clear()
    staleSourceViews.clear()
    initialViewBindings.forEach(entry => entry.resume?.())
    initialViewBindings.clear()
    initialPanePresets.clear()
  }, true)
  let volumesAwaitingConfig = new Set<string>()
  type PhaseViews = Record<MprViewportKey, string>
  interface FourDSession {
    current: () => boolean
    verification?: symbol
    interruption?: symbol
    openRequests: number
    creations: Map<string, Promise<PhaseViews | null>>
    syncs: Map<string, { result: Promise<boolean>; background: boolean; interactionId: string }>
    foreground?: { phaseKey: string; cancel: () => void }
    nextSwitch?: { phaseIndex: number; phaseOptions: SetFourDPhaseOptions }
    switching?: boolean
    preload?: Promise<void>
    repeatPreload?: boolean
  }
  // Remember a visit to another tab even if the user returns before an error arrives.
  let fourDFocusRevision = 0
  watch([options.activeTabKey, options.selectedSeriesId], () => { fourDFocusRevision++ }, { flush: 'sync' })

  // A reopened tab has the same public key, but never owns the previous tab's requests.
  const fourDSessions = new Map<string, FourDSession>()
  function fourDSession(key: string): FourDSession {
    const existing = fourDSessions.get(key)
    if (existing) return existing
    const session: FourDSession = {
      current: () => fourDSessions.get(key) === session,
      openRequests: 0,
      creations: new Map(),
      syncs: new Map()
    }
    fourDSessions.set(key, session)
    return session
  }

  let loadingOwner: { tabKey: string } | undefined
  function beginViewLoading(owner: { tabKey: string }): void {
    loadingOwner = owner
    options.isViewLoading.value = true
  }
  function finishViewLoading(owner: { tabKey: string }): void {
    if (loadingOwner !== owner) return
    loadingOwner = undefined
    options.isViewLoading.value = false
  }
  const fourDManifestRequests = new Map<string, Promise<FourDPhasesResponse | null>>()
  const paneOpenRequests = createKeyedLatestRequestGuard<string>()
  const mprVolumeRequests = new Map<string, Promise<void>>()
  const layoutOpenRequests = createKeyedLatestRequestGuard<string>()
  const layoutSlotRequests = createKeyedLatestRequestGuard<string>()
  const tagRequestGuard = createKeyedLatestRequestGuard<string>()
  // A completed read can still be open in the editor or a background tab.
  // Revoke it on the transition itself, including an immediate A → B → A.
  if (getCurrentScope()) {
    const revokeTags = () => {
      if (!options.viewerTabs.value.some(tab => tab.viewType === 'Tag')) return
      options.viewerTabs.value = options.viewerTabs.value.map(tab => {
        if (tab.viewType !== 'Tag') return tab
        tagRequestGuard.cancel(tab.key)
        return {
          ...tab, tagItems: [], tagTotal: 0, tagIndex: 0, tagSelectedIndex: undefined,
          tagFilePath: null, tagSopInstanceUid: null, tagInstanceNumber: null,
          tagDataVersion: null, tagIsLoading: false, tagSourceStatus: 'changed' as const,
          tagLoadError: viewMessage('工作区已更换，请重新打开原片。', 'Workspace changed. Reopen the source images.')
        }
      })
    }
    onScopeDispose(onWorkspaceIdRotation(revokeTags))
    onScopeDispose(onApiBaseURLChange(revokeTags))
  }
  const fourDPhaseRenderTracker = new FourDPhaseRenderTracker()
  let fourDSyncSequence = 0
  const imageUrlRegistry = createRenderedImageUrlRegistry()
  // Server batch numbers are local to a gesture, not globally unique.
  // Retain one group per tab and respiratory phase, including while decoding.
  const pendingMprFrameBatches = new Map<string, PendingMprFrameBatch>()
  if (getCurrentScope()) {
    onScopeDispose(onWorkspaceIdRotation(discardPendingMprFrames))
    onScopeDispose(onApiBaseURLChange(discardPendingMprFrames))
    onScopeDispose(discardPendingMprFrames)
  }
  const latestMprFrameBatchOrder = new Map<string, {
    id: string
    interactionId: string | null
    revision: number | null
    final: boolean
  }>()
  const petSeriesDisplayStates = new Map<string, PetInfo>()
  const renderTabScheduler = createRenderTabScheduler({
    renderNow: renderTabNow
  })
  const {
    locale,
    montageColumnCount,
    defaultCtPseudocolorKey,
    defaultPetPseudocolorKey
  } = useUiPreferences()
  let tabActivationHistory: string[] = []

  function normalizeMprBatchViewportKeys(payload: Partial<ViewImageResponse>): MprViewportKey[] {
    const rawKeys = payload.mprBatchViewportKeys ?? []
    return Array.from(new Set(rawKeys.filter((key): key is MprViewportKey => isMprViewportKey(key))))
  }

  function resolveMprViewportKeyForPayload(tab: ViewerTabItem, payload: Partial<ViewImageResponse>): MprViewportKey | null {
    const direct = Object.entries(tab.viewportViewIds ?? {}).find(([, viewId]) => viewId === payload.viewId)?.[0]
    if (direct && isMprViewportKey(direct)) {
      return direct
    }
    const phaseMatch = tab.viewType === '4D' ? findFourDPhaseViewportByViewId(tab, payload.viewId) : null
    return phaseMatch?.viewportKey ?? null
  }

  function decodeMprBatchImage(imageSrc: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const image = new Image()
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('Unable to decode an MPR frame batch image.'))
      image.src = imageSrc
      if (typeof image.decode === 'function') {
        void image.decode().then(resolve).catch(() => undefined)
      }
    })
  }

  function discardMprFrameBatch(batch: PendingMprFrameBatch): void {
    window.clearTimeout(batch.timeout)
    if (pendingMprFrameBatches.get(batch.scopeKey) === batch) pendingMprFrameBatches.delete(batch.scopeKey)
    batch.prepared?.forEach(source => imageUrlRegistry.revoke(source))
    batch.prepared = undefined
  }

  function discardPendingMprFrames(): void {
    pendingMprFrameBatches.forEach(discardMprFrameBatch)
    latestMprFrameBatchOrder.clear()
  }

  function recoverMprFrameBatch(batch: PendingMprFrameBatch): void {
    if (pendingMprFrameBatches.get(batch.scopeKey) !== batch) return
    discardMprFrameBatch(batch)
    latestMprFrameBatchOrder.delete(batch.scopeKey)
    const tab = options.viewerTabs.value.find(item => item.key === batch.tabKey)
    if (!tab || (batch.phaseKey !== null && !isFourDPhaseDisplayed(tab, batch.phaseKey))) return
    const lock = options.activeMprCrosshairDragLock.value
    if (lock?.tabKey === batch.tabKey && lock.phaseKey === batch.phaseKey) {
      options.clearActiveMprCrosshairDragLock?.()
    }
    void renderTabInBackground(batch.tabKey, true)
  }

  async function presentMprFrameBatch(batch: PendingMprFrameBatch): Promise<void> {
    const prepared = new Map<MprViewportKey, string>()
    batch.prepared = prepared
    const interactionLock = options.activeMprCrosshairDragLock.value
    const metadataOnlyViewportKey =
      interactionLock?.tabKey === batch.tabKey &&
      interactionLock.phaseKey === batch.phaseKey &&
      (
        !batch.interactionId ||
        !interactionLock.interactionId ||
        batch.interactionId === interactionLock.interactionId
      )
        ? interactionLock.viewportKey
        : null
    try {
      for (const viewportKey of batch.expectedViewportKeys) {
        const entry = batch.entries.get(viewportKey)
        if (!entry) {
          return
        }
        if (viewportKey === metadataOnlyViewportKey) {
          continue
        }
        prepared.set(
          viewportKey,
          imageUrlRegistry.create(entry.imageBinary, getImageMimeType(entry.payload.imageFormat), renderedImageContext(entry.payload))
        )
      }
      await Promise.all([...prepared.values()].map(decodeMprBatchImage))
      if (pendingMprFrameBatches.get(batch.scopeKey) !== batch) return
      batch.prepared = undefined // Each displayed URL is now owned by its plane.
      discardMprFrameBatch(batch)
      for (const viewportKey of batch.expectedViewportKeys) {
        const entry = batch.entries.get(viewportKey)
        const preparedImageSrc = prepared.get(viewportKey)
        const preservePixelSource = viewportKey === metadataOnlyViewportKey
        if (!entry || (!preparedImageSrc && !preservePixelSource)) {
          continue
        }
        updateTabImage(
          batch.tabKey,
          entry.payload,
          entry.imageBinary,
          entry.extraImageBinaries,
          preparedImageSrc,
          preservePixelSource
        )
      }
    } catch {
      recoverMprFrameBatch(batch)
    }
  }

  function queueMprFrameBatch(
    tabKey: string,
    payload: Partial<ViewImageResponse>,
    imageBinary: ArrayBuffer | Uint8Array,
    extraImageBinaries: Record<string, ArrayBuffer | Uint8Array>
  ): boolean {
    const batchId = String(payload.mprBatchId ?? '').trim()
    if (!batchId) {
      return false
    }
    const tab = options.viewerTabs.value.find((item) => item.key === tabKey)
    const viewportKey = tab ? resolveMprViewportKeyForPayload(tab, payload) : null
    const expectedViewportKeys = normalizeMprBatchViewportKeys(payload)
    if (!tab || !viewportKey || !expectedViewportKeys.length || !expectedViewportKeys.includes(viewportKey)) {
      return false
    }
    const interactionId = payload.interactionId ?? null
    const revision = normalizeMprRevision(payload.mprRevision)
    const final = payload.mprBatchFinal === true
    // Revisions belong to the MPR group, which is distinct for each respiratory phase.
    const phaseKey = findFourDPhaseViewportByViewId(tab, payload.viewId)?.phaseKey ?? null
    const scopeKey = JSON.stringify([tabKey, phaseKey])
    const lock = options.activeMprCrosshairDragLock.value
    const activeInteractionId = lock?.tabKey === tabKey && lock.phaseKey === phaseKey ? lock.interactionId : null
    if (activeInteractionId && interactionId && activeInteractionId !== interactionId) {
      return true
    }
    const latestOrder = latestMprFrameBatchOrder.get(scopeKey)
    if (
      latestOrder &&
      (
        (revision != null && latestOrder.revision != null && revision < latestOrder.revision) ||
        (
          revision != null &&
          latestOrder.revision != null &&
          revision === latestOrder.revision &&
          latestOrder.final &&
          !final
        )
      )
    ) {
      return true
    }
    if (
      latestOrder &&
      latestOrder.interactionId &&
      interactionId &&
      latestOrder.interactionId !== interactionId &&
      activeInteractionId !== interactionId
    ) {
      return true
    }

    let batch = pendingMprFrameBatches.get(scopeKey)
    if (batch && batch.id !== batchId) {
      discardMprFrameBatch(batch)
      batch = undefined
    }
    // Do not mutate frames once the decoder owns this set of bytes.
    if (batch?.prepared) return true
    if (batch && (batch.revision !== revision || batch.interactionId !== interactionId || batch.final !== final ||
      batch.expectedViewportKeys.length !== expectedViewportKeys.length ||
      !batch.expectedViewportKeys.every(key => expectedViewportKeys.includes(key)))) {
      recoverMprFrameBatch(batch)
      return true
    }
    latestMprFrameBatchOrder.set(scopeKey, { id: batchId, interactionId, revision, final })
    if (!batch) {
      const created: PendingMprFrameBatch = {
        id: batchId,
        tabKey,
        scopeKey, phaseKey,
        interactionId,
        revision,
        final,
        expectedViewportKeys,
        entries: new Map(),
        timeout: window.setTimeout(() => recoverMprFrameBatch(created), 8000)
      }
      batch = created
      pendingMprFrameBatches.set(scopeKey, batch)
    }
    batch.entries.set(viewportKey, { payload, imageBinary, extraImageBinaries, viewportKey })
    if (batch.expectedViewportKeys.every((key) => batch?.entries.has(key))) {
      void presentMprFrameBatch(batch)
    }
    return true
  }

  function failMprFrameBatch(payload: Partial<ViewImageResponse>): boolean {
    const batchId = String(payload.mprBatchId ?? '').trim()
    if (!batchId) {
      return false
    }
    if (payload.viewId) {
      const tab = findTabByViewId(payload.viewId)
      if (!tab) return true
      const phase = findFourDPhaseViewportByViewId(tab, payload.viewId)?.phaseKey ?? null
      const batch = pendingMprFrameBatches.get(JSON.stringify([tab.key, phase]))
      if (batch?.id === batchId) recoverMprFrameBatch(batch)
    } else {
      const matches = [...pendingMprFrameBatches.values()].filter(item => item.id === batchId)
      if (matches.length === 1) recoverMprFrameBatch(matches[0])
    }
    return true
  }

  function rememberPetSeriesDisplayInfo(petInfo: PetInfo | null | undefined): void {
    const seriesId = String(petInfo?.seriesId ?? '').trim()
    if (!seriesId || !petInfo?.unitOptions?.length) {
      return
    }
    const previous = petSeriesDisplayStates.get(seriesId)
    petSeriesDisplayStates.set(seriesId, {
      ...(previous ?? {}),
      ...petInfo,
      seriesId,
      unitOptions: petInfo.unitOptions ?? previous?.unitOptions
    })
  }

  options.viewerTabs.value.forEach((item) => {
    if (item.viewType === 'PET' || item.viewType === 'Montage') {
      rememberPetSeriesDisplayInfo(item.petInfo)
    }
  })

  function withRuntimeCornerInfo(
    cornerInfo: CornerInfo,
    transform: ViewTransformInfo | null | undefined,
    row?: number | null,
    col?: number | null,
    includeTransform = true,
    viewId?: string | null
  ): CornerInfo {
    void row
    void col
    return options.withHoverCornerInfo(
      mergeTransformCornerInfoTag(cornerInfo, transform, includeTransform),
      options.getLastHoverSample?.(viewId) ?? null
    )
  }

  function mergePixelRuntimeCornerInfo(
    current: CornerInfo | null | undefined,
    nextWindowLabel: string | null,
    fallback: CornerInfo,
    transform: ViewTransformInfo | null | undefined,
    includeTransform = true
  ): CornerInfo {
    return mergeTransformCornerInfoTag(mergePixelCornerTags(current, nextWindowLabel, fallback), transform, includeTransform)
  }

  function rememberActiveTabKey(tabKey: string): void {
    if (!tabKey) {
      return
    }
    tabActivationHistory = [...tabActivationHistory.filter((key) => key !== tabKey), tabKey]
  }

  function getMostRecentRemainingTabKey(nextTabs: ViewerTabItem[], closingTabKey: string): string {
    const remainingKeys = new Set(nextTabs.map((tab) => tab.key))
    return [...tabActivationHistory]
      .reverse()
      .find((key) => key !== closingTabKey && remainingKeys.has(key)) ?? ''
  }

  watch(
    () => options.activeTabKey.value,
    (tabKey) => {
      rememberActiveTabKey(tabKey)
    },
    { immediate: true }
  )

  function viewMessage(zh: string, en: string): string {
    return locale.value === 'zh-CN' ? zh : en
  }

  function getBackendStatusCode(error: unknown): number | null {
    const status = (error as { response?: { status?: unknown } } | null)?.response?.status
    return typeof status === 'number' ? status : null
  }

  function isSeriesMissingError(error: unknown): boolean {
    const detail = resolveBackendErrorDetail(error).toLowerCase()
    return getBackendStatusCode(error) === 404 || detail.includes('seriesid not found')
  }

  function hasBackendViewForTab(tab: ViewerTabItem | null | undefined): boolean {
    return Boolean(tab && getTabViewIds(tab).length)
  }

  function closeIncompleteTab(tabKey: string): void {
    const tab = options.viewerTabs.value.find((item) => item.key === tabKey)
    if (!tab || hasBackendViewForTab(tab)) {
      return
    }
    closeTab(tabKey)
  }

  function notifySourceChanged(...seriesIds: string[]): void {
    options.message.value = changedSeriesMessage(locale.value)
    options.onBackgroundRenderError?.(options.message.value, seriesIds)
  }

  function handleOpenSeriesViewFailure(error: unknown, seriesId: string, viewType: ViewType, tabKey: string): void {
    const detail = resolveBackendErrorDetail(error)
    const guardedViewType = viewType === 'MPR' || viewType === '3D' || viewType === '4D' ? viewType : null
    if (guardedViewType && options.viewerTabs.value.some((item) => item.key === tabKey)) {
      closeTab(tabKey)
    } else {
      closeIncompleteTab(tabKey)
    }
    if (isChangedSeries(error)) {
      notifySourceChanged(seriesId)
      return
    }
    if (isSeriesMissingError(error)) {
      removeSeries(seriesId)
      options.message.value = viewMessage(
        '当前序列已失效，请重新上传 DICOM 或重新加载示例影像。',
        'The current series is no longer available. Upload DICOM files again or reload the sample images.'
      )
      if (guardedViewType) {
        options.onViewUnavailable?.({
          viewType: guardedViewType,
          blockedCode: 'series-not-found',
          detail: options.message.value
        })
      }
      return
    }
    options.message.value = detail
      ? viewMessage(`${viewType} 视图打开失败：${detail}`, `${viewType} view failed to open: ${detail}`)
      : viewMessage(`${viewType} 视图打开失败。`, `${viewType} view failed to open.`)
    if (guardedViewType) {
      options.onViewUnavailable?.({
        viewType: guardedViewType,
        blockedCode: 'view-open-failed',
        detail
      })
    }
  }

  function revokeObjectUrlIfNeeded(imageSrc: string | null | undefined): void {
    imageUrlRegistry.revoke(imageSrc)
  }

  async function cloneLayoutImageSrc(imageSrc: string | null | undefined): Promise<{ imageSrc: string | null; ownsImageSrc: boolean }> {
    return imageUrlRegistry.clone(imageSrc)
  }

  function revokeLayoutSlotImages(slots: ViewerTabItem['layoutSlots']): void {
    imageUrlRegistry.revokeMany(getOwnedLayoutSlotImageSrcs(slots))
  }

  function getLayoutSlotViewIds(tab: ViewerTabItem): string[] {
    return (tab.layoutSlots ?? [])
      .map((slot) => slot.viewId ?? '')
      .filter((viewId): viewId is string => Boolean(viewId))
  }

  function getTabViewIds(tab: ViewerTabItem): string[] {
    const ids = [
      tab.viewId,
      ...Object.values(tab.compareViewIds ?? {}),
      ...Object.values(tab.fusionViewIds ?? {}),
      ...Object.values(tab.viewportViewIds ?? {}),
      ...getFourDPhaseBackendViewIds(tab),
      ...getLayoutSlotViewIds(tab)
    ]
    return [...new Set(ids.filter((id): id is string => Boolean(id)))]
  }

  function releaseDiscardedLayoutSlotViews(
    previousSlots: ViewerLayoutSlot[] | null | undefined,
    nextSlots: ViewerLayoutSlot[] | null | undefined
  ): void {
    const nextViewIds = new Set(
      (nextSlots ?? [])
        .map((slot) => slot.viewId ?? '')
        .filter((viewId): viewId is string => Boolean(viewId))
    )
    const discardedViewIds = (previousSlots ?? [])
      .map((slot) => slot.viewId ?? '')
      .filter((viewId): viewId is string => Boolean(viewId) && !nextViewIds.has(viewId))
    if (discardedViewIds.length) {
      releaseBackendViews(discardedViewIds)
    }
  }

  function revokeTabImages(tab: ViewerTabItem): void {
    revokeObjectUrlIfNeeded(tab.imageSrc)
    Object.values(tab.compareImages ?? {}).forEach(revokeObjectUrlIfNeeded)
    Object.values(tab.fusionImages ?? {}).forEach(revokeObjectUrlIfNeeded)
    Object.values(tab.fusionLayerImages ?? {}).forEach((layerImages) => {
      revokeObjectUrlIfNeeded(layerImages?.pet)
    })
    Object.values(tab.viewportImages ?? {}).forEach(revokeObjectUrlIfNeeded)
    Object.values(tab.fourDPhaseCache ?? {}).forEach((phaseCache) => {
      Object.values(phaseCache.viewportImages ?? {}).forEach(revokeObjectUrlIfNeeded)
    })
  }

  function transferTabRenderResourcesToLayout(tab: ViewerTabItem, layoutSlots: ViewerLayoutSlot[]): void {
    const retainedViewIds = new Set(
      layoutSlots
        .map((slot) => slot.viewId ?? '')
        .filter((viewId): viewId is string => Boolean(viewId))
    )
    releaseBackendViews(getTabViewIds(tab).filter((id) => !retainedViewIds.has(id)))
    revokeTabImages(tab)
  }

  function getSeriesLayoutSliceLabel(series: FolderSeriesItem): string {
    const instanceCount = Number(series.instanceCount)
    return Number.isFinite(instanceCount) && instanceCount > 0 ? `1 / ${instanceCount}` : ''
  }

  function getFirstLayoutViewportKey(tab: ViewerTabItem): string {
    return tab.layoutSlots?.find((slot) => slot.viewId)?.id ?? tab.layoutSlots?.[0]?.id ?? 'layout'
  }

  function isLayoutStackSlot(slot: ViewerLayoutSlot): boolean {
    return Boolean(
      slot.seriesId &&
        (
          slot.viewType === 'Stack' ||
          slot.viewType === 'PET' ||
          slot.sourceViewType === 'Stack' ||
          slot.sourceViewType === 'PET' ||
          slot.sourceViewType === 'CompareStack'
        )
    )
  }

  function isLayoutVolumeSlot(slot: ViewerLayoutSlot): boolean {
    return Boolean(slot.seriesId && (slot.viewType === '3D' || slot.sourceViewType === '3D'))
  }

  async function createLayoutSlotView(slot: ViewerLayoutSlot, forceNewView: boolean): Promise<ViewerLayoutSlot> {
    const isStackSlot = isLayoutStackSlot(slot)
    const isVolumeSlot = isLayoutVolumeSlot(slot)
    if ((!isStackSlot && !isVolumeSlot) || !slot.seriesId) {
      return {
        ...slot,
        viewId: null
      }
    }

    if (!forceNewView && slot.viewId) {
      return slot
    }

    const series = options.seriesList.value.find((item) => item.seriesId === slot.seriesId)
    const isPetSlot = !isVolumeSlot && isPetSeries(series)
    const data = await createOwnedView({
      seriesId: slot.seriesId,
      viewType: isVolumeSlot ? '3D' : isPetSlot ? 'PET' : 'Stack'
    })
    if (isVolumeSlot) {
      return {
        ...slot,
        seriesModality: series?.modality,
        viewType: '3D',
        sourceViewType: '3D',
        viewportKey: slot.viewportKey ?? 'volume',
        viewId: data.viewId
      }
    }

    const pseudocolorPreset = normalizePseudocolorPresetKey(
      slot.pseudocolorPreset ??
      (isPetSlot ? defaultPetPseudocolorKey.value : defaultCtPseudocolorKey.value)
    )
    return {
      ...slot,
      seriesModality: series?.modality,
      viewType: isPetSlot ? 'PET' : 'Stack',
      sourceViewType: isPetSlot ? 'PET' : slot.sourceViewType ?? 'Stack',
      viewportKey: slot.viewportKey ?? 'single',
      viewId: data.viewId,
      pseudocolorPreset,
      transformState: slot.transformState ?? createDefaultTransformInfo()
    }
  }

  async function hydrateLayoutSlots(slots: ViewerLayoutSlot[]): Promise<ViewerLayoutSlot[]> {
    const revision = ownerRevision
    const results = await Promise.allSettled(slots.map(slot => createLayoutSlotView(slot, false)))
    checkOwner(revision)
    const created = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    const failure = results.find(result => result.status === 'rejected')
    if (failure?.status === 'rejected') {
      releaseDiscardedLayoutSlotViews(created, slots)
      throw failure.reason
    }
    return created
  }

  function configureLayoutSlot(slot: ViewerLayoutSlot, initial: boolean): Promise<boolean> | undefined {
    const viewId = slot.viewId
    if (!viewId || !isLayoutStackSlot(slot)) return
    const pet = slot.viewType === 'PET' || slot.sourceViewType === 'PET'
    const preset = normalizePseudocolorPresetKey(
      slot.pseudocolorPreset ?? (pet ? defaultPetPseudocolorKey.value : defaultCtPseudocolorKey.value)
    )
    const configure = () => emitViewOperationWithAck({
      viewId,
      pseudocolorPreset: preset,
      ...(initial ? initialSliceTransport() : {}),
      ...(pet ? {
        opType: VIEW_OPERATION_TYPES.petConfig,
        petWindowMin: slot.petInfo?.petWindowMin ?? undefined,
        petWindowMax: slot.petInfo?.petWindowMax ?? undefined,
        petUnit: slot.petInfo?.petUnit
      } : { opType: VIEW_OPERATION_TYPES.pseudocolor })
    })
    return initial ? bindInitialPane(viewId, preset, pet, configure) : configure()
  }

  function findTab(seriesId: string, viewType?: ViewType): ViewerTabItem | undefined {
    return options.viewerTabs.value.find((item) =>
      viewType ? item.seriesId === seriesId && item.viewType === viewType : item.seriesId === seriesId
    )
  }

  function initialSliceTransport(): Pick<ViewOperationPayload, 'sliceProtocol'> {
    return imagingModeController.isClientSliceModeActive() ? { sliceProtocol: 'slice-v1' } : {}
  }

  async function emitInitialPseudocolorOperation(
    viewId: string, preset: string, transport: Pick<ViewOperationPayload, 'sliceProtocol'> = {}
  ): Promise<boolean> {
    const normalizedPreset = normalizePseudocolorPresetKey(preset)
    if (!viewId || normalizedPreset === DEFAULT_PSEUDOCOLOR_PRESET) {
      return true
    }
    return emitViewOperationWithAck({
      viewId,
      opType: VIEW_OPERATION_TYPES.pseudocolor,
      pseudocolorPreset: normalizedPreset,
      ...transport
    })
  }

  async function emitInitialPetConfigOperation(
    viewId: string,
    preset: string,
    petInfo?: PetInfo | null,
    transport: Pick<ViewOperationPayload, 'sliceProtocol'> = {}
  ): Promise<boolean> {
    const normalizedPreset = normalizePseudocolorPresetKey(preset)
    if (!viewId) {
      return true
    }
    return emitViewOperationWithAck({
      viewId,
      opType: VIEW_OPERATION_TYPES.petConfig,
      pseudocolorPreset: normalizedPreset,
      ...transport,
      ...(petInfo?.petUnit ? { petUnit: petInfo.petUnit } : {}),
      ...(Number.isFinite(petInfo?.petWindowMin) ? { petWindowMin: Number(petInfo?.petWindowMin) } : {}),
      ...(Number.isFinite(petInfo?.petWindowMax) ? { petWindowMax: Number(petInfo?.petWindowMax) } : {}),
      ...(Number.isFinite(petInfo?.controlWindowMax)
        ? { petControlWindowMax: Number(petInfo?.controlWindowMax) }
        : {})
    })
  }

  function findSharedPetDisplayInfo(seriesId: string): PetInfo | null {
    const remembered = petSeriesDisplayStates.get(seriesId)
    if (remembered) {
      return remembered
    }
    const matchingTabs = options.viewerTabs.value.filter(
      (item) => item.seriesId === seriesId && (item.viewType === 'PET' || item.viewType === 'Montage')
    )
    const activeMatch = matchingTabs.find((item) => item.key === options.activeTabKey.value && item.petInfo?.unitOptions?.length)
    const sharedInfo = activeMatch?.petInfo ?? matchingTabs.find((item) => item.petInfo?.unitOptions?.length)?.petInfo ?? null
    rememberPetSeriesDisplayInfo(sharedInfo)
    return sharedInfo
  }

  async function loadMontageDisplayConfig(
    seriesId: string,
    version: string | undefined,
    signal: AbortSignal,
    petUnit?: string | null
  ): Promise<{ windowInfo: WindowLevelInfo; petInfo: PetInfo | null }> {
    const workspaceId = getWorkspaceId()
    const params = new URLSearchParams({ seriesId, workspaceId })
    const sourceRevision = options.seriesList.value.find(series => series.seriesId === seriesId)?.sourceRevision
    if (sourceRevision) params.set('sourceRevision', sourceRevision)
    if (petUnit) {
      params.set('petUnit', petUnit)
    }
    const response = await fetch(
      resolveBackendAssetUrl(`/api/v1/dicom/montage/display-config?${params.toString()}`),
      { headers: workspaceHeaders(workspaceId), cache: 'no-store', signal }
    )
    if (!response.ok) {
      let detail = ''
      try {
        const errorPayload = await response.json() as { detail?: unknown }
        detail = typeof errorPayload.detail === 'string' ? errorPayload.detail.trim() : ''
      } catch {
        // Use the localized fallback for an unreadable proxy response.
      }
      throw new Error(detail || viewMessage('平铺显示配置加载失败。', 'Failed to load montage display configuration.'))
    }
    const payload = await response.json() as MontageDisplayConfigPayload
    if (version && !response.headers.has('X-DicomVision-Data-Version')) {
      throw new Error(viewMessage(
        '未收到原片版本。请更新服务或检查代理设置，再重新打开平铺。',
        'Source version unavailable. Update the server or check the proxy settings, then reopen the montage.'
      ))
    }
    if (payload.seriesId !== seriesId || !matchesMontageSource(response, version)) {
      throw new Error(viewMessage('无法核对原片。请刷新序列并重新打开平铺。', 'Cannot verify source images. Refresh the series and reopen the montage.'))
    }
    const ww = Number(payload.windowInfo?.ww)
    const wl = Number(payload.windowInfo?.wl)
    if (!Number.isFinite(ww) || ww <= 0 || !Number.isFinite(wl)) {
      throw new Error(viewMessage('后端返回了无效的平铺显示范围。', 'The backend returned an invalid montage display range.'))
    }
    return {
      windowInfo: payload.sourceVoiLut ? { ww, wl, sourceVoiLut: true } : { ww, wl },
      petInfo: payload.petInfo
        ? normalizePetInfoPayload(payload.petInfo, createDefaultPetInfo(seriesId))
        : null
    }
  }

  function findTabByViewId(viewId: string): ViewerTabItem | undefined {
    return options.viewerTabs.value.find(
      (item) =>
        item.viewId === viewId ||
        Object.values(item.compareViewIds ?? {}).includes(viewId) ||
        Object.values(item.fusionViewIds ?? {}).includes(viewId) ||
        Object.values(item.viewportViewIds ?? {}).includes(viewId) ||
        getLayoutSlotViewIds(item).includes(viewId) ||
        Boolean(findFourDPhaseViewportByViewId(item, viewId))
    )
  }

  function ensureTab(seriesId: string, viewType: ViewType, tagSource?: FolderSeriesItem | null): string {
    const existingTab = findTab(seriesId, viewType)
    if (existingTab) {
      options.activeTabKey.value = existingTab.key
      return existingTab.key
    }

    const series = tagSource ?? options.seriesList.value.find((item) => item.seriesId === seriesId)
    if (!series) {
      return ''
    }

    const tab = createTab(series, viewType)
    options.viewerTabs.value = [...options.viewerTabs.value, tab]
    options.activeTabKey.value = tab.key
    return tab.key
  }

  function resolveDerivedViewInitialPseudocolorPreset(
    seriesId: string,
    series: FolderSeriesItem | null
  ): string {
    const petSeries = isPetSeries(series)
    const twoDimensionalViewType: ViewType = petSeries ? 'PET' : 'Stack'
    const matchingTabs = options.viewerTabs.value.filter(
      (item) => item.seriesId === seriesId && item.viewType === twoDimensionalViewType
    )
    const sourceTab = matchingTabs.find((item) => item.key === options.activeTabKey.value) ?? matchingTabs[0]
    return normalizePseudocolorPresetKey(
      sourceTab?.pseudocolorPreset ??
      (petSeries ? defaultPetPseudocolorKey.value : defaultCtPseudocolorKey.value)
    )
  }

  function createInlineLayoutTabKey(tab: ViewerTabItem): string {
    if (tab.viewType === 'Layout') {
      return tab.key
    }

    const baseKey = `${tab.key}::Layout`
    if (!options.viewerTabs.value.some((item) => item.key === baseKey)) {
      return baseKey
    }

    let suffix = 2
    let candidateKey = `${baseKey}::${suffix}`
    while (options.viewerTabs.value.some((item) => item.key === candidateKey)) {
      suffix += 1
      candidateKey = `${baseKey}::${suffix}`
    }
    return candidateKey
  }

  async function loadTagTab(tabKey: string, index: number, source?: PresentedTagSource | null, manual = false): Promise<void> {
    const tab = options.viewerTabs.value.find((item) => item.key === tabKey)
    if (!tab || tab.viewType !== 'Tag') {
      return
    }

    const request = tagRequestGuard.start(tabKey)
    // A previously painted image and an updated series list can coexist. Pin
    // the image (or the last confirmed tag read), not the latest list entry.
    const expected = source?.dataVersion ?? tab.tagDataVersion
    const sameVersion = expected === tab.tagDataVersion
    const sop = source?.sopInstanceUid ?? (sameVersion && tab.tagIndex === index ? tab.tagSopInstanceUid : null)
    const total = source?.total ?? (sameVersion && tab.tagSourceStatus === 'verified' ? tab.tagTotal : undefined)
    const owner = { origin: getBackendOrigin(), workspace: getWorkspaceId() }
    const current = () => !disposed && tagRequestGuard.isCurrent(tabKey, request.token)
    let problem: 'changed' | 'unsupported' | undefined
    const stop = () => {
      if (!current()) return
      tagRequestGuard.cancel(tabKey)
      options.viewerTabs.value = options.viewerTabs.value.map(item => item.key === tabKey
        ? { ...item, tagItems: [], tagIsLoading: false, tagDataVersion: null, tagSourceStatus: 'changed',
            tagLoadError: viewMessage('工作区已更换，请重新打开原片。', 'Workspace changed. Reopen the source images.') }
        : item)
    }
    const unbindWorkspace = onWorkspaceIdRotation(stop)
    const unbindOrigin = onApiBaseURLChange(stop)

    options.viewerTabs.value = options.viewerTabs.value.map((item) =>
      item.key === tabKey
        ? {
            ...item,
            tagIsLoading: true,
            tagLoadError: null
          }
        : item
    )

    try {
      const { postApi } = await loadTypedApi()
      if (!current()) return
      const data = await postApi(
        'GetDicomTagsApiV1DicomTagsPost',
        {
          seriesId: tab.seriesId,
          ...(expected && { expectedDataVersion: expected }),
          index
        },
        pinWorkspaceRequest(owner, request.signal)
      )
      if (!current()) return
      if (data.seriesId !== tab.seriesId || data.index !== index || !Number.isSafeInteger(index) ||
          index < 0 || !Number.isSafeInteger(data.total) || data.total <= index) {
        throw new Error('Unexpected tag source')
      }
      const verified = isVolumeDataVersion(data.dataVersion)
      if ((data.dataVersion !== undefined && (!verified || (expected && data.dataVersion !== expected))) ||
          (sop && data.sopInstanceUid !== sop) || (total !== undefined && data.total !== total)) {
        problem = 'changed'
        throw new Error('Tag source changed')
      }
      if (!verified && (!validDicomUid(sop) || tab.tagVersionRequired || tab.tagSourceStatus === 'verified')) {
        problem = 'unsupported'
        throw new Error('Unconfirmed tag source')
      }

      options.viewerTabs.value = options.viewerTabs.value.map((item) =>
        item.key === tabKey
          ? {
              ...item,
              tagIndex: data.index,
              tagSelectedIndex: manual ? data.index : sameVersion ? tab.tagSelectedIndex : undefined,
              tagDataVersion: data.dataVersion ?? expected ?? null,
              tagVersionRequired: verified,
              tagSourceStatus: verified ? 'verified' : 'unverified',
              tagTotal: data.total,
              tagItems: (data.items ?? []) as DicomTagItem[],
              tagFilePath: data.filePath ?? null,
              tagSopInstanceUid: data.sopInstanceUid ?? null,
              tagInstanceNumber: data.instanceNumber ?? null,
              tagIsLoading: false,
              tagLoadError: null
            }
          : item
      )
      tagRequestGuard.finish(tabKey, request.token)
      if (options.activeTabKey.value === tabKey) options.message.value = ''
    } catch (error) {
      if (!current()) return
      if ((error as { response?: { status?: number } })?.response?.status === 409) problem = 'changed'
      const fallbackMessage = problem === 'unsupported'
        ? viewMessage('服务无法核对标签来源，请升级服务后重开原片。', 'Tag source unavailable. Update the server and reopen the images.')
        : problem === 'changed'
          ? viewMessage('DICOM 标签加载失败，来源已更改。请核对并重新打开原片。', 'Failed to load DICOM tags. The source changed. Check and reopen the images.')
          : viewMessage('DICOM 标签加载失败，请重新选择序列内实例。', 'Failed to load DICOM tags. Select a series item to try again.')

      options.viewerTabs.value = options.viewerTabs.value.map((item) =>
        item.key === tabKey
          ? {
              ...item,
              tagIsLoading: false,
              tagSourceStatus: problem ?? item.tagSourceStatus,
              tagLoadError: fallbackMessage
            }
          : item
      )
      tagRequestGuard.finish(tabKey, request.token)
      if (options.activeTabKey.value === tabKey) options.message.value = fallbackMessage
      console.error(viewerDiagnostic('Failed to load DICOM tags.', error))
    } finally {
      unbindOrigin()
      unbindWorkspace()
    }
  }

  async function setTagTabIndex(tabKey: string, index: number): Promise<void> {
    const tab = options.viewerTabs.value.find((item) => item.key === tabKey)
    if (!tab || tab.viewType !== 'Tag' || tab.tagSourceStatus === 'unverified' ||
        (tab.tagSourceStatus === 'changed' && !tab.tagDataVersion)) {
      return
    }

    const total = Math.max(1, tab.tagTotal ?? 1)
    const nextIndex = Math.max(0, Math.min(index, total - 1))
    await loadTagTab(tabKey, nextIndex, null, true)
  }

  function getCreateViewTypeForViewport(viewportKey: MprViewportKey): BackendCreateViewType {
    if (viewportKey === 'mpr-cor') {
      return 'COR'
    }
    if (viewportKey === 'mpr-sag') {
      return 'SAG'
    }
    return 'AX'
  }

  function checkOwner(revision: number): void {
    if (ownerRevision !== revision) throw new Error('workspace-changed')
  }

  // A completed import can change the registration while the browser still
  // shows the earlier row (for example if the HTTP response was lost).
  function selectedDataVersion(seriesId: string) {
    return options.seriesList.value.find(series => series.seriesId === seriesId)?.dataVersion
  }

  async function createOwnedView(payload: ViewCreateRequest) {
    const revision = ownerRevision
    const expectedDataVersion = selectedDataVersion(payload.seriesId)
    const { postApi } = await loadTypedApi()
    checkOwner(revision)
    const result = await postApi('CreateViewApiV1ViewCreatePost',
      expectedDataVersion ? { ...payload, expectedDataVersion } : payload)
    checkOwner(revision)
    return result
  }

  async function createPaneViewIds<K extends string>(
    keys: readonly K[],
    create: (key: K) => Promise<{ viewId: string }>,
    release: (ids: string[]) => void = releaseBackendViews
  ): Promise<Record<K, string>> {
    const revision = ownerRevision
    const results = await Promise.allSettled(keys.map(async key => [key, (await create(key)).viewId] as const))
    if (release === releaseBackendViews) checkOwner(revision)
    const entries = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    const failed = results.find(result => result.status === 'rejected')
    const ids = entries.map(([, id]) => id)
    if (failed || ids.some(id => !id) || new Set(ids).size !== keys.length) {
      release(ids)
      if (failed?.status === 'rejected') throw failed.reason
      throw new Error('Invalid pane identifiers.')
    }
    return Object.fromEntries(entries) as Record<K, string>
  }

  async function createMprViewportViews(seriesId: string, viewGroupKey?: string,
    phaseBinding?: { fourDSourceSeriesId: string; expectedStablePhaseKey: string }): Promise<Record<MprViewportKey, string>> {
    return createPaneViewIds(MPR_VIEWPORT_KEYS, viewportKey => createOwnedView({
      seriesId,
      viewType: getCreateViewTypeForViewport(viewportKey),
      ...phaseBinding,
      ...(viewGroupKey ? { viewGroupKey } : {})
    }))
  }

  async function createCompareStackViewIds(sourceSeriesId: string, targetSeriesId: string): Promise<Record<CompareStackPaneKey, string>> {
    return createPaneViewIds(COMPARE_STACK_PANE_KEYS, paneKey => {
      const seriesId = paneKey === COMPARE_STACK_SOURCE_PANE_KEY ? sourceSeriesId : targetSeriesId
      const series = options.seriesList.value.find(item => item.seriesId === seriesId)
      return createOwnedView({ seriesId, viewType: isPetSeries(series) ? 'PET' : 'Stack' })
    })
  }

  function getCreateViewTypeForFusionPane(paneKey: FusionPaneKey): BackendCreateViewType {
    if (paneKey === FUSION_CT_AXIAL_PANE_KEY) {
      return 'FusionCTAxial'
    }
    if (paneKey === FUSION_PET_AXIAL_PANE_KEY) {
      return 'FusionPETAxial'
    }
    if (paneKey === FUSION_PET_CORONAL_MIP_PANE_KEY) {
      return 'FusionPETCoronalMip'
    }
    return 'FusionOverlayAxial'
  }

  async function createFusionViewIds(
    ctSeriesId: string,
    petSeriesId: string,
    viewGroupKey: string,
    owner: { origin: string; workspace: string },
    release: (ids: string[]) => void
  ): Promise<Record<FusionPaneKey, string>> {
    const expectedDataVersion = selectedDataVersion(ctSeriesId)
    const expectedSecondaryDataVersion = selectedDataVersion(petSeriesId)
    const { postApi } = await loadTypedApi()
    return createPaneViewIds(FUSION_PANE_KEYS, paneKey => postApi('CreateViewApiV1ViewCreatePost', {
      seriesId: ctSeriesId,
      secondarySeriesId: petSeriesId,
      ...(expectedDataVersion && { expectedDataVersion }),
      ...(expectedSecondaryDataVersion && { expectedSecondaryDataVersion }),
      viewType: getCreateViewTypeForFusionPane(paneKey),
      fusionPaneRole: paneKey,
      viewGroupKey
    }, pinWorkspaceRequest(owner)), release)
  }

  function getFourDMprStateSourceViewId(tab: ViewerTabItem): string {
    const activeViewport = isMprViewportKey(options.activeViewportKey.value) ? options.activeViewportKey.value : 'mpr-ax'
    return tab.viewportViewIds?.[activeViewport] || MPR_VIEWPORT_KEYS.map((viewportKey) => tab.viewportViewIds?.[viewportKey] ?? '').find(Boolean) || ''
  }

  function resolveFourDMprStateSyncTargetViewId(
    viewIds: Partial<Record<MprViewportKey, string>>,
    sourceViewId: string
  ): string {
    const targetViewId = viewIds['mpr-ax'] || MPR_VIEWPORT_KEYS.map((viewportKey) => viewIds[viewportKey] ?? '').find(Boolean) || ''
    if (!targetViewId || !sourceViewId || Object.values(viewIds).includes(sourceViewId)) {
      return ''
    }
    return targetViewId
  }

  async function syncFourDPhase(
    tabKey: string, phaseKey: string,
    viewIds: Partial<Record<MprViewportKey, string>>,
    sourceViewId: string,
    foreground = false
  ): Promise<boolean> {
    const targetViewId = resolveFourDMprStateSyncTargetViewId(viewIds, sourceViewId)
    if (!targetViewId) {
      return true
    }
    const cache = options.viewerTabs.value.find(tab => tab.key === tabKey)?.fourDPhaseCache?.[phaseKey]
    const generation = cache?.pendingMprSync
    const session = fourDSession(tabKey)
    const key = JSON.stringify([phaseKey, sourceViewId, ...MPR_VIEWPORT_KEYS.map(k => viewIds[k]), generation])
    let job = session.syncs.get(key)
    if (!job) {
      const interactionId = `phase-sync-${++fourDSyncSequence}`
      const stillCurrent = () => session.current() && session.syncs.get(key)?.interactionId === interactionId
      const result = confirmFourDPhase(stillCurrent, tabKey, phaseKey, viewIds, sourceViewId, targetViewId, generation, interactionId)
        .finally(() => { if (stillCurrent()) session.syncs.delete(key) })
      job = { result, interactionId, background: false }
      session.syncs.set(key, job)
    }
    if (!foreground) {
      job.background = true
      return job.result
    }
    // Leaving the phase cancels this selection, not a preload waiting for the same three frames.
    const shared = job
    let cancel!: () => void
    const cancelled = new Promise<boolean>(resolve => {
      cancel = () => {
        if (!shared.background) {
          if (session.syncs.get(key) === shared) session.syncs.delete(key)
          fourDPhaseRenderTracker.cancelSync(tabKey, phaseKey, shared.interactionId)
        }
        resolve(false)
      }
    })
    session.foreground = { phaseKey, cancel }
    try {
      return await Promise.race([shared.result, cancelled])
    } finally {
      if (session.foreground?.cancel === cancel) session.foreground = undefined
    }
  }

  async function confirmFourDPhase(
    stillCurrent: () => boolean, tabKey: string, phaseKey: string, viewIds: Partial<PhaseViews>,
    sourceViewId: string, targetViewId: string, generation: number | undefined, interactionId: string
  ): Promise<boolean> {
    const rendered = fourDPhaseRenderTracker.waitForRender(tabKey, phaseKey, viewIds, 10000, interactionId)
    try {
      if (!await emitViewOperationWithAck({
        viewId: targetViewId, opType: VIEW_OPERATION_TYPES.mprStateSync, sourceViewId, interactionId
      }) || !await rendered) return false
    } finally {
      fourDPhaseRenderTracker.cancelSync(tabKey, phaseKey, interactionId)
    }
    const tab = options.viewerTabs.value.find(item => item.key === tabKey)
    const current = tab?.fourDPhaseCache?.[phaseKey]
    if (!stillCurrent() || !tab || !current || current.pendingMprSync !== generation ||
        !MPR_VIEWPORT_KEYS.every(key => tab.fourDPhaseViewIds?.[phaseKey]?.[key] === viewIds[key]) ||
        !hasCompleteMprViewportImages(current.viewportImages)) return false
    options.viewerTabs.value = options.viewerTabs.value.map(item => item !== tab ? item : {
      ...item, fourDPhaseCache: { ...item.fourDPhaseCache, [phaseKey]: { ...current, pendingMprSync: undefined, status: 'ready' } }
    })
    return true
  }

  function bindMprViewIds(viewIds: Partial<Record<MprViewportKey, string>>, render = true): void {
    Object.values(viewIds).forEach((viewId) => {
      if (viewId) {
        if (render) {
          bindView(viewId)
        } else {
          bindViewSilently(viewId)
        }
      }
    })
  }

  function forgetInitialBinding(viewId: string): void {
    initialViewBindings.get(viewId)?.resume?.()
    initialViewBindings.delete(viewId)
  }

  function waitForOpeningReconnect(owner: InitialViewBinding): Promise<void> {
    return new Promise(resolve => {
      const resume = () => {
        window.clearTimeout(timer)
        owner.resume = undefined
        resolve()
      }
      const timer = window.setTimeout(resume, INITIAL_CONFIG_RECONNECT_TIMEOUT_MS)
      owner.resume = resume
    })
  }

  function bindInitialView(viewId: string, configure?: () => Promise<boolean | void>): Promise<boolean> {
    forgetInitialBinding(viewId)
    const current = (): boolean => initialViewBindings.get(viewId)?.ack === ack
    const target = configure ? getSocket() : null
    const numeric = imagingModeController.isClientSliceModeActive()
    const binding = bindInitialViewWithAck(viewId, current)
    // A resize from the mounted pane also waits for its initial display
    // settings. Sending those after sizing would cause another full frame.
    const ack: Promise<boolean> = configure && target ? binding.then(async subscribed => {
      const owner = initialViewBindings.get(viewId)
      if (!owner || !current()) return false
      const live = () => current() && getSocket() === target && target.connected &&
        imagingModeController.isClientSliceModeActive() === numeric
      if (!target.connected) await waitForOpeningReconnect(owner)
      if (!live()) return false
      const session = target.id, engine = target.io.engine
      const accepted = await configure()
      // A disconnect can discard an in-flight operation before the server
      // applied it. Replay once on the next session, never on a mere lost ACK.
      if (accepted === false && current() && target === getSocket() &&
          (!target.connected || target.id !== session || target.io.engine !== engine)) {
        if (!target.connected) await waitForOpeningReconnect(owner)
        if (live() && isBlankStackPane(findTabByViewId(viewId), viewId)) await configure()
      }
      return subscribed
    }) : binding
    initialViewBindings.set(viewId, { ack })
    return ack
  }

  async function bindInitialViews(viewIds: string[]): Promise<void> {
    await Promise.all(viewIds.filter(Boolean).map(viewId => bindInitialView(viewId)))
  }

  async function bindMprViewIdsSilentlyWithAck(viewIds: Partial<Record<MprViewportKey, string>>): Promise<void> {
    await Promise.all(
      Object.values(viewIds).map(async (viewId) => {
        if (viewId) {
          await bindViewSilentlyWithAck(viewId)
        }
      })
    )
  }

  function getTabViewportPseudocolorPreset(tab: ViewerTabItem, viewportKey: MprViewportKey): string {
    return normalizePseudocolorPresetKey(tab.viewportPseudocolorPresets?.[viewportKey] ?? tab.pseudocolorPreset)
  }

  function getTabComparePseudocolorPreset(tab: ViewerTabItem, viewportKey: CompareStackPaneKey): string {
    return normalizePseudocolorPresetKey(tab.comparePseudocolorPresets?.[viewportKey] ?? tab.pseudocolorPreset)
  }

  async function emitMprPseudocolorOperations(
    viewIds: Partial<Record<MprViewportKey, string>>,
    tab: ViewerTabItem
  ): Promise<void> {
    const entries = Object.entries(viewIds) as [MprViewportKey, string][]
    await Promise.all(
      entries.map(async ([viewportKey, viewId]) => {
        if (!viewId) {
          return
        }
        await emitViewOperationWithAck({
          viewId,
          opType: VIEW_OPERATION_TYPES.pseudocolor,
          pseudocolorPreset: getTabViewportPseudocolorPreset(tab, viewportKey)
        })
      })
    )
  }

  function createComparePseudocolorPresetMap(
    preset: string,
    modalities?: Partial<Record<CompareStackPaneKey, string>>
  ): Record<CompareStackPaneKey, string> {
    const normalizedPreset = normalizePseudocolorPresetKey(preset)
    return createComparePaneRecord((paneKey) => {
      const modality = String(modalities?.[paneKey] ?? '').trim().toUpperCase()
      return modality === 'PT' || modality === 'PET'
        ? normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value)
        : normalizedPreset
    })
  }

  function bindInitialPane(viewId: string, preset: string, pet: boolean, configure: () => Promise<boolean>): Promise<boolean> {
    // Only a fresh non-PET view is known to start in bw. A PET pane may
    // need an explicit reset even when the requested preset is grayscale.
    const needsPreset = pet || preset !== DEFAULT_PSEUDOCOLOR_PRESET
    if (needsPreset) initialPanePresets.set(viewId, preset)
    return bindInitialView(viewId, needsPreset ? configure : undefined)
  }

  async function configureCompareViews(tab: ViewerTabItem, initial = false): Promise<void> {
    const entries = Object.entries(tab.compareViewIds ?? {}) as [CompareStackPaneKey, string][]
    await Promise.all(
      entries.map(async ([viewportKey, viewId]) => {
        if (!viewId) {
          return
        }
        const pseudocolorPreset = getTabComparePseudocolorPreset(tab, viewportKey)
        const configure = () => emitViewOperationWithAck({
          viewId,
          opType: VIEW_OPERATION_TYPES.pseudocolor,
          pseudocolorPreset,
          ...(initial ? initialSliceTransport() : {})
        })
        if (initial) {
          const modality = tab.compareSeriesModalities?.[viewportKey]?.trim().toUpperCase()
          await bindInitialPane(viewId, pseudocolorPreset, modality === 'PT' || modality === 'PET', configure)
        } else {
          initialPanePresets.delete(viewId)
          await configure()
        }
      })
    )
  }

  function resolveCachedViewportSurface(viewportKey: string): HTMLElement | null {
    const cachedElement = options.viewportElements.value[viewportKey] ?? null
    if (!cachedElement?.isConnected) {
      return null
    }
    if (isViewportSurface(cachedElement, viewportKey)) {
      return cachedElement
    }
    return cachedElement.querySelector<HTMLElement>(`[data-active-render-surface][data-viewport-key="${viewportKey}"]`)
  }

  function isViewportSurface(element: HTMLElement | null | undefined, viewportKey: string): boolean {
    return Boolean(element?.dataset.activeRenderSurface && element.dataset.viewportKey === viewportKey)
  }

  function resolveViewportElement(viewportKey: string): HTMLElement | null {
    const cachedSurface = resolveCachedViewportSurface(viewportKey)
    if (cachedSurface) {
      return cachedSurface
    }

    const stage = options.viewerStage.value
    if (stage && isViewportSurface(stage, viewportKey)) {
      return stage
    }

    return (
      stage?.querySelector<HTMLElement>(`[data-active-render-surface][data-viewport-key="${viewportKey}"]`) ??
      stage?.querySelector<HTMLElement>(`[data-viewport-key="${viewportKey}"]`) ??
      null
    )
  }

  function resolveMprViewportElement(viewportKey: MprViewportKey): HTMLElement | null {
    return resolveViewportElement(viewportKey)
  }

  function resolveVolumeViewportElement(): HTMLElement | null {
    return resolveViewportElement('volume')
  }

  function resolveSingleViewportElement(): HTMLElement | null {
    return resolveViewportElement('single') ?? options.viewerStage.value
  }

  function getViewportSize(element: HTMLElement | null = options.viewerStage.value): { width: number; height: number } | null {
    if (!element) {
      return null
    }

    const styles = window.getComputedStyle(element)
    const horizontalPadding = parseFloat(styles.paddingLeft || '0') + parseFloat(styles.paddingRight || '0')
    const verticalPadding = parseFloat(styles.paddingTop || '0') + parseFloat(styles.paddingBottom || '0')
    const rect = element.getBoundingClientRect()
    const width = (rect.width || element.clientWidth) - horizontalPadding
    const height = (rect.height || element.clientHeight) - verticalPadding

    const nextWidth = Math.floor(width)
    const nextHeight = Math.floor(height)
    if (nextWidth <= 0 || nextHeight <= 0) {
      return null
    }

    return { width: nextWidth, height: nextHeight }
  }

  function hasViewSizeChanged(viewId: string, size: { width: number; height: number }): boolean {
    const nextSignature = `${size.width}x${size.height}`
    return viewSizeCache.get(viewId) !== nextSignature
  }

  function rebindOpenViews({ deferVolumes = false } = {}): () => void {
    // Capture ownership at connect. A view opened during WebRTC negotiation
    // already has its own subscription and first resize on this connection.
    const deferred = new Set<string>()
    volumesAwaitingConfig = deferred
    const viewIds = new Set(options.viewerTabs.value.flatMap(getTabViewIds))
    if (deferVolumes) {
      for (const tab of options.viewerTabs.value) {
        if (tab.viewId && (tab.viewType === '3D' || tab.viewType === 'MPR')) deferred.add(tab.viewId)
        for (const slot of tab.layoutSlots ?? []) {
          if (slot.viewId && (slot.viewType === '3D' || slot.sourceViewType === '3D')) deferred.add(slot.viewId)
        }
      }
    }
    for (const id of viewIds) {
      if (deferred.has(id)) continue
      const opening = initialViewBindings.get(id)
      if (opening) {
        opening.rebound = true
        opening.resume?.()
      }
      const pending = viewSizeRequests.get(id)?.pendingStack
      // A reconnect before size acceptance may only subscribe to a still
      // unsized view. It cannot replace recovery for the ensuing first frame.
      if (pending?.timeout !== undefined && !pending.retried) {
        const attempt: NonNullable<typeof pending.reconnectAttempt> = {
          deadline: performance.now() + FIRST_STACK_FRAME_TIMEOUT_MS
        }
        pending.reconnectAttempt = attempt
        attempt.acknowledgement = bindView(id, VIEWER_IMAGE_TRANSPORT_FORMAT, 'always', sync => {
          // Preserve the original deadline for a shared or unconfirmed render.
          if (viewSizeRequests.get(id)?.pendingStack !== pending || pending.reconnectAttempt !== attempt ||
              pending.retryOnActivation) return
          const tab = findTabByViewId(id)
          if (tab?.key === options.activeTabKey.value && isBlankStackPane(tab, id) && !getSliceViewport(id)) {
            if (sync) attempt.sync = sync
            else pending.reconnectAttempt = undefined
          }
        })
      } else if ((opening || pending) && !imagingModeController.isClientSliceModeActive()) {
        bindView(id, VIEWER_IMAGE_TRANSPORT_FORMAT, 'share-initial')
      } else bindView(id)
    }
    return () => {
      if (volumesAwaitingConfig !== deferred) return
      for (const id of deferred) if (findTabByViewId(id)) bindView(id)
      deferred.clear()
    }
  }

  async function ensureFourDPhaseCornerInfos(
    phaseItems: FourDPhaseItem[],
    fallbackSeriesId?: string | null
  ): Promise<void> {
    const seriesIds = getDistinctFourDPhaseSeriesIds(phaseItems, fallbackSeriesId)
    if (!seriesIds.length) {
      return
    }
    const results = await Promise.allSettled(seriesIds.map(async (seriesId) => options.ensureSeriesCornerInfo(seriesId)))
    results.forEach((result) => {
      if (result.status === 'rejected') {
        console.error(viewerDiagnostic('Failed to load 4D phase corner information.', result.reason))
      }
    })
  }

  async function loadFourDManifest(seriesId: string, throwOnError = false): Promise<FourDPhasesResponse | null> {
    const existingRequest = fourDManifestRequests.get(seriesId)
    if (existingRequest) {
      return existingRequest
    }

    const series = options.seriesList.value.find(item => item.seriesId === seriesId)
    const owner = { origin: getBackendOrigin(), workspace: getWorkspaceId() }
    const current = () => !disposed && fourDManifestRequests.get(seriesId) === request &&
      owner.workspace === getWorkspaceId() && owner.origin === getBackendOrigin() &&
      options.seriesList.value.find(item => item.seriesId === seriesId) === series
    const request: Promise<FourDPhasesResponse | null> = loadTypedApi().then(async ({ postApi }) => {
      if (!current()) return null
      const data = await postApi('GetFourDPhasesApiV1DicomFourDPhasesPost', { seriesId }, pinWorkspaceRequest(owner))
      if (!current()) return null
      const manifest = normalizeFourDManifestResponse(data, seriesId)
      if (!manifest || manifest.seriesId !== seriesId) throw new Error('Invalid 4D manifest source.')
      options.seriesList.value = mergeFourDManifestIntoSeriesList(options.seriesList.value, seriesId, manifest)
      // Tabs cache both backend view IDs and pixels by phase index. Do not bind
      // them to a withdrawn cycle or another cycle using the same indices.
      const retired = options.viewerTabs.value.filter(tab => {
        if (tab.viewType !== '4D') return false
        const phases = tab.fourDPhaseItems ?? []
        if (tab.seriesId !== seriesId && !phases.some(phase => phase.seriesId === seriesId)) return false
        if (!manifest.isFourDSeries || manifest.viewCapability?.supported === false) return true
        if (!manifest.fourDPhases.some(phase => phase.stablePhaseKey) &&
            !phases.some(phase => phase.stablePhaseKey)) return false
        return phases.length !== manifest.fourDPhases.length || phases.some((phase, index) =>
          phase.stablePhaseKey !== manifest.fourDPhases[index]?.stablePhaseKey ||
          phase.seriesId !== manifest.fourDPhases[index]?.seriesId)
      })
      // Closing an active cycle invalidates its pending verification. Only its
      // still-current user request should get a notice when this happens.
      const requestedConflict = isFourDSourceConflict(manifest.viewCapability) && retired.some(tab =>
        tab.seriesId === seriesId && fourDSessions.get(tab.key)?.verification
      )
      for (const tab of retired) closeTab(tab.key)
      if (requestedConflict) {
        options.onViewUnavailable?.({ viewType: '4D', blockedCode: 'phase-source-conflict' })
      }
      if (retired.length) {
        options.message.value = viewMessage(
          '4D 时相列表已更改，旧视图已关闭。请重新检查序列。',
          'The 4D phase list changed. The previous view was closed. Check the series again.'
        )
      }
      return manifest
    })

    fourDManifestRequests.set(seriesId, request)
    const invalidate = () => {
      if (fourDManifestRequests.get(seriesId) === request) fourDManifestRequests.delete(seriesId)
    }
    const stopRotation = onWorkspaceIdRotation(invalidate)
    const stopOrigin = onApiBaseURLChange(invalidate)
    try {
      return await request
    } catch (error) {
      if (!current()) return null
      console.error(viewerDiagnostic('Failed to load the 4D phase manifest.', error))
      if (throwOnError) {
        throw error
      }
      return null
    } finally {
      stopRotation()
      stopOrigin()
      invalidate()
    }
  }

  async function ensureRequestedVolumeViewAvailable(
    seriesId: string,
    viewType: 'MPR' | '3D' | '4D',
    current: () => boolean = () => true
  ): Promise<boolean> {
    let series = options.seriesList.value.find((item) => item.seriesId === seriesId) ?? null
    if (viewType === '4D') {
      try {
        if (!await loadFourDManifest(seriesId, true)) return false
      } catch (error) {
        if (!current()) return false
        options.onViewUnavailable?.({
          viewType,
          blockedCode: 'availability-check-failed',
          detail: resolveBackendErrorDetail(error)
        })
        return false
      }
      series = options.seriesList.value.find((item) => item.seriesId === seriesId) ?? series
    }

    if (!current()) return false
    const availability = getSeriesViewAvailability(series, viewType)
    if (availability.supported) {
      return true
    }
    options.onViewUnavailable?.({
      viewType,
      blockedCode: availability.blockedCode,
      detail: viewType === '4D' && isFourDSourceConflict(availability) ? undefined : availability.blockedReason
    })
    return false
  }

  // A second importer may have withdrawn a cycle while its cached planes are still visible.
  // Check each user action, not each frame of an already running playback.
  async function verifyFourDCycle(seriesId: string, session: FourDSession, passive = false): Promise<boolean> {
    const token = Symbol()
    session.verification = token
    const stop = watch([options.activeTabKey, options.selectedSeriesId], () => {
      if (session.verification === token) session.verification = undefined
    }, { flush: 'sync' })
    const current = () => !disposed && session.current() && session.verification === token
    try {
      if (passive) {
        // A cancelled operation does not establish whether publication succeeded.
        // Only a confirmed change of source should interrupt the user here.
        const manifest = await loadFourDManifest(seriesId)
        return current() && manifest?.isFourDSeries === true && manifest.viewCapability?.supported !== false
      }
      return await ensureRequestedVolumeViewAvailable(seriesId, '4D', current) && current()
    } finally {
      if (session.verification === token) session.verification = undefined
      stop()
    }
  }

  async function verifyFourDTab(tabKey: string, check?: { passive?: boolean }): Promise<boolean> {
    const tab = options.viewerTabs.value.find(item => item.key === tabKey)
    if (tab?.viewType !== '4D' || options.activeTabKey.value !== tabKey) return false
    return verifyFourDCycle(tab.seriesId, fourDSession(tabKey), check?.passive)
  }

  // A request predating a registration cannot validate the resulting cycle.
  // Retain its last displayed image until the backend confirms a withdrawal.
  function interruptFourDTab(tab: ViewerTabItem): () => boolean {
    fourDManifestRequests.delete(tab.seriesId)
    const session = fourDSession(tab.key)
    const token = Symbol()
    session.interruption = token
    session.verification = undefined
    session.nextSwitch = undefined
    session.foreground?.cancel()
    // An uncached selection reserves its index before the three planes switch.
    // Once interrupted, that request can no longer commit the reserved index.
    if (session.switching) {
      const displayed = Object.keys(tab.fourDPhaseViewIds ?? {}).find(key => isFourDPhaseDisplayed(tab, key))
      if (displayed !== undefined && Number(displayed) !== tab.fourDPhaseIndex) {
        const abandoned = tab.fourDPhaseCache?.[tab.fourDPhaseIndex ?? 0]
        if (abandoned?.status === 'loading' && !session.preload) abandoned.status = 'pending'
        tab.fourDPhaseIndex = Number(displayed)
      }
    }
    return () => !disposed && session.current() && session.interruption === token
  }

  function withdrawFourDTab(tab: ViewerTabItem): void {
    fourDManifestRequests.delete(tab.seriesId)
    const active = options.activeTabKey.value === tab.key
    closeTab(tab.key)
    if (active) options.onViewUnavailable?.({ viewType: '4D', blockedCode: 'phase-source-conflict' })
    void loadFourDManifest(tab.seriesId)
  }

  async function resolveFourDPhaseItems(seriesId: string): Promise<{
    phaseCount: number
    phaseItems: FourDPhaseItem[]
    hasBackendManifest: boolean
  }> {
    const series = options.seriesList.value.find((item) => item.seriesId === seriesId)
    const manifest = await loadFourDManifest(seriesId)
    const refreshedSeries = options.seriesList.value.find((item) => item.seriesId === seriesId) ?? series
    return resolveFourDPhasePlan(refreshedSeries, manifest)
  }

  function updateFourDTab(
    tabKey: string,
    series: FolderSeriesItem,
    phaseCount: number,
    phaseItems: FourDPhaseItem[],
    preferredPhaseIndex?: number
  ): void {
    const hasPreviewImage = phaseItems.some(hasFourDPhaseImage)
    options.viewerTabs.value = options.viewerTabs.value.map((item) => {
      if (item.key !== tabKey) {
        return item
      }

      const maxPhaseIndex = Math.max(0, phaseItems.length - 1)
      const existingPhaseIndex = Number.isFinite(item.fourDPhaseIndex)
        ? Math.trunc(item.fourDPhaseIndex ?? 0)
        : 0
      const currentPhaseIndex = Number.isFinite(preferredPhaseIndex)
        ? Math.trunc(preferredPhaseIndex ?? 0)
        : existingPhaseIndex
      const nextPhaseIndex = Math.max(0, Math.min(currentPhaseIndex, maxPhaseIndex))
      const activePhaseSeriesId = phaseItems[nextPhaseIndex]?.seriesId ?? series.seriesId

      return {
        ...item,
        viewType: '4D',
        title: buildTabTitle(series, '4D', item.seriesId),
        seriesTitle: getSeriesDisplayName(series, item.seriesId),
        viewId: '',
        imageSrc: '',
        sliceLabel: '',
        windowLabel: '',
        currentWindowInfo: null,
        cornerInfo: options.seriesCornerInfoMap.value[activePhaseSeriesId] ?? createEmptyCornerInfo(),
        orientation: createEmptyOrientationInfo(),
        fourDPhaseIndex: nextPhaseIndex,
        fourDPhaseCount: phaseCount,
        fourDPhaseItems: phaseItems,
        fourDPlaybackFps: item.fourDPlaybackFps ?? 2,
        fourDPhaseViewIds: item.fourDPhaseViewIds ?? {},
        fourDPhaseCache: createFourDPhaseCache(phaseItems, item.fourDPhaseCache),
        fourDIsPlaying: item.fourDIsPlaying ?? false,
        fourDIsPreloading: item.fourDIsPreloading ?? false
      }
    })
    options.message.value =
      phaseItems.length > 0 || hasPreviewImage
        ? ''
        : viewMessage('当前序列没有可用的 4D phase 元数据。', '4D phase metadata is not available for this series.')
  }

  async function ensureFourDPhaseViewIds(tabKey: string, phaseIndex: number): Promise<Record<MprViewportKey, string> | null> {
    let tab = options.viewerTabs.value.find((item) => item.key === tabKey)
    if (!tab || tab.viewType !== '4D') {
      return null
    }

    const session = fourDSession(tabKey)
    let normalizedPhaseIndex = clampFourDPhaseIndex(tab, phaseIndex)
    const currentPhaseItems = getFourDPhaseItems(tab)
    if (currentPhaseItems.length > 1 && countDistinctFourDPhaseSeriesIds(currentPhaseItems) <= 1) {
      const tabSeriesId = tab.seriesId
      const series = options.seriesList.value.find((item) => item.seriesId === tabSeriesId)
      if (series) {
        const activePhaseIndex = clampFourDPhaseIndex(tab, tab.fourDPhaseIndex ?? 0)
        const { phaseCount, phaseItems } = await resolveFourDPhaseItems(tabSeriesId)
        if (!session.current() || !phaseItems.length) return null
        updateFourDTab(tabKey, series, phaseCount, phaseItems, activePhaseIndex)
        tab = options.viewerTabs.value.find((item) => item.key === tabKey)
        if (!tab || tab.viewType !== '4D') {
          return null
        }
        normalizedPhaseIndex = clampFourDPhaseIndex(tab, phaseIndex)
      }
    }

    const phaseKey = getFourDPhaseKey(normalizedPhaseIndex)
    const existingViewIds = tab.fourDPhaseViewIds?.[phaseKey]
    if (hasCompleteMprViewportViewIds(existingViewIds)) {
      return existingViewIds
    }

    const phaseSeriesId = getFourDPhaseSeriesId(tab, normalizedPhaseIndex)
    if (!phaseSeriesId) {
      return null
    }

    const stablePhaseKey = getFourDPhaseByKey(tab, phaseKey)?.stablePhaseKey
    const sourceId = tab.seriesId
    const binding = JSON.stringify([phaseKey, sourceId, phaseSeriesId, stablePhaseKey])
    const inFlight = session.creations.get(binding)
    if (inFlight) return inFlight

    const request = (async () => {
      const groupKey = '4d:' + crypto.getRandomValues(new Uint32Array(4)).join('-')
      const viewIds = await createMprViewportViews(phaseSeriesId, groupKey,
        stablePhaseKey ? { fourDSourceSeriesId: sourceId, expectedStablePhaseKey: stablePhaseKey } : undefined)
      const live = options.viewerTabs.value.find(item => item.key === tabKey)
      if (!session.current() || live?.viewType !== '4D' || live.seriesId !== sourceId ||
          getFourDPhaseSeriesId(live, normalizedPhaseIndex) !== phaseSeriesId ||
          getFourDPhaseByKey(live, phaseKey)?.stablePhaseKey !== stablePhaseKey) {
        releaseBackendViews(Object.values(viewIds))
        return null
      }
      options.viewerTabs.value = options.viewerTabs.value.map(item => item !== live ? item : {
        ...item, fourDPhaseViewIds: { ...item.fourDPhaseViewIds, [phaseKey]: viewIds }
      })
      return viewIds
    })()
    session.creations.set(binding, request)
    try {
      return await request
    } finally {
      session.creations.delete(binding)
    }
  }

  function canReuseFourDPhase(
    cache: FourDPhaseCacheItem | undefined, viewIds: Partial<PhaseViews> | undefined, sourceViewId: string
  ): boolean {
    if (!hasCompleteMprViewportViewIds(viewIds) || !hasReadyFourDPhaseCache(cache) || cache?.pendingMprSync != null) return false
    return Object.values(viewIds).includes(sourceViewId) || !needsFourDBitmapResize(viewIds)
  }

  function needsFourDBitmapResize(viewIds: PhaseViews): boolean {
    // A numeric slice is redrawn locally. A cached server bitmap, however,
    // was sized only while this phase was mounted.
    return MPR_VIEWPORT_KEYS.some(key => {
      const id = viewIds[key]
      if (!viewSizeCache.has(id) || getSliceViewport(id)) return false
      const size = getViewportSize(resolveMprViewportElement(key))
      return size !== null && hasViewSizeChanged(id, size)
    })
  }

  async function applyFourDPhase(tabKey: string, phaseIndex: number, phaseOptions: SetFourDPhaseOptions = {}): Promise<void> {
    let tab = options.viewerTabs.value.find((item) => item.key === tabKey)
    if (!tab || tab.viewType !== '4D') {
      return
    }

    const interactive = phaseOptions.interactive ?? true
    const session = fourDSession(tabKey)
    const interruption = session.interruption
    const normalizedPhaseIndex = clampFourDPhaseIndex(tab, phaseIndex)
    await options.ensureSeriesCornerInfo(getFourDPhaseSeriesId(tab, normalizedPhaseIndex)).catch((error) => {
      console.error(viewerDiagnostic('Failed to read the active 4D phase corner information.', error))
      return createEmptyCornerInfo()
    })
    const targetTab = options.viewerTabs.value.find(item => item.key === tabKey)
    if (!session.current() || !targetTab || targetTab.viewType !== '4D') return
    tab = targetTab
    const superseded = () => {
      const next = session.nextSwitch
      return !session.current() || session.interruption !== interruption ||
        !!next && clampFourDPhaseIndex(targetTab, next.phaseIndex) !== normalizedPhaseIndex
    }
    if (superseded()) return
    const sourceViewId = getFourDMprStateSourceViewId(tab)
    const sourceViewIds = { ...tab.viewportViewIds }
    const phaseKey = getFourDPhaseKey(normalizedPhaseIndex)
    const existingViewIds = tab.fourDPhaseViewIds?.[phaseKey]
    const hasExistingViewIds = hasCompleteMprViewportViewIds(existingViewIds)
    const hasReadyPhaseDisplay = canReuseFourDPhase(tab.fourDPhaseCache?.[phaseKey], existingViewIds, sourceViewId)
    const shouldDeferDisplaySwitch = interactive && (!hasExistingViewIds || !hasReadyPhaseDisplay)
    if (shouldDeferDisplaySwitch) {
      markFourDPhaseLoading(tabKey, normalizedPhaseIndex, Boolean(sourceViewId && !Object.values(existingViewIds ?? {}).includes(sourceViewId)))
    }

    const displayViewIds = hasExistingViewIds
      ? existingViewIds
      : createEmptyMprViewIds()
    copySliceDisplays(sourceViewIds, displayViewIds)
    tab = options.viewerTabs.value.find((item) => item.key === tabKey) ?? tab
    const displayState = getFourDPhaseDisplayState(tab, normalizedPhaseIndex, options.seriesCornerInfoMap.value)

    options.viewerTabs.value = options.viewerTabs.value.map((item) =>
      item.key === tabKey && item.viewType === '4D'
        ? {
            ...item,
            fourDPhaseIndex: normalizedPhaseIndex,
            ...(shouldDeferDisplaySwitch
              ? {}
              : {
                  viewportViewIds: displayViewIds,
                  ...displayState
                })
          }
        : item
    )

    if (!interactive) {
      bindMprViewIds(displayViewIds)
      return
    }

    if (hasExistingViewIds && hasReadyPhaseDisplay) {
      bindMprViewIds(displayViewIds, false)
      if (!isMprViewportKey(options.activeViewportKey.value)) {
        options.activeViewportKey.value = 'mpr-ax'
      }
      return
    }

    const restoreDisplayedPhase = () => {
      options.viewerTabs.value = options.viewerTabs.value.map(item => {
        if (item.key !== tabKey) return item
        const displayed = findFourDPhaseViewportByViewId(item, sourceViewId)
        const cache = item.fourDPhaseCache?.[phaseKey]
        return { ...item, ...(displayed && {fourDPhaseIndex: Number(displayed.phaseKey)}),
          ...(cache && { fourDPhaseCache: {...item.fourDPhaseCache, [phaseKey]: {...cache, status:'error'}} }) }
      })
    }
    const viewIds = await ensureFourDPhaseViewIds(tabKey, normalizedPhaseIndex).catch(error => {
      if (superseded()) return null
      restoreDisplayedPhase()
      throw error
    })
    if (!viewIds || superseded()) {
      return
    }

    const refreshedTab = options.viewerTabs.value.find((item) => item.key === tabKey)
    const refreshedDisplayState =
      refreshedTab?.viewType === '4D'
        ? getFourDPhaseDisplayState(refreshedTab, normalizedPhaseIndex, options.seriesCornerInfoMap.value)
        : displayState
    const pseudocolorSourceTab =
      refreshedTab?.viewType === '4D'
        ? ({ ...refreshedTab, ...refreshedDisplayState } as ViewerTabItem)
        : tab

    if (!isMprViewportKey(options.activeViewportKey.value)) {
      options.activeViewportKey.value = 'mpr-ax'
    }

    await nextTick()
    if (superseded()) return
    await bindMprViewIdsSilentlyWithAck(viewIds)
    if (superseded()) return
    try {
      await renderFourDPhaseSizeUpdatesAndWait(tabKey, phaseKey, viewIds, false, session.current)
    } catch (error) {
      if (superseded()) return
      restoreDisplayedPhase()
      throw error
    }
    if (superseded() || !hasCompleteMprViewportLayout(viewIds)) {
      return
    }
    await emitMprPseudocolorOperations(viewIds, pseudocolorSourceTab)
    if (superseded()) return
    if (!await syncFourDPhase(tabKey, phaseKey, viewIds, sourceViewId, true)) {
      if (!superseded()) {
        restoreDisplayedPhase()
        options.message.value = viewMessage('未能确认目标时相的三个切面，已保留当前画面。', 'Could not confirm all three planes for the selected phase. The current images were kept.')
      }
      return
    }

    const renderedTab = options.viewerTabs.value.find((item) => item.key === tabKey)
    if (renderedTab?.viewType === '4D') {
      const renderedCache = renderedTab.fourDPhaseCache?.[phaseKey]
      if (!hasExistingViewIds && !hasCompleteMprViewportImages(renderedCache?.viewportImages)) {
        await renderFourDPhaseSizeUpdatesAndWait(tabKey, phaseKey, viewIds, true, session.current)
      }
    }

    if (superseded()) return
    // A rotation can finish while the three planes are being confirmed.
    // Keep the visible source until the new layout is ready. A newer user
    // selection takes precedence over this retry.
    if (!Object.values(viewIds).includes(sourceViewId) && needsFourDBitmapResize(viewIds)) {
      session.nextSwitch ??= { phaseIndex: normalizedPhaseIndex, phaseOptions }
      return
    }
    copySliceDisplays(sourceViewIds, viewIds)
    const finalRenderedTab = options.viewerTabs.value.find((item) => item.key === tabKey)
    const renderedDisplayState =
      finalRenderedTab?.viewType === '4D'
        ? getFourDPhaseDisplayState(finalRenderedTab, normalizedPhaseIndex, options.seriesCornerInfoMap.value)
        : refreshedDisplayState

    options.viewerTabs.value = options.viewerTabs.value.map((item) =>
      item.key === tabKey && item.viewType === '4D'
        ? {
            ...item,
            fourDPhaseIndex: normalizedPhaseIndex,
            viewportViewIds: viewIds,
            ...renderedDisplayState
          }
        : item
    )
  }

  async function setFourDPhase(tabKey: string, phaseIndex: number, phaseOptions: SetFourDPhaseOptions = {}): Promise<void> {
    const target = options.viewerTabs.value.find(item => item.key === tabKey)
    if (target?.viewType !== '4D') return
    const session = fourDSession(tabKey)
    if (session.foreground && session.foreground.phaseKey !== getFourDPhaseKey(clampFourDPhaseIndex(target, phaseIndex))) {
      session.foreground.cancel()
    }
    session.nextSwitch = {
      phaseIndex,
      phaseOptions
    }

    if (session.switching) {
      return
    }

    session.switching = true
    try {
      while (session.current()) {
        const nextSwitch = session.nextSwitch
        if (!nextSwitch) {
          return
        }
        session.nextSwitch = undefined
        const focus = fourDFocusRevision
        const interruption = session.interruption
        try {
          await applyFourDPhase(tabKey, nextSwitch.phaseIndex, nextSwitch.phaseOptions)
        } catch (error) {
          if (!session.current() || session.interruption !== interruption) continue
          // Another importer can change the cycle between the manifest and
          // any of the three create/resize requests. A rejection alone is
          // not evidence of a conflict. Confirm it before retiring a tab.
          if ((getBackendStatusCode(error) === 422 || isChangedSeries(error)) && !session.verification) {
            if (options.activeTabKey.value === tabKey && focus === fourDFocusRevision) {
              await verifyFourDCycle(target.seriesId, session, true)
            } else {
              await loadFourDManifest(target.seriesId)
            }
          }
          if (session.current() && session.interruption === interruption) throw error
        }
      }
    } finally {
      session.switching = false
    }
  }

  function markFourDPhaseLoading(tabKey: string, phaseIndex: number, requiresSync: boolean): void {
    const phaseKey = getFourDPhaseKey(phaseIndex)
    options.viewerTabs.value = options.viewerTabs.value.map((item) => {
      if (item.key !== tabKey || item.viewType !== '4D') {
        return item
      }

      const phase = getFourDPhaseItems(item)[phaseIndex]
      const existingPhaseCache = item.fourDPhaseCache?.[phaseKey]
      const nextPhaseCache = createFourDPhaseCacheSeed(phase, existingPhaseCache)

      return {
        ...item,
        fourDPhaseCache: {
          ...(item.fourDPhaseCache ?? {}),
          [phaseKey]: {
            ...nextPhaseCache,
            ...(requiresSync && { pendingMprSync: nextPhaseCache.pendingMprSync ?? ++fourDSyncSequence }),
            status: !requiresSync && nextPhaseCache.status === 'ready' ? 'ready' : 'loading'
          }
        }
      }
    })
  }

  function invalidateFourDMprState(tabKey: string): void {
    options.viewerTabs.value = options.viewerTabs.value.map((item) => {
      if (item.key !== tabKey || item.viewType !== '4D') {
        return item
      }

      const activePhaseKey = findFourDPhaseViewportByViewId(item, getFourDMprStateSourceViewId(item))?.phaseKey
      const nextCache = Object.entries(item.fourDPhaseCache ?? {}).reduce<Record<string, FourDPhaseCacheItem>>(
        (accumulator, [phaseKey, cache]) => {
          accumulator[phaseKey] =
            phaseKey === activePhaseKey
              ? cache
              : {
                  ...cache,
                  pendingMprSync: ++fourDSyncSequence,
                  status: 'pending'
                }
          return accumulator
        },
        {}
      )

      return {
        ...item,
        fourDPhaseCache: nextCache
      }
    })
  }

  async function runPreloadFourDPhases(tabKey: string): Promise<void> {
    const tab = options.viewerTabs.value.find((item) => item.key === tabKey)
    if (!tab || tab.viewType !== '4D') {
      return
    }

    const session = fourDSession(tabKey)
    const phaseItems = getFourDPhaseItems(tab)
    const preloadSourceViewId = getFourDMprStateSourceViewId(tab)
    options.viewerTabs.value = options.viewerTabs.value.map((item) =>
      item.key === tabKey && item.viewType === '4D'
        ? {
            ...item,
            fourDIsPreloading: true,
            fourDPhaseCache: createFourDPhaseCache(phaseItems, item.fourDPhaseCache)
          }
        : item
    )

    try {
      await ensureFourDPhaseCornerInfos(phaseItems, tab.seriesId)
      for (let phaseIndex = 0; phaseIndex < phaseItems.length; phaseIndex += 1) {
        const currentTab = options.viewerTabs.value.find((item) => item.key === tabKey)
        if (!session.current() || !currentTab || currentTab.viewType !== '4D') {
          return
        }

        const sourceViewId = getFourDMprStateSourceViewId(currentTab) || preloadSourceViewId
        const phaseKey = getFourDPhaseKey(phaseIndex)
        const currentCache = currentTab.fourDPhaseCache?.[phaseKey]
        const existingViewIds = currentTab.fourDPhaseViewIds?.[phaseKey]
        const hasExistingViewIds = hasCompleteMprViewportViewIds(existingViewIds)
        const hasReadyPhaseDisplay = canReuseFourDPhase(currentCache, existingViewIds, sourceViewId)

        if (hasExistingViewIds && hasReadyPhaseDisplay) {
          await bindMprViewIdsSilentlyWithAck(existingViewIds)
          continue
        }

        if (!hasReadyPhaseDisplay) {
          markFourDPhaseLoading(tabKey, phaseIndex, Boolean(sourceViewId && !Object.values(existingViewIds ?? {}).includes(sourceViewId)))
        }

        const viewIds = await ensureFourDPhaseViewIds(tabKey, phaseIndex)
        if (!session.current()) return
        if (!viewIds) {
          continue
        }

        await nextTick()
        if (!session.current()) return
        await bindMprViewIdsSilentlyWithAck(viewIds)
        if (!session.current()) return
        await renderFourDPhaseSizeUpdatesAndWait(tabKey, phaseKey, viewIds, false, session.current)
        if (!session.current()) return
        if (!hasCompleteMprViewportLayout(viewIds)) {
          continue
        }
        await emitMprPseudocolorOperations(viewIds, currentTab)
        if (!session.current()) return
        if (!await syncFourDPhase(tabKey, phaseKey, viewIds, sourceViewId)) {
          throw new Error(viewMessage('无法确认时相切面，未开始播放。', 'Phase planes could not be confirmed for playback.'))
        }

        if (!session.current()) return
        const refreshedTab = options.viewerTabs.value.find((item) => item.key === tabKey)
        const refreshedCache = refreshedTab?.viewType === '4D' ? refreshedTab.fourDPhaseCache?.[phaseKey] : null
        if (!hasCompleteMprViewportImages(refreshedCache?.viewportImages)) {
          await renderFourDPhaseSizeUpdatesAndWait(tabKey, phaseKey, viewIds, true, session.current)
        }
      }
    } catch (error) {
      if (session.current()) throw error
    } finally {
      if (session.current()) options.viewerTabs.value = options.viewerTabs.value.map((item) =>
        item.key === tabKey && item.viewType === '4D'
          ? {
              ...item,
              fourDIsPreloading: false
            }
          : item
      )
    }
  }

  async function preloadFourDPhases(tabKey: string): Promise<void> {
    if (!options.viewerTabs.value.some(tab => tab.key === tabKey && tab.viewType === '4D')) return
    const session = fourDSession(tabKey)
    const existingRequest = session.preload
    if (existingRequest) {
      session.repeatPreload = true
      await existingRequest
      return
    }

    const request = runPreloadFourDPhases(tabKey)
    session.preload = request
    try {
      await request
    } finally {
      session.preload = undefined
    }

    if (session.current() && session.repeatPreload) {
      session.repeatPreload = false
      await preloadFourDPhases(tabKey)
    }
  }

  function updateTabImage(
    tabKey: string,
    payload: Partial<ViewImageResponse>,
    imageBinary: ArrayBuffer | Uint8Array,
    extraImageBinaries: Record<string, ArrayBuffer | Uint8Array> = {},
    preparedImageSrc?: string,
    preservePixelSource = false
  ): void {
    let receivedStackPixels = false
    let remoteHoverChanged = false
    let restorePanePreset = ''
    let mprCrosshairSettlingCompletionUpdate: IncomingMprViewportUpdate | null = null
    const sharedStandalonePetInfos: Array<{ info: PetInfo; confirmed: boolean }> = []
    options.viewerTabs.value = options.viewerTabs.value.map((item) => {
      if (item.key !== tabKey) {
        return item
      }

      const renderIntent = normalizeImageUpdateRenderIntent(payload)
      const layerPolicy = IMAGE_UPDATE_LAYER_POLICIES[renderIntent]
      const allowGeometryUpdate = layerPolicy.geometry
      const allowPixelCornerTagsUpdate = layerPolicy.pixelCornerTags
      const allowMeasurementOverlayUpdate = layerPolicy.projectedOverlay
      // A refused local edit may be ahead of every server frame. Only
      // quarantine its segmentation; later image updates must still paint.
      const allowSegmentationOverlayUpdate = layerPolicy.semanticOverlay && !segmentationRejected(item.mprSegmentationDelivery)
      const renderRevision = getImageUpdateRenderRevision(payload)
      let incomingImageSrc: string | null = preparedImageSrc ?? null
      if (payload.viewId && renderRevision != null) {
        const acceptedRenderRevision = item.imageUpdateRevisions?.[payload.viewId]
        if (acceptedRenderRevision != null && renderRevision < acceptedRenderRevision) {
          if (incomingImageSrc) {
            revokeObjectUrlIfNeeded(incomingImageSrc)
          }
          return item
        }
      }
      const withRenderRevision = (nextItem: ViewerTabItem): ViewerTabItem => ({
        ...nextItem,
        imageUpdateRevisions: updateImageUpdateRevisions(nextItem, payload.viewId, renderRevision)
      })

      const ww = payload.window_info?.ww
      const wl = payload.window_info?.wl
      const mimeType = getImageMimeType(payload.imageFormat)
      const currentMprSegmentationConfig = normalizeMprSegmentationConfig(
        item.mprSegmentationConfig,
        createDefaultMprSegmentationConfig()
      )
      const mprSegmentationPayload = allowSegmentationOverlayUpdate ? getMprSegmentationConfigPayload(payload) : null
      const incomingMprSegmentationConfig = normalizeMprSegmentationConfig(
        mprSegmentationPayload,
        currentMprSegmentationConfig
      )
      const mprSegmentationOverlayPayload = allowSegmentationOverlayUpdate ? getMprSegmentationOverlayPayload(payload) : null
      const hasMprSegmentationOverlayUpdate = allowSegmentationOverlayUpdate && hasMprSegmentationOverlayPayload(payload)
      const mprSegmentationDisplayBoxesByRegionId = hasMprSegmentationOverlayUpdate
        ? getMprSegmentationDisplayBoxesByRegionId(mprSegmentationOverlayPayload)
        : undefined
      const isStaleMprSegmentationPreview =
        mprSegmentationPayload != null &&
        isStaleMprSegmentationPreviewConfig(currentMprSegmentationConfig, incomingMprSegmentationConfig)
      if (isStaleMprSegmentationPreview && (!hasMprSegmentationOverlayUpdate || !hasMprSegmentationOverlayRenderablePayload(mprSegmentationOverlayPayload))) {
        if (incomingImageSrc) {
          revokeObjectUrlIfNeeded(incomingImageSrc)
        }
        return item
      }
      const preserveCurrentImageSource =
        preservePixelSource || (imageBinary.byteLength === 0 && payload.imageTransport === 'webrtc')
      let exportMetadataMatches = true
      const getIncomingImageSrc = (currentImageSrc?: string | null): string => {
        if (preserveCurrentImageSource) {
          invalidateRenderedExportToken(currentImageSrc)
          return currentImageSrc ?? ''
        }
        if (incomingImageSrc == null) {
          incomingImageSrc = imageUrlRegistry.create(imageBinary, mimeType, renderedImageContext(payload))
        }
        if (payload.viewId) {
          if (incomingImageSrc.startsWith('slice:')) imagingModeController.clearRemoteFrameIdentity(payload.viewId)
          else {
            const previous = imagingModeController.getRemoteFrameIdentity(payload.viewId)
            remoteHoverChanged ||= !payload.frameId || payload.frameId !== previous?.frameId ||
              (payload.dataVersion ?? null) !== previous?.dataVersion
            imagingModeController.recordRemoteFrameIdentity(payload.viewId, payload.frameId, payload.dataVersion)
          }
        }
        if (!exportMetadataMatches) invalidateRenderedExportToken(incomingImageSrc)
        return incomingImageSrc
      }
      const revokeIncomingImageSrcIfNeeded = (): void => {
        if (incomingImageSrc == null) {
          return
        }
        revokeObjectUrlIfNeeded(incomingImageSrc)
        incomingImageSrc = null
      }
      const sliceLabel = payload.slice_info ? `${payload.slice_info.current + 1} / ${payload.slice_info.total}` : item.sliceLabel
      const windowLabel = formatWindowInfoLabel(ww, wl) ?? item.windowLabel
      const pixelWindowLabel = allowPixelCornerTagsUpdate && (ww != null || wl != null) ? windowLabel : null
      const fourDViewportMatch = item.viewType === '4D' ? findFourDPhaseViewportByViewId(item, payload.viewId) : null
      const metadataSeriesId =
        item.viewType === '4D' && fourDViewportMatch
          ? resolveFourDPhaseSeriesId(item, fourDViewportMatch.phaseKey)
          : item.seriesId
      const seriesCornerInfo =
        options.seriesCornerInfoMap.value[metadataSeriesId] ??
        options.seriesCornerInfoMap.value[item.seriesId] ??
        createEmptyCornerInfo()
      const hasCornerInfoPayload = allowGeometryUpdate && payload.cornerInfo != null
      const hasOrientationPayload = allowGeometryUpdate && payload.orientation != null
      const hasTransformPayload = allowGeometryUpdate && payload.transform != null
      const hasMeasurementsPayload = allowMeasurementOverlayUpdate && hasImageUpdatePayloadField(payload, 'measurements')
      const hasAnnotationsPayload = allowMeasurementOverlayUpdate && hasImageUpdatePayloadField(payload, 'annotations')
      const rawScaleBar = allowGeometryUpdate ? payload.scaleBar ?? ((payload as { scale_bar?: unknown }).scale_bar ?? null) : null
      const hasScaleBarPayload = rawScaleBar != null
      const sliceCornerInfo = options.stripHoverCornerInfo(normalizeImageCornerInfo(payload))
      const orientationInfo = normalizeOrientationInfo(payload.orientation)
      // Never borrow a pose from a different render. Only explicit pixel-only
      // changes and requests that retain the raster keep the previous geometry.
      const volumeOrientation = (previous?: OrientationInfo | null) =>
        !allowGeometryUpdate || preserveCurrentImageSource ? previous ?? createEmptyOrientationInfo() : orientationInfo
      const transformState = allowGeometryUpdate ? payload.transform ?? createDefaultTransformInfo() : createDefaultTransformInfo()
      const pseudocolorPreset = normalizePseudocolorPresetKey(payload.color?.pseudocolorPreset ?? item.pseudocolorPreset)
      const mprMipConfig = allowGeometryUpdate
        ? normalizeMprMipConfig(payload.mprMipConfig, item.mprMipConfig ?? createDefaultMprMipConfig())
        : item.mprMipConfig ?? createDefaultMprMipConfig()
      const mprSegmentationConfig = mprSegmentationPayload == null
        ? currentMprSegmentationConfig
        : isStaleMprSegmentationPreview
          ? currentMprSegmentationConfig
          : mergeMprSegmentationPreviewConfig(currentMprSegmentationConfig, incomingMprSegmentationConfig, {
              displayBoxesByRegionId: mprSegmentationDisplayBoxesByRegionId
            })
      const shouldAcceptMprSegmentationOverlay =
        hasMprSegmentationOverlayUpdate &&
        (
          mprSegmentationPayload == null ||
          (isStaleMprSegmentationPreview && hasMprSegmentationOverlayRenderablePayload(mprSegmentationOverlayPayload)) ||
          incomingMprSegmentationConfig.clientRevision >= currentMprSegmentationConfig.clientRevision
        )
      const mprCrosshairMode = allowGeometryUpdate
        ? payload.mprCrosshairMode === 'double-oblique' ? 'double-oblique' : 'orthogonal'
        : item.mprCrosshairMode ?? 'orthogonal'
      const mprCursor = allowGeometryUpdate ? normalizeMprCursorInfo(payload.mprCursor ?? ((payload as { mpr_cursor?: unknown }).mpr_cursor ?? null)) : null
      const mprFrame = allowGeometryUpdate ? normalizeMprFrameInfo(payload.mprFrame ?? ((payload as { mpr_frame?: unknown }).mpr_frame ?? null)) : null
      // Local slicePresentation already maps edge coordinates to edge coordinates.
      const mprPlane = allowGeometryUpdate ? normalizeMprPlaneInfo(
        payload.mprPlane ?? (payload as { mpr_plane?: unknown }).mpr_plane,
        preparedImageSrc?.startsWith('slice:') ? 'edge' : 'center'
      ) : null
      const hasMprCrosshairUpdate = allowGeometryUpdate && hasMprCrosshairPayload(payload)
      const mprCrosshair = hasMprCrosshairUpdate ? getMprCrosshairPayload(payload) : null
      const rawMprRevision = allowGeometryUpdate ? payload.mprRevision ?? ((payload as { mpr_revision?: unknown }).mpr_revision ?? null) : null
      const mprRevision = normalizeMprRevision(rawMprRevision)
      const scaleBar = normalizeScaleBarInfo(rawScaleBar)
      const layoutSlot = item.viewType === 'Layout'
        ? item.layoutSlots?.find((slot) => slot.viewId === payload.viewId)
        : null
      const volumeSource = layoutSlot ?? item
      const volumePreset = payload.volumePreset ? `volumePreset:${normalizeVolumePresetKey(payload.volumePreset)}` : volumeSource.volumePreset
      const volumeRenderConfig = payload.volumeConfig
        ? normalizeVolumeRenderConfig(payload.volumeConfig, payload.volumePreset ?? volumeSource.volumePreset)
        : volumeSource.volumeRenderConfig
      const render3dMode = payload.render3dMode ? normalizeRender3DMode(payload.render3dMode) : volumeSource.render3dMode
      const surfaceRenderConfig = payload.surfaceConfig
        ? normalizeSurfaceRenderConfig(payload.surfaceConfig)
        : volumeSource.surfaceRenderConfig
      const volumeRenderOptionsPayload =
        payload.volumeRenderOptions ??
        ((payload as { volume_render_options?: ViewImageResponse['volumeRenderOptions'] | null }).volume_render_options ?? null)
      // A neighbouring MPR plane cannot certify or erase the volume's units.
      // A full frame from an older service clears any prior certification.
      const volumeFrame = layoutSlot
        ? layoutSlot.viewType === '3D' || layoutSlot.sourceViewType === '3D'
        : item.viewType === '3D' || (item.viewType === 'MPR' && !!item.viewId && payload.viewId === item.viewId)
      const updateVolumeMetadata = volumeFrame && allowGeometryUpdate && !preserveCurrentImageSource
      const verifiedHu = payload.volumeValueUnit === 'HU' && volumeSource.seriesModality?.trim().toUpperCase() === 'CT'
      const volumeValueUnit: ViewerTabItem['volumeValueUnit'] = updateVolumeMetadata
        ? (verifiedHu ? 'HU' : null)
        : volumeSource.volumeValueUnit
      const volumeRenderOptions = updateVolumeMetadata
        ? normalizeVolumeRenderOptions(volumeRenderOptionsPayload, volumeSource.volumeRenderOptions ?? createDefaultVolumeRenderOptions())
        : volumeSource.volumeRenderOptions ?? createDefaultVolumeRenderOptions()
      const payloadAnnotations = (payload.annotations ?? []) as AnnotationOverlay[]

      const hasPixels = !preserveCurrentImageSource && (imageBinary.byteLength > 0 || !!preparedImageSrc?.startsWith('slice:'))
      const panePixels = (item.viewType === 'Layout' || item.viewType === 'CompareStack') && hasPixels
      // Local numeric redraws can carry the previous connection's version.
      // The socket handler confirms them separately after accepting a frame.
      const petFrameVersion = item.petFrameVersion === null && (!hasPixels || !imageBinary.byteLength || !payload.dataVersion)
        ? null : payload.dataVersion ?? undefined
      const initialPreset = panePixels && payload.viewId && initialPanePresets.get(payload.viewId)
      if (initialPreset && payload.viewId) initialPanePresets.delete(payload.viewId)
      if (layoutSlot) {
        const isVolumeLayoutSlot = layoutSlot.viewType === '3D' || layoutSlot.sourceViewType === '3D'
        const updatesActiveVolume = isVolumeLayoutSlot && layoutSlot.id === options.activeViewportKey.value
        const rawLayoutPetInfo =
          payload.petInfo ??
          ((payload as { pet_info?: unknown }).pet_info ?? null)
        const layoutPetInfo = rawLayoutPetInfo
          ? normalizePetInfoPayload(
              rawLayoutPetInfo,
              layoutSlot.petInfo ?? createDefaultPetInfo(layoutSlot.seriesId ?? item.seriesId)
            )
          : layoutSlot.petInfo ?? null
        const expectedLayoutPseudocolorPreset = normalizePseudocolorPresetKey(
          layoutSlot.pseudocolorPreset ?? item.pseudocolorPreset
        )
        const layoutPseudocolorPreset = normalizePseudocolorPresetKey(
          payload.color?.pseudocolorPreset ?? layoutSlot.pseudocolorPreset ?? item.pseudocolorPreset
        )
        if (payload.color?.pseudocolorPreset && layoutPseudocolorPreset !== expectedLayoutPseudocolorPreset) {
          if (!layoutSlot.imageSrc && initialPreset === expectedLayoutPseudocolorPreset) restorePanePreset = initialPreset
          revokeIncomingImageSrcIfNeeded()
          return item
        }
        receivedStackPixels = panePixels && isLayoutStackSlot(layoutSlot)

        const layoutSeriesCornerInfo =
          options.seriesCornerInfoMap.value[layoutSlot.seriesId ?? item.seriesId] ??
          options.seriesCornerInfoMap.value[item.seriesId] ??
          createEmptyCornerInfo()

        return withRenderRevision({
          ...item,
          petInfo: layoutSlot.id === options.activeViewportKey.value ? layoutPetInfo : item.petInfo,
          volumePreset: updatesActiveVolume ? volumePreset : item.volumePreset,
          volumeRenderConfig: updatesActiveVolume ? volumeRenderConfig : item.volumeRenderConfig,
          render3dMode: updatesActiveVolume ? render3dMode : item.render3dMode,
          surfaceRenderConfig: updatesActiveVolume ? surfaceRenderConfig : item.surfaceRenderConfig,
          volumeValueUnit: updatesActiveVolume ? volumeValueUnit : item.volumeValueUnit,
          volumeRenderOptions: updatesActiveVolume ? volumeRenderOptions : item.volumeRenderOptions,
          loadingProgress: isVolumeLayoutSlot ? null : item.loadingProgress,
          viewportMeasurements: {
            ...(item.viewportMeasurements ?? {}),
            [layoutSlot.id]: hasMeasurementsPayload
              ? preserveMeasurementScopeMetadata((payload.measurements ?? []) as MeasurementOverlay[], item.viewportMeasurements?.[layoutSlot.id] ?? [])
              : item.viewportMeasurements?.[layoutSlot.id] ?? []
          },
          viewportAnnotations: {
            ...(item.viewportAnnotations ?? {}),
            [layoutSlot.id]: hasAnnotationsPayload
              ? preserveAnnotationScopeMetadata(payloadAnnotations, item.viewportAnnotations?.[layoutSlot.id] ?? [])
              : item.viewportAnnotations?.[layoutSlot.id] ?? []
          },
          layoutSlots: (item.layoutSlots ?? []).map((slot) => {
            if (slot.id !== layoutSlot.id) {
              return slot
            }
            if (!preserveCurrentImageSource && slot.ownsImageSrc) {
              revokeObjectUrlIfNeeded(slot.imageSrc)
            }
            const slotTransformState = hasTransformPayload ? transformState : slot.transformState ?? transformState
            const slotWindowLabel = layoutPetInfo
              ? formatStandalonePetWindowLabel(layoutPetInfo) ?? windowLabel
              : windowLabel
            const slotPixelWindowLabel = layoutPetInfo ? slotWindowLabel : pixelWindowLabel
            const slotCornerFallback = withRuntimeCornerInfo(
              mergeCornerInfo(layoutSeriesCornerInfo, sliceCornerInfo),
              slotTransformState,
              null,
              null,
              !isVolumeLayoutSlot,
              payload.viewId
            )
            const rawNextSlotCornerInfo = hasCornerInfoPayload
              ? slotCornerFallback
              : mergePixelRuntimeCornerInfo(
                  slot.cornerInfo,
                  slotPixelWindowLabel,
                  slotCornerFallback,
                  slotTransformState,
                  !isVolumeLayoutSlot
                )
            const nextSlotCornerInfo = layoutPetInfo && !isVolumeLayoutSlot
              ? normalizePetWindowCornerInfo(rawNextSlotCornerInfo, slotWindowLabel)
              : rawNextSlotCornerInfo
            return {
              ...slot,
              imageSrc: getIncomingImageSrc(slot.imageSrc),
              ownsImageSrc: preserveCurrentImageSource ? slot.ownsImageSrc : true,
              sliceLabel,
              windowLabel: slotWindowLabel,
              initialWindowInfo: slot.viewType === 'Stack' || slot.sourceViewType === 'Stack' || slot.sourceViewType === 'CompareStack'
                ? rememberStackWindow(slot.initialWindowInfo, slot.currentWindowInfo, slot.sliceLabel, payload) ?? null
                : rememberInitialWindowInfo(slot.initialWindowInfo, ww, wl) ?? null,
              currentWindowInfo: resolveCurrentWindowInfo(slot.currentWindowInfo, slot.initialWindowInfo, ww, wl),
              scaleBar: hasScaleBarPayload ? scaleBar : slot.scaleBar ?? null,
              cornerInfo: isVolumeLayoutSlot ? stripVolumeCornerInfo(nextSlotCornerInfo) : nextSlotCornerInfo,
              orientation: isVolumeLayoutSlot ? volumeOrientation(slot.orientation)
                : hasOrientationPayload ? orientationInfo : slot.orientation ?? orientationInfo,
              transformState: slotTransformState,
              pseudocolorPreset: layoutPseudocolorPreset,
              petInfo: layoutPetInfo,
              ...(isVolumeLayoutSlot ? {
                volumePreset,
                volumeRenderConfig,
                render3dMode,
                surfaceRenderConfig,
                volumeValueUnit,
                volumeRenderOptions
              } : {})
            }
          })
        })
      }

      const compareViewportKey = Object.entries(item.compareViewIds ?? {}).find(([, viewId]) => viewId === payload.viewId)?.[0] as
        | CompareStackPaneKey
        | undefined
      if (item.viewType === 'CompareStack' && compareViewportKey) {
        const compareSeriesId = item.compareSeriesIds?.[compareViewportKey] ?? item.seriesId
        const compareSeriesCornerInfo =
          options.seriesCornerInfoMap.value[compareSeriesId] ??
          options.seriesCornerInfoMap.value[item.seriesId] ??
          createEmptyCornerInfo()
        const expectedComparePseudocolorPreset = getTabComparePseudocolorPreset(item, compareViewportKey)
        const comparePseudocolorPreset = normalizePseudocolorPresetKey(
          payload.color?.pseudocolorPreset ?? item.comparePseudocolorPresets?.[compareViewportKey] ?? item.pseudocolorPreset
        )
        const rawComparePetInfo = payload.petInfo ?? ((payload as { pet_info?: unknown }).pet_info ?? null)
        const comparePetInfo = rawComparePetInfo
          ? normalizePetInfoPayload(
              rawComparePetInfo,
              item.comparePetInfos?.[compareViewportKey] ?? createDefaultPetInfo(compareSeriesId)
            )
          : item.comparePetInfos?.[compareViewportKey] ?? null
        const currentImage = item.compareImages?.[compareViewportKey]
        if (payload.color?.pseudocolorPreset && comparePseudocolorPreset !== expectedComparePseudocolorPreset) {
          // Older servers reset the palette on first size. Correct only the
          // first frame, while the pane still expects the original preset.
          if (!currentImage && initialPreset === expectedComparePseudocolorPreset) restorePanePreset = initialPreset
          revokeIncomingImageSrcIfNeeded()
          return item
        }
        if (!preserveCurrentImageSource) {
          revokeObjectUrlIfNeeded(currentImage)
          receivedStackPixels = panePixels
        }
        const compareTransformState = hasTransformPayload
          ? transformState
          : item.compareTransformStates?.[compareViewportKey] ?? transformState
        const compareWindowLabel = comparePetInfo
          ? formatStandalonePetWindowLabel(comparePetInfo) ?? windowLabel
          : windowLabel
        const comparePixelWindowLabel = comparePetInfo ? compareWindowLabel : pixelWindowLabel
        const compareCornerFallback = withRuntimeCornerInfo(
          mergeCornerInfo(compareSeriesCornerInfo, sliceCornerInfo),
          compareTransformState,
          null,
          null,
          true,
          payload.viewId
        )
        const rawCompareCornerInfo = hasCornerInfoPayload
          ? compareCornerFallback
          : mergePixelRuntimeCornerInfo(
              item.compareCornerInfos?.[compareViewportKey],
              comparePixelWindowLabel,
              compareCornerFallback,
              compareTransformState
            )
        const compareCornerInfo = comparePetInfo
          ? normalizePetWindowCornerInfo(rawCompareCornerInfo, compareWindowLabel)
          : rawCompareCornerInfo

        return withRenderRevision({
          ...item,
          petInfo: compareViewportKey === options.activeViewportKey.value ? comparePetInfo : item.petInfo,
          comparePetInfos: {
            ...(item.comparePetInfos ?? {}),
            [compareViewportKey]: comparePetInfo
          },
          compareImages: {
            ...(item.compareImages ?? createEmptyCompareImages()),
            [compareViewportKey]: getIncomingImageSrc(currentImage)
          },
          compareSliceLabels: {
            ...(item.compareSliceLabels ?? createEmptyCompareSliceLabels()),
            [compareViewportKey]: sliceLabel
          },
          compareWindowLabels: {
            ...(item.compareWindowLabels ?? createEmptyCompareWindowLabels()),
            [compareViewportKey]: compareWindowLabel
          },
          compareInitialWindowInfos: {
            ...(item.compareInitialWindowInfos ?? createEmptyCompareInitialWindowInfos()),
            [compareViewportKey]: rememberStackWindow(
              item.compareInitialWindowInfos?.[compareViewportKey], item.compareCurrentWindowInfos?.[compareViewportKey],
              item.compareSliceLabels?.[compareViewportKey], payload)
          },
          compareCurrentWindowInfos: {
            ...(item.compareCurrentWindowInfos ?? createEmptyCompareCurrentWindowInfos()),
            [compareViewportKey]: resolveCurrentWindowInfo(
              item.compareCurrentWindowInfos?.[compareViewportKey],
              item.compareInitialWindowInfos?.[compareViewportKey],
              ww,
              wl
            )
          },
          compareScaleBars: {
            ...(item.compareScaleBars ?? createEmptyCompareScaleBars()),
            [compareViewportKey]: hasScaleBarPayload
              ? scaleBar
              : item.compareScaleBars?.[compareViewportKey] ?? null
          },
          compareCornerInfos: {
            ...(item.compareCornerInfos ?? createEmptyCompareCornerInfos()),
            [compareViewportKey]: compareCornerInfo
          },
          compareOrientations: {
            ...(item.compareOrientations ?? createEmptyCompareOrientations()),
            [compareViewportKey]: hasOrientationPayload
              ? orientationInfo
              : item.compareOrientations?.[compareViewportKey] ?? orientationInfo
          },
          compareTransformStates: {
            ...(item.compareTransformStates ?? createEmptyCompareTransformStates()),
            [compareViewportKey]: compareTransformState
          },
          comparePseudocolorPresets: {
            ...(item.comparePseudocolorPresets ?? createEmptyComparePseudocolorPresets()),
            [compareViewportKey]: comparePseudocolorPreset
          },
          viewportMeasurements: {
            ...(item.viewportMeasurements ?? {}),
            [compareViewportKey]: hasMeasurementsPayload
              ? preserveMeasurementScopeMetadata((payload.measurements ?? []) as MeasurementOverlay[], item.viewportMeasurements?.[compareViewportKey] ?? [])
              : item.viewportMeasurements?.[compareViewportKey] ?? []
          },
          viewportAnnotations: {
            ...(item.viewportAnnotations ?? {}),
            [compareViewportKey]: hasAnnotationsPayload
              ? preserveAnnotationScopeMetadata(payloadAnnotations, item.viewportAnnotations?.[compareViewportKey] ?? [])
              : item.viewportAnnotations?.[compareViewportKey] ?? []
          }
        })
      }

      const fusionViewportKey = Object.entries(item.fusionViewIds ?? {}).find(([, viewId]) => viewId === payload.viewId)?.[0] as
        | FusionPaneKey
        | undefined
      if (item.viewType === 'PETCTFusion' && fusionViewportKey) {
        const previousFusionInfo = item.fusionInfo ?? createDefaultFusionInfo(
          item.fusionSeriesIds?.ctSeriesId ?? item.seriesId,
          item.fusionSeriesIds?.petSeriesId ?? ''
        )
        const rawFusionInfo = payload.fusionInfo ?? ((payload as { fusion_info?: unknown }).fusion_info ?? null)
        const rawPetInfo = payload.petInfo ?? ((payload as { pet_info?: unknown }).pet_info ?? null)
        const incomingFusionInfo = normalizeFusionInfoPayload(rawFusionInfo, previousFusionInfo, rawPetInfo)
        const payloadRecord = payload as Record<string, unknown>
        const hasFusionProjectionPayload = 'fusionProjection' in payloadRecord || 'fusion_projection' in payloadRecord
        const rawFusionProjection = payload.fusionProjection ?? ((payload as { fusion_projection?: unknown }).fusion_projection ?? null)
        const fusionProjection = normalizeFusionProjectionInfo(rawFusionProjection)
        const fusionPetInfo = rawPetInfo
          ? normalizePetInfoPayload(rawPetInfo, item.petInfo ?? createDefaultPetInfo(incomingFusionInfo.petSeriesId))
          : item.petInfo ?? null
        const acceptedRevision = item.fusionInfo?.revision ?? null
        const isStaleFusionImage = acceptedRevision != null && incomingFusionInfo.revision < acceptedRevision
        if (isStaleFusionImage) {
          revokeIncomingImageSrcIfNeeded()
          return item
        }
        const pendingFusionAlpha = item.fusionPendingAlpha ?? null
        const pendingFusionAlphaConfirmed = pendingFusionAlpha != null &&
          incomingFusionInfo.revision >= pendingFusionAlpha.baseRevision &&
          Math.abs(incomingFusionInfo.alpha - pendingFusionAlpha.value) <= 1e-6
        const nextPendingFusionAlpha = pendingFusionAlphaConfirmed ? null : pendingFusionAlpha
        const fusionInfo = incomingFusionInfo
        const fusionSeriesId = resolveFusionPaneSeriesId(fusionViewportKey, item.fusionSeriesIds, item.seriesId)
        const fusionSeriesCornerInfo =
          options.seriesCornerInfoMap.value[fusionSeriesId] ??
          options.seriesCornerInfoMap.value[item.seriesId] ??
          createEmptyCornerInfo()
        const currentImage = item.fusionImages?.[fusionViewportKey]
        const currentLayerImages = item.fusionLayerImages?.[fusionViewportKey] ?? null
        const nextPrimaryImage = getIncomingImageSrc(currentImage)
        const fusionTransformState = hasTransformPayload
          ? transformState
          : item.fusionTransformStates?.[fusionViewportKey] ?? transformState
        const fusionCornerFallback = withRuntimeCornerInfo(
          mergeCornerInfo(fusionSeriesCornerInfo, sliceCornerInfo),
          fusionTransformState,
          null,
          null,
          true,
          payload.viewId
        )
        const mergedFusionCornerInfo = hasCornerInfoPayload
          ? fusionCornerFallback
          : mergePixelRuntimeCornerInfo(
              item.fusionCornerInfos?.[fusionViewportKey],
              fusionViewportKey === FUSION_CT_AXIAL_PANE_KEY ? pixelWindowLabel : formatFusionPetWindowLabel(fusionInfo),
              fusionCornerFallback,
              fusionTransformState
            )
        const fusionCornerInfo = normalizeFusionPetCornerInfo(mergedFusionCornerInfo, fusionInfo, fusionViewportKey)
        const fusionWindowLabel = fusionViewportKey === FUSION_CT_AXIAL_PANE_KEY
          ? windowLabel
          : formatFusionPetWindowLabel(fusionInfo) ?? windowLabel
        if (!preserveCurrentImageSource) {
          revokeObjectUrlIfNeeded(currentImage)
        }
        revokeObjectUrlIfNeeded(currentLayerImages?.pet)

        return withRenderRevision({
          ...item,
          fusionInfo,
          fusionPendingAlpha: nextPendingFusionAlpha,
          pendingFusionPetUnit: confirmedFusionPetUnit(item, payload.viewId, rawFusionInfo, fusionPetInfo),
          petInfo: fusionPetInfo,
          fusionImages: {
            ...(item.fusionImages ?? createEmptyFusionImages()),
            [fusionViewportKey]: nextPrimaryImage
          },
          fusionImageRevisions: {
            ...item.fusionImageRevisions,
            [fusionViewportKey]: hasPixels && !payload.fastPreview && renderIntent === 'full' && payload.fusionInfo
              ? payload.fusionInfo.revision : null
          },
          fusionLayerImages: {
            ...(item.fusionLayerImages ?? createEmptyFusionLayerImages()),
            [fusionViewportKey]: null
          },
          fusionComposites: {
            ...(item.fusionComposites ?? createEmptyFusionComposites()),
            [fusionViewportKey]: null
          },
          fusionLoadingProgress: {
            ...(item.fusionLoadingProgress ?? createEmptyFusionLoadingProgress()),
            [fusionViewportKey]: null
          },
          fusionSliceLabels: {
            ...(item.fusionSliceLabels ?? createEmptyFusionSliceLabels()),
            [fusionViewportKey]: sliceLabel
          },
          fusionWindowLabels: {
            ...(item.fusionWindowLabels ?? createEmptyFusionWindowLabels()),
            [fusionViewportKey]: fusionWindowLabel
          },
          fusionInitialWindowInfos: {
            ...(item.fusionInitialWindowInfos ?? createEmptyFusionInitialWindowInfos()),
            [fusionViewportKey]: rememberInitialWindowInfo(item.fusionInitialWindowInfos?.[fusionViewportKey], ww, wl)
          },
          fusionScaleBars: {
            ...(item.fusionScaleBars ?? createEmptyFusionScaleBars()),
            [fusionViewportKey]: hasScaleBarPayload
              ? scaleBar
              : item.fusionScaleBars?.[fusionViewportKey] ?? null
          },
          fusionCornerInfos: {
            ...(item.fusionCornerInfos ?? createEmptyFusionCornerInfos()),
            [fusionViewportKey]: fusionCornerInfo
          },
          fusionOrientations: {
            ...(item.fusionOrientations ?? createEmptyFusionOrientations()),
            [fusionViewportKey]: hasOrientationPayload
              ? orientationInfo
              : item.fusionOrientations?.[fusionViewportKey] ?? orientationInfo
          },
          fusionTransformStates: {
            ...(item.fusionTransformStates ?? createEmptyFusionTransformStates()),
            [fusionViewportKey]: fusionTransformState
          },
          fusionPseudocolorPresets: {
            ...(item.fusionPseudocolorPresets ?? createEmptyFusionPseudocolorPresets()),
            [fusionViewportKey]:
              fusionViewportKey === FUSION_CT_AXIAL_PANE_KEY
                ? normalizePseudocolorPresetKey(payload.color?.pseudocolorPreset ?? DEFAULT_PSEUDOCOLOR_PRESET)
                : fusionViewportKey === FUSION_OVERLAY_AXIAL_PANE_KEY
                  ? normalizeFusionPetPseudocolorPresetKey(
                      payload.color?.pseudocolorPreset ??
                        fusionInfo.petPseudocolorPreset ??
                        DEFAULT_FUSION_PET_PSEUDOCOLOR_PRESET
                    )
                  : normalizePseudocolorPresetKey(
                      payload.color?.pseudocolorPreset ??
                      DEFAULT_FUSION_PET_STANDALONE_PSEUDOCOLOR_PRESET
                    )
          },
          fusionProjections: {
            ...(item.fusionProjections ?? createEmptyFusionProjections()),
            [fusionViewportKey]: hasFusionProjectionPayload
              ? fusionProjection
              : item.fusionProjections?.[fusionViewportKey] ?? null
          },
          viewportMeasurements: {
            ...(item.viewportMeasurements ?? {}),
            [fusionViewportKey]: hasMeasurementsPayload
              ? preserveMeasurementScopeMetadata((payload.measurements ?? []) as MeasurementOverlay[], item.viewportMeasurements?.[fusionViewportKey] ?? [])
              : item.viewportMeasurements?.[fusionViewportKey] ?? []
          },
          viewportAnnotations: {
            ...(item.viewportAnnotations ?? {}),
            [fusionViewportKey]: hasAnnotationsPayload
              ? preserveAnnotationScopeMetadata(payloadAnnotations, item.viewportAnnotations?.[fusionViewportKey] ?? [])
              : item.viewportAnnotations?.[fusionViewportKey] ?? []
          }
        })
      }

      const currentViewportKey = Object.entries(item.viewportViewIds ?? {}).find(([, viewId]) => viewId === payload.viewId)?.[0] as
        | MprViewportKey
        | undefined
      const viewportKey = currentViewportKey ?? fourDViewportMatch?.viewportKey
      if (viewportKey && (item.viewType === 'MPR' || item.viewType === '4D')) {
        const isMprPreview = renderIntent === 'geometry-preview' || renderIntent === 'overlay-preview'
        // Unbatched numeric frames also carry a default false final flag.
        const interimPlane = isMprPreview || (Boolean(payload.mprBatchId) && payload.mprBatchFinal === false)
        const activeFourDPhaseKey =
          item.viewType === '4D' ? getFourDPhaseKey(clampFourDPhaseIndex(item, item.fourDPhaseIndex ?? 0)) : null
        const mprViewportUpdate: IncomingMprViewportUpdate = {
          tabKey,
          viewportKey,
          phaseKey: item.viewType === '4D' ? fourDViewportMatch?.phaseKey ?? activeFourDPhaseKey : null,
          mprRevision,
          interactionId: payload.interactionId ?? null,
          batchFinal: payload.mprBatchFinal ?? null
        }
        const acceptedMprImageRevision =
          item.viewType === '4D' && fourDViewportMatch
            ? item.fourDPhaseCache?.[fourDViewportMatch.phaseKey]?.viewportMprImageRevisions?.[viewportKey] ?? null
            : item.viewportMprImageRevisions?.[viewportKey] ?? null
        const acceptedMprStateRevision =
          item.viewType === '4D' && fourDViewportMatch
            ? item.fourDPhaseCache?.[fourDViewportMatch.phaseKey]?.viewportMprStateRevisions?.[viewportKey] ?? null
            : item.viewportMprStateRevisions?.[viewportKey] ?? null
        const currentViewportImageBeforeUpdate =
          item.viewType === '4D' && fourDViewportMatch
            ? item.fourDPhaseCache?.[fourDViewportMatch.phaseKey]?.viewportImages?.[viewportKey] ?? null
            : item.viewportImages?.[viewportKey] ?? null
        if (
          currentViewportImageBeforeUpdate &&
          shouldSuppressMprCrosshairPreviewImageUpdate({
            acceptedMprRevision: acceptedMprImageRevision,
            lock: options.activeMprCrosshairDragLock.value,
            update: mprViewportUpdate,
            imageFormat: payload.imageFormat,
            metadataMode: getImageUpdateMetadataMode(payload)
          })
        ) {
          revokeIncomingImageSrcIfNeeded()
          return item
        }
        const shouldApplyMprMetadataFromImage =
          mprRevision == null || acceptedMprStateRevision == null || mprRevision >= acceptedMprStateRevision
        exportMetadataMatches = shouldApplyMprMetadataFromImage
        const shouldCompleteSettling = shouldCompleteMprCrosshairSettling({
          lock: options.activeMprCrosshairDragLock.value,
          update: mprViewportUpdate,
          imageFormat: payload.imageFormat,
          acceptedMprRevision: maxMprRevision(acceptedMprImageRevision, acceptedMprStateRevision),
          currentCrosshair: item.viewportCrosshairs?.[viewportKey] ?? null,
          incomingCrosshair: mprCrosshair
        })
        if (shouldCompleteSettling) {
          mprCrosshairSettlingCompletionUpdate = mprViewportUpdate
        }
        const mprCrosshairPreservationLock = shouldCompleteSettling ? null : options.activeMprCrosshairDragLock.value
        const currentViewportImage = item.viewportImages?.[viewportKey]
        const currentSegmentationProgress = item.viewportLoadingProgress?.[viewportKey] ?? null
        const shouldPreserveImageForMprSegmentationUpdate =
          item.viewType === 'MPR' &&
          mprSegmentationPayload != null &&
          currentViewportKey != null &&
          currentViewportImage != null &&
          currentSegmentationProgress?.phase === 'render'
        if (shouldPreserveImageForMprSegmentationUpdate) {
          invalidateRenderedExportToken(currentViewportImage)
          revokeIncomingImageSrcIfNeeded()
        } else if (currentViewportKey && !preserveCurrentImageSource) {
          revokeObjectUrlIfNeeded(currentViewportImage)
        }

        let nextFourDPhaseCache = item.fourDPhaseCache
        if (item.viewType === '4D' && fourDViewportMatch) {
          fourDPhaseRenderTracker.notifyRendered(tabKey, fourDViewportMatch.phaseKey, payload.viewId ?? '', payload.interactionId)
          const phase = getFourDPhaseByKey(item, fourDViewportMatch.phaseKey)
          const existingPhaseCache = item.fourDPhaseCache?.[fourDViewportMatch.phaseKey]
          const phaseCacheSeed = createFourDPhaseCacheSeed(phase, existingPhaseCache)
          const previousCachedImage = existingPhaseCache?.viewportImages?.[viewportKey]
          if (!preserveCurrentImageSource && previousCachedImage !== currentViewportImage) {
            revokeObjectUrlIfNeeded(previousCachedImage)
          }

          const nextViewportImages = {
            ...(phaseCacheSeed.viewportImages ?? createEmptyMprImages()),
            [viewportKey]: getIncomingImageSrc(previousCachedImage ?? currentViewportImage)
          }
          const currentPhaseCrosshair = phaseCacheSeed.viewportCrosshairs?.[viewportKey] ?? null
          const nextViewportCrosshair = hasMprCrosshairUpdate && shouldApplyMprMetadataFromImage
            ? resolveMprCrosshairForImageUpdate({
                incomingCrosshair: mprCrosshair,
                currentCrosshair: currentPhaseCrosshair,
                lock: mprCrosshairPreservationLock,
                update: mprViewportUpdate
              })
            : currentPhaseCrosshair
          const phaseViewportTransformState = !hasTransformPayload
            ? phaseCacheSeed.viewportTransformStates?.[viewportKey] ?? transformState
            : transformState
          const phaseViewportCornerFallback = withRuntimeCornerInfo(
            mergeCornerInfo(seriesCornerInfo, sliceCornerInfo),
            phaseViewportTransformState,
            null,
            null,
            false,
            payload.viewId
          )
          nextFourDPhaseCache = {
            ...(item.fourDPhaseCache ?? {}),
            [fourDViewportMatch.phaseKey]: {
              ...phaseCacheSeed,
              status: phaseCacheSeed.pendingMprSync != null ? phaseCacheSeed.status :
                hasCompleteMprViewportImages(nextViewportImages) ? 'ready' : 'loading',
              windowLabel,
              initialWindowInfo: rememberInitialWindowInfo(phaseCacheSeed.initialWindowInfo, ww, wl) ?? null,
              currentWindowInfo: resolveCurrentWindowInfo(
                phaseCacheSeed.currentWindowInfo,
                phaseCacheSeed.initialWindowInfo,
                ww,
                wl
              ),
              viewportInitialWindowInfos: {
                ...(phaseCacheSeed.viewportInitialWindowInfos ?? createEmptyMprInitialWindowInfos()),
                [viewportKey]: rememberInitialWindowInfo(phaseCacheSeed.viewportInitialWindowInfos?.[viewportKey], ww, wl)
              },
              viewportCurrentWindowInfos: {
                ...(phaseCacheSeed.viewportCurrentWindowInfos ?? createEmptyMprCurrentWindowInfos()),
                [viewportKey]: resolveCurrentWindowInfo(
                  phaseCacheSeed.viewportCurrentWindowInfos?.[viewportKey],
                  phaseCacheSeed.viewportInitialWindowInfos?.[viewportKey],
                  ww,
                  wl
                )
              },
              mprCursor: shouldApplyMprMetadataFromImage ? mprCursor ?? phaseCacheSeed.mprCursor ?? null : phaseCacheSeed.mprCursor ?? null,
              mprFrame: shouldApplyMprMetadataFromImage ? mprFrame ?? phaseCacheSeed.mprFrame ?? null : phaseCacheSeed.mprFrame ?? null,
              mprRevision: maxMprRevision(phaseCacheSeed.mprRevision, mprRevision),
              viewportMprImageRevisions: mergeViewportMprRevision(
                phaseCacheSeed.viewportMprImageRevisions,
                viewportKey,
                mprRevision
              ),
              viewportMprStateRevisions: shouldApplyMprMetadataFromImage
                ? mergeViewportMprRevision(phaseCacheSeed.viewportMprStateRevisions, viewportKey, mprRevision)
                : phaseCacheSeed.viewportMprStateRevisions,
              viewportImages: nextViewportImages,
              viewportMaskBases: {
                ...phaseCacheSeed.viewportMaskBases,
                [viewportKey]: preserveCurrentImageSource ? phaseCacheSeed.viewportMaskBases?.[viewportKey] ?? null
                  : payload.maskPlane && !payload.fastPreview && payload.imageTransport !== 'webrtc'
                    ? { source: nextViewportImages[viewportKey], reference: payload.maskPlane, matrix: mprPlane?.imageToCanvasMatrix ?? null } : null
              },
              viewportSliceLabels: {
                ...(phaseCacheSeed.viewportSliceLabels ?? createEmptyMprSliceLabels()),
                [viewportKey]: shouldApplyMprMetadataFromImage ? sliceLabel : phaseCacheSeed.viewportSliceLabels?.[viewportKey] ?? ''
              },
              viewportPlanes: {
                ...(phaseCacheSeed.viewportPlanes ?? createEmptyMprPlanes()),
                [viewportKey]: shouldApplyMprMetadataFromImage ? mprPlane ?? phaseCacheSeed.viewportPlanes?.[viewportKey] ?? null : phaseCacheSeed.viewportPlanes?.[viewportKey] ?? null
              },
              viewportCrosshairs: {
                ...(phaseCacheSeed.viewportCrosshairs ?? createEmptyMprCrosshairs()),
                [viewportKey]: nextViewportCrosshair
              },
              viewportScaleBars: {
                ...(phaseCacheSeed.viewportScaleBars ?? createEmptyMprScaleBars()),
                [viewportKey]: scaleBar ?? phaseCacheSeed.viewportScaleBars?.[viewportKey] ?? null
              },
              viewportMeasurements: {
                ...(phaseCacheSeed.viewportMeasurements ?? {}),
                [viewportKey]: !hasMeasurementsPayload || (isMprPreview && !payload.measurements?.length)
                  ? phaseCacheSeed.viewportMeasurements?.[viewportKey] ?? []
                  : preserveMeasurementScopeMetadata(
                      (payload.measurements ?? []) as MeasurementOverlay[],
                      phaseCacheSeed.viewportMeasurements?.[viewportKey] ?? []
                    )
              },
              viewportAnnotations: {
                ...(phaseCacheSeed.viewportAnnotations ?? {}),
                [viewportKey]: hasAnnotationsPayload
                  ? preserveAnnotationScopeMetadata(payloadAnnotations, phaseCacheSeed.viewportAnnotations?.[viewportKey] ?? [])
                  : phaseCacheSeed.viewportAnnotations?.[viewportKey] ?? []
              },
              viewportCornerInfos: {
                ...(phaseCacheSeed.viewportCornerInfos ?? createEmptyMprCornerInfos()),
                [viewportKey]: !hasCornerInfoPayload
                  ? mergePixelRuntimeCornerInfo(
                      phaseCacheSeed.viewportCornerInfos?.[viewportKey],
                      pixelWindowLabel,
                      phaseViewportCornerFallback,
                      phaseViewportTransformState,
                      false
                    )
                  : phaseViewportCornerFallback
              },
              viewportOrientations: {
                ...(phaseCacheSeed.viewportOrientations ?? createEmptyMprOrientations()),
                [viewportKey]: !hasOrientationPayload
                  ? phaseCacheSeed.viewportOrientations?.[viewportKey] ?? orientationInfo
                  : orientationInfo
              },
              viewportTransformStates: {
                ...(phaseCacheSeed.viewportTransformStates ?? createEmptyMprTransformStates()),
                [viewportKey]: phaseViewportTransformState
              },
              viewportPseudocolorPresets: {
                ...(phaseCacheSeed.viewportPseudocolorPresets ?? createEmptyMprPseudocolorPresets()),
                [viewportKey]: pseudocolorPreset
              }
            }
          }
        }

        if (item.viewType === '4D' && !currentViewportKey) {
          const activePhaseIndex = clampFourDPhaseIndex(item, item.fourDPhaseIndex ?? 0)
          if (
            fourDViewportMatch?.phaseKey === getFourDPhaseKey(activePhaseIndex) &&
            isFourDPhaseDisplayed(item, fourDViewportMatch.phaseKey)
          ) {
            const nextItem = {
              ...item,
              fourDPhaseCache: nextFourDPhaseCache
            }
            return withRenderRevision({
              ...nextItem,
              ...getFourDPhaseDisplayState(nextItem, activePhaseIndex, options.seriesCornerInfoMap.value)
            })
          }
          return withRenderRevision({
            ...item,
            fourDPhaseCache: nextFourDPhaseCache
          })
        }

        const currentViewportCrosshair = item.viewportCrosshairs?.[viewportKey] ?? null
        const nextViewportCrosshair = hasMprCrosshairUpdate && shouldApplyMprMetadataFromImage
          ? resolveMprCrosshairForImageUpdate({
              incomingCrosshair: mprCrosshair,
              currentCrosshair: currentViewportCrosshair,
              lock: mprCrosshairPreservationLock,
              update: mprViewportUpdate
            })
          : currentViewportCrosshair
        const viewportTransformState = !hasTransformPayload
          ? item.viewportTransformStates?.[viewportKey] ?? transformState
          : transformState
        const viewportCornerFallback = withRuntimeCornerInfo(
          mergeCornerInfo(seriesCornerInfo, sliceCornerInfo),
          viewportTransformState,
          null,
          null,
          false,
          payload.viewId
        )
        const rawPetInfo = payload.petInfo ?? ((payload as { pet_info?: unknown }).pet_info ?? null)
        const nextPetInfo = rawPetInfo
          ? normalizePetInfoPayload(rawPetInfo, item.petInfo ?? createDefaultPetInfo(item.seriesId))
          : item.petInfo ?? null
        const mprWindowLabel = nextPetInfo
          ? formatStandalonePetWindowLabel(nextPetInfo) ?? windowLabel
          : windowLabel
        const mprPixelWindowLabel = nextPetInfo ? mprWindowLabel : pixelWindowLabel
        const rawViewportCornerInfo = !hasCornerInfoPayload
          ? mergePixelRuntimeCornerInfo(
              item.viewportCornerInfos?.[viewportKey],
              mprPixelWindowLabel,
              viewportCornerFallback,
              viewportTransformState,
              false
            )
          : viewportCornerFallback
        const viewportCornerInfo = nextPetInfo
          ? normalizePetWindowCornerInfo(rawViewportCornerInfo, mprWindowLabel)
          : rawViewportCornerInfo

        const displayedImage = shouldPreserveImageForMprSegmentationUpdate
          ? currentViewportImage : getIncomingImageSrc(currentViewportImage)
        return withRenderRevision({
          ...item,
          petInfo: nextPetInfo,
          petFrameVersion: rawPetInfo && !shouldPreserveImageForMprSegmentationUpdate ? petFrameVersion : item.petFrameVersion,
          pendingMprPetUnit: confirmedMprPetUnit(item, payload.viewId, rawPetInfo ? nextPetInfo : null, mprSegmentationConfig),
          windowLabel: mprWindowLabel,
          initialWindowInfo: rememberInitialWindowInfo(item.initialWindowInfo, ww, wl) ?? null,
          currentWindowInfo: resolveCurrentWindowInfo(item.currentWindowInfo, item.initialWindowInfo, ww, wl),
          mprCursor: shouldApplyMprMetadataFromImage ? mprCursor ?? item.mprCursor ?? null : item.mprCursor ?? null,
          mprFrame: shouldApplyMprMetadataFromImage ? mprFrame ?? item.mprFrame ?? null : item.mprFrame ?? null,
          mprRevision: maxMprRevision(item.mprRevision, mprRevision),
          viewportMprImageRevisions: mergeViewportMprRevision(item.viewportMprImageRevisions, viewportKey, mprRevision),
          viewportMprStateRevisions: shouldApplyMprMetadataFromImage
            ? mergeViewportMprRevision(item.viewportMprStateRevisions, viewportKey, mprRevision)
            : item.viewportMprStateRevisions,
          viewportImages: shouldPreserveImageForMprSegmentationUpdate
            ? item.viewportImages ?? createEmptyMprImages()
            : {
                ...(item.viewportImages ?? createEmptyMprImages()),
                [viewportKey]: displayedImage ?? ''
              },
          viewportProjections: preserveCurrentImageSource || shouldPreserveImageForMprSegmentationUpdate
            ? item.viewportProjections
            : {
                ...item.viewportProjections,
                [viewportKey]: mprProjectionFrame(displayedImage ?? '', viewportKey, payload.mprMipConfig, interimPlane)
              },
          viewportMaskBases: {
            ...item.viewportMaskBases,
            [viewportKey]: preserveCurrentImageSource || shouldPreserveImageForMprSegmentationUpdate ? item.viewportMaskBases?.[viewportKey] ?? null
              : payload.maskPlane && !payload.fastPreview && payload.imageTransport !== 'webrtc'
                ? { source: getIncomingImageSrc(currentViewportImage), reference: payload.maskPlane, matrix: mprPlane?.imageToCanvasMatrix ?? null } : null
          },
          viewportSliceLabels: {
            ...(item.viewportSliceLabels ?? createEmptyMprSliceLabels()),
            [viewportKey]: shouldApplyMprMetadataFromImage ? sliceLabel : item.viewportSliceLabels?.[viewportKey] ?? ''
          },
          viewportPlanes: {
            ...(item.viewportPlanes ?? createEmptyMprPlanes()),
            [viewportKey]: shouldApplyMprMetadataFromImage ? mprPlane ?? item.viewportPlanes?.[viewportKey] ?? null : item.viewportPlanes?.[viewportKey] ?? null
          },
          viewportCrosshairs: {
            ...(item.viewportCrosshairs ?? createEmptyMprCrosshairs()),
            [viewportKey]: nextViewportCrosshair
          },
          viewportScaleBars: {
            ...(item.viewportScaleBars ?? createEmptyMprScaleBars()),
            [viewportKey]: scaleBar ?? item.viewportScaleBars?.[viewportKey] ?? null
          },
          viewportSegmentationOverlays: {
            ...(item.viewportSegmentationOverlays ?? createEmptyMprSegmentationOverlays()),
            [viewportKey]: shouldAcceptMprSegmentationOverlay
              ? mprSegmentationOverlayPayload ?? null
              : retainMprOverlay(item, viewportKey, shouldApplyMprMetadataFromImage ? mprPlane : null)
          },
          viewportMeasurements: {
            ...(item.viewportMeasurements ?? {}),
            [viewportKey]: !hasMeasurementsPayload || (isMprPreview && !payload.measurements?.length)
              ? item.viewportMeasurements?.[viewportKey] ?? []
              : preserveMeasurementScopeMetadata(
                  (payload.measurements ?? []) as MeasurementOverlay[],
                  item.viewportMeasurements?.[viewportKey] ?? []
                )
          },
          viewportAnnotations: {
            ...(item.viewportAnnotations ?? {}),
            [viewportKey]: hasAnnotationsPayload
              ? preserveAnnotationScopeMetadata(payloadAnnotations, item.viewportAnnotations?.[viewportKey] ?? [])
              : item.viewportAnnotations?.[viewportKey] ?? []
          },
          viewportCornerInfos: {
            ...(item.viewportCornerInfos ?? createEmptyMprCornerInfos()),
            [viewportKey]: viewportCornerInfo
          },
          viewportOrientations: {
            ...(item.viewportOrientations ?? createEmptyMprOrientations()),
            [viewportKey]: !hasOrientationPayload
              ? item.viewportOrientations?.[viewportKey] ?? orientationInfo
              : orientationInfo
          },
          viewportTransformStates: {
            ...(item.viewportTransformStates ?? createEmptyMprTransformStates()),
            [viewportKey]: viewportTransformState
          },
          viewportPseudocolorPresets: {
            ...(item.viewportPseudocolorPresets ?? createEmptyMprPseudocolorPresets()),
            [viewportKey]: pseudocolorPreset
          },
          viewportInitialWindowInfos: {
            ...(item.viewportInitialWindowInfos ?? createEmptyMprInitialWindowInfos()),
            [viewportKey]: rememberInitialWindowInfo(item.viewportInitialWindowInfos?.[viewportKey], ww, wl)
          },
          viewportCurrentWindowInfos: {
            ...(item.viewportCurrentWindowInfos ?? createEmptyMprCurrentWindowInfos()),
            [viewportKey]: resolveCurrentWindowInfo(
              item.viewportCurrentWindowInfos?.[viewportKey],
              item.viewportInitialWindowInfos?.[viewportKey],
              ww,
              wl
            )
          },
          viewportLoadingProgress: {
            ...(item.viewportLoadingProgress ?? {}),
            [viewportKey]: null
          },
          // A late move may still be useful for painting. Never let it replace
          // the submitted controls used to build the next multi-plane command.
          mprMipConfig: interimPlane ? item.mprMipConfig : mprMipConfig,
          mprSegmentationConfig,
          mprCrosshairMode: shouldApplyMprMetadataFromImage ? mprCrosshairMode : item.mprCrosshairMode,
          volumePreset,
          volumeRenderConfig,
          render3dMode,
          surfaceRenderConfig,
          volumeValueUnit,
          volumeRenderOptions,
          fourDPhaseCache: nextFourDPhaseCache
        })
      }

      if (item.viewType === '4D') {
        revokeIncomingImageSrcIfNeeded()
        return item
      }

      const previousPetInfo = item.petInfo ?? createDefaultPetInfo(item.seriesId)
      const rawPetInfo = payload.petInfo ?? ((payload as { pet_info?: unknown }).pet_info ?? null)
      const hasPetInfoPayload = typeof rawPetInfo === 'object' && rawPetInfo != null
      const normalizedPetInfo = (
        item.viewType === 'PET' ||
        (item.viewType === 'Montage' && rawPetInfo) ||
        (item.viewType === '3D' && rawPetInfo)
      )
        ? normalizePetInfoPayload(rawPetInfo, previousPetInfo)
        : null
      const pendingPetDisplay = item.petSeriesDisplayPending
      const pendingMatchesIncoming = Boolean(
        normalizedPetInfo &&
        pendingPetDisplay &&
        (pendingPetDisplay.petUnit == null || pendingPetDisplay.petUnit === normalizedPetInfo.petUnit) &&
        (pendingPetDisplay.petWindowMin == null || Math.abs(pendingPetDisplay.petWindowMin - Number(normalizedPetInfo.petWindowMin)) <= 1e-6) &&
        (pendingPetDisplay.petWindowMax == null || Math.abs(pendingPetDisplay.petWindowMax - Number(normalizedPetInfo.petWindowMax)) <= 1e-6) &&
        (pendingPetDisplay.controlWindowMax == null || Math.abs(pendingPetDisplay.controlWindowMax - Number(normalizedPetInfo.controlWindowMax)) <= 1e-6)
      )
      const effectiveNormalizedPetInfo = normalizedPetInfo && pendingPetDisplay && !pendingMatchesIncoming
        ? {
            ...normalizedPetInfo,
            ...(pendingPetDisplay.petUnit
              ? {
                  petUnit: pendingPetDisplay.petUnit,
                  petUnitLabel: previousPetInfo.petUnitLabel
                }
              : {}),
            ...(pendingPetDisplay.petWindowMin != null ? { petWindowMin: pendingPetDisplay.petWindowMin } : {}),
            ...(pendingPetDisplay.petWindowMax != null ? { petWindowMax: pendingPetDisplay.petWindowMax } : {}),
            ...(pendingPetDisplay.controlWindowMax != null
              ? { controlWindowMax: pendingPetDisplay.controlWindowMax }
              : {})
          }
        : normalizedPetInfo
      const singlePseudocolorPreset = (
        item.viewType === 'PET' ||
        (item.viewType === 'Montage' && normalizedPetInfo) ||
        (item.viewType === '3D' && normalizedPetInfo)
      )
        ? normalizePseudocolorPresetKey(effectiveNormalizedPetInfo?.pseudocolorPreset ?? pseudocolorPreset)
        : pseudocolorPreset
      const petInfo = effectiveNormalizedPetInfo
        ? {
            ...effectiveNormalizedPetInfo,
            pseudocolorPreset: singlePseudocolorPreset
          }
        : item.petInfo ?? null
      if (item.viewType === 'PET' && effectiveNormalizedPetInfo) {
        sharedStandalonePetInfos.push({ info: effectiveNormalizedPetInfo, confirmed: !pendingPetDisplay || pendingMatchesIncoming })
      }
      const singleWindowLabel = petInfo
        ? formatStandalonePetWindowLabel(petInfo) ?? windowLabel
        : windowLabel
      const singlePetWindowInfo = petInfo && Number.isFinite(petInfo.petWindowMin) && Number.isFinite(petInfo.petWindowMax)
        ? {
            ww: Math.max(0.000001, Number(petInfo.petWindowMax) - Number(petInfo.petWindowMin)),
            wl: (Number(petInfo.petWindowMax) + Number(petInfo.petWindowMin)) / 2
          }
        : null
      const singlePixelWindowLabel = petInfo ? singleWindowLabel : pixelWindowLabel
      const singleTransformState = hasTransformPayload ? transformState : item.transformState ?? transformState
      const isVolumeView = item.viewType === '3D'
      const singleCornerFallback = withRuntimeCornerInfo(
        mergeCornerInfo(seriesCornerInfo, sliceCornerInfo),
        singleTransformState,
        null,
        null,
        !isVolumeView,
        payload.viewId
      )
      const baseSingleCornerInfo = hasCornerInfoPayload
        ? singleCornerFallback
        : mergePixelRuntimeCornerInfo(
            item.cornerInfo,
            singlePixelWindowLabel,
            singleCornerFallback,
            singleTransformState,
            !isVolumeView
          )
      const singleCornerInfo = item.viewType === 'PET'
        ? normalizeStandalonePetCornerInfo(
            baseSingleCornerInfo,
            petInfo ?? previousPetInfo,
            { preserveExistingPetWindowLabel: hasCornerInfoPayload && !hasPetInfoPayload }
          )
        : isVolumeView
          ? stripVolumeCornerInfo(baseSingleCornerInfo)
          : baseSingleCornerInfo

      if (!preserveCurrentImageSource) {
        revokeObjectUrlIfNeeded(item.imageSrc)
        receivedStackPixels = (item.viewType === 'Stack' || item.viewType === 'PET') && item.viewId === payload.viewId && hasPixels
      }

      return withRenderRevision({
        ...item,
        viewId: payload.viewId ?? item.viewId,
        imageSrc: getIncomingImageSrc(item.imageSrc),
        mtfPlane: payload.mtfPlane ?? (preserveCurrentImageSource ? item.mtfPlane : null),
        sliceLabel,
        windowLabel: singleWindowLabel,
        initialWindowInfo: singlePetWindowInfo ?? (item.viewType === 'Stack'
          ? rememberStackWindow(item.initialWindowInfo, item.currentWindowInfo, item.sliceLabel, payload)
          : rememberInitialWindowInfo(item.initialWindowInfo, ww, wl)) ?? null,
        currentWindowInfo: singlePetWindowInfo ?? resolveCurrentWindowInfo(item.currentWindowInfo, item.initialWindowInfo, ww, wl),
        measurements: hasMeasurementsPayload
          ? preserveMeasurementScopeMetadata((payload.measurements ?? []) as MeasurementOverlay[], item.measurements ?? [])
          : item.measurements ?? [],
        annotations: hasAnnotationsPayload ? preserveAnnotationScopeMetadata(payloadAnnotations, item.annotations ?? []) : item.annotations ?? [],
        scaleBar: hasScaleBarPayload ? scaleBar : item.scaleBar ?? null,
        cornerInfo: singleCornerInfo,
        orientation: isVolumeView || (item.viewType === 'MPR' && payload.viewId === item.viewId)
          ? volumeOrientation(item.orientation)
          : hasOrientationPayload ? orientationInfo : item.orientation ?? orientationInfo,
        transformState: singleTransformState,
        pseudocolorPreset: singlePseudocolorPreset,
        petInfo,
        ...(item.viewType === 'PET' && hasPetInfoPayload ? {
          petFrameVersion,
          pendingMprPetUnit: item.pendingMprPetUnit && item.pendingMprPetUnit.unit === petInfo?.petUnit &&
            payload.viewId && item.pendingMprPetUnit.views.includes(payload.viewId) ? null : item.pendingMprPetUnit
        } : {}),
        petSeriesDisplayPending: pendingMatchesIncoming ? null : item.petSeriesDisplayPending,
        mprMipConfig,
        mprSegmentationConfig,
        mprCrosshairMode,
        volumePreset,
        volumeRenderConfig,
        render3dMode,
        surfaceRenderConfig,
        volumeValueUnit,
        volumeRenderOptions,
        loadingProgress: null
      })
    })
    // Only accepted pixels can invalidate a sample. Clear the old corner text
    // before Vue paints and request a value using the newly registered frame.
    if (remoteHoverChanged && payload.viewId) options.refreshRemoteHover?.(payload.viewId)
    // Local pseudocolor publishes synchronously. Finish the tab update first
    // so the corrected numeric frame is not overwritten by the rejected one.
    if (restorePanePreset && payload.viewId) {
      void emitViewOperationWithAck({
        viewId: payload.viewId, opType: VIEW_OPERATION_TYPES.pseudocolor, pseudocolorPreset: restorePanePreset
      })
    }
    if (receivedStackPixels && payload.viewId) {
      completeInitialStackFrame(tabKey, payload.viewId, !!preparedImageSrc?.startsWith('slice:'))
    }
    const sharedUpdate = sharedStandalonePetInfos.at(-1)
    if (sharedUpdate) {
      const sharedInfo = sharedUpdate.info
      rememberPetSeriesDisplayInfo(sharedInfo)
      options.viewerTabs.value = options.viewerTabs.value.map((item) => {
        if (item.seriesId !== sharedInfo.seriesId || item.viewType !== 'Montage') {
          return item
        }
        const petWindowMin = Number(sharedInfo.petWindowMin ?? 0)
        const petWindowMax = Number(sharedInfo.petWindowMax ?? 0)
        return {
          ...item,
          petInfo: {
            ...sharedInfo,
            pseudocolorPreset: item.pseudocolorPreset
          },
          petSeriesDisplayPending: sharedUpdate.confirmed ? null : item.petSeriesDisplayPending,
          ...(Number.isFinite(petWindowMin) && Number.isFinite(petWindowMax) && petWindowMax > petWindowMin
            ? {
                currentWindowInfo: {
                  ww: petWindowMax - petWindowMin,
                  wl: (petWindowMax + petWindowMin) / 2
                }
              }
            : {})
        }
      })
    }
    if (mprCrosshairSettlingCompletionUpdate) {
      options.completeActiveMprCrosshairDragLock(mprCrosshairSettlingCompletionUpdate)
    }
  }

  function updateMprState(tabKey: string, payload: Partial<ViewImageResponse>): void {
    // Batched crosshair state belongs to the image bytes carrying the same
    // batch id. Applying this socket event early would briefly combine the
    // new crosshair/slice metadata with pixels from the previous revision.
    if (String(payload.mprBatchId ?? '').trim()) {
      return
    }
    let mprStateCompletionUpdate: IncomingMprViewportUpdate | null = null
    options.viewerTabs.value = options.viewerTabs.value.map((item) => {
      if (item.key !== tabKey || (item.viewType !== 'MPR' && item.viewType !== '4D')) {
        return item
      }

      const fourDViewportMatch = item.viewType === '4D' ? findFourDPhaseViewportByViewId(item, payload.viewId) : null
      const currentViewportKey = Object.entries(item.viewportViewIds ?? {}).find(([, viewId]) => viewId === payload.viewId)?.[0] as
        | MprViewportKey
        | undefined
      const viewportKey = currentViewportKey ?? fourDViewportMatch?.viewportKey
      if (!viewportKey) {
        return item
      }
      const activeFourDPhaseKey =
        item.viewType === '4D' ? getFourDPhaseKey(clampFourDPhaseIndex(item, item.fourDPhaseIndex ?? 0)) : null

      const rawMprRevision = payload.mprRevision ?? ((payload as { mpr_revision?: unknown }).mpr_revision ?? null)
      const mprRevision = normalizeMprRevision(rawMprRevision)
      const acceptedMprStateRevision =
        item.viewType === '4D' && fourDViewportMatch
          ? item.fourDPhaseCache?.[fourDViewportMatch.phaseKey]?.viewportMprStateRevisions?.[viewportKey] ?? null
          : item.viewportMprStateRevisions?.[viewportKey] ?? null
      if (mprRevision != null && acceptedMprStateRevision != null && mprRevision < acceptedMprStateRevision) {
        return item
      }
      mprStateCompletionUpdate = {
        tabKey,
        viewportKey,
        phaseKey: item.viewType === '4D' ? fourDViewportMatch?.phaseKey ?? activeFourDPhaseKey : null,
        mprRevision
      }
      invalidateRenderedExportToken(fourDViewportMatch
        ? item.fourDPhaseCache?.[fourDViewportMatch.phaseKey]?.viewportImages?.[viewportKey]
        : item.viewportImages?.[viewportKey])

      const sliceLabel = payload.slice_info
        ? `${payload.slice_info.current + 1} / ${payload.slice_info.total}`
        : item.viewportSliceLabels?.[viewportKey] ?? item.sliceLabel
      const ww = payload.window_info?.ww
      const wl = payload.window_info?.wl
      const windowLabel = formatWindowInfoLabel(ww, wl) ?? item.windowLabel
      const pixelWindowLabel = ww != null || wl != null ? windowLabel : null
      const metadataSeriesId =
        item.viewType === '4D' && fourDViewportMatch
          ? resolveFourDPhaseSeriesId(item, fourDViewportMatch.phaseKey)
          : item.seriesId
      const seriesCornerInfo =
        options.seriesCornerInfoMap.value[metadataSeriesId] ??
        options.seriesCornerInfoMap.value[item.seriesId] ??
        createEmptyCornerInfo()
      const hasCornerInfoPayload = payload.cornerInfo != null
      const stateCornerInfoBase = hasCornerInfoPayload
        ? mergeCornerInfo(seriesCornerInfo, options.stripHoverCornerInfo(normalizeImageCornerInfo(payload)))
        : null
      const mprCursor = normalizeMprCursorInfo(payload.mprCursor ?? ((payload as { mpr_cursor?: unknown }).mpr_cursor ?? null))
      const mprFrame = normalizeMprFrameInfo(payload.mprFrame ?? ((payload as { mpr_frame?: unknown }).mpr_frame ?? null))
      const mprPlane = normalizeMprPlaneInfo(payload.mprPlane ?? ((payload as { mpr_plane?: unknown }).mpr_plane ?? null))
      const mprCrosshair = payload.mpr_crosshair ?? ((payload as { mprCrosshair?: ViewImageResponse['mpr_crosshair'] }).mprCrosshair ?? null)
      const rawScaleBar = payload.scaleBar ?? ((payload as { scale_bar?: unknown }).scale_bar ?? null)
      const scaleBar = rawScaleBar != null ? normalizeScaleBarInfo(rawScaleBar) : null
      const orientationInfo = payload.orientation != null ? normalizeOrientationInfo(payload.orientation) : null
      const transformState = payload.transform ?? null
      const mprMipConfig = normalizeMprMipConfig(payload.mprMipConfig, item.mprMipConfig ?? createDefaultMprMipConfig())
      const currentMprSegmentationConfig = normalizeMprSegmentationConfig(
        item.mprSegmentationConfig,
        createDefaultMprSegmentationConfig()
      )
      const allowSegmentationOverlayUpdate = !segmentationRejected(item.mprSegmentationDelivery)
      const mprSegmentationPayload = allowSegmentationOverlayUpdate ? getMprSegmentationConfigPayload(payload) : null
      const incomingMprSegmentationConfig = normalizeMprSegmentationConfig(
        mprSegmentationPayload,
        currentMprSegmentationConfig
      )
      const mprSegmentationOverlayPayload = allowSegmentationOverlayUpdate ? getMprSegmentationOverlayPayload(payload) : null
      const hasMprSegmentationOverlayUpdate = allowSegmentationOverlayUpdate && hasMprSegmentationOverlayPayload(payload)
      const mprSegmentationDisplayBoxesByRegionId = hasMprSegmentationOverlayUpdate
        ? getMprSegmentationDisplayBoxesByRegionId(mprSegmentationOverlayPayload)
        : undefined
      const isStaleMprSegmentationPreview =
        mprSegmentationPayload != null &&
        isStaleMprSegmentationPreviewConfig(currentMprSegmentationConfig, incomingMprSegmentationConfig)
      const mprSegmentationConfig = mprSegmentationPayload == null
        ? currentMprSegmentationConfig
        : isStaleMprSegmentationPreview
          ? currentMprSegmentationConfig
          : mergeMprSegmentationPreviewConfig(currentMprSegmentationConfig, incomingMprSegmentationConfig, {
              displayBoxesByRegionId: mprSegmentationDisplayBoxesByRegionId
            })
      const shouldAcceptMprSegmentationOverlay =
        hasMprSegmentationOverlayUpdate &&
        (
          mprSegmentationPayload == null ||
          (isStaleMprSegmentationPreview && hasMprSegmentationOverlayRenderablePayload(mprSegmentationOverlayPayload)) ||
          incomingMprSegmentationConfig.clientRevision >= currentMprSegmentationConfig.clientRevision
        )
      const shouldClearMprSegmentationProgress =
        mprSegmentationPayload != null &&
        !mprSegmentationConfig.thresholdRegions.some((region) => region.enabled && region.stats == null)
      const mprCrosshairMode = payload.mprCrosshairMode === 'double-oblique' ? 'double-oblique' : item.mprCrosshairMode ?? 'orthogonal'
      const rawPetInfo = payload.petInfo ?? ((payload as { pet_info?: unknown }).pet_info ?? null)
      const nextPetInfo = rawPetInfo
        ? normalizePetInfoPayload(rawPetInfo, item.petInfo ?? createDefaultPetInfo(item.seriesId))
        : item.petInfo ?? null
      const stateWindowLabel = nextPetInfo
        ? formatStandalonePetWindowLabel(nextPetInfo) ?? windowLabel
        : windowLabel
      const statePixelWindowLabel = nextPetInfo ? stateWindowLabel : pixelWindowLabel

      let nextFourDPhaseCache = item.fourDPhaseCache
      if (item.viewType === '4D' && fourDViewportMatch) {
        const phase = getFourDPhaseByKey(item, fourDViewportMatch.phaseKey)
        const existingPhaseCache = item.fourDPhaseCache?.[fourDViewportMatch.phaseKey]
        const phaseCacheSeed = createFourDPhaseCacheSeed(phase, existingPhaseCache)
        const phaseViewportTransformState = transformState ?? phaseCacheSeed.viewportTransformStates?.[viewportKey] ?? createDefaultTransformInfo()
        const phaseStateCornerInfo = stateCornerInfoBase
          ? withRuntimeCornerInfo(stateCornerInfoBase, phaseViewportTransformState, null, null, false, payload.viewId)
          : null
        nextFourDPhaseCache = {
          ...(item.fourDPhaseCache ?? {}),
          [fourDViewportMatch.phaseKey]: {
            ...phaseCacheSeed,
            windowLabel,
            initialWindowInfo: rememberInitialWindowInfo(phaseCacheSeed.initialWindowInfo, ww, wl) ?? null,
            currentWindowInfo: resolveCurrentWindowInfo(
              phaseCacheSeed.currentWindowInfo,
              phaseCacheSeed.initialWindowInfo,
              ww,
              wl
            ),
            viewportInitialWindowInfos: {
              ...(phaseCacheSeed.viewportInitialWindowInfos ?? createEmptyMprInitialWindowInfos()),
              [viewportKey]: rememberInitialWindowInfo(phaseCacheSeed.viewportInitialWindowInfos?.[viewportKey], ww, wl)
            },
            viewportCurrentWindowInfos: {
              ...(phaseCacheSeed.viewportCurrentWindowInfos ?? createEmptyMprCurrentWindowInfos()),
              [viewportKey]: resolveCurrentWindowInfo(
                phaseCacheSeed.viewportCurrentWindowInfos?.[viewportKey],
                phaseCacheSeed.viewportInitialWindowInfos?.[viewportKey],
                ww,
                wl
              )
            },
            mprCursor: mprCursor ?? phaseCacheSeed.mprCursor ?? null,
            mprFrame: mprFrame ?? phaseCacheSeed.mprFrame ?? null,
            mprRevision: maxMprRevision(phaseCacheSeed.mprRevision, mprRevision),
            viewportMprStateRevisions: mergeViewportMprRevision(
              phaseCacheSeed.viewportMprStateRevisions,
              viewportKey,
              mprRevision
            ),
            viewportSliceLabels: {
              ...(phaseCacheSeed.viewportSliceLabels ?? createEmptyMprSliceLabels()),
              [viewportKey]: sliceLabel
            },
            viewportPlanes: {
              ...(phaseCacheSeed.viewportPlanes ?? createEmptyMprPlanes()),
              [viewportKey]: mprPlane ?? phaseCacheSeed.viewportPlanes?.[viewportKey] ?? null
            },
            viewportCrosshairs: {
              ...(phaseCacheSeed.viewportCrosshairs ?? createEmptyMprCrosshairs()),
              [viewportKey]: mprCrosshair ?? phaseCacheSeed.viewportCrosshairs?.[viewportKey] ?? null
            },
            viewportCornerInfos: {
              ...(phaseCacheSeed.viewportCornerInfos ?? createEmptyMprCornerInfos()),
              [viewportKey]: phaseStateCornerInfo ?? mergePixelRuntimeCornerInfo(
                phaseCacheSeed.viewportCornerInfos?.[viewportKey],
                pixelWindowLabel,
                mergeTransformCornerInfoTag(createEmptyCornerInfo(), phaseViewportTransformState, false),
                phaseViewportTransformState,
                false
              )
            },
            viewportScaleBars: {
              ...(phaseCacheSeed.viewportScaleBars ?? createEmptyMprScaleBars()),
              [viewportKey]: scaleBar ?? phaseCacheSeed.viewportScaleBars?.[viewportKey] ?? null
            },
            viewportOrientations: {
              ...(phaseCacheSeed.viewportOrientations ?? createEmptyMprOrientations()),
              [viewportKey]: orientationInfo ?? phaseCacheSeed.viewportOrientations?.[viewportKey] ?? createEmptyOrientationInfo()
            },
            viewportTransformStates: {
              ...(phaseCacheSeed.viewportTransformStates ?? createEmptyMprTransformStates()),
              [viewportKey]: phaseViewportTransformState
            }
          }
        }
      }

      if (item.viewType === '4D' && !currentViewportKey) {
        const activePhaseIndex = clampFourDPhaseIndex(item, item.fourDPhaseIndex ?? 0)
        if (
          fourDViewportMatch?.phaseKey === getFourDPhaseKey(activePhaseIndex) &&
          isFourDPhaseDisplayed(item, fourDViewportMatch.phaseKey)
        ) {
          const nextItem = {
            ...item,
            fourDPhaseCache: nextFourDPhaseCache,
            mprCrosshairMode,
            mprMipConfig,
            mprSegmentationConfig
          }
          return {
            ...nextItem,
            ...getFourDPhaseDisplayState(nextItem, activePhaseIndex, options.seriesCornerInfoMap.value)
          }
        }
        return {
          ...item,
          fourDPhaseCache: nextFourDPhaseCache,
          mprCrosshairMode,
          mprMipConfig,
          mprSegmentationConfig
        }
      }

      const viewportTransformState = transformState ?? item.viewportTransformStates?.[viewportKey] ?? createDefaultTransformInfo()
      const stateCornerInfo = stateCornerInfoBase
        ? withRuntimeCornerInfo(stateCornerInfoBase, viewportTransformState, null, null, false, payload.viewId)
        : null
      const rawViewportCornerInfo = stateCornerInfo ?? mergePixelRuntimeCornerInfo(
        item.viewportCornerInfos?.[viewportKey],
        statePixelWindowLabel,
        mergeTransformCornerInfoTag(createEmptyCornerInfo(), viewportTransformState, false),
        viewportTransformState,
        false
      )
      const viewportCornerInfo = nextPetInfo
        ? normalizePetWindowCornerInfo(rawViewportCornerInfo, stateWindowLabel)
        : rawViewportCornerInfo

      return {
        ...item,
        petInfo: nextPetInfo,
        windowLabel: stateWindowLabel,
        initialWindowInfo: rememberInitialWindowInfo(item.initialWindowInfo, ww, wl) ?? null,
        currentWindowInfo: resolveCurrentWindowInfo(item.currentWindowInfo, item.initialWindowInfo, ww, wl),
        mprCursor: mprCursor ?? item.mprCursor ?? null,
        mprFrame: mprFrame ?? item.mprFrame ?? null,
        mprRevision: maxMprRevision(item.mprRevision, mprRevision),
        viewportMprStateRevisions: mergeViewportMprRevision(item.viewportMprStateRevisions, viewportKey, mprRevision),
        viewportSliceLabels: {
          ...(item.viewportSliceLabels ?? createEmptyMprSliceLabels()),
          [viewportKey]: sliceLabel
        },
        viewportPlanes: {
          ...(item.viewportPlanes ?? createEmptyMprPlanes()),
          [viewportKey]: mprPlane ?? item.viewportPlanes?.[viewportKey] ?? null
        },
        viewportCrosshairs: {
          ...(item.viewportCrosshairs ?? createEmptyMprCrosshairs()),
          [viewportKey]: mprCrosshair ?? item.viewportCrosshairs?.[viewportKey] ?? null
        },
        viewportCornerInfos: {
          ...(item.viewportCornerInfos ?? createEmptyMprCornerInfos()),
          [viewportKey]: viewportCornerInfo
        },
        viewportScaleBars: {
          ...(item.viewportScaleBars ?? createEmptyMprScaleBars()),
          [viewportKey]: scaleBar ?? item.viewportScaleBars?.[viewportKey] ?? null
        },
        viewportSegmentationOverlays: {
          ...(item.viewportSegmentationOverlays ?? createEmptyMprSegmentationOverlays()),
          [viewportKey]: shouldAcceptMprSegmentationOverlay
            ? mprSegmentationOverlayPayload ?? null
            : retainMprOverlay(item, viewportKey, mprPlane)
        },
        viewportOrientations: {
          ...(item.viewportOrientations ?? createEmptyMprOrientations()),
          [viewportKey]: orientationInfo ?? item.viewportOrientations?.[viewportKey] ?? createEmptyOrientationInfo()
        },
        viewportTransformStates: {
          ...(item.viewportTransformStates ?? createEmptyMprTransformStates()),
          [viewportKey]: viewportTransformState
        },
        viewportInitialWindowInfos: {
          ...(item.viewportInitialWindowInfos ?? createEmptyMprInitialWindowInfos()),
          [viewportKey]: rememberInitialWindowInfo(item.viewportInitialWindowInfos?.[viewportKey], ww, wl)
        },
        viewportCurrentWindowInfos: {
          ...(item.viewportCurrentWindowInfos ?? createEmptyMprCurrentWindowInfos()),
          [viewportKey]: resolveCurrentWindowInfo(
            item.viewportCurrentWindowInfos?.[viewportKey],
            item.viewportInitialWindowInfos?.[viewportKey],
            ww,
            wl
          )
        },
        viewportLoadingProgress: shouldClearMprSegmentationProgress
          ? MPR_VIEWPORT_KEYS.reduce<Partial<Record<MprViewportKey, ViewProgressInfo | null>>>(
              (progress, key) => {
                progress[key] = null
                return progress
              },
              { ...(item.viewportLoadingProgress ?? {}) }
            )
          : item.viewportLoadingProgress,
        mprMipConfig,
        mprSegmentationConfig,
        mprCrosshairMode,
        fourDPhaseCache: nextFourDPhaseCache
      }
    })
    if (mprStateCompletionUpdate) {
      options.completeActiveMprCrosshairDragLock(mprStateCompletionUpdate)
    }
  }

  function normalizeProgressNumber(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return null
    }
    return Math.max(0, Math.min(100, value))
  }

  function localizeViewProgressMessage(value: unknown): string | null {
    if (typeof value !== 'string' || !value) {
      return null
    }
    const surfaceMessages: Record<string, [string, string]> = {
      '正在准备 Surface 数据...': ['正在准备 Surface 数据...', 'Preparing Surface data...'],
      '正在提取 Surface 等值面...': ['正在提取 Surface 等值面...', 'Extracting the Surface mesh...'],
      '正在复用 Surface 网格...': ['正在复用 Surface 网格...', 'Reusing the cached Surface mesh...'],
      'Surface 表面优化完成': ['Surface 表面优化完成', 'Surface optimization complete'],
      '正在更新 Surface 材质...': ['正在更新 Surface 材质...', 'Updating Surface material...']
    }
    const localized = surfaceMessages[value]
    return localized ? viewMessage(localized[0], localized[1]) : value
  }

  function normalizeViewProgressPayload(payload: ViewProgressInfo | undefined): ViewProgressInfo | null {
    if (!payload) {
      return null
    }

    const record = payload as unknown as Record<string, unknown>
    const viewId = typeof record.viewId === 'string' ? record.viewId : typeof record.view_id === 'string' ? record.view_id : ''
    if (!viewId) {
      return null
    }

    const phase = typeof record.phase === 'string' && record.phase ? record.phase : 'render'
    const loadedCount = typeof record.loadedCount === 'number'
      ? record.loadedCount
      : typeof record.loaded_count === 'number'
        ? record.loaded_count
        : null
    const totalCount = typeof record.totalCount === 'number'
      ? record.totalCount
      : typeof record.total_count === 'number'
        ? record.total_count
        : null

    return {
      viewId,
      phase,
      progressPercent: normalizeProgressNumber(record.progressPercent ?? record.progress_percent),
      loadedCount,
      totalCount,
      message: localizeViewProgressMessage(record.message)
    }
  }

  function isLikelyCtWindowLeakedIntoPetRange(minValue: number | null | undefined, maxValue: number | null | undefined, fusionInfo: FusionInfo): boolean {
    if (typeof minValue !== 'number' || typeof maxValue !== 'number') {
      return false
    }
    const unit = String(fusionInfo.petUnit ?? fusionInfo.petUnitLabel ?? '').toLowerCase()
    const isPetQuantUnit = unit.includes('suv') || unit.includes('sul') || unit.includes('g/ml')
    return isPetQuantUnit && minValue < -1 && maxValue >= 100
  }

  // A signed, calibrated SUV range can resemble an ordinary CT window. Never
  // use a previous frame or the default PET controls as evidence for this one.
  function confirmsPetRange(record: Record<string, unknown>, pet: unknown): boolean {
    if (!pet || typeof pet !== 'object') return false
    const source = pet as Record<string, unknown>
    const series = record.petSeriesId ?? record.pet_series_id
    const unit = record.petUnit ?? record.pet_unit
    const low = record.petWindowMin ?? record.pet_window_min
    const high = record.petWindowMax ?? record.pet_window_max
    return typeof series === 'string' && series.length > 0 && series === (source.seriesId ?? source.series_id)
      && typeof unit === 'string' && unit.length > 0 && unit === (source.petUnit ?? source.pet_unit)
      && typeof low === 'number' && Number.isFinite(low) && low === (source.petWindowMin ?? source.pet_window_min)
      && typeof high === 'number' && Number.isFinite(high) && high === (source.petWindowMax ?? source.pet_window_max)
      && low < high
  }

  function normalizeFusionPetWindowRange(
    minCandidate: unknown,
    maxCandidate: unknown,
    fallback: FusionInfo,
    nextInfo: Pick<FusionInfo, 'petUnit' | 'petUnitLabel'>,
    confirmed: boolean
  ): { min: number | null | undefined; max: number | null | undefined } {
    const minValue = typeof minCandidate === 'number' && Number.isFinite(minCandidate) ? Number(minCandidate) : fallback.petWindowMin
    const maxValue = typeof maxCandidate === 'number' && Number.isFinite(maxCandidate) ? Number(maxCandidate) : fallback.petWindowMax
    const candidateInfo = {
      ...fallback,
      petUnit: nextInfo.petUnit,
      petUnitLabel: nextInfo.petUnitLabel
    }
    if (confirmed || !isLikelyCtWindowLeakedIntoPetRange(minValue, maxValue, candidateInfo)) {
      return { min: minValue, max: maxValue }
    }
    const fallbackIsLeaked = isLikelyCtWindowLeakedIntoPetRange(fallback.petWindowMin, fallback.petWindowMax, candidateInfo)
    return {
      min: fallbackIsLeaked ? DEFAULT_FUSION_PET_WINDOW_MIN : fallback.petWindowMin,
      max: fallbackIsLeaked ? DEFAULT_FUSION_PET_WINDOW_MAX : fallback.petWindowMax
    }
  }

  function formatPetWindowLabel(info: Pick<FusionInfo, 'petWindowMin' | 'petWindowMax' | 'petUnit' | 'petUnitLabel'>): string | null {
    const minValue =
      typeof info.petWindowMin === 'number' && Number.isFinite(info.petWindowMin)
        ? info.petWindowMin
        : DEFAULT_FUSION_PET_WINDOW_MIN
    const maxValue =
      typeof info.petWindowMax === 'number' && Number.isFinite(info.petWindowMax)
        ? info.petWindowMax
        : DEFAULT_FUSION_PET_WINDOW_MAX
    // Put the normalization before the range so it survives ellipsis in a narrow pane.
    // A mass concentration alone cannot distinguish SUL from SUVbw.
    const unit = info.petUnit
    const normalized = unit === 'SUVbw' || unit === 'SUVbsa' || unit === 'SUL'
    const prefix = normalized ? unit : 'PET'
    const unitLabel = normalized
      ? (unit === 'SUVbsa' ? 'cm²/ml' : 'g/ml')
      : stripTrailingUnitDetail(info.petUnitLabel || unit || '')
    const bound = (value: number) => value !== 0 && Math.abs(value) < 0.01
      ? formatPetWindowNumber(value) : value.toFixed(2)
    const [low, high] = formatWindowBounds(minValue, maxValue, bound)
    return `${prefix}:${low}--${high}${unitLabel}`.trim()
  }

  function formatFusionPetWindowLabel(fusionInfo: FusionInfo): string | null {
    return formatPetWindowLabel(fusionInfo)
  }

  function formatStandalonePetWindowLabel(petInfo: PetInfo): string | null {
    return formatPetWindowLabel(petInfo)
  }

  function stripTrailingUnitDetail(value: string): string {
    return value.replace(/\s*\([^)]*\)\s*$/, '').trim()
  }

  const petWindowPrefix = /^(?:SUV(?:bw|bsa)?|SUL|PET)\s*:/i

  function isPetWindowCornerLine(line: string): boolean {
    const value = line.trim()
    return petWindowPrefix.test(value) || /^W\s*:/i.test(value) || /^WW\b/i.test(value)
  }

  function stripPetWindowCornerInfo(cornerInfo: CornerInfo, options: { hideMipSourceSliceLine?: boolean } = {}): CornerInfo {
    const sliceThicknessLines = new Set(cornerInfo.tags?.sliceThickness ?? [])
    const shouldDropLine = (line: string): boolean =>
      isPetWindowCornerLine(line) || (options.hideMipSourceSliceLine === true && sliceThicknessLines.has(line))
    const nextTags = { ...(cornerInfo.tags ?? {}) }
    delete nextTags.windowLevel
    if (options.hideMipSourceSliceLine === true) {
      delete nextTags.imageIndex
      delete nextTags.sliceThickness
    }
    return {
      ...cornerInfo,
      topLeft: cornerInfo.topLeft.filter((line) => !shouldDropLine(line)),
      topRight: cornerInfo.topRight.filter((line) => !shouldDropLine(line)),
      bottomLeft: cornerInfo.bottomLeft.filter((line) => !shouldDropLine(line)),
      bottomRight: cornerInfo.bottomRight.filter((line) => !shouldDropLine(line)),
      tags: nextTags
    }
  }

  function normalizePetWindowCornerInfo(
    cornerInfo: CornerInfo,
    label: string | null,
    options: { hideMipSourceSliceLine?: boolean } = {}
  ): CornerInfo {
    if (!label) {
      return stripPetWindowCornerInfo(cornerInfo, options)
    }
    const sliceThicknessLines = new Set(cornerInfo.tags?.sliceThickness ?? [])
    const shouldHideLine = (line: string): boolean =>
      options.hideMipSourceSliceLine === true && sliceThicknessLines.has(line)
    const normalizeLines = (lines: string[], insertLabel: boolean): string[] => {
      const nextLines = lines
        .map((line) => (isPetWindowCornerLine(line) ? (insertLabel ? label : '') : line))
        .filter((line) => line && !shouldHideLine(line))
      if (insertLabel && !nextLines.includes(label)) {
        nextLines.unshift(label)
      }
      return [...new Set(nextLines)]
    }
    const nextTags: CornerInfo['tags'] = { ...(cornerInfo.tags ?? {}), windowLevel: [label] }
    if (options.hideMipSourceSliceLine === true) {
      delete nextTags.imageIndex
      delete nextTags.sliceThickness
    }
    return {
      ...cornerInfo,
      topLeft: normalizeLines(cornerInfo.topLeft, false),
      topRight: normalizeLines(cornerInfo.topRight, false),
      bottomLeft: normalizeLines(cornerInfo.bottomLeft, true),
      bottomRight: normalizeLines(cornerInfo.bottomRight, false),
      tags: nextTags
    }
  }

  function findExistingPetWindowLabel(cornerInfo: CornerInfo): string | null {
    const candidates = [
      ...(cornerInfo.tags?.windowLevel ?? []),
      ...cornerInfo.bottomLeft,
      ...cornerInfo.bottomRight,
      ...cornerInfo.topLeft,
      ...cornerInfo.topRight
    ]
    const line = candidates.find((item) => petWindowPrefix.test(item.trim()))?.trim()
    // A corner-only frame may carry a new server's explicit suffix. Preserve
    // unqualified legacy captions without inferring a unit from a prior frame.
    return line?.replace(/^SUV(:.+?)\s*\((SUVbw|SUVbsa|SUL)\)$/, '$2$1') ?? null
  }

  function normalizeStandalonePetCornerInfo(
    cornerInfo: CornerInfo,
    petInfo: PetInfo,
    options: { preserveExistingPetWindowLabel?: boolean } = {}
  ): CornerInfo {
    const label = options.preserveExistingPetWindowLabel === true
      ? findExistingPetWindowLabel(cornerInfo) ?? formatStandalonePetWindowLabel(petInfo)
      : formatStandalonePetWindowLabel(petInfo)
    return normalizePetWindowCornerInfo(cornerInfo, label)
  }

  function normalizeFusionPetCornerInfo(cornerInfo: CornerInfo, fusionInfo: FusionInfo, paneKey: FusionPaneKey): CornerInfo {
    if (paneKey === FUSION_CT_AXIAL_PANE_KEY) return cornerInfo
    const label = formatFusionPetWindowLabel(fusionInfo)
    const isPetOnlyPane = paneKey === FUSION_PET_AXIAL_PANE_KEY || paneKey === FUSION_PET_CORONAL_MIP_PANE_KEY
    const isMipPane = paneKey === FUSION_PET_CORONAL_MIP_PANE_KEY
    if (isPetOnlyPane) {
      return normalizePetWindowCornerInfo(cornerInfo, label, { hideMipSourceSliceLine: isMipPane })
    }
    return normalizePetWindowCornerInfo(cornerInfo, label)
  }

  function normalizeFusionInfoPayload(value: unknown, fallback: FusionInfo, rawPetInfo?: unknown): FusionInfo {
    if (typeof value !== 'object' || value == null) {
      return fallback
    }

    const record = value as Record<string, unknown>
    const registrationRecord =
      typeof record.registration === 'object' && record.registration != null
        ? (record.registration as Record<string, unknown>)
        : {}
    const numberOrFallback = (candidate: unknown, fallbackValue: number): number =>
      typeof candidate === 'number' && Number.isFinite(candidate) ? candidate : fallbackValue
    const paneRoleCandidate = record.paneRole ?? record.pane_role
    const petPresetCandidate = record.petPseudocolorPreset ?? record.pet_pseudocolor_preset
    const ctPresetCandidate = record.ctPseudocolorPreset ?? record.ct_pseudocolor_preset
    const petPanePresetCandidate = record.petPanePseudocolorPreset ?? record.pet_pane_pseudocolor_preset
    const mipPresetCandidate = record.mipPseudocolorPreset ?? record.mip_pseudocolor_preset
    const petUnitCandidate = record.petUnit ?? record.pet_unit
    const petUnitLabelCandidate = record.petUnitLabel ?? record.pet_unit_label
    const petUnit = typeof petUnitCandidate === 'string' ? petUnitCandidate : fallback.petUnit
    const petUnitLabel = typeof petUnitLabelCandidate === 'string' ? petUnitLabelCandidate : fallback.petUnitLabel
    const petWindow = normalizeFusionPetWindowRange(
      record.petWindowMin ?? record.pet_window_min,
      record.petWindowMax ?? record.pet_window_max,
      fallback,
      { petUnit, petUnitLabel },
      confirmsPetRange(record, rawPetInfo)
    )
    const target = record.fusionWindowTarget ?? record.fusion_window_target
    return {
      paneRole: typeof paneRoleCandidate === 'string' ? paneRoleCandidate : fallback.paneRole,
      ctSeriesId: typeof (record.ctSeriesId ?? record.ct_series_id) === 'string'
        ? String(record.ctSeriesId ?? record.ct_series_id)
        : fallback.ctSeriesId,
      petSeriesId: typeof (record.petSeriesId ?? record.pet_series_id) === 'string'
        ? String(record.petSeriesId ?? record.pet_series_id)
        : fallback.petSeriesId,
      petPseudocolorPreset: typeof petPresetCandidate === 'string'
        ? normalizeFusionPetPseudocolorPresetKey(petPresetCandidate)
        : fallback.petPseudocolorPreset,
      ctPseudocolorPreset: typeof ctPresetCandidate === 'string'
        ? normalizePseudocolorPresetKey(ctPresetCandidate)
        : fallback.ctPseudocolorPreset,
      petPanePseudocolorPreset: typeof petPanePresetCandidate === 'string'
        ? normalizePseudocolorPresetKey(petPanePresetCandidate)
        : fallback.petPanePseudocolorPreset,
      mipPseudocolorPreset: typeof mipPresetCandidate === 'string'
        ? normalizePseudocolorPresetKey(mipPresetCandidate)
        : fallback.mipPseudocolorPreset,
      petUnit,
      petUnitLabel,
      petWindowMin: petWindow.min,
      petWindowMax: petWindow.max,
      fusionWindowTarget: target === 'ct' || target === 'pet'
        ? target
        : fallback.fusionWindowTarget ?? 'ct',
      frameOfReferenceMatched: typeof (record.frameOfReferenceMatched ?? record.frame_of_reference_matched) === 'boolean'
        ? Boolean(record.frameOfReferenceMatched ?? record.frame_of_reference_matched)
        : fallback.frameOfReferenceMatched ?? true,
      alpha: numberOrFallback(record.alpha, fallback.alpha),
      revision: numberOrFallback(record.revision, fallback.revision),
      registration: {
        translateRowMm: numberOrFallback(
          registrationRecord.translateRowMm ?? registrationRecord.translate_row_mm,
          fallback.registration.translateRowMm
        ),
        translateColMm: numberOrFallback(
          registrationRecord.translateColMm ?? registrationRecord.translate_col_mm,
          fallback.registration.translateColMm
        ),
        rotationDegrees: numberOrFallback(
          registrationRecord.rotationDegrees ?? registrationRecord.rotation_degrees,
          fallback.registration.rotationDegrees
        ),
        saved: typeof registrationRecord.saved === 'boolean' ? registrationRecord.saved : fallback.registration.saved
      }
    }
  }

  function normalizeFusionCompositeInfoPayload(
    value: unknown,
    fallbackInfo: FusionInfo
  ): FusionCompositeInfo | null {
    if (typeof value !== 'object' || value == null) {
      return null
    }

    const record = value as Record<string, unknown>
    const revision = record.revision
    const alpha = record.alpha
    const width = record.width
    const height = record.height
    if (
      typeof revision !== 'number' ||
      !Number.isFinite(revision) ||
      typeof alpha !== 'number' ||
      !Number.isFinite(alpha) ||
      typeof width !== 'number' ||
      !Number.isFinite(width) ||
      typeof height !== 'number' ||
      !Number.isFinite(height)
    ) {
      return null
    }

    const normalizedInfo = normalizeFusionInfoPayload(
      {
        paneRole: fallbackInfo.paneRole,
        ctSeriesId: fallbackInfo.ctSeriesId,
        petSeriesId: fallbackInfo.petSeriesId,
        petPseudocolorPreset: fallbackInfo.petPseudocolorPreset,
        petUnit: fallbackInfo.petUnit,
        petUnitLabel: fallbackInfo.petUnitLabel,
        petWindowMin: fallbackInfo.petWindowMin,
        petWindowMax: fallbackInfo.petWindowMax,
        alpha,
        revision,
        registration: record.registration
      },
      fallbackInfo
    )
    const layers = Array.isArray(record.layers)
      ? record.layers
          .filter((layer): layer is Record<string, unknown> => typeof layer === 'object' && layer != null)
          .map((layer) => ({
            key: typeof layer.key === 'string' ? layer.key : '',
            role: typeof layer.role === 'string' ? layer.role : '',
            imageFormat: typeof (layer.imageFormat ?? layer.image_format) === 'string'
              ? String(layer.imageFormat ?? layer.image_format)
              : 'png'
          }))
          .filter((layer) => layer.key && layer.role)
      : []

    return {
      mode: typeof record.mode === 'string' ? record.mode : 'ctPetLayers',
      revision: normalizedInfo.revision,
      alpha: normalizedInfo.alpha,
      registration: normalizedInfo.registration,
      width: Math.max(0, Math.round(width)),
      height: Math.max(0, Math.round(height)),
      layers,
      primaryImageUnchanged: record.primaryImageUnchanged === true || record.primary_image_unchanged === true
    }
  }

  function normalizePetInfoPayload(value: unknown, fallback: PetInfo): PetInfo {
    if (typeof value !== 'object' || value == null) {
      return fallback
    }

    const record = value as Record<string, unknown>
    const petWindowMin = record.petWindowMin ?? record.pet_window_min
    const petWindowMax = record.petWindowMax ?? record.pet_window_max
    const numberOrFallback = (candidate: unknown, fallbackValue: number | null | undefined): number | null | undefined =>
      typeof candidate === 'number' && Number.isFinite(candidate) ? candidate : fallbackValue
    const stringValue = (camel: string, snake: string, fallbackValue?: string): string | undefined => {
      const candidate = record[camel] ?? record[snake]
      return typeof candidate === 'string' ? candidate : fallbackValue
    }
    const booleanValue = (camel: string, snake: string, fallbackValue?: boolean): boolean | undefined => {
      const candidate = record[camel] ?? record[snake]
      return typeof candidate === 'boolean' ? candidate : fallbackValue
    }
    const rawOptions = record.unitOptions ?? record.unit_options
    const unitOptions = Array.isArray(rawOptions)
      ? rawOptions
          .filter((option): option is Record<string, unknown> => typeof option === 'object' && option != null)
          .map((option) => ({
            unit: String(option.unit ?? ''),
            label: String(option.label ?? option.unit ?? ''),
            available: option.available === true,
            reason: typeof option.reason === 'string' ? option.reason : null,
            provenance: typeof option.provenance === 'string' ? option.provenance : null,
            scale: typeof option.scale === 'number' && Number.isFinite(option.scale) ? option.scale : null,
            offset: typeof option.offset === 'number' && Number.isFinite(option.offset) ? option.offset : null,
            autoWindowMin: numberOrFallback(option.autoWindowMin ?? option.auto_window_min, null),
            autoWindowMax: numberOrFallback(option.autoWindowMax ?? option.auto_window_max, null),
            controlWindowMax: numberOrFallback(option.controlWindowMax ?? option.control_window_max, null)
          }))
          .filter((option) => option.unit)
      : fallback.unitOptions
    const rawWarnings = record.warnings
    return {
      seriesId: typeof (record.seriesId ?? record.series_id) === 'string'
        ? String(record.seriesId ?? record.series_id)
        : fallback.seriesId,
      sourceUnit: stringValue('sourceUnit', 'source_unit', fallback.sourceUnit),
      sourceUnitLabel: stringValue('sourceUnitLabel', 'source_unit_label', fallback.sourceUnitLabel),
      petUnit: stringValue('petUnit', 'pet_unit', fallback.petUnit),
      petUnitLabel: stringValue('petUnitLabel', 'pet_unit_label', fallback.petUnitLabel),
      unitOptions,
      quantitative: booleanValue('quantitative', 'quantitative', fallback.quantitative),
      quantificationStatus: stringValue(
        'quantificationStatus',
        'quantification_status',
        fallback.quantificationStatus
      ) as PetInfo['quantificationStatus'],
      dicomUnits: stringValue('dicomUnits', 'dicom_units', fallback.dicomUnits ?? undefined) ?? null,
      dicomSuvType: stringValue('dicomSuvType', 'dicom_suv_type', fallback.dicomSuvType ?? undefined) ?? null,
      mappingProvenance: stringValue(
        'mappingProvenance',
        'mapping_provenance',
        fallback.mappingProvenance ?? undefined
      ) ?? null,
      supportStatus: stringValue(
        'supportStatus',
        'support_status',
        fallback.supportStatus
      ) as PetInfo['supportStatus'],
      supportReason: stringValue('supportReason', 'support_reason', fallback.supportReason ?? undefined) ?? null,
      photometricInterpretation: stringValue(
        'photometricInterpretation',
        'photometric_interpretation',
        fallback.photometricInterpretation ?? undefined
      ) ?? null,
      warnings: Array.isArray(rawWarnings)
        ? rawWarnings.filter((warning): warning is string => typeof warning === 'string')
        : fallback.warnings,
      // This is a per-frame server promise, never inherited from another connection.
      supportsPetWindowCheck: booleanValue('supportsPetWindowCheck', 'supports_pet_window_check') === true,
      petWindowMin: numberOrFallback(petWindowMin, fallback.petWindowMin ?? DEFAULT_FUSION_PET_WINDOW_MIN),
      petWindowMax: numberOrFallback(petWindowMax, fallback.petWindowMax ?? DEFAULT_FUSION_PET_WINDOW_MAX),
      autoWindowMin: numberOrFallback(record.autoWindowMin ?? record.auto_window_min, fallback.autoWindowMin),
      autoWindowMax: numberOrFallback(record.autoWindowMax ?? record.auto_window_max, fallback.autoWindowMax),
      controlWindowMax: numberOrFallback(
        record.controlWindowMax ?? record.control_window_max,
        fallback.controlWindowMax
      ),
      rangeIsAutoSuggestion: booleanValue(
        'rangeIsAutoSuggestion',
        'range_is_auto_suggestion',
        fallback.rangeIsAutoSuggestion
      ),
      pseudocolorPreset: normalizePseudocolorPresetKey(
        stringValue('pseudocolorPreset', 'pseudocolor_preset', fallback.pseudocolorPreset)
      ),
      lutId: stringValue('lutId', 'lut_id', fallback.lutId ?? undefined) ?? null,
      lutVersion: stringValue('lutVersion', 'lut_version', fallback.lutVersion ?? undefined) ?? null,
      lutHash: stringValue('lutHash', 'lut_hash', fallback.lutHash ?? undefined) ?? null,
      petPanePseudocolorPreset: stringValue(
        'petPanePseudocolorPreset',
        'pet_pane_pseudocolor_preset',
        fallback.petPanePseudocolorPreset ?? undefined
      ) ?? null,
      fusionOverlayPseudocolorPreset: stringValue(
        'fusionOverlayPseudocolorPreset',
        'fusion_overlay_pseudocolor_preset',
        fallback.fusionOverlayPseudocolorPreset ?? undefined
      ) ?? null,
      tracerName: stringValue('tracerName', 'tracer_name', fallback.tracerName ?? undefined) ?? null,
      isFdg: booleanValue('isFdg', 'is_fdg', fallback.isFdg)
    }
  }

  function updateViewProgress(payload: ViewProgressInfo | undefined): void {
    const progress = normalizeViewProgressPayload(payload)
    if (!progress) {
      return
    }

    const nextProgress = progress.phase === 'complete' ? null : progress
    options.viewerTabs.value = options.viewerTabs.value.map((item) => {
      if (item.viewId === progress.viewId) {
        const shouldOverlayProgressOnExistingImage = item.viewType === '3D' && nextProgress?.phase === 'preprocess'
        if (nextProgress && item.imageSrc && !shouldOverlayProgressOnExistingImage) {
          return item
        }
        return {
          ...item,
          loadingProgress: nextProgress
        }
      }

      const viewportKey = Object.entries(item.viewportViewIds ?? {}).find(([, viewId]) => viewId === progress.viewId)?.[0] as
        | MprViewportKey
        | undefined
      if (viewportKey && (item.viewType === 'MPR' || item.viewType === '4D')) {
        if (nextProgress && item.viewportImages?.[viewportKey]) {
          return item
        }
        return {
          ...item,
          viewportLoadingProgress: {
            ...(item.viewportLoadingProgress ?? {}),
            [viewportKey]: nextProgress
          }
        }
      }

      const fusionViewportKey = Object.entries(item.fusionViewIds ?? {}).find(([, viewId]) => viewId === progress.viewId)?.[0] as
        | FusionPaneKey
        | undefined
      if (fusionViewportKey && item.viewType === 'PETCTFusion') {
        if (nextProgress && item.fusionImages?.[fusionViewportKey]) {
          return item
        }
        return {
          ...item,
          fusionLoadingProgress: {
            ...(item.fusionLoadingProgress ?? createEmptyFusionLoadingProgress()),
            [fusionViewportKey]: nextProgress
          }
        }
      }

      const layoutSlot = item.viewType === 'Layout'
        ? item.layoutSlots?.find((slot) => slot.viewId === progress.viewId)
        : null
      if (layoutSlot) {
        const isVolumeLayoutSlot = layoutSlot.viewType === '3D' || layoutSlot.sourceViewType === '3D'
        const shouldOverlayProgressOnExistingImage = isVolumeLayoutSlot && nextProgress?.phase === 'preprocess'
        if (nextProgress && layoutSlot.imageSrc && !shouldOverlayProgressOnExistingImage) {
          return item
        }
        return {
          ...item,
          loadingProgress: isVolumeLayoutSlot ? nextProgress : item.loadingProgress
        }
      }

      return item
    })
  }

  function collectMprViewSizeUpdates(
    viewportViewIds: Partial<Record<MprViewportKey, string>> | undefined,
    force = false
  ): MprViewSizeUpdate[] {
    const entries = Object.entries(viewportViewIds ?? {}) as [MprViewportKey, string][]
    return entries
      .filter(([, viewId]) => Boolean(viewId))
      .map(([viewportKey, viewId]) => {
        const update = collectViewSizeUpdate(viewId, resolveMprViewportElement(viewportKey), force)
        if (!update) {
          return null
        }
        return { viewportKey, ...update }
      })
      .filter((item): item is MprViewSizeUpdate => Boolean(item))
  }

  function resolveCompareViewportElement(viewportKey: CompareStackPaneKey): HTMLElement | null {
    const cachedSurface = resolveCachedViewportSurface(viewportKey)
    if (cachedSurface) {
      return cachedSurface
    }

    return (
      options.viewerStage.value?.querySelector<HTMLElement>(`[data-active-render-surface][data-viewport-key="${viewportKey}"]`) ??
      options.viewerStage.value?.querySelector<HTMLElement>(`[data-viewport-key="${viewportKey}"]`) ??
      null
    )
  }

  function collectCompareViewSizeUpdates(
    compareViewIds: Partial<Record<CompareStackPaneKey, string>> | undefined,
    force = false
  ): CompareViewSizeUpdate[] {
    const entries = Object.entries(compareViewIds ?? {}) as [CompareStackPaneKey, string][]
    return entries
      .filter(([viewportKey, viewId]) => isCompareStackPaneKey(viewportKey) && Boolean(viewId))
      .map(([viewportKey, viewId]) => {
        const update = collectViewSizeUpdate(viewId, resolveCompareViewportElement(viewportKey), force)
        if (!update) {
          return null
        }
        return { viewportKey, ...update }
      })
      .filter((item): item is CompareViewSizeUpdate => Boolean(item))
  }

  function resolveFusionViewportElement(viewportKey: FusionPaneKey): HTMLElement | null {
    const cachedSurface = resolveCachedViewportSurface(viewportKey)
    if (cachedSurface) {
      return cachedSurface
    }

    return (
      options.viewerStage.value?.querySelector<HTMLElement>(`[data-active-render-surface][data-viewport-key="${viewportKey}"]`) ??
      options.viewerStage.value?.querySelector<HTMLElement>(`[data-viewport-key="${viewportKey}"]`) ??
      null
    )
  }

  function collectFusionViewSizeUpdates(
    fusionViewIds: Partial<Record<FusionPaneKey, string>> | undefined,
    force = false
  ): FusionViewSizeUpdate[] {
    const entries = Object.entries(fusionViewIds ?? {}) as [FusionPaneKey, string][]
    return entries
      .filter(([viewportKey, viewId]) => isFusionPaneKey(viewportKey) && Boolean(viewId))
      .map(([viewportKey, viewId]) => {
        const update = collectViewSizeUpdate(viewId, resolveFusionViewportElement(viewportKey), force)
        if (!update) {
          return null
        }
        return { viewportKey, ...update }
      })
      .filter((item): item is FusionViewSizeUpdate => Boolean(item))
  }

  function resolveLayoutViewportElement(slotId: string): HTMLElement | null {
    const cachedSurface = resolveCachedViewportSurface(slotId)
    if (cachedSurface) {
      return cachedSurface
    }

    return (
      options.viewerStage.value?.querySelector<HTMLElement>(`[data-active-render-surface][data-viewport-key="${slotId}"]`) ??
      options.viewerStage.value?.querySelector<HTMLElement>(`[data-viewport-key="${slotId}"]`) ??
      null
    )
  }

  function collectLayoutViewSizeUpdates(
    slots: ViewerLayoutSlot[] | undefined,
    force = false
  ): LayoutViewSizeUpdate[] {
    return (slots ?? [])
      .filter((slot) => Boolean(slot.viewId))
      .map((slot) => {
        const update = collectViewSizeUpdate(slot.viewId, resolveLayoutViewportElement(slot.id), force)
        if (!update) {
          return null
        }
        return { slotId: slot.id, ...update }
      })
      .filter((item): item is LayoutViewSizeUpdate => Boolean(item))
  }

  function collectViewSizeUpdate(
    viewId: string | null | undefined,
    element: HTMLElement | null,
    force = false
  ): ViewSizeUpdate | null {
    if (!viewId) {
      return null
    }

    const size = getViewportSize(element)
    if (!size) {
      return null
    }

    // HTTP success can precede the socket pixels by several layout passes.
    // The first frame applies the latest size locally or resizes the remote canvas once.
    const pending = viewSizeRequests.get(viewId)?.pendingStack
    if (pending && !force) {
      pending.latest = size
      if (pending.clientSlices === imagingModeController.isClientSliceModeActive() && !getSliceViewport(viewId)) return null
    }
    const sizeChanged = hasViewSizeChanged(viewId, size)
    if (!force && !sizeChanged) {
      return null
    }

    return { viewId, size }
  }

  function viewSizeUpdatesToViewIds(updates: MprViewSizeUpdate[]): Partial<Record<MprViewportKey, string>> {
    return updates.reduce<Partial<Record<MprViewportKey, string>>>((accumulator, update) => {
      accumulator[update.viewportKey] = update.viewId
      return accumulator
    }, {})
  }

  async function postMprViewSizeUpdates(updates: MprViewSizeUpdate[], renderOnBind = true): Promise<void> {
    await postViewSizeUpdates(updates, renderOnBind)
  }

  async function postCompareViewSizeUpdates(updates: CompareViewSizeUpdate[], renderOnBind = true): Promise<void> {
    await postViewSizeUpdates(updates, renderOnBind)
  }

  async function postFusionViewSizeUpdates(updates: FusionViewSizeUpdate[], renderOnBind = true): Promise<void> {
    await postViewSizeUpdates(updates, renderOnBind)
  }

  async function postLayoutViewSizeUpdates(updates: LayoutViewSizeUpdate[], renderOnBind = true): Promise<void> {
    await postViewSizeUpdates(updates, renderOnBind)
  }

  async function postViewSizeUpdates(updates: ViewSizeUpdate[], renderOnBind = true): Promise<void> {
    await Promise.all(updates.map((update) => postViewSizeUpdate(update, renderOnBind ? 'auto' : 'silent')))
  }

  function clearPendingStack(requests?: ViewSizeRequests): void {
    if (!requests?.pendingStack) return
    window.clearTimeout(requests.pendingStack.timeout)
    requests.pendingStack = undefined
  }

  function isBlankStackPane(tab: ViewerTabItem | undefined, viewId: string): boolean {
    if (tab?.viewType === 'Stack' || tab?.viewType === 'PET') return tab.viewId === viewId && !tab.imageSrc
    if (tab?.viewType === 'Layout') return !!tab.layoutSlots?.some(slot =>
      slot.viewId === viewId && !slot.imageSrc && isLayoutStackSlot(slot))
    return tab?.viewType === 'CompareStack' && COMPARE_STACK_PANE_KEYS.some(key =>
      tab.compareViewIds?.[key] === viewId && !tab.compareImages?.[key])
  }

  function awaitInitialStackPixels(
    viewId: string, pending: ViewSizeRequests['pendingStack'],
    subscription: 'confirmed' | 'conditional' | 'legacy' = 'confirmed'
  ): void {
    if (!pending || viewSizeRequests.get(viewId)?.pendingStack !== pending) return
    // Size acceptance does not guarantee delivery of the subsequent frame.
    // Give a visible blank Stack one render on the already sized view, then
    // unblock normal resizing even if that render is lost as well.
    const deadline = performance.now() + FIRST_STACK_TRANSFER_LIMIT_MS
    const recover = () => {
      if (viewSizeRequests.get(viewId)?.pendingStack !== pending) return
      // A reconnect just before the deadline can still be waiting for its
      // bounded ACK. Recheck ownership and visible pixels after it settles.
      const attempt = pending.reconnectAttempt
      if (attempt?.acknowledgement && performance.now() < deadline) {
        // Repeated reconnects must not keep the original transfer alive forever.
        const timer = window.setTimeout(recover, Math.ceil(deadline - performance.now()))
        pending.timeout = timer
        void attempt.acknowledgement.then(() => {
          window.clearTimeout(timer)
          recover()
        })
        attempt.acknowledgement = undefined
        return
      }
      const tab = findTabByViewId(viewId)
      if (pending.retried || (attempt && !attempt.sync) || pending.retryOnActivation || tab?.key !== options.activeTabKey.value ||
          !isBlankStackPane(tab, viewId) ||
          pending.clientSlices !== imagingModeController.isClientSliceModeActive() || getSliceViewport(viewId)) {
        failInitialStackFrame(viewId)
        return
      }
      // A slowly arriving body blocks later messages for every pane on this
      // socket. Retry a missing frame after the queue drains, with a hard cap
      // for an incomplete attachment. An entirely lost event still gets 15s.
      if (performance.now() < deadline && isReceivingBinaryEvent()) {
        pending.timeout = window.setTimeout(recover, Math.min(1000, Math.ceil(deadline - performance.now())))
        return
      }
      if (attempt?.sync) {
        // A slow downlink may still be hiding the frame header and bind ACK.
        // Wait at most the remainder of this connection's first-frame window.
        const remaining = Math.floor(Math.min(deadline, attempt.deadline) - performance.now())
        void attempt.sync(remaining).then(current => {
          if (pending.reconnectAttempt === attempt) {
            if (current) pending.reconnectAttempt = undefined
            else attempt.sync = undefined
          }
          recover()
        })
        return
      }
      // HTTP resize already renders for existing subscribers. If both bind
      // confirmations were lost, let that frame arrive before asking again.
      // For a genuinely missing subscription this bind is the first render,
      // so it still needs the normal one-time recovery for a dropped image.
      if (subscription === 'confirmed') pending.retried = true
      awaitInitialStackPixels(viewId, pending)
      if (subscription === 'conditional') bindView(viewId, VIEWER_IMAGE_TRANSPORT_FORMAT, 'if-unbound')
      else bindView(viewId)
    }
    // Old servers render on every bind. Allow queued HTTP resize pixels
    // extra time to arrive before requesting a potentially redundant frame.
    const delay = subscription === 'conditional' ? UNCONFIRMED_STACK_RESIZE_MS
      : subscription === 'legacy' ? FIRST_STACK_FRAME_TIMEOUT_MS / 2 : FIRST_STACK_FRAME_TIMEOUT_MS
    pending.timeout = window.setTimeout(recover, delay)
  }

  function failInitialStackFrame(viewId?: string | null): string | undefined {
    if (!viewId) {
      // A legacy server may omit the ID. Do not guess the active tab when
      // another view could own this error, or cancel a healthy neighbour.
      const ids = new Set(options.viewerTabs.value.flatMap(getTabViewIds))
      if (ids.size !== 1) {
        for (const { pendingStack } of viewSizeRequests.values()) {
          if (pendingStack) pendingStack.retryOnActivation = true
        }
        return undefined
      }
      viewId = [...ids][0]
    }
    if (viewSizeRequests.get(viewId)?.pendingStack) {
      forgetInitialBinding(viewId)
      clearPendingStack(viewSizeRequests.get(viewId))
      viewSizeRequests.delete(viewId)
      viewSizeCache.delete(viewId)
    }
    return viewId
  }

  function completeInitialStackFrame(tabKey: string, viewId: string, numeric: boolean): void {
    const requests = viewSizeRequests.get(viewId)
    if (!requests?.pendingStack) return
    const { sent, latest } = requests.pendingStack
    clearPendingStack(requests)
    if (sent.width === latest.width && sent.height === latest.height) return
    if (numeric) {
      requests.generation++
      viewSizeCache.set(viewId, `${latest.width}x${latest.height}`)
      resizeSliceViewport(viewId, latest.width, latest.height)
      return
    }
    // A server can fall back to encoded pixels. Resize the subscribed
    // remote canvas once, without negotiating a second numeric binding.
    void postViewSizeUpdate({ viewId, size: latest }, 'confirmed')
      .catch(error => reportBackgroundRenderError(tabKey, [viewId], error))
  }

  // setSize publishes a WebP to current subscribers. Let the server recover a
  // missing subscription without requesting a second render on a live one.
  function captureVolumeResizeSession(owner: ViewerTabItem | undefined, { viewId, size }: ViewSizeUpdate) {
    if (owner?.viewType !== '3D' || owner.viewId !== viewId || VIEWER_IMAGE_TRANSPORT_FORMAT !== 'webp' ||
        !viewSizeCache.has(viewId) || !hasViewSizeChanged(viewId, size)) return
    const socket = getSocket()
    if (!socket?.connected || !socket.id) return
    const sid = socket.id, engine = socket.io.engine, deferred = volumesAwaitingConfig
    const current = () => getSocket() === socket && socket.connected && socket.id === sid && socket.io.engine === engine &&
      deferred === volumesAwaitingConfig && !deferred.has(viewId) && threeDTransportMode.value === 'webp' &&
      supportsConditionalFirstFrame() && options.activeTabKey.value === owner.key &&
      options.viewerTabs.value.some(tab => tab.key === owner.key && tab.viewId === viewId && tab.viewType === '3D')
    if (!current()) return
    const frame = getPresentedFrameIdentity(viewId, 'volume')
    if (frame?.mode === 'remote' && frame.frameId && isVolumeDataVersion(frame.dataVersion)) return current
  }

  function markSourceChanged(viewId: string): void {
    const tab = findTabByViewId(viewId)
    if (!tab) return
    const slot = tab.layoutSlots?.find(item => item.viewId === viewId)
    if (slot && !slot.imageSrc) slot.changedSourceViewId = viewId
    staleSourceViews.add(viewId)
    forgetInitialBinding(viewId)
    clearPendingStack(viewSizeRequests.get(viewId))
    viewSizeRequests.delete(viewId)
    viewSizeCache.delete(viewId)
  }

  async function postViewSizeUpdate(update: ViewSizeUpdate | null, binding: 'auto' | 'silent' | 'confirmed' = 'auto'): Promise<void> {
    if (disposed || !update || staleSourceViews.has(update.viewId)) {
      return
    }
    if (getSliceViewport(update.viewId)) {
      forgetInitialBinding(update.viewId)
      clearPendingStack(viewSizeRequests.get(update.viewId))
      viewSizeRequests.delete(update.viewId)
      resizeSliceViewport(update.viewId, update.size.width, update.size.height)
      viewSizeCache.set(update.viewId, `${update.size.width}x${update.size.height}`)
      return
    }

    const requests: ViewSizeRequests = viewSizeRequests.get(update.viewId) ??
      { generation: 0, deduper: createViewSizeUpdateDeduper() }
    const requestGeneration = ++requests.generation
    viewSizeRequests.set(update.viewId, requests)
    const current = () => viewSizeRequests.get(update.viewId) === requests
    await requests.deduper.run(update, binding === 'auto', async () => {
      const { postApi } = await loadTypedApi()
      if (!current() || staleSourceViews.has(update.viewId)) return
      // setSize already schedules a frame for subscribers. A layout resize
      // can race the initial silent bind, so share its acknowledgement.
      const initialBinding = initialViewBindings.get(update.viewId)
      const blankStack = binding === 'auto' && options.viewerTabs.value.some(tab => isBlankStackPane(tab, update.viewId))
      const retry = !!requests.pendingStack || (!initialBinding && blankStack)
      if (requests.pendingStack) window.clearTimeout(requests.pendingStack.timeout)
      const subscribed = binding === 'confirmed' || (binding === 'silent' || retry
        ? await bindViewSilentlyWithAck(update.viewId)
        : await initialBinding?.ack)
      if (!current()) return
      if (blankStack && getSliceViewport(update.viewId)) {
        // A delayed first frame can complete while a manual retry waits for
        // its ACK. From that point on the dimensions are purely local.
        forgetInitialBinding(update.viewId)
        if (requests.generation === requestGeneration) {
          resizeSliceViewport(update.viewId, update.size.width, update.size.height)
        }
        return
      }
      if (binding === 'auto' && (initialBinding || retry)) {
        const clientSlices = imagingModeController.isClientSliceModeActive()
        if (requests.pendingStack?.clientSlices === clientSlices && !retry) {
          // A different size was submitted while both callers awaited the same ACK.
          requests.pendingStack.latest = update.size
          return
        }
        // Sizing can finish before the pixels arrive on either transport.
        // Each blank pane owns its own subscription and lost-frame retry.
        requests.pendingStack = blankStack ? { sent: update.size, latest: update.size, clientSlices } : undefined
      }
      const waiting = requests.pendingStack
      const unconfirmedOpening = waiting?.clientSlices && initialBinding && !retry && !subscribed && !initialBinding.rebound
      const conditionalResize = unconfirmedOpening && supportsConditionalFirstFrame()
      let supportsConditionalBind = false
      let conditionalVolumeResize = false
      try {
        // Prefer a single HTTP size when the server can tell who received
        // that render. A socket size followed by a timed-out HTTP fallback
        // otherwise transfers the same pixels twice on a stalled downlink.
        if (unconfirmedOpening && !conditionalResize) {
          const accepted = await requestInitialStackFrame(update.viewId, update.size,
            () => current() && requests.pendingStack === waiting)
          if (!current() || (requests.pendingStack && requests.pendingStack !== waiting)) return
          if (accepted || !requests.pendingStack || !isBlankStackPane(findTabByViewId(update.viewId), update.viewId)) {
            awaitInitialStackPixels(update.viewId, waiting)
            forgetInitialBinding(update.viewId)
            return
          }
        }
        // Compare and layout panes also use remote Stack views. Keep their
        // existing absolute resize semantics, including synchronized views.
        const owner = findTabByViewId(update.viewId)
        const volumeSession = binding === 'auto' && !initialBinding ? captureVolumeResizeSession(owner, update) : undefined
        const response = await postApi('SetViewSizeApiV1ViewSetSizePost', {
          ...(owner?.viewType === 'Stack' && owner.viewId === update.viewId ? { preserveRelativeZoom: true } : {}),
          opType: VIEW_OPERATION_TYPES.setSize,
          size: update.size,
          viewId: update.viewId,
          imageFormat: VIEWER_IMAGE_TRANSPORT_FORMAT
        })
        supportsConditionalBind = response?.supportsConditionalBind === true
        conditionalVolumeResize = response?.success === true && response.viewId === update.viewId && volumeSession?.() === true
      } catch (error) {
        if (!current()) return
        if (isChangedSeries(error)) markSourceChanged(update.viewId)
        else if (requests.pendingStack?.sent === update.size) failInitialStackFrame(update.viewId)
        throw error
      }
      if (!current()) return
      const needsBinding = binding === 'auto' && !subscribed && !initialBinding?.rebound
      // Legacy socket sizing may still have pixels in flight. When only
      // HTTP sized the view, recover an omitted subscriber immediately.
      const deferredBind = needsBinding && waiting?.clientSlices && !(conditionalResize && supportsConditionalBind)
      awaitInitialStackPixels(update.viewId, waiting,
        !deferredBind ? 'confirmed' : supportsConditionalBind ? 'conditional' : 'legacy')
      forgetInitialBinding(update.viewId)
      if (!needsBinding || deferredBind) return
      if (blankStack && !isBlankStackPane(findTabByViewId(update.viewId), update.viewId)) return
      // Keep the normal lost-frame retry even when the initial subscription
      // was successful and only its acknowledgements were queued.
      if ((waiting?.clientSlices === false || conditionalResize || conditionalVolumeResize) && supportsConditionalBind) {
        bindView(update.viewId, VIEWER_IMAGE_TRANSPORT_FORMAT, 'if-unbound')
      } else bindView(update.viewId)
    })
    if (current() && requests.generation === requestGeneration) {
      viewSizeCache.set(update.viewId, `${update.size.width}x${update.size.height}`)
    }
  }

  async function waitForCompareViewportLayout(compareViewIds: Partial<Record<CompareStackPaneKey, string>>): Promise<void> {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await nextTick()
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
      const requiredKeys = (Object.keys(compareViewIds) as CompareStackPaneKey[]).filter((key) => Boolean(compareViewIds[key]))
      if (requiredKeys.length > 0 && requiredKeys.every((key) => Boolean(getViewportSize(resolveCompareViewportElement(key))))) {
        return
      }
    }
  }

  async function waitForFusionViewportLayout(fusionViewIds: Partial<Record<FusionPaneKey, string>>): Promise<void> {
    for (let attempt = 0; attempt < VIEWPORT_LAYOUT_WAIT_FRAMES; attempt += 1) {
      await nextTick()
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
      const requiredKeys = (Object.keys(fusionViewIds) as FusionPaneKey[]).filter((key) => Boolean(fusionViewIds[key]))
      if (requiredKeys.length > 0 && requiredKeys.every((key) => Boolean(getViewportSize(resolveFusionViewportElement(key))))) {
        return
      }
    }
  }

  async function waitForLayoutViewportLayout(slots: ViewerLayoutSlot[]): Promise<void> {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await nextTick()
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
      const requiredSlotIds = slots.filter((slot) => Boolean(slot.viewId)).map((slot) => slot.id)
      if (!requiredSlotIds.length || requiredSlotIds.every((slotId) => Boolean(getViewportSize(resolveLayoutViewportElement(slotId))))) {
        return
      }
    }
  }

  function getRequiredMprViewportKeys(viewportViewIds: Partial<Record<MprViewportKey, string>>): MprViewportKey[] {
    return (Object.keys(viewportViewIds) as MprViewportKey[]).filter((key) => Boolean(viewportViewIds[key]))
  }

  function getMissingMprViewportLayoutKeys(viewportViewIds: Partial<Record<MprViewportKey, string>>): MprViewportKey[] {
    return getRequiredMprViewportKeys(viewportViewIds).filter((key) => !getViewportSize(resolveMprViewportElement(key)))
  }

  function hasCompleteMprViewportLayout(viewportViewIds: Partial<Record<MprViewportKey, string>>): boolean {
    const requiredKeys = getRequiredMprViewportKeys(viewportViewIds)
    return requiredKeys.length > 0 && getMissingMprViewportLayoutKeys(viewportViewIds).length === 0
  }

  async function waitForMprViewportLayout(viewportViewIds: Partial<Record<MprViewportKey, string>>): Promise<boolean> {
    for (let attempt = 0; attempt < VIEWPORT_LAYOUT_WAIT_FRAMES; attempt += 1) {
      await nextTick()
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
      if (hasCompleteMprViewportLayout(viewportViewIds)) {
        return true
      }
    }
    return hasCompleteMprViewportLayout(viewportViewIds)
  }

  // AX, COR and SAG arrive independently. Rebinding the whole group on
  // the first frame also replaces the pane already under the pointer.
  function missingMprPanes() {
    if (options.isViewLoading.value || disposed) return
    const tab = options.viewerTabs.value.find(item => item.key === options.activeTabKey.value)
    if (!tab || (tab.viewType !== 'MPR' && tab.viewType !== '4D')) return
    const missing = MPR_VIEWPORT_KEYS.filter(key => tab.viewportViewIds?.[key] && !tab.viewportImages?.[key])
    if (missing.length) return { tab, missing }
  }
  if (getCurrentScope()) {
    watch(() => {
      const gap = missingMprPanes()
      // More images on a healthy plane should neither postpone nor repeat a retry.
      return gap && JSON.stringify([gap.tab.key, ...gap.missing.map(key => [key, gap.tab.viewportViewIds?.[key]])])
    }, (gap, _, onCleanup) => {
      if (!gap) return
      const retry = window.setTimeout(() => {
        const current = missingMprPanes()
        if (!current) return
        const { tab, missing } = current
        for (const key of missing) {
          const id = tab.viewportViewIds?.[key]
          if (!id || initialViewBindings.has(id)) continue
          const element = resolveMprViewportElement(key)
          if (!getViewportSize(element)) continue
          const update = collectViewSizeUpdate(id, element)
          if (update) {
            void postViewSizeUpdate(update).catch(error => reportBackgroundRenderError(tab.key, [id], error))
          } else {
            // The dimensions are already confirmed. Only request the missing pixels.
            void bindView(id)
          }
        }
      }, 1_500)
      onCleanup(() => window.clearTimeout(retry))
    }, { immediate: true })
  }

  async function renderMprViewIds(
    viewportViewIds: Partial<Record<MprViewportKey, string>> | undefined,
    force = false,
    renderOnBind = true
  ): Promise<Partial<Record<MprViewportKey, string>>> {
    let updates = collectMprViewSizeUpdates(viewportViewIds, force)
    if (!updates.length && Object.values(viewportViewIds ?? {}).some(Boolean)) {
      await waitForMprViewportLayout(viewportViewIds ?? {})
      updates = collectMprViewSizeUpdates(viewportViewIds, force)
    }
    await postMprViewSizeUpdates(updates, renderOnBind)
    return viewSizeUpdatesToViewIds(updates)
  }

  async function renderFusionViewIds(
    fusionViewIds: Partial<Record<FusionPaneKey, string>> | undefined,
    force = false
  ): Promise<void> {
    let updates = collectFusionViewSizeUpdates(fusionViewIds, force)
    if (!updates.length && Object.values(fusionViewIds ?? {}).some(Boolean)) {
      await waitForFusionViewportLayout(fusionViewIds ?? {})
      updates = collectFusionViewSizeUpdates(fusionViewIds, force)
    }
    await postFusionViewSizeUpdates(updates)
  }

  async function renderFourDPhaseSizeUpdatesAndWait(
    tabKey: string,
    phaseKey: string,
    viewportViewIds: Partial<Record<MprViewportKey, string>>,
    force = false,
    current: () => boolean = () => true
  ): Promise<Partial<Record<MprViewportKey, string>>> {
    if (!hasCompleteMprViewportLayout(viewportViewIds)) {
      await waitForMprViewportLayout(viewportViewIds)
    }

    if (!current()) return {}
    const updates = collectMprViewSizeUpdates(viewportViewIds, force)
    const updatedViewIds = viewSizeUpdatesToViewIds(updates)
    const renderWait = updates.length
      ? fourDPhaseRenderTracker.waitForRender(tabKey, phaseKey, updatedViewIds)
      : Promise.resolve()
    await postMprViewSizeUpdates(updates, false)
    await renderWait
    return updatedViewIds
  }

  async function renderTabNow(tabKey: string, force = false): Promise<void> {
    const tab = options.viewerTabs.value.find((item) => item.key === tabKey)
    if (!tab) {
      return
    }

    if (tab.viewType === 'Tag') {
      return
    }

    if (tab.viewType === 'MPR' || tab.viewType === '4D') {
      await renderMprViewIds(tab.viewportViewIds, force)
      if (tab.viewType === 'MPR' && tab.viewId) {
        await postViewSizeUpdate(collectViewSizeUpdate(tab.viewId, resolveVolumeViewportElement(), force))
      }
      return
    }

    if (tab.viewType === 'CompareStack') {
      await postCompareViewSizeUpdates(collectCompareViewSizeUpdates(tab.compareViewIds, force))
      return
    }

    if (tab.viewType === 'PETCTFusion') {
      await renderFusionViewIds(tab.fusionViewIds, force)
      return
    }

    if (tab.viewType === '3D') {
      await postViewSizeUpdate(collectViewSizeUpdate(tab.viewId, resolveVolumeViewportElement(), force))
      return
    }

    if (tab.viewType === 'Layout') {
      // Slot keys are local to a layout. A queued resize must not read the
      // same slot's surface in a different tab after an activation change.
      if (tab.key !== options.activeTabKey.value) return
      await postLayoutViewSizeUpdates(collectLayoutViewSizeUpdates(tab.layoutSlots, force))
      return
    }

    if (!tab.viewId) {
      return
    }

    await postViewSizeUpdate(collectViewSizeUpdate(tab.viewId, resolveSingleViewportElement(), force))
  }

  function readyInitialStackSize(tabKey: string): ViewSizeUpdate | null {
    if (!initialViewBindings.size || options.isViewLoading.value || tabKey !== options.activeTabKey.value) return null
    const tab = options.viewerTabs.value.find(item => item.key === tabKey)
    if ((tab?.viewType !== 'Stack' && tab?.viewType !== 'PET') || !tab.viewId || !initialViewBindings.has(tab.viewId) ||
        viewSizeRequests.has(tab.viewId)) return null
    const surface = resolveViewportElement('single')
    if (!surface?.isConnected || !isViewportSurface(surface, 'single')) return null
    return collectViewSizeUpdate(tab.viewId, surface)
  }

  function renderTab(tabKey: string, force = false): Promise<void> {
    // A mounted Stack can request its first frame immediately. Keep
    // deferred layout, explicit refreshes and later resizes frame-coalesced.
    const initialSize = !force && readyInitialStackSize(tabKey)
    return initialSize ? postViewSizeUpdate(initialSize) : renderTabScheduler.schedule(tabKey, force)
  }

  async function renderTabInBackground(tabKey: string, force = false): Promise<void> {
    const tab = options.viewerTabs.value.find(item => item.key === tabKey)
    if (!tab) return
    const viewIds = getTabViewIds(tab)
    try {
      await renderTab(tabKey, force)
    } catch (error) {
      reportBackgroundRenderError(tabKey, viewIds, error)
    }
  }

  function reportBackgroundRenderError(tabKey: string, viewIds: string[], error: unknown): void {
    const active = options.viewerTabs.value.find(item => item.key === options.activeTabKey.value)
    if (!active || active.key !== tabKey || !getTabViewIds(active).some(id => viewIds.includes(id))) return
    if (isChangedSeries(error)) {
      const changed = viewIds.filter(id => staleSourceViews.has(id)).flatMap(id => sourcesOfView(active, id))
      notifySourceChanged(...new Set(changed))
      return
    }
    const detail = resolveBackendErrorDetail(error)
    const title = viewMessage('影像渲染失败，请重试或重新加载序列。', 'Could not render the image. Retry or reload the series.')
    const message = detail ? title + ' ' + detail : title
    options.message.value = message
    options.onBackgroundRenderError?.(message)
  }

  async function ensureMprVolumeView(tabKey: string): Promise<void> {
    const tab = options.viewerTabs.value.find((item) => item.key === tabKey)
    if (!tab || tab.viewType !== 'MPR' || tab.viewId) {
      return
    }

    const pending = mprVolumeRequests.get(tabKey)
    if (pending) return pending
    const request = createOwnedView({ seriesId: tab.seriesId, viewType: '3D' }).then(async data => {
      if (mprVolumeRequests.get(tabKey) !== request ||
          !options.viewerTabs.value.some(item => item.key === tabKey && item.viewType === 'MPR')) {
        releaseBackendViews([data.viewId])
        return
      }
      const volumeConfig = tab.volumeRenderConfig ?? null
      const volumePreset = tab.volumePreset
      const surfaceConfig = tab.surfaceRenderConfig ?? createDefaultSurfaceRenderConfig()

      options.viewerTabs.value = options.viewerTabs.value.map((item) =>
        item.key === tabKey && item.viewType === 'MPR'
          ? {
              ...item,
              viewId: data.viewId,
              imageSrc: '',
              loadingProgress: null,
              orientation: createEmptyOrientationInfo(),
              transformState: createDefaultTransformInfo(),
              volumePreset,
              volumeRenderConfig: volumeConfig,
              render3dMode: tab.render3dMode ?? 'volume',
              surfaceRenderConfig: surfaceConfig,
              volumeValueUnit: null,
              volumeRenderOptions: normalizeVolumeRenderOptions({ ...tab.volumeRenderOptions, supportsRemoveBed: undefined })
            }
          : item
      )
      bindView(data.viewId)
    })
    mprVolumeRequests.set(tabKey, request)
    try {
      await request
    } finally {
      if (mprVolumeRequests.get(tabKey) === request) mprVolumeRequests.delete(tabKey)
    }
  }

  async function openFourDSeriesView(seriesId: string): Promise<void> {
    const key = findTab(seriesId, '4D')?.key ?? createTabKey(seriesId, '4D')
    const session = fourDSession(key)
    const loading = { tabKey: key }
    session.openRequests++
    let createdTab = false
    try {
      if (!await verifyFourDCycle(seriesId, session)) return
      const series = options.seriesList.value.find(item => item.seriesId === seriesId)
      if (!series || !isSeriesViewSupported(series, '4D')) {
        options.message.value = viewMessage('当前序列不支持 4D 视图。', '4D view is not supported for this series.')
        return
      }
      const existing = findTab(seriesId, '4D')
      if (!existing && !ensureTab(seriesId, '4D')) return
      createdTab = !existing
      options.activeTabKey.value = key
      options.activeViewportKey.value = 'mpr-ax'
      beginViewLoading(loading)
      const { phaseCount, phaseItems } = resolveFourDPhasePlan(series, null)
      await ensureFourDPhaseCornerInfos(phaseItems, seriesId)
      if (!session.current()) return
      const initialPhase = resolveFourDInitialPhaseIndex(seriesId, phaseItems, existing?.fourDPhaseIndex ?? 0)
      updateFourDTab(key, series, phaseCount, phaseItems, initialPhase)
      finishViewLoading(loading)
      await nextTick()
      if (session.current()) await setFourDPhase(key, initialPhase)
    } catch (error) {
      if (!session.current()) return
      if (!createdTab) throw error
      handleOpenSeriesViewFailure(error, seriesId, '4D', key)
      console.error(viewerDiagnostic('Failed to open a 4D view.', error))
    } finally {
      finishViewLoading(loading)
      session.openRequests--
      if (session.current() && !session.openRequests && !options.viewerTabs.value.some(tab => tab.key === key)) {
        fourDSessions.delete(key)
      }
    }
  }

  async function openSeriesView(seriesId: string, viewType: ViewType): Promise<void> {
    if (!seriesId) {
      return
    }
    if (viewType === 'CompareStack' || viewType === 'Layout' || viewType === 'PETCTFusion') {
      return
    }

    const active = options.viewerTabs.value.find(item => item.key === options.activeTabKey.value)
    const viewport = options.activeViewportKey.value
    const listed = options.seriesList.value.find(item => item.seriesId === seriesId)
    const tagSeries = viewType === 'Tag' ? resolveTagSeries(options.seriesList.value, active, seriesId) : null
    const presented = tagSeries ? resolvePresentedTagSource(active, viewport, seriesId) : null
    const virtualParent = !listed && tagSeries && active?.viewType === '4D' ? active : null
    if (viewType === 'Tag') {
      if (!tagSeries) return
      if (!presented && active && !['Tag', 'Montage'].includes(active.viewType) && resolveTagSource(active, viewport) === seriesId) {
        options.message.value = viewMessage('尚未核对当前图像，请等待原片就绪或更新服务。', 'Image source unconfirmed. Wait for the image or update the server.')
        return
      }
    }
    options.selectedSeriesId.value = virtualParent?.seriesId ?? seriesId
    if (viewType === '4D') return openFourDSeriesView(seriesId)
    const targetSeries = tagSeries ?? listed ?? null
    const isPetBackedView =
      viewType === 'PET' ||
      ((viewType === 'Montage' || viewType === 'MPR' || viewType === '3D') && isPetSeries(targetSeries))
    if (
      (viewType === 'MPR' || viewType === '3D') &&
      !(await ensureRequestedVolumeViewAvailable(seriesId, viewType))
    ) {
      return
    }
    const registeredSeries = tagSeries ?? options.seriesList.value.find(item => item.seriesId === seriesId)
    if (!registeredSeries || registeredSeries.sourceRevision !== targetSeries?.sourceRevision) return
    if (!isSeriesViewSupported(targetSeries, viewType)) {
      options.message.value = viewMessage(`当前序列不支持 ${viewType} 视图。`, `${viewType} view is not supported for this series.`)
      return
    }

    const existingTab = findTab(seriesId, viewType)
    const source = presented ?? (isVolumeDataVersion(tagSeries?.dataVersion) ? { dataVersion: tagSeries.dataVersion } : null)
    const initialIndex = presented?.index ??
      (source && source.dataVersion === existingTab?.tagDataVersion ? existingTab.tagSelectedIndex : undefined) ?? 0
    const hasExistingView =
      viewType === 'Tag' || viewType === 'Montage'
        ? Boolean(existingTab)
        : viewType === 'MPR'
          ? Object.values(existingTab?.viewportViewIds ?? {}).some(Boolean)
          : Boolean(existingTab?.viewId)
    if (hasExistingView && existingTab) {
      options.activeTabKey.value = existingTab.key
      if (viewType === 'Tag') {
        options.activeViewportKey.value = 'single'
        await loadTagTab(existingTab.key, initialIndex, source)
      }
      if (viewType === '3D' && !existingTab.imageSrc) {
        options.activeViewportKey.value = 'volume'
        options.isViewLoading.value = false
        await nextTick()
        await renderTab(existingTab.key, true)
      }
      if ((viewType === 'Stack' || viewType === 'PET') && !existingTab.imageSrc) {
        // An open queued before the first frame can run after HTTP sizing.
        // A forced resize at that point would start a second pixel transfer.
        const id = existingTab.viewId
        const waiting = id ? viewSizeRequests.get(id)?.pendingStack : undefined
        const opening = id && (initialViewBindings.has(id) || (waiting && !waiting.retryOnActivation))
        options.activeViewportKey.value = 'single'
        options.isViewLoading.value = false
        await nextTick()
        await renderTab(existingTab.key, !opening)
      }
      return
    }

    const tabKey = ensureTab(seriesId, viewType, tagSeries)
    if (!tabKey) {
      return
    }
    // Set the initial pane before any render request. A reader can already
    // select another plane while the individual view IDs are still loading.
    options.activeViewportKey.value = viewType === 'MPR' ? 'mpr-ax' : viewType === '3D' ? 'volume' : 'single'

    const request = paneOpenRequests.start(tabKey)
    options.message.value = ''
    const current = () => !disposed && paneOpenRequests.isCurrent(tabKey, request.token)
    const loading = { tabKey }
    beginViewLoading(loading)

    try {
      if (viewType === 'Tag') {
        if (!tagSeries) return
        const phase = virtualParent ? ` · 4D ${(virtualParent.fourDPhaseIndex ?? 0) + 1}` : ''
        options.viewerTabs.value = options.viewerTabs.value.map((item) =>
          item.key === tabKey
            ? {
                ...item,
                viewType,
                title: buildTabTitle(tagSeries, viewType, item.seriesId) + phase,
                seriesTitle: getSeriesDisplayName(tagSeries, item.seriesId) + phase,
                tagIndex: initialIndex,
                tagParentSeriesId: virtualParent?.seriesId,
                tagPhaseIndex: virtualParent?.fourDPhaseIndex,
                tagVersionRequired: (virtualParent ? options.seriesList.value.find(row => row.seriesId === virtualParent.seriesId)?.dataVersion : tagSeries.dataVersion) !== undefined,
                tagTotal: Math.max(1, presented?.total ?? tagSeries.instanceCount),
                tagDataVersion: source?.dataVersion ?? null,
                tagItems: [],
                tagFilePath: null,
                tagSopInstanceUid: presented?.sopInstanceUid ?? null,
                tagInstanceNumber: null,
                tagIsLoading: true,
                tagLoadError: null
              }
            : item
        )

        options.activeViewportKey.value = 'single'
        options.activeTabKey.value = tabKey
        // Tag data is refreshed in place. Keep the current table mounted so switching
        // instances never replaces it with the workspace-wide loading screen.
        finishViewLoading(loading)
        await loadTagTab(tabKey, initialIndex, source)
        return
      }

      const defaultTransformState = createDefaultTransformInfo()
      // The per-tile header is versioned. Avoid merging unverified generic
      // patient details into a montage from a different registration.
      const seriesCornerInfo = withRuntimeCornerInfo(
        viewType === 'Montage' && registeredSeries.dataVersion
          ? createEmptyCornerInfo()
          : await options.ensureSeriesCornerInfo(seriesId),
        defaultTransformState,
        null,
        null,
        viewType !== 'MPR' && viewType !== '3D'
      )
      if (!current()) return
      const initialPseudocolorPreset = viewType === 'Montage' || viewType === 'MPR'
        ? resolveDerivedViewInitialPseudocolorPreset(seriesId, targetSeries)
        : normalizePseudocolorPresetKey(
            isPetBackedView ? defaultPetPseudocolorKey.value : defaultCtPseudocolorKey.value
          )
      const sharedPetDisplayInfo = isPetBackedView && (viewType === 'PET' || viewType === 'Montage')
        ? findSharedPetDisplayInfo(seriesId)
        : null
      let montageDisplayConfig: { windowInfo: WindowLevelInfo; petInfo: PetInfo | null } | null = null
      if (viewType === 'Montage') {
        options.viewerTabs.value = options.viewerTabs.value.map((item) =>
          item.key === tabKey
            ? { ...item, montageDisplayConfigLoading: true, montageDisplayConfigError: null }
            : item
        )
        montageDisplayConfig = await loadMontageDisplayConfig(
          seriesId, registeredSeries.dataVersion ?? undefined, request.signal, sharedPetDisplayInfo?.petUnit
        )
        if (!current()) return
      }
      const authoritativePetInfo = montageDisplayConfig?.petInfo ?? sharedPetDisplayInfo
      const initialPetInfo = isPetBackedView
        ? {
            ...(authoritativePetInfo ?? createDefaultPetInfo(seriesId)),
            ...(sharedPetDisplayInfo
              ? {
                  petUnit: sharedPetDisplayInfo.petUnit,
                  petUnitLabel: sharedPetDisplayInfo.petUnitLabel,
                  petWindowMin: sharedPetDisplayInfo.petWindowMin,
                  petWindowMax: sharedPetDisplayInfo.petWindowMax,
                  controlWindowMax: sharedPetDisplayInfo.controlWindowMax
                }
              : {}),
            pseudocolorPreset: initialPseudocolorPreset
          }
        : null
      if (viewType === 'PET' || viewType === 'Montage') {
        rememberPetSeriesDisplayInfo(initialPetInfo)
      }
      let nextViewId = ''
      let nextViewportViewIds = createEmptyMprViewIds()

      if (viewType === 'MPR') {
        nextViewportViewIds = await createMprViewportViews(seriesId)
      } else if (viewType !== 'Montage') {
        const data = await createOwnedView({ seriesId, viewType })
        nextViewId = data.viewId
      }
      if (!current()) {
        releaseBackendViews([nextViewId, ...Object.values(nextViewportViewIds)])
        return
      }

      // A second open can size this tab as soon as its ID is published. Both
      // callers must wait for the same subscription and initial display settings.
      const singleId = viewType === 'Stack' || viewType === 'PET' ? nextViewId : undefined
      const needsPalette = viewType === 'PET' || initialPseudocolorPreset !== DEFAULT_PSEUDOCOLOR_PRESET
      const configureSingle = async () => {
        if (!singleId || !current()) return
        const transport = initialSliceTransport()
        if (viewType === 'PET') {
          return emitInitialPetConfigOperation(singleId, initialPseudocolorPreset, sharedPetDisplayInfo, transport)
        } else {
          return emitInitialPseudocolorOperation(singleId, initialPseudocolorPreset, transport)
        }
      }
      const stackBinding = singleId ? bindInitialView(singleId, needsPalette ? configureSingle : undefined) : null
      options.viewerTabs.value = options.viewerTabs.value.map((item) =>
        item.key === tabKey
          ? {
              ...item,
              viewType,
              title: buildTabTitle(targetSeries, viewType, item.seriesId),
              viewId: nextViewId,
              imageSrc: '',
              loadingProgress: null,
              sliceLabel: '',
              windowLabel: '',
              currentWindowInfo: null,
              mprFrame: null,
              mprCursor: null,
              viewportViewIds: nextViewportViewIds,
              viewportImages: createEmptyMprImages(),
              viewportLoadingProgress: {},
              viewportSliceLabels: createEmptyMprSliceLabels(),
              viewportCurrentWindowInfos: createEmptyMprCurrentWindowInfos(),
              viewportPlanes: createEmptyMprPlanes(),
              viewportCrosshairs: createEmptyMprCrosshairs(),
              viewportScaleBars: createEmptyMprScaleBars(),
              measurements: [],
              annotations: [],
              scaleBar: null,
              cornerInfo: viewType === '3D' ? stripVolumeCornerInfo(seriesCornerInfo) : seriesCornerInfo,
              orientation: createEmptyOrientationInfo(),
              viewportCornerInfos:
                viewType === 'MPR'
                  ? {
                      'mpr-ax': seriesCornerInfo,
                      'mpr-cor': seriesCornerInfo,
                      'mpr-sag': seriesCornerInfo
                    }
                  : createEmptyMprCornerInfos(),
              viewportMeasurements: {},
              viewportAnnotations: {},
              viewportOrientations: createEmptyMprOrientations(),
              transformState: defaultTransformState,
              viewportTransformStates: createEmptyMprTransformStates(),
              pseudocolorPreset: initialPseudocolorPreset,
              petInfo: initialPetInfo ?? item.petInfo ?? null,
              ...(viewType === 'Montage'
                ? {
                    initialWindowInfo: montageDisplayConfig?.windowInfo ?? null,
                    currentWindowInfo: initialPetInfo
                      ? {
                          ww: Math.max(
                            0.000001,
                            Number(initialPetInfo.petWindowMax ?? 0) - Number(initialPetInfo.petWindowMin ?? 0)
                          ),
                          wl: (
                            Number(initialPetInfo.petWindowMax ?? 0) + Number(initialPetInfo.petWindowMin ?? 0)
                          ) / 2
                        }
                      : montageDisplayConfig?.windowInfo ?? null,
                    montageDisplayConfigLoading: false,
                    montageDisplayConfigError: null
                  }
                : {}),
              montageColumnCount: viewType === 'Montage' ? montageColumnCount.value : item.montageColumnCount,
              montageSelectedSliceIndex:
                viewType === 'Montage'
                  ? (item.montageSelectedSliceIndex ?? 0)
                  : item.montageSelectedSliceIndex,
              montageSliceCount: viewType === 'Montage' ? Math.max(0, Number(targetSeries?.instanceCount ?? 0)) : item.montageSliceCount,
              montageScrollTop: viewType === 'Montage' ? (item.montageScrollTop ?? 0) : item.montageScrollTop,
              montageScrollRequestRevision:
                viewType === 'Montage'
                  ? (item.montageScrollRequestRevision ?? 0)
                  : item.montageScrollRequestRevision,
              montageTransformState:
                viewType === 'Montage'
                  ? (item.montageTransformState ?? { zoom: 1, offsetX: 0, offsetY: 0 })
                  : item.montageTransformState,
              montageCommonInfoExpanded:
                viewType === 'Montage'
                  ? (item.montageCommonInfoExpanded ?? false)
                  : item.montageCommonInfoExpanded,
              viewportPseudocolorPresets:
                viewType === 'MPR'
                  ? {
                      'mpr-ax': initialPseudocolorPreset,
                      'mpr-cor': initialPseudocolorPreset,
                      'mpr-sag': initialPseudocolorPreset
                    }
                  : createEmptyMprPseudocolorPresets(),
              mprMipConfig: createDefaultMprMipConfig(),
              mprSegmentationConfig: createDefaultMprSegmentationConfig(),
              mprSegmentationPanelState: createDefaultMprSegmentationPanelState(),
              volumePreset: viewType === '3D' ? undefined : 'volumePreset:bone',
              volumeRenderConfig: viewType === '3D' ? null : createDefaultVolumeRenderConfig('bone'),
              render3dMode: 'volume',
              surfaceRenderConfig: createDefaultSurfaceRenderConfig(),
              volumeValueUnit: null,
              volumeRenderOptions: createDefaultVolumeRenderOptions()
            }
          : item
      )

      if (stackBinding) {
        await stackBinding
      } else if (viewType !== 'MPR' && nextViewId) {
        await bindInitialViews([nextViewId])
        if (!current()) return
        if (isPetBackedView) {
          await emitInitialPetConfigOperation(nextViewId, initialPseudocolorPreset)
        } else {
          await emitInitialPseudocolorOperation(nextViewId, initialPseudocolorPreset)
        }
      }

      if (!current() || options.activeTabKey.value !== tabKey) return
      if (viewType === 'MPR') {
        finishViewLoading(loading)
        await bindInitialViews(Object.values(nextViewportViewIds))
        const hasInitialMprLayout = await waitForMprViewportLayout(nextViewportViewIds)
        if (!current()) return
        await Promise.all(
          Object.values(nextViewportViewIds).map((viewId) =>
            isPetBackedView
              ? emitInitialPetConfigOperation(viewId, initialPseudocolorPreset)
              : emitInitialPseudocolorOperation(viewId, initialPseudocolorPreset)
          )
        )
        if (hasInitialMprLayout) {
          await renderMprViewIds(nextViewportViewIds, true, true)
        }
      } else {
        finishViewLoading(loading)
      }
      await nextTick()
      if (!current()) return
      if (viewType !== 'Montage') {
        await renderTab(tabKey)
      }
    } catch (error) {
      if (!current()) return
      if (viewType === 'Montage') {
        const detail = resolveBackendErrorDetail(error) || viewMessage('平铺显示配置加载失败。', 'Failed to load montage display configuration.')
        options.viewerTabs.value = options.viewerTabs.value.map((item) =>
          item.key === tabKey
            ? {
                ...item,
                montageDisplayConfigLoading: false,
                montageDisplayConfigError: detail
              }
            : item
        )
        options.message.value = detail
        return
      }
      handleOpenSeriesViewFailure(error, seriesId, viewType, tabKey)
      console.error(viewerDiagnostic('Failed to open a series view.', error))
    } finally {
      paneOpenRequests.finish(tabKey, request.token)
      finishViewLoading(loading)
    }
  }

  async function retryMontageDisplayConfig(tabKey: string): Promise<void> {
    const tab = options.viewerTabs.value.find((item) => item.key === tabKey && item.viewType === 'Montage')
    if (!tab) {
      return
    }
    options.viewerTabs.value = options.viewerTabs.value.map((item) =>
      item.key === tabKey
        ? { ...item, montageDisplayConfigLoading: true, montageDisplayConfigError: null }
        : item
    )
    const request = paneOpenRequests.start(tabKey)
    const current = () => !disposed && paneOpenRequests.isCurrent(tabKey, request.token)
    try {
      const sharedPetInfo = findSharedPetDisplayInfo(tab.seriesId)
      const config = await loadMontageDisplayConfig(
        tab.seriesId, tab.montageDataVersion, request.signal, sharedPetInfo?.petUnit
      )
      if (!current()) return
      const petInfo = config.petInfo
        ? {
            ...config.petInfo,
            ...(sharedPetInfo
              ? {
                  petUnit: sharedPetInfo.petUnit,
                  petUnitLabel: sharedPetInfo.petUnitLabel,
                  petWindowMin: sharedPetInfo.petWindowMin,
                  petWindowMax: sharedPetInfo.petWindowMax,
                  controlWindowMax: sharedPetInfo.controlWindowMax
                }
              : {}),
            pseudocolorPreset: tab.pseudocolorPreset
          }
        : null
      rememberPetSeriesDisplayInfo(petInfo)
      const petLow = Number(petInfo?.petWindowMin)
      const petHigh = Number(petInfo?.petWindowMax)
      const windowInfo = petInfo && Number.isFinite(petLow) && Number.isFinite(petHigh) && petHigh > petLow
        ? { ww: petHigh - petLow, wl: (petHigh + petLow) / 2 }
        : config.windowInfo
      options.viewerTabs.value = options.viewerTabs.value.map((item) =>
        item.key === tabKey
          ? {
              ...item,
              petInfo: petInfo ?? item.petInfo,
              initialWindowInfo: windowInfo,
              currentWindowInfo: windowInfo,
              montageDisplayConfigLoading: false,
              montageDisplayConfigError: null
            }
          : item
      )
      options.message.value = ''
    } catch (error) {
      if (!current()) return
      const detail = resolveBackendErrorDetail(error) || viewMessage('平铺显示配置加载失败。', 'Failed to load montage display configuration.')
      options.viewerTabs.value = options.viewerTabs.value.map((item) =>
        item.key === tabKey
          ? { ...item, montageDisplayConfigLoading: false, montageDisplayConfigError: detail }
          : item
      )
      options.message.value = detail
    } finally {
      paneOpenRequests.finish(tabKey, request.token)
    }
  }

  // Keep the current image and its selection intact until the backend has
  // checked the pair, including issuer information absent from the list.
  async function openPetCtFusion(
    ctSeriesId: string, petSeriesId: string, requested: () => boolean = () => true
  ): Promise<void> {
    pendingFusion?.cancel()
    if (!ctSeriesId || !petSeriesId || ctSeriesId === petSeriesId || disposed) return
    const getCT = () => options.seriesList.value.find(item => item.seriesId === ctSeriesId)
    const getPET = () => options.seriesList.value.find(item => item.seriesId === petSeriesId)
    const ctSeries = getCT(), petSeries = getPET()
    if (!ctSeries || !petSeries) {
      options.message.value = viewMessage('PET/CT 融合序列不存在或已被移除。', 'The PET/CT fusion series does not exist or has been removed.')
      return
    }

    const tabKey = createPetCtFusionTabKey(ctSeriesId, petSeriesId)
    const request = paneOpenRequests.start(tabKey)
    const current = () => !disposed && paneOpenRequests.isCurrent(tabKey, request.token)
    const loading = { tabKey }
    // Observe transitions, not just the final key (A → B → A).
    const cancel = () => {
      if (current()) paneOpenRequests.cancel(tabKey)
      finishViewLoading(loading)
      stopWaiting()
    }
    const stopSelection = watch([options.activeTabKey, options.selectedSeriesId, getCT, getPET], cancel, { flush: 'sync' })
    const stopRotation = onWorkspaceIdRotation(cancel)
    const stopOrigin = onApiBaseURLChange(cancel)
    function stopWaiting(): void {
      if (pendingFusion?.cancel !== cancel) return
      pendingFusion = undefined
      stopSelection()
      stopRotation()
      stopOrigin()
    }
    pendingFusion = { tabKey, cancel }
    if (!options.activeTabKey.value) beginViewLoading(loading)
    let accepted = false
    try {
      if (options.ensureBackendConnection) await options.ensureBackendConnection()
      if (!current() || !requested()) return
      const existingTab = options.viewerTabs.value.find(item => item.key === tabKey)
      if (existingTab && FUSION_PANE_KEYS.every(key => existingTab.fusionViewIds?.[key])) {
        stopWaiting()
        accepted = true
        activateTab(tabKey)
        finishViewLoading(loading)
        await nextTick()
        await waitForFusionViewportLayout(existingTab.fusionViewIds ?? {})
        if (current() && options.activeTabKey.value === tabKey) await renderTab(tabKey, true)
        return
      }

      const [ctCornerInfo, petCornerInfo] = await Promise.all([
        options.ensureSeriesCornerInfo(ctSeriesId),
        options.ensureSeriesCornerInfo(petSeriesId)
      ])
      if (!current() || !requested()) return
      const owner = { origin: getBackendOrigin(), workspace: getWorkspaceId() }
      const headers = workspaceHeaders(owner.workspace, owner.origin)
      const revision = ownerRevision
      // A late reply must close its own panes, never use the next workspace.
      const release = (ids: string[]) => {
        if (owner.origin === getBackendOrigin() && owner.workspace === getWorkspaceId()) {
          if (revision === ownerRevision) releaseBackendViews(ids)
          return
        }
        for (const viewId of new Set(ids.filter(Boolean))) {
          void fetch(owner.origin + '/api/v1/view/close', {
            method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ viewId }), redirect: 'error'
          }).catch(() => undefined)
        }
      }
      const nextFusionViewIds = await createFusionViewIds(ctSeriesId, petSeriesId, tabKey, owner, release)
      if (!current() || !requested()) {
        release(Object.values(nextFusionViewIds))
        return
      }

      const tab: ViewerTabItem = {
        ...(existingTab ?? createTab(ctSeries, 'PETCTFusion')),
        key: tabKey,
        viewType: 'PETCTFusion',
        title: `${getSeriesDisplayName(ctSeries, ctSeriesId)} + ${getSeriesDisplayName(petSeries, petSeriesId)} · PET/CT`,
        seriesId: ctSeriesId,
        seriesTitle: getSeriesDisplayName(ctSeries, ctSeriesId),
        viewId: '',
        imageSrc: '',
        sliceLabel: '',
        windowLabel: '',
        currentWindowInfo: null,
        fusionSeriesIds: { ctSeriesId, petSeriesId },
        fusionSeriesDescriptions: {
          // Display titles can start with the patient name. Never use them as derived series descriptions.
          ct: ctSeries?.seriesDescription?.trim() || 'CT',
          pet: petSeries?.seriesDescription?.trim() || 'PET'
        },
        fusionViewIds: nextFusionViewIds,
        fusionImages: createEmptyFusionImages(),
        fusionLayerImages: createEmptyFusionLayerImages(),
        fusionComposites: createEmptyFusionComposites(),
        fusionSliceLabels: createEmptyFusionSliceLabels(),
        fusionWindowLabels: createEmptyFusionWindowLabels(),
        fusionScaleBars: createEmptyFusionScaleBars(),
        fusionCornerInfos: {
          [FUSION_CT_AXIAL_PANE_KEY]: withRuntimeCornerInfo(ctCornerInfo, createDefaultTransformInfo()),
          [FUSION_PET_AXIAL_PANE_KEY]: withRuntimeCornerInfo(petCornerInfo, createDefaultTransformInfo()),
          [FUSION_OVERLAY_AXIAL_PANE_KEY]: withRuntimeCornerInfo(ctCornerInfo, createDefaultTransformInfo()),
          [FUSION_PET_CORONAL_MIP_PANE_KEY]: withRuntimeCornerInfo(petCornerInfo, createDefaultTransformInfo())
        },
        fusionOrientations: createEmptyFusionOrientations(),
        fusionTransformStates: createEmptyFusionTransformStates(),
        fusionPseudocolorPresets: createEmptyFusionPseudocolorPresets(),
        fusionProjections: createEmptyFusionProjections(),
        fusionLoadingProgress: createEmptyFusionLoadingProgress(),
        fusionInfo: createDefaultFusionInfo(ctSeriesId, petSeriesId),
        fusionManualRegistration: false,
        fusionRegistrationDragActive: false,
        viewportMeasurements: {},
        viewportAnnotations: {}
      }
      stopWaiting()
      accepted = true
      options.viewerTabs.value = existingTab
        ? options.viewerTabs.value.map(item => item.key === tabKey ? tab : item)
        : [...options.viewerTabs.value, tab]
      activateTab(tabKey)
      finishViewLoading(loading)
      await nextTick()
      await waitForFusionViewportLayout(nextFusionViewIds)
      if (!current()) return
      await bindInitialViews(Object.values(nextFusionViewIds))
      if (!current() || options.activeTabKey.value !== tabKey) return
      await renderTab(tabKey, true)
      if (current() && options.activeTabKey.value === tabKey) options.message.value = ''
    } catch (error) {
      if (!current() || (accepted ? options.activeTabKey.value !== tabKey : !requested())) return
      if (isChangedSeries(error)) {
        notifySourceChanged(ctSeriesId, petSeriesId)
        return
      }
      const message = getBackendStatusCode(error) === 422
        ? viewMessage(
          '无法融合这组 PET/CT。请核对患者标识、签发机构和空间信息。',
          'Cannot combine this PET/CT pair. Check patient identifiers, issuers and spatial references.'
        )
        : viewMessage('PET/CT 融合浏览打开失败。', 'Failed to open PET/CT fusion view.')
      options.message.value = message
      options.onBackgroundRenderError?.(message)
      console.error(viewerDiagnostic('Failed to open a fusion view.', error))
    } finally {
      stopWaiting()
      finishViewLoading(loading)
      paneOpenRequests.finish(tabKey, request.token)
    }
  }

  async function openSeriesCompare(sourceSeriesId: string, targetSeriesId: string): Promise<void> {
    if (!sourceSeriesId || !targetSeriesId || sourceSeriesId === targetSeriesId) {
      return
    }

    const sourceSeries = options.seriesList.value.find((item) => item.seriesId === sourceSeriesId) ?? null
    const targetSeries = options.seriesList.value.find((item) => item.seriesId === targetSeriesId) ?? null
    if (!sourceSeries || !targetSeries) {
      options.message.value = viewMessage('对比序列不存在或已被移除。', 'The compare series does not exist or has been removed.')
      return
    }

    options.selectedSeriesId.value = sourceSeriesId
    const tabKey = createCompareStackTabKey(sourceSeriesId, targetSeriesId)
    const initialPseudocolorPreset = normalizePseudocolorPresetKey(defaultCtPseudocolorKey.value)
    const compareSeriesModalities = createComparePaneRecord((paneKey) =>
      paneKey === COMPARE_STACK_SOURCE_PANE_KEY
        ? String(sourceSeries.modality ?? '')
        : String(targetSeries.modality ?? '')
    )
    const existingTab = options.viewerTabs.value.find((item) => item.key === tabKey)
    const hasExistingViews = COMPARE_STACK_PANE_KEYS.every((viewportKey) => Boolean(existingTab?.compareViewIds?.[viewportKey]))

    if (existingTab && hasExistingViews) {
      options.viewerTabs.value = options.viewerTabs.value.map((item) => {
        if (item.key !== existingTab.key) {
          return item
        }

        Object.values(item.compareImages ?? {}).forEach(revokeObjectUrlIfNeeded)
        return {
          ...item,
          pseudocolorPreset: initialPseudocolorPreset,
          compareImages: createEmptyCompareImages(),
          compareSeriesModalities,
          comparePseudocolorPresets: createComparePseudocolorPresetMap(initialPseudocolorPreset, compareSeriesModalities)
        }
      })
      options.activeTabKey.value = existingTab.key
      options.activeViewportKey.value = COMPARE_STACK_SOURCE_PANE_KEY
      const currentCompare = () => !disposed && options.viewerTabs.value.find(item =>
        item.key === existingTab.key && COMPARE_STACK_PANE_KEYS.every(key =>
          item.compareViewIds?.[key] === existingTab.compareViewIds?.[key]))
      await nextTick()
      await waitForCompareViewportLayout(existingTab.compareViewIds ?? {})
      if (!currentCompare()) return
      await renderTab(existingTab.key, true)
      const refreshedTab = currentCompare()
      if (refreshedTab) await configureCompareViews(refreshedTab)
      return
    }

    if (!existingTab) {
      const tab = {
        ...createTab(sourceSeries, 'CompareStack'),
        key: tabKey,
        title: `${getSeriesDisplayName(sourceSeries, sourceSeriesId)} vs ${getSeriesDisplayName(targetSeries, targetSeriesId)} · ${getViewTypeDisplayLabel('CompareStack')}`,
        compareSeriesIds: createComparePaneRecord((paneKey) =>
          paneKey === COMPARE_STACK_SOURCE_PANE_KEY ? sourceSeriesId : targetSeriesId
        ),
        compareSeriesTitles: createComparePaneRecord((paneKey) =>
          paneKey === COMPARE_STACK_SOURCE_PANE_KEY
            ? getSeriesDisplayName(sourceSeries, sourceSeriesId)
            : getSeriesDisplayName(targetSeries, targetSeriesId)
        ),
        compareSeriesModalities
      }
      options.viewerTabs.value = [...options.viewerTabs.value, tab]
    }

    options.activeTabKey.value = tabKey
    options.activeViewportKey.value = COMPARE_STACK_SOURCE_PANE_KEY
    const request = paneOpenRequests.start(tabKey)
    const current = () => !disposed && paneOpenRequests.isCurrent(tabKey, request.token)
    const loading = { tabKey }
    beginViewLoading(loading)

    try {
      const [sourceCornerInfo, targetCornerInfo] = await Promise.all([
        options.ensureSeriesCornerInfo(sourceSeriesId),
        options.ensureSeriesCornerInfo(targetSeriesId)
      ])
      if (!current()) return
      const nextCompareViewIds = await createCompareStackViewIds(sourceSeriesId, targetSeriesId)
      if (!current()) {
        releaseBackendViews(Object.values(nextCompareViewIds))
        return
      }

      options.viewerTabs.value = options.viewerTabs.value.map((item) =>
        item.key === tabKey
          ? {
              ...item,
              viewType: 'CompareStack',
              viewId: '',
              imageSrc: '',
              sliceLabel: '',
              windowLabel: '',
              currentWindowInfo: null,
              title: `${getSeriesDisplayName(sourceSeries, sourceSeriesId)} vs ${getSeriesDisplayName(targetSeries, targetSeriesId)} · ${getViewTypeDisplayLabel('CompareStack')}`,
              seriesId: sourceSeriesId,
              seriesTitle: getSeriesDisplayName(sourceSeries, sourceSeriesId),
              pseudocolorPreset: initialPseudocolorPreset,
              compareSeriesIds: createComparePaneRecord((paneKey) =>
                paneKey === COMPARE_STACK_SOURCE_PANE_KEY ? sourceSeriesId : targetSeriesId
              ),
              compareSeriesTitles: createComparePaneRecord((paneKey) =>
                paneKey === COMPARE_STACK_SOURCE_PANE_KEY
                  ? getSeriesDisplayName(sourceSeries, sourceSeriesId)
                  : getSeriesDisplayName(targetSeries, targetSeriesId)
              ),
              compareSeriesModalities,
              compareViewIds: nextCompareViewIds,
              compareImages: createEmptyCompareImages(),
              compareSliceLabels: createEmptyCompareSliceLabels(),
              compareWindowLabels: createEmptyCompareWindowLabels(),
              compareCurrentWindowInfos: createEmptyCompareCurrentWindowInfos(),
              compareScaleBars: createEmptyCompareScaleBars(),
              compareCornerInfos: createComparePaneRecord((paneKey) =>
                paneKey === COMPARE_STACK_SOURCE_PANE_KEY
                  ? withRuntimeCornerInfo(sourceCornerInfo, createDefaultTransformInfo())
                  : withRuntimeCornerInfo(targetCornerInfo, createDefaultTransformInfo())
              ),
              compareOrientations: createEmptyCompareOrientations(),
              compareTransformStates: createEmptyCompareTransformStates(),
              comparePseudocolorPresets: createComparePseudocolorPresetMap(initialPseudocolorPreset, compareSeriesModalities),
              comparePetInfos: {},
              compareSyncScroll: item.compareSyncScroll ?? COMPARE_SYNC_DEFAULTS.scroll,
              compareSyncWindow: item.compareSyncWindow ?? COMPARE_SYNC_DEFAULTS.window,
              compareSyncPseudocolor: item.compareSyncPseudocolor ?? COMPARE_SYNC_DEFAULTS.pseudocolor,
              compareSyncView: item.compareSyncView ?? COMPARE_SYNC_DEFAULTS.view,
              compareSyncTransform: item.compareSyncTransform ?? COMPARE_SYNC_DEFAULTS.transform,
              compareSyncReset: item.compareSyncReset ?? COMPARE_SYNC_DEFAULTS.reset
            }
          : item
      )

      const refreshedTab = options.viewerTabs.value.find((item) => item.key === tabKey)
      if (!refreshedTab) return
      const binding = configureCompareViews(refreshedTab, true)
      finishViewLoading(loading)
      await Promise.all([binding, waitForCompareViewportLayout(nextCompareViewIds)])
      if (!current() || options.activeTabKey.value !== tabKey) return
      await renderTab(tabKey)
      options.message.value = ''
    } catch (error) {
      if (!current()) return
      finishViewLoading(loading)
      closeIncompleteTab(tabKey)
      if (isChangedSeries(error)) {
        notifySourceChanged(sourceSeriesId, targetSeriesId)
        return
      }
      options.message.value = viewMessage('2D 对比视图打开失败。', 'Failed to open the 2D compare view.')
      console.error(viewerDiagnostic('Failed to open a compare view.', error))
    } finally {
      finishViewLoading(loading)
      paneOpenRequests.finish(tabKey, request.token)
    }
  }

  function cancelLayoutSlotRequest(tabKey: string, slotId: string): void {
    layoutSlotRequests.cancel(JSON.stringify([tabKey, slotId]))
  }

  async function openLayoutView(template: ViewerLayoutTemplate): Promise<void> {
    const activeTab = options.viewerTabs.value.find((item) => item.key === options.activeTabKey.value)
    const sourceSeriesId = activeTab?.seriesId ?? options.selectedSeriesId.value
    const sourceSeries = options.seriesList.value.find((item) => item.seriesId === sourceSeriesId)
    if (!sourceSeries) {
      return
    }

    const layoutTemplate = cloneViewerLayoutTemplate(template)
    const sourceKey = activeTab?.key ?? ''
    const request = layoutOpenRequests.start(sourceKey)
    const current = () => layoutOpenRequests.isCurrent(sourceKey, request.token) && options.activeTabKey.value === sourceKey
    options.onLayoutReset?.(sourceKey)
    for (const slot of activeTab?.layoutSlots ?? []) cancelLayoutSlotRequest(sourceKey, slot.id)
    let seeded: ViewerLayoutSlot[] = []
    let layoutSlots: ViewerLayoutSlot[]
    try {
      seeded = await createSeededLayoutSlots(layoutTemplate, activeTab ?? null, cloneLayoutImageSrc, options.activeViewportKey.value)
      if (!current()) {
        revokeLayoutSlotImages(seeded)
        return
      }
      layoutSlots = await hydrateLayoutSlots(seeded)
      if (!current()) {
        releaseDiscardedLayoutSlotViews(layoutSlots, seeded)
        revokeLayoutSlotImages(seeded)
        return
      }
    } catch (error) {
      revokeLayoutSlotImages(seeded)
      if (current()) {
        if (isChangedSeries(error)) notifySourceChanged(sourceSeries.seriesId)
        else options.message.value = resolveBackendErrorDetail(error) || viewMessage('布局窗口加载失败。', 'Failed to load the layout viewport.')
      }
      return
    } finally {
      layoutOpenRequests.finish(sourceKey, request.token)
    }
    const title = `${getSeriesDisplayName(sourceSeries, sourceSeries.seriesId)} - Layout ${layoutTemplate.label}`
    let nextTabKey = ''

    // A retained view can still be waiting for its original size or pixels.
    // Only newly created views need to subscribe before the grid mounts.
    const bindings = layoutSlots.map((slot, index) =>
      slot.viewId !== seeded[index]?.viewId ? configureLayoutSlot(slot, true) : undefined)
    const retained = layoutSlots.filter((slot, index) => slot.viewId && slot.viewId === seeded[index]?.viewId &&
      !initialViewBindings.has(slot.viewId) && !viewSizeRequests.get(slot.viewId)?.pendingStack)

    if (activeTab) {
      nextTabKey = createInlineLayoutTabKey(activeTab)
      if (activeTab.viewType !== 'Layout') {
        paneOpenRequests.cancel(sourceKey)
        mprVolumeRequests.delete(sourceKey)
        if (loadingOwner?.tabKey === sourceKey) finishViewLoading(loadingOwner)
        transferTabRenderResourcesToLayout(activeTab, layoutSlots)
      } else {
        // A file can be dropped while the new template is being prepared.
        options.onLayoutReset?.(sourceKey)
        releaseDiscardedLayoutSlotViews(activeTab.layoutSlots, layoutSlots)
      }
      revokeLayoutSlotImages(activeTab.layoutSlots)
      options.viewerTabs.value = options.viewerTabs.value.map((item) =>
        item.key === activeTab.key
          ? {
              ...item,
              key: nextTabKey,
              viewType: 'Layout',
              title,
              viewId: '',
              imageSrc: '',
              sliceLabel: '',
              windowLabel: '',
              currentWindowInfo: null,
              compareViewIds: createEmptyCompareViewIds(),
              compareImages: createEmptyCompareImages(),
              compareSliceLabels: createEmptyCompareSliceLabels(),
              compareWindowLabels: createEmptyCompareWindowLabels(),
              compareCurrentWindowInfos: createEmptyCompareCurrentWindowInfos(),
              viewportViewIds: createEmptyMprViewIds(),
              viewportImages: createEmptyMprImages(),
              viewportSliceLabels: createEmptyMprSliceLabels(),
              viewportCurrentWindowInfos: createEmptyMprCurrentWindowInfos(),
              fourDPhaseViewIds: {},
              fourDPhaseCache: {},
              fourDIsPlaying: false,
              fourDIsPreloading: false,
              petInfo: layoutSlots.find(slot => slot.viewId)?.petInfo ?? null,
              petSeriesDisplayPending: null,
              ...transferLayoutDrawings(item, layoutSlots),
              layoutTemplate,
              layoutSlots
            }
          : item
      )
      options.activeTabKey.value = nextTabKey
    } else {
      const tab = {
        ...createLayoutTab(sourceSeries, layoutTemplate),
        title,
        layoutSlots
      }
      options.viewerTabs.value = [...options.viewerTabs.value, tab]
      options.activeTabKey.value = tab.key
      nextTabKey = tab.key
    }

    options.selectedSeriesId.value = sourceSeries.seriesId
    const refreshedTab = options.viewerTabs.value.find((item) => item.key === nextTabKey)
    options.activeViewportKey.value = refreshedTab ? getFirstLayoutViewportKey(refreshedTab) : 'layout'
    await nextTick()
    await Promise.all([...bindings, waitForLayoutViewportLayout(layoutSlots)])
    await renderTab(nextTabKey)
    await Promise.all(retained.map(slot => configureLayoutSlot(slot, false)))
    options.message.value = ''
  }

  async function setLayoutSlotSeries(payload: { tabKey: string; slotId: string; series: FolderSeriesItem; activateSlot?: boolean }): Promise<boolean> {
    const seriesTitle = getSeriesDisplayName(payload.series, payload.series.seriesId)
    const tab = options.viewerTabs.value.find((item) => item.key === payload.tabKey)
    const previousSlot = tab?.layoutSlots?.find((slot) => slot.id === payload.slotId)
    if (tab?.viewType !== 'Layout' || !previousSlot) return false
    layoutOpenRequests.cancel(tab.key)
    const key = JSON.stringify([tab.key, previousSlot.id])
    const request = layoutSlotRequests.start(key)
    const current = () => layoutSlotRequests.isCurrent(key, request.token)
    try {
      const viewType = isPetSeries(payload.series) ? 'PET' : 'Stack'
      const sameViewId = previousSlot.seriesId === payload.series.seriesId && previousSlot.viewType === viewType
        ? previousSlot.viewId : null
      if (sameViewId && previousSlot.imageSrc && staleSourceViews.has(sameViewId)) {
        notifySourceChanged(payload.series.seriesId)
        return false
      }
      const previousBinding = sameViewId ? initialViewBindings.get(sameViewId) : undefined
      const pending = sameViewId ? viewSizeRequests.get(sameViewId)?.pendingStack : undefined
      // The repeat owns the cell now. Keep a live first transfer and its
      // recovery timer, but allow a retry after an error or a rejected palette.
      const opening = sameViewId && !previousSlot.imageSrc && (previousBinding || pending) &&
        !pending?.retryOnActivation && !getSliceViewport(sameViewId) &&
        (initialPanePresets.get(sameViewId) ?? DEFAULT_PSEUDOCOLOR_PRESET) === previousSlot.pseudocolorPreset
      if (sameViewId && (previousSlot.imageSrc || opening)) {
        if (payload.activateSlot !== false && options.activeTabKey.value === tab.key && options.activeViewportKey.value !== payload.slotId) {
          options.activeViewportKey.value = payload.slotId
          options.viewerTabs.value = options.viewerTabs.value.map(item =>
            item.key === tab.key ? { ...item, petInfo: previousSlot.petInfo ?? null, petSeriesDisplayPending: null } : item
          )
        }
        // The superseded caller will no longer initiate the first resize.
        if (opening && previousBinding && !pending) {
          await Promise.all([previousBinding.ack, waitForLayoutViewportLayout([previousSlot])])
          if (!current()) return false
          await renderTab(tab.key)
        }
        return current() && !staleSourceViews.has(sameViewId)
      }
      const seriesCornerInfo = await options.ensureSeriesCornerInfo(payload.series.seriesId)
      if (!current()) return false
      const nextSlot = await createLayoutSlotView({
        id: previousSlot.id,
        row: previousSlot.row,
        column: previousSlot.column,
        rowSpan: previousSlot.rowSpan,
        columnSpan: previousSlot.columnSpan,
        seriesId: payload.series.seriesId,
        seriesTitle,
        viewType,
        sourceViewType: viewType,
        viewportKey: 'single',
        imageSrc: '',
        ownsImageSrc: false,
        sliceLabel: getSeriesLayoutSliceLabel(payload.series),
        windowLabel: '',
        initialWindowInfo: null,
        currentWindowInfo: null,
        petInfo: null,
        cornerInfo: seriesCornerInfo,
        orientation: createEmptyOrientationInfo(),
        scaleBar: null,
        transformState: createDefaultTransformInfo(),
        pseudocolorPreset: normalizePseudocolorPresetKey(
          (sameViewId ? previousSlot.pseudocolorPreset : null) ??
          (viewType === 'PET' ? defaultPetPseudocolorKey.value : defaultCtPseudocolorKey.value)
        )
      }, true)
      if (!current()) {
        releaseBackendViews([nextSlot.viewId])
        return false
      }

      const binding = configureLayoutSlot(nextSlot, true)
      const activateSlot = payload.activateSlot !== false && options.activeTabKey.value === tab.key
      const replacingActiveSlot = activateSlot || options.activeViewportKey.value === payload.slotId
      options.viewerTabs.value = options.viewerTabs.value.map((item) => {
        if (item.key !== payload.tabKey || item.viewType !== 'Layout') {
          return item
        }

        const layoutSlots = (item.layoutSlots ?? []).map((slot) => {
          if (slot.id !== payload.slotId) return slot
          if (slot.ownsImageSrc) revokeObjectUrlIfNeeded(slot.imageSrc)
          return nextSlot
        })
        return {
          ...item,
          ...(replacingActiveSlot ? { petInfo: null, petSeriesDisplayPending: null } : {}),
          ...transferLayoutDrawings(item, layoutSlots),
          layoutSlots
        }
      })
      releaseBackendViews([previousSlot.viewId])
      if (activateSlot) {
        options.activeViewportKey.value = payload.slotId
      }
      await nextTick()
      await Promise.all([binding, waitForLayoutViewportLayout([nextSlot])])
      if (!current()) return false
      await renderTab(tab.key)
      // The socket can report a withdrawn source while the size request succeeds.
      return current() && !!nextSlot.viewId && !staleSourceViews.has(nextSlot.viewId)
    } catch (error) {
      if (current()) {
        if (isChangedSeries(error)) notifySourceChanged(payload.series.seriesId)
        else options.message.value = resolveBackendErrorDetail(error) || viewMessage('布局窗口加载失败。', 'Failed to load the layout viewport.')
      }
      return false
    } finally {
      layoutSlotRequests.finish(key, request.token)
    }
  }

  async function openView(viewType: ViewType): Promise<void> {
    if (!options.selectedSeriesId.value) {
      return
    }

    const resolvedViewType = viewType === 'Stack'
      ? resolvePrimaryTwoDimensionalViewType(options.selectedSeries.value)
      : viewType
    await openSeriesView(options.selectedSeriesId.value, resolvedViewType)
  }

  function selectSeries(seriesId: string): void {
    options.selectedSeriesId.value = seriesId

    const activeSeriesTab = options.viewerTabs.value.find(
      (item) => item.seriesId === seriesId && item.key === options.activeTabKey.value
    )
    if (activeSeriesTab) {
      return
    }

    const existingTab = findTab(seriesId, 'Stack') ?? findTab(seriesId)
    if (existingTab) {
      options.activeTabKey.value = existingTab.key
    }
  }

  function activateTab(tabKey: string): void {
    const tab = options.viewerTabs.value.find((item) => item.key === tabKey)
    if (tabKey && !tab) return
    if (options.activeTabKey.value !== tabKey) {
      options.clearActiveMprCrosshairDragLock?.()
    }
    options.activeTabKey.value = tabKey
    if (tab) {
      for (const id of getTabViewIds(tab)) {
        if (viewSizeRequests.get(id)?.pendingStack?.retryOnActivation) failInitialStackFrame(id)
      }
      options.selectedSeriesId.value = tab.seriesId
      options.activeViewportKey.value =
        tab.viewType === 'MPR' || tab.viewType === '4D'
          ? 'mpr-ax'
          : tab.viewType === '3D'
            ? 'volume'
            : tab.viewType === 'CompareStack'
              ? COMPARE_STACK_SOURCE_PANE_KEY
              : tab.viewType === 'PETCTFusion'
                ? FUSION_OVERLAY_AXIAL_PANE_KEY
              : tab.viewType === 'Layout'
                ? getFirstLayoutViewportKey(tab)
                : 'single'
    }
  }

  let ownerRevision = 0
  let retiringOwner = false

  function retireWorkspace(): void {
    ownerRevision++
    retiringOwner = true
    try {
      pendingFusion?.cancel()
      options.activeTabKey.value = ''
      options.selectedSeriesId.value = ''
      options.activeViewportKey.value = 'single'
      for (const tab of options.viewerTabs.value) closeTab(tab.key)
      layoutOpenRequests.cancel('')
      options.seriesList.value = []
      options.seriesCornerInfoMap.value = {}
      options.isViewLoading.value = false
      loadingOwner = undefined
      fourDManifestRequests.clear()
      petSeriesDisplayStates.clear()
      volumesAwaitingConfig.clear()
    } finally {
      retiringOwner = false
    }
  }

  function releaseBackendViews(viewIds: Array<string | null | undefined>): void {
    const revision = ownerRevision
    const uniqueViewIds = Array.from(new Set(viewIds.filter((viewId): viewId is string => Boolean(viewId))))
    uniqueViewIds.forEach((viewId) => {
      volumesAwaitingConfig.delete(viewId)
      staleSourceViews.delete(viewId)
      forgetInitialBinding(viewId)
      initialPanePresets.delete(viewId)
      clearPendingStack(viewSizeRequests.get(viewId))
      viewSizeRequests.delete(viewId)
      viewSizeCache.delete(viewId)
      imagingModeController.clearRemoteFrameIdentity(viewId)
      if (options.onReleaseView?.(viewId) || retiringOwner) return
      void loadTypedApi()
        .then(({ postApi }) => revision === ownerRevision ? postApi('CloseViewApiV1ViewClosePost', { viewId }) : undefined)
        .catch(() => undefined)
    })
  }

  function closeTab(tabKey: string): void {
    if (pendingFusion?.tabKey === tabKey) pendingFusion.cancel()
    const currentIndex = options.viewerTabs.value.findIndex((item) => item.key === tabKey)
    if (currentIndex < 0) {
      return
    }

    const closingTab = options.viewerTabs.value[currentIndex]
    if (loadingOwner?.tabKey === tabKey) finishViewLoading(loadingOwner)
    for (const phaseKey of [null, ...Object.keys(closingTab.fourDPhaseViewIds ?? {})]) {
      const scopeKey = JSON.stringify([tabKey, phaseKey])
      const pending = pendingMprFrameBatches.get(scopeKey)
      if (pending) discardMprFrameBatch(pending)
      latestMprFrameBatchOrder.delete(scopeKey)
    }
    if (!retiringOwner) options.onBeforeCloseTab?.(closingTab)

    fourDPhaseRenderTracker.clearTab(tabKey)
    paneOpenRequests.cancel(tabKey)
    mprVolumeRequests.delete(tabKey)
    layoutOpenRequests.cancel(tabKey)
    for (const slot of closingTab.layoutSlots ?? []) cancelLayoutSlotRequest(tabKey, slot.id)
    tagRequestGuard.cancel(tabKey)
    fourDSessions.get(tabKey)?.foreground?.cancel()
    fourDSessions.delete(tabKey)
    releaseBackendViews(getTabViewIds(closingTab))
    if (closingTab.viewId) options.clearPendingVolumeConfig(closingTab.viewId)
    revokeTabImages(closingTab)
    revokeLayoutSlotImages(closingTab.layoutSlots)

    const nextTabs = options.viewerTabs.value.filter((item) => item.key !== tabKey)
    const recentFallbackTabKey = getMostRecentRemainingTabKey(nextTabs, tabKey)
    options.viewerTabs.value = nextTabs
    tabActivationHistory = tabActivationHistory.filter((key) => key !== tabKey && nextTabs.some((tab) => tab.key === key))

    const relatedTabs = nextTabs.filter((item) => item.seriesId === closingTab.seriesId)
    if (options.selectedSeriesId.value === closingTab.seriesId) {
      options.selectedSeriesId.value =
        relatedTabs[0]?.seriesId ?? nextTabs[currentIndex]?.seriesId ?? nextTabs[currentIndex - 1]?.seriesId ?? ''
    }

    if (options.activeTabKey.value === tabKey) {
      const fallbackTab =
        nextTabs.find((item) => item.key === recentFallbackTabKey) ??
        relatedTabs[0] ??
        nextTabs[currentIndex] ??
        nextTabs[currentIndex - 1] ??
        null
      options.activeTabKey.value = fallbackTab?.key ?? ''
    }

    if (!nextTabs.length) {
      options.message.value = ''
    }
  }

  function closeOtherTabs(tabKey: string): void {
    const targetTab = options.viewerTabs.value.find((item) => item.key === tabKey)
    if (!targetTab) {
      return
    }

    const tabKeysToClose = options.viewerTabs.value
      .filter((item) => item.key !== tabKey)
      .map((item) => item.key)
    tabKeysToClose.forEach(closeTab)
    activateTab(tabKey)
  }

  function layoutAnchor(tab: ViewerTabItem): ViewerLayoutSlot | undefined {
    return tab.layoutSlots?.find(slot => slot.seriesId === tab.seriesId && slot.viewId &&
      slot.imageSrc && !staleSourceViews.has(slot.viewId))
  }

  function withdrawnSlot(slot: ViewerLayoutSlot): boolean {
    return isLayoutStackSlot(slot) && !slot.imageSrc && !!slot.viewId && slot.changedSourceViewId === slot.viewId
  }

  // A drop which never displayed a frame has no image state to transfer.
  // Retire its exact binding, leaving the independently loaded primary pane
  // in place. Displayed or dependent views still follow normal retirement.
  function clearWithdrawnLayoutSlots(retired: ReadonlySet<string>): void {
    if (!retired.size) return
    for (const tab of options.viewerTabs.value) {
      const slots = tab.layoutSlots
      if (tab.viewType !== 'Layout' || !slots || retired.has(tab.seriesId)) continue
      const anchor = layoutAnchor(tab)
      if (!anchor) continue
      const withdrawn = slots.filter(slot => slot.seriesId && retired.has(slot.seriesId))
      if (!withdrawn.length || !withdrawn.every(withdrawnSlot)) continue
      layoutOpenRequests.cancel(tab.key)
      const emptied = new Set(withdrawn.map(slot => slot.id))
      const layoutSlots = slots.map(slot => {
        if (!emptied.has(slot.id)) return slot
        cancelLayoutSlotRequest(tab.key, slot.id)
        const { id, row, column, rowSpan, columnSpan } = slot
        return { id, row, column, rowSpan, columnSpan }
      })
      const refocus = options.activeTabKey.value === tab.key && emptied.has(options.activeViewportKey.value)
      options.viewerTabs.value = options.viewerTabs.value.map(item => item.key !== tab.key ? item : {
        ...item, layoutSlots, ...transferLayoutDrawings(item, layoutSlots),
        ...(refocus && { petInfo: anchor.petInfo ?? null, petSeriesDisplayPending: null })
      })
      if (refocus) options.activeViewportKey.value = anchor.id
      releaseDiscardedLayoutSlotViews(slots, layoutSlots)
    }
  }

  function tabSeriesIds(tab: ViewerTabItem, slots = tab.layoutSlots): string[] {
    return [
      tab.seriesId, tab.tagParentSeriesId, tab.fusionSeriesIds?.ctSeriesId, tab.fusionSeriesIds?.petSeriesId,
      ...Object.values(tab.compareSeriesIds ?? {}),
      ...(slots ?? []).map(slot => slot.seriesId),
      ...(tab.fourDPhaseItems ?? []).map(phase => phase.seriesId)
    ].filter((id): id is string => Boolean(id))
  }

  function getUploadViewGroups(): UploadViewGroup[] {
    const groups: UploadViewGroup[] = []
    for (const tab of options.viewerTabs.value) {
      const ids = getTabViewIds(tab)
      // A locally generated viewport may own an arrow but has no server UUID.
      const hasLocalEdits = ids.some(id => hasLocalSliceEdits(id, tab.key === options.activeTabKey.value))
      const viewIds = ids.filter(isUploadViewId)
      if (!viewIds.length && !hasLocalEdits) continue
      // A confirmed empty slot can be replaced without closing its anchor.
      const slots = tab.viewType === 'Layout' && layoutAnchor(tab)
        ? tab.layoutSlots?.filter(slot => !withdrawnSlot(slot)) : tab.layoutSlots
      const seriesIds = [...new Set(tabSeriesIds(tab, slots))]
      if (seriesIds.length > 1 || hasLocalEdits) groups.push({ seriesIds, viewIds, hasLocalEdits })
    }
    return groups
  }

  function removeSeries(seriesId: string): void {
    petSeriesDisplayStates.delete(seriesId)
    fourDManifestRequests.delete(seriesId)
    invalidateCachedSeries(seriesId)
    const nextSeries = options.seriesList.value.filter((item) => item.seriesId !== seriesId)
    options.seriesList.value = nextSeries

    const nextSeriesCornerInfoMap = { ...options.seriesCornerInfoMap.value }
    delete nextSeriesCornerInfoMap[seriesId]
    options.seriesCornerInfoMap.value = nextSeriesCornerInfoMap

    const relatedTabs = options.viewerTabs.value.filter(item => tabSeriesIds(item).includes(seriesId))
    relatedTabs.forEach((tab) => closeTab(tab.key))

    if (options.selectedSeriesId.value === seriesId) {
      const fallbackSeriesId = nextSeries[0]?.seriesId ?? ''
      options.selectedSeriesId.value = fallbackSeriesId
      if (fallbackSeriesId) {
        selectSeries(fallbackSeriesId)
      }
    }
  }

  return {
    activateTab,
    retireWorkspace,
    failInitialStackFrame,
    markSourceChanged,
    clearWithdrawnLayoutSlots,
    getUploadViewGroups,
    closeTab,
    closeOtherTabs,
    ensureMprVolumeView,
    findTabByViewId,
    invalidateFourDMprState,
    openLayoutView,
    openPetCtFusion,
    openSeriesCompare,
    openSeriesView,
    openView,
    preloadFourDPhases,
    verifyFourDTab,
    interruptFourDTab,
    withdrawFourDTab,
    retryMontageDisplayConfig,
    rebindOpenViews,
    removeSeries,
    rememberPetSeriesDisplayInfo,
    renderTab,
    renderTabInBackground,
    setFourDPhase,
    cancelLayoutSlotRequest,
    setLayoutSlotSeries,
    setTagTabIndex,
    selectSeries,
    updateMprState,
    queueMprFrameBatch,
    discardPendingMprFrames,
    failMprFrameBatch,
    updateTabImage,
    updateViewProgress
  }
}
