import { formatWindowNumber } from '../../../utils/windowValue'
import { imagingModeController } from '../../../rendering/modes/imagingMode'
import { nextTick, watch, type ComputedRef, type Ref } from 'vue'
import type { LocalAiTarget } from '../../segmentation/useLocalAi'
import { VIEW_OPERATION_TYPES } from '@shared/viewerConstants'
import { copySliceDisplays, getSliceViewport, invalidateCachedSeries, resizeSliceViewport } from '../../../rendering/slice/runtime'
import { resolveBackendAssetUrl } from '../../../services/apiBase'
import { getWorkspaceId, WORKSPACE_HEADER } from '../../../services/workspaceIdentity'
import { stripVolumeCornerInfo } from '../../ui/viewportCornerInfo'
import {
  bindView,
  bindViewSilently,
  bindViewSilentlyWithAck,
  emitViewOperationWithAck,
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
  createEmptyFusionViewIds,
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
  getOwnedLayoutSlotImageSrcs
} from '../layout/viewerLayoutSlotSeeds'
import { getDistinctFourDPhaseSeriesIds, resolveFourDPhaseSeriesId } from './fourDPhaseMetadata'
import {
  getSeriesViewAvailability,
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
import { parseSliceLabel } from '../slices/useKeySliceStars'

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
  onBackgroundRenderError?: (message: string) => void
  onBeforeCloseTab?: (tab: ViewerTabItem) => void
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
  timeout: ReturnType<typeof window.setTimeout>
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

function normalizeImageUpdateRenderIntent(payload: Partial<ViewImageResponse>): ImageUpdateRenderIntent {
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

function getImageUpdateRenderRevision(payload: Partial<ViewImageResponse>): number | null {
  const raw = payload.renderRevision ?? (payload as { render_revision?: unknown }).render_revision ?? null
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null
}

function finalExportFrame(payload: Partial<ViewImageResponse>) {
  return Array.isArray(payload.annotations) && Array.isArray(payload.measurements) && payload.cornerInfo != null &&
    !payload.fastPreview && payload.imageTransport !== 'webrtc' &&
    payload.mprBatchFinal !== false && normalizeImageUpdateRenderIntent(payload) === 'full' &&
    !getImageUpdateMetadataMode(payload).includes('preview') ? payload : undefined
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

function mergeMprSegmentationOverlaySamples(
  currentOverlay: MprSegmentationOverlay | null | undefined,
  incomingOverlay: MprSegmentationOverlay | null | undefined
): MprSegmentationOverlay | null {
  if (!incomingOverlay) {
    return incomingOverlay ?? null
  }
  const currentRegionsById = new Map((currentOverlay?.regions ?? []).map((region) => [region.regionId, region]))
  return {
    ...incomingOverlay,
    regions: incomingOverlay.regions.map((region) => {
      if (region.samples?.points?.length) {
        return region
      }
      const currentRegion = currentRegionsById.get(region.regionId)
      if (currentRegion?.samples?.points?.length) {
        return {
          ...region,
          samples: currentRegion.samples
        }
      }
      return region
    })
  }
}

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
  const viewSizeRequestGenerations = new Map<string, number>()
  const viewSizeUpdateDeduper = createViewSizeUpdateDeduper()
  type PhaseViews = Record<MprViewportKey, string>
  interface FourDSession {
    current: () => boolean
    openRequests: number
    creations: Map<string, Promise<PhaseViews | null>>
    syncs: Map<string, { result: Promise<boolean>; background: boolean; interactionId: string }>
    foreground?: { phaseKey: string; cancel: () => void }
    nextSwitch?: { phaseIndex: number; phaseOptions: SetFourDPhaseOptions }
    switching?: boolean
    preload?: Promise<void>
    repeatPreload?: boolean
  }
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
  const fourDPhaseRenderTracker = new FourDPhaseRenderTracker()
  let fourDSyncSequence = 0
  const imageUrlRegistry = createRenderedImageUrlRegistry()
  const pendingMprFrameBatches = new Map<string, PendingMprFrameBatch>()
  const latestMprFrameBatchIds = new Map<string, string>()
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

  function discardMprFrameBatch(batch: PendingMprFrameBatch, preparedSources: string[] = []): void {
    window.clearTimeout(batch.timeout)
    pendingMprFrameBatches.delete(batch.id)
    preparedSources.forEach((source) => imageUrlRegistry.revoke(source))
  }

  function recoverMprFrameBatch(batch: PendingMprFrameBatch): void {
    if (latestMprFrameBatchIds.get(batch.scopeKey) !== batch.id) {
      return
    }
    latestMprFrameBatchIds.delete(batch.scopeKey)
    if (latestMprFrameBatchOrder.get(batch.scopeKey)?.id === batch.id) {
      latestMprFrameBatchOrder.delete(batch.scopeKey)
    }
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
          imageUrlRegistry.create(entry.imageBinary, getImageMimeType(entry.payload.imageFormat), finalExportFrame(entry.payload))
        )
      }
      await Promise.all([...prepared.values()].map(decodeMprBatchImage))
      if (latestMprFrameBatchIds.get(batch.scopeKey) !== batch.id) {
        discardMprFrameBatch(batch, [...prepared.values()])
        return
      }
      discardMprFrameBatch(batch)
      latestMprFrameBatchIds.delete(batch.scopeKey)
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
      discardMprFrameBatch(batch, [...prepared.values()])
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

    const previousBatchId = latestMprFrameBatchIds.get(scopeKey)
    if (previousBatchId && previousBatchId !== batchId) {
      const previousBatch = pendingMprFrameBatches.get(previousBatchId)
      if (previousBatch) {
        discardMprFrameBatch(previousBatch)
      }
    }
    latestMprFrameBatchIds.set(scopeKey, batchId)
    latestMprFrameBatchOrder.set(scopeKey, { id: batchId, interactionId, revision, final })

    let batch = pendingMprFrameBatches.get(batchId)
    if (!batch) {
      batch = {
        id: batchId,
        tabKey,
        scopeKey, phaseKey,
        interactionId,
        revision,
        final,
        expectedViewportKeys,
        entries: new Map(),
        timeout: window.setTimeout(() => {
          const timedOutBatch = pendingMprFrameBatches.get(batchId)
          if (!timedOutBatch) {
            return
          }
          discardMprFrameBatch(timedOutBatch)
          recoverMprFrameBatch(timedOutBatch)
        }, 8000)
      }
      pendingMprFrameBatches.set(batchId, batch)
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
    const batch = pendingMprFrameBatches.get(batchId)
    if (!batch) {
      return true
    }
    discardMprFrameBatch(batch)
    recoverMprFrameBatch(batch)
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

  function handleOpenSeriesViewFailure(error: unknown, seriesId: string, viewType: ViewType, tabKey: string): void {
    const detail = resolveBackendErrorDetail(error)
    const guardedViewType = viewType === 'MPR' || viewType === '3D' || viewType === '4D' ? viewType : null
    if (guardedViewType && options.viewerTabs.value.some((item) => item.key === tabKey)) {
      closeTab(tabKey)
    } else {
      closeIncompleteTab(tabKey)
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
    const { postApi } = await loadTypedApi()
    const data = await postApi('CreateViewApiV1ViewCreatePost', {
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
    const results = await Promise.allSettled(slots.map(slot => createLayoutSlotView(slot, false)))
    const created = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    const failure = results.find(result => result.status === 'rejected')
    if (failure?.status === 'rejected') {
      releaseDiscardedLayoutSlotViews(created, slots)
      throw failure.reason
    }
    return created
  }

  async function emitLayoutPseudocolorOperations(slots: ViewerLayoutSlot[], presetOverride?: string): Promise<void> {
    await Promise.all(
      slots.map(async (slot) => {
        if (!slot.viewId || !isLayoutStackSlot(slot)) {
          return
        }
        const preset = normalizePseudocolorPresetKey(
          presetOverride ??
          slot.pseudocolorPreset ??
          (slot.viewType === 'PET' || slot.sourceViewType === 'PET'
            ? defaultPetPseudocolorKey.value
            : defaultCtPseudocolorKey.value)
        )
        await emitViewOperationWithAck(
          slot.viewType === 'PET' || slot.sourceViewType === 'PET'
            ? {
                viewId: slot.viewId,
                opType: VIEW_OPERATION_TYPES.petConfig,
                pseudocolorPreset: preset,
                petWindowMin: slot.petInfo?.petWindowMin ?? undefined,
                petWindowMax: slot.petInfo?.petWindowMax ?? undefined,
                petUnit: slot.petInfo?.petUnit
              }
            : {
                viewId: slot.viewId,
                opType: VIEW_OPERATION_TYPES.pseudocolor,
                pseudocolorPreset: preset
              }
        )
      })
    )
  }

  function findTab(seriesId: string, viewType?: ViewType): ViewerTabItem | undefined {
    return options.viewerTabs.value.find((item) =>
      viewType ? item.seriesId === seriesId && item.viewType === viewType : item.seriesId === seriesId
    )
  }

  async function emitInitialPseudocolorOperation(viewId: string, preset: string): Promise<void> {
    const normalizedPreset = normalizePseudocolorPresetKey(preset)
    if (!viewId || normalizedPreset === DEFAULT_PSEUDOCOLOR_PRESET) {
      return
    }
    await emitViewOperationWithAck({
      viewId,
      opType: VIEW_OPERATION_TYPES.pseudocolor,
      pseudocolorPreset: normalizedPreset
    })
  }

  async function emitInitialPetConfigOperation(
    viewId: string,
    preset: string,
    petInfo?: PetInfo | null
  ): Promise<void> {
    const normalizedPreset = normalizePseudocolorPresetKey(preset)
    if (!viewId) {
      return
    }
    await emitViewOperationWithAck({
      viewId,
      opType: VIEW_OPERATION_TYPES.petConfig,
      pseudocolorPreset: normalizedPreset,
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
      { headers: { [WORKSPACE_HEADER]: workspaceId } }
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

  function ensureTab(seriesId: string, viewType: ViewType): string {
    const existingTab = findTab(seriesId, viewType)
    if (existingTab) {
      options.activeTabKey.value = existingTab.key
      return existingTab.key
    }

    const series = options.seriesList.value.find((item) => item.seriesId === seriesId)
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

  function resolveInitialTagIndex(seriesId: string): number {
    const stackTab =
      options.viewerTabs.value.find((item) => item.key === options.activeTabKey.value && item.seriesId === seriesId && item.viewType === 'Stack') ??
      options.viewerTabs.value.find((item) => item.seriesId === seriesId && item.viewType === 'Stack')
    if (!stackTab?.sliceLabel) {
      return 0
    }

    const [current] = stackTab.sliceLabel.split('/').map((item) => Number.parseInt(item.trim(), 10))
    if (!Number.isFinite(current) || current <= 0) {
      return 0
    }
    return current - 1
  }

  async function loadTagTab(tabKey: string, index: number): Promise<void> {
    const tab = options.viewerTabs.value.find((item) => item.key === tabKey)
    if (!tab || tab.viewType !== 'Tag') {
      return
    }

    const request = tagRequestGuard.start(tabKey)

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
      const data = await postApi(
        'GetDicomTagsApiV1DicomTagsPost',
        {
          seriesId: tab.seriesId,
          index
        },
        {
          signal: request.signal
        }
      )
      if (!tagRequestGuard.isCurrent(tabKey, request.token)) {
        return
      }

      options.viewerTabs.value = options.viewerTabs.value.map((item) =>
        item.key === tabKey
          ? {
              ...item,
              tagIndex: data.index,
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
      options.message.value = ''
    } catch (error) {
      if (!tagRequestGuard.isCurrent(tabKey, request.token)) {
        return
      }
      const fallbackMessage =
        typeof error === 'object' && error != null && 'message' in error && typeof error.message === 'string'
          ? error.message
          : viewMessage('DICOM Tag 加载失败。', 'Failed to load DICOM tags.')

      options.viewerTabs.value = options.viewerTabs.value.map((item) =>
        item.key === tabKey
          ? {
              ...item,
              tagIsLoading: false,
              tagLoadError: fallbackMessage
            }
          : item
      )
      tagRequestGuard.finish(tabKey, request.token)
      options.message.value = fallbackMessage
      console.error(error)
    }
  }

  async function setTagTabIndex(tabKey: string, index: number): Promise<void> {
    const tab = options.viewerTabs.value.find((item) => item.key === tabKey)
    if (!tab || tab.viewType !== 'Tag') {
      return
    }

    const total = Math.max(1, tab.tagTotal ?? 1)
    const nextIndex = Math.max(0, Math.min(index, total - 1))
    await loadTagTab(tabKey, nextIndex)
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

  async function createPaneViewIds<K extends string>(
    keys: readonly K[],
    create: (key: K) => Promise<{ viewId: string }>
  ): Promise<Record<K, string>> {
    const results = await Promise.allSettled(keys.map(async key => [key, (await create(key)).viewId] as const))
    const entries = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    const failed = results.find(result => result.status === 'rejected')
    if (failed?.status === 'rejected') {
      releaseBackendViews(entries.map(([, id]) => id))
      throw failed.reason
    }
    return Object.fromEntries(entries) as Record<K, string>
  }

  async function createMprViewportViews(seriesId: string, viewGroupKey?: string,
    phaseBinding?: { fourDSourceSeriesId: string; expectedStablePhaseKey: string }): Promise<Record<MprViewportKey, string>> {
    const { postApi } = await loadTypedApi()
    return createPaneViewIds(MPR_VIEWPORT_KEYS, viewportKey => postApi('CreateViewApiV1ViewCreatePost', {
      seriesId,
      viewType: getCreateViewTypeForViewport(viewportKey),
      ...phaseBinding,
      ...(viewGroupKey ? { viewGroupKey } : {})
    }))
  }

  async function createCompareStackViewIds(sourceSeriesId: string, targetSeriesId: string): Promise<Record<CompareStackPaneKey, string>> {
    const { postApi } = await loadTypedApi()
    return createPaneViewIds(COMPARE_STACK_PANE_KEYS, paneKey => {
      const seriesId = paneKey === COMPARE_STACK_SOURCE_PANE_KEY ? sourceSeriesId : targetSeriesId
      const series = options.seriesList.value.find(item => item.seriesId === seriesId)
      return postApi('CreateViewApiV1ViewCreatePost', { seriesId, viewType: isPetSeries(series) ? 'PET' : 'Stack' })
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
    viewGroupKey: string
  ): Promise<Record<FusionPaneKey, string>> {
    const { postApi } = await loadTypedApi()
    return createPaneViewIds(FUSION_PANE_KEYS, paneKey => postApi('CreateViewApiV1ViewCreatePost', {
      seriesId: ctSeriesId,
      secondarySeriesId: petSeriesId,
      viewType: getCreateViewTypeForFusionPane(paneKey),
      fusionPaneRole: paneKey,
      viewGroupKey
    }))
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

  async function bindFusionViewIdsSilentlyWithAck(viewIds: Partial<Record<FusionPaneKey, string>>): Promise<void> {
    await Promise.all(
      Object.values(viewIds).map(async (viewId) => {
        if (viewId) {
          await bindViewSilentlyWithAck(viewId)
        }
      })
    )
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

  async function emitComparePseudocolorOperations(
    viewIds: Partial<Record<CompareStackPaneKey, string>>,
    tab: ViewerTabItem,
    presetOverride?: string
  ): Promise<void> {
    const entries = Object.entries(viewIds) as [CompareStackPaneKey, string][]
    await Promise.all(
      entries.map(async ([viewportKey, viewId]) => {
        if (!viewId) {
          return
        }
        await emitViewOperationWithAck({
          viewId,
          opType: VIEW_OPERATION_TYPES.pseudocolor,
          pseudocolorPreset: presetOverride
            ? normalizePseudocolorPresetKey(presetOverride)
            : getTabComparePseudocolorPreset(tab, viewportKey)
        })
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

  function rebindOpenViews(): void {
    const viewIds = new Set(options.viewerTabs.value.flatMap(getTabViewIds))
    viewIds.forEach((viewId) => bindView(viewId))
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
        console.error(result.reason)
      }
    })
  }

  async function loadFourDManifest(seriesId: string, throwOnError = false): Promise<FourDPhasesResponse | null> {
    const existingRequest = fourDManifestRequests.get(seriesId)
    if (existingRequest) {
      return existingRequest
    }

    const request: Promise<FourDPhasesResponse | null> = loadTypedApi().then(async ({ postApi }) => {
      const data = await postApi('GetFourDPhasesApiV1DicomFourDPhasesPost', { seriesId })
      const manifest = normalizeFourDManifestResponse(data, seriesId)
      if (!manifest || fourDManifestRequests.get(seriesId) !== request) {
        return null
      }
      options.seriesList.value = mergeFourDManifestIntoSeriesList(options.seriesList.value, seriesId, manifest)
      return manifest
    })

    fourDManifestRequests.set(seriesId, request)
    try {
      return await request
    } catch (error) {
      console.error(error)
      if (throwOnError) {
        throw error
      }
      return null
    } finally {
      if (fourDManifestRequests.get(seriesId) === request) fourDManifestRequests.delete(seriesId)
    }
  }

  async function ensureRequestedVolumeViewAvailable(
    seriesId: string,
    viewType: 'MPR' | '3D' | '4D',
    current: () => boolean = () => true
  ): Promise<boolean> {
    let series = options.seriesList.value.find((item) => item.seriesId === seriesId) ?? null
    if (viewType === '4D' && !series?.viewCapabilities?.['4d']) {
      try {
        await loadFourDManifest(seriesId, true)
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
      detail: availability.blockedReason
    })
    return false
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
        if (!session.current()) return null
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

  async function applyFourDPhase(tabKey: string, phaseIndex: number, phaseOptions: SetFourDPhaseOptions = {}): Promise<void> {
    let tab = options.viewerTabs.value.find((item) => item.key === tabKey)
    if (!tab || tab.viewType !== '4D') {
      return
    }

    const interactive = phaseOptions.interactive ?? true
    const session = fourDSession(tabKey)
    const normalizedPhaseIndex = clampFourDPhaseIndex(tab, phaseIndex)
    await options.ensureSeriesCornerInfo(getFourDPhaseSeriesId(tab, normalizedPhaseIndex)).catch((error) => {
      console.error(error)
      return createEmptyCornerInfo()
    })
    const targetTab = options.viewerTabs.value.find(item => item.key === tabKey)
    if (!session.current() || !targetTab || targetTab.viewType !== '4D') return
    tab = targetTab
    const superseded = () => {
      const next = session.nextSwitch
      return !session.current() || !!next && clampFourDPhaseIndex(targetTab, next.phaseIndex) !== normalizedPhaseIndex
    }
    if (superseded()) return
    const sourceViewId = getFourDMprStateSourceViewId(tab)
    const sourceViewIds = { ...tab.viewportViewIds }
    const phaseKey = getFourDPhaseKey(normalizedPhaseIndex)
    const existingViewIds = tab.fourDPhaseViewIds?.[phaseKey]
    const hasExistingViewIds = hasCompleteMprViewportViewIds(existingViewIds)
    const hasReadyPhaseDisplay = hasReadyFourDPhaseCache(tab.fourDPhaseCache?.[phaseKey])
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

    const viewIds = await ensureFourDPhaseViewIds(tabKey, normalizedPhaseIndex)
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
    await renderFourDPhaseSizeUpdatesAndWait(tabKey, phaseKey, viewIds, false, session.current)
    if (superseded() || !hasCompleteMprViewportLayout(viewIds)) {
      return
    }
    await emitMprPseudocolorOperations(viewIds, pseudocolorSourceTab)
    if (superseded()) return
    if (!await syncFourDPhase(tabKey, phaseKey, viewIds, sourceViewId, true)) {
      if (!superseded()) {
        options.viewerTabs.value = options.viewerTabs.value.map(item => {
          if (item.key !== tabKey) return item
          const displayed = findFourDPhaseViewportByViewId(item, sourceViewId)
          const cache = item.fourDPhaseCache?.[phaseKey]
          return { ...item, ...(displayed && {fourDPhaseIndex: Number(displayed.phaseKey)}),
            ...(cache && { fourDPhaseCache: {...item.fourDPhaseCache, [phaseKey]: {...cache, status:'error'}} }) }
        })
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
        await applyFourDPhase(tabKey, nextSwitch.phaseIndex, nextSwitch.phaseOptions)
      }
    } catch (error) {
      if (session.current()) throw error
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
              ...(requiresSync && {pendingMprSync: nextPhaseCache.pendingMprSync ?? ++fourDSyncSequence}),
            status: nextPhaseCache.status === 'ready' ? 'ready' : 'loading'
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
        const hasReadyPhaseDisplay = hasReadyFourDPhaseCache(currentCache)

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
      const allowSegmentationOverlayUpdate = layerPolicy.semanticOverlay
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
          incomingImageSrc = imageUrlRegistry.create(imageBinary, mimeType, finalExportFrame(payload))
        }
        if (payload.viewId) {
          if (incomingImageSrc.startsWith('slice:')) imagingModeController.clearRemoteFrameIdentity(payload.viewId)
          else imagingModeController.recordRemoteFrameIdentity(payload.viewId, payload.frameId, payload.dataVersion)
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
      const sliceCornerInfo = options.stripHoverCornerInfo(normalizeCornerInfo(payload.cornerInfo))
      const orientationInfo = normalizeOrientationInfo(payload.orientation)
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
      const mprPlane = allowGeometryUpdate ? normalizeMprPlaneInfo(payload.mprPlane ?? ((payload as { mpr_plane?: unknown }).mpr_plane ?? null)) : null
      const hasMprCrosshairUpdate = allowGeometryUpdate && hasMprCrosshairPayload(payload)
      const mprCrosshair = hasMprCrosshairUpdate ? getMprCrosshairPayload(payload) : null
      const rawMprRevision = allowGeometryUpdate ? payload.mprRevision ?? ((payload as { mpr_revision?: unknown }).mpr_revision ?? null) : null
      const mprRevision = normalizeMprRevision(rawMprRevision)
      const scaleBar = normalizeScaleBarInfo(rawScaleBar)
      const volumePreset = payload.volumePreset ? `volumePreset:${normalizeVolumePresetKey(payload.volumePreset)}` : item.volumePreset
      const volumeRenderConfig = payload.volumeConfig
        ? normalizeVolumeRenderConfig(payload.volumeConfig, payload.volumePreset ?? item.volumePreset)
        : item.volumeRenderConfig
      const render3dMode = payload.render3dMode ? normalizeRender3DMode(payload.render3dMode) : item.render3dMode
      const surfaceRenderConfig = payload.surfaceConfig
        ? normalizeSurfaceRenderConfig(payload.surfaceConfig)
        : item.surfaceRenderConfig
      const volumeRenderOptionsPayload =
        payload.volumeRenderOptions ??
        ((payload as { volume_render_options?: ViewImageResponse['volumeRenderOptions'] | null }).volume_render_options ?? null)
      const volumeRenderOptions = volumeRenderOptionsPayload
        ? normalizeVolumeRenderOptions(volumeRenderOptionsPayload, item.volumeRenderOptions ?? createDefaultVolumeRenderOptions())
        : item.volumeRenderOptions ?? createDefaultVolumeRenderOptions()
      const payloadAnnotations = (payload.annotations ?? []) as AnnotationOverlay[]

      const layoutSlot = item.viewType === 'Layout'
        ? item.layoutSlots?.find((slot) => slot.viewId === payload.viewId)
        : null
      if (layoutSlot) {
        const isVolumeLayoutSlot = layoutSlot.viewType === '3D' || layoutSlot.sourceViewType === '3D'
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
          revokeIncomingImageSrcIfNeeded()
          return item
        }

        const layoutSeriesCornerInfo =
          options.seriesCornerInfoMap.value[layoutSlot.seriesId ?? item.seriesId] ??
          options.seriesCornerInfoMap.value[item.seriesId] ??
          createEmptyCornerInfo()

        return withRenderRevision({
          ...item,
          petInfo: layoutSlot.id === options.activeViewportKey.value ? layoutPetInfo : item.petInfo,
          volumePreset: isVolumeLayoutSlot ? volumePreset : item.volumePreset,
          volumeRenderConfig: isVolumeLayoutSlot ? volumeRenderConfig : item.volumeRenderConfig,
          render3dMode: isVolumeLayoutSlot ? render3dMode : item.render3dMode,
          surfaceRenderConfig: isVolumeLayoutSlot ? surfaceRenderConfig : item.surfaceRenderConfig,
          volumeRenderOptions: isVolumeLayoutSlot ? volumeRenderOptions : item.volumeRenderOptions,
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
              initialWindowInfo: rememberInitialWindowInfo(slot.initialWindowInfo, ww, wl) ?? null,
              currentWindowInfo: resolveCurrentWindowInfo(slot.currentWindowInfo, slot.initialWindowInfo, ww, wl),
              scaleBar: hasScaleBarPayload ? scaleBar : slot.scaleBar ?? null,
              cornerInfo: isVolumeLayoutSlot ? stripVolumeCornerInfo(nextSlotCornerInfo) : nextSlotCornerInfo,
              orientation: hasOrientationPayload ? orientationInfo : slot.orientation ?? orientationInfo,
              transformState: slotTransformState,
              pseudocolorPreset: layoutPseudocolorPreset,
              petInfo: layoutPetInfo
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
        if (payload.color?.pseudocolorPreset && comparePseudocolorPreset !== expectedComparePseudocolorPreset) {
          revokeIncomingImageSrcIfNeeded()
          return item
        }
        const currentImage = item.compareImages?.[compareViewportKey]
        if (!preserveCurrentImageSource) {
          revokeObjectUrlIfNeeded(currentImage)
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
            [compareViewportKey]: rememberInitialWindowInfo(item.compareInitialWindowInfos?.[compareViewportKey], ww, wl)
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
        const incomingFusionInfo = normalizeFusionInfoPayload(rawFusionInfo, previousFusionInfo)
        const payloadRecord = payload as Record<string, unknown>
        const hasFusionProjectionPayload = 'fusionProjection' in payloadRecord || 'fusion_projection' in payloadRecord
        const rawFusionProjection = payload.fusionProjection ?? ((payload as { fusion_projection?: unknown }).fusion_projection ?? null)
        const fusionProjection = normalizeFusionProjectionInfo(rawFusionProjection)
        const rawPetInfo = payload.petInfo ?? ((payload as { pet_info?: unknown }).pet_info ?? null)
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
          petInfo: fusionPetInfo,
          fusionImages: {
            ...(item.fusionImages ?? createEmptyFusionImages()),
            [fusionViewportKey]: nextPrimaryImage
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

        return withRenderRevision({
          ...item,
          petInfo: nextPetInfo,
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
                [viewportKey]: getIncomingImageSrc(currentViewportImage)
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
            [viewportKey]: hasMprSegmentationOverlayUpdate
              ? (
                  shouldAcceptMprSegmentationOverlay
                    ? mergeMprSegmentationOverlaySamples(
                        item.viewportSegmentationOverlays?.[viewportKey] ?? null,
                        mprSegmentationOverlayPayload ?? null
                      )
                    : item.viewportSegmentationOverlays?.[viewportKey] ?? null
                )
              : item.viewportSegmentationOverlays?.[viewportKey] ?? null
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
          mprMipConfig,
          mprSegmentationConfig,
          mprCrosshairMode: shouldApplyMprMetadataFromImage ? mprCrosshairMode : item.mprCrosshairMode,
          volumePreset,
          volumeRenderConfig,
          render3dMode,
          surfaceRenderConfig,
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
      }

      return withRenderRevision({
        ...item,
        viewId: payload.viewId ?? item.viewId,
        imageSrc: getIncomingImageSrc(item.imageSrc),
        mtfPlane: payload.mtfPlane ?? (preserveCurrentImageSource ? item.mtfPlane : null),
        sliceLabel,
        windowLabel: singleWindowLabel,
        initialWindowInfo: singlePetWindowInfo ?? rememberInitialWindowInfo(item.initialWindowInfo, ww, wl) ?? null,
        currentWindowInfo: singlePetWindowInfo ?? resolveCurrentWindowInfo(item.currentWindowInfo, item.initialWindowInfo, ww, wl),
        measurements: hasMeasurementsPayload
          ? preserveMeasurementScopeMetadata((payload.measurements ?? []) as MeasurementOverlay[], item.measurements ?? [])
          : item.measurements ?? [],
        annotations: hasAnnotationsPayload ? preserveAnnotationScopeMetadata(payloadAnnotations, item.annotations ?? []) : item.annotations ?? [],
        scaleBar: hasScaleBarPayload ? scaleBar : item.scaleBar ?? null,
        cornerInfo: singleCornerInfo,
        orientation: hasOrientationPayload ? orientationInfo : item.orientation ?? orientationInfo,
        transformState: singleTransformState,
        pseudocolorPreset: singlePseudocolorPreset,
        petInfo,
        petSeriesDisplayPending: pendingMatchesIncoming ? null : item.petSeriesDisplayPending,
        mprMipConfig,
        mprSegmentationConfig,
        mprCrosshairMode,
        volumePreset,
        volumeRenderConfig,
        render3dMode,
        surfaceRenderConfig,
        volumeRenderOptions,
        loadingProgress: null
      })
    })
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
        ? mergeCornerInfo(seriesCornerInfo, options.stripHoverCornerInfo(normalizeCornerInfo(payload.cornerInfo)))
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
      const mprSegmentationPayload = getMprSegmentationConfigPayload(payload)
      const incomingMprSegmentationConfig = normalizeMprSegmentationConfig(
        mprSegmentationPayload,
        currentMprSegmentationConfig
      )
      const mprSegmentationOverlayPayload = getMprSegmentationOverlayPayload(payload)
      const hasMprSegmentationOverlayUpdate = hasMprSegmentationOverlayPayload(payload)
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
          [viewportKey]: hasMprSegmentationOverlayUpdate
            ? (
                shouldAcceptMprSegmentationOverlay
                  ? mergeMprSegmentationOverlaySamples(
                      item.viewportSegmentationOverlays?.[viewportKey] ?? null,
                      mprSegmentationOverlayPayload ?? null
                    )
                  : item.viewportSegmentationOverlays?.[viewportKey] ?? null
              )
            : item.viewportSegmentationOverlays?.[viewportKey] ?? null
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

  function normalizeFusionPetWindowRange(
    minCandidate: unknown,
    maxCandidate: unknown,
    fallback: FusionInfo,
    nextInfo: Pick<FusionInfo, 'petUnit' | 'petUnitLabel'>
  ): { min: number | null | undefined; max: number | null | undefined } {
    const minValue = typeof minCandidate === 'number' && Number.isFinite(minCandidate) ? Number(minCandidate) : fallback.petWindowMin
    const maxValue = typeof maxCandidate === 'number' && Number.isFinite(maxCandidate) ? Number(maxCandidate) : fallback.petWindowMax
    const candidateInfo = {
      ...fallback,
      petUnit: nextInfo.petUnit,
      petUnitLabel: nextInfo.petUnitLabel
    }
    if (!isLikelyCtWindowLeakedIntoPetRange(minValue, maxValue, candidateInfo)) {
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
    const unitLabel = stripTrailingUnitDetail(info.petUnitLabel || (info.petUnit === 'SUVbw' ? 'g/ml (SUVbw)' : info.petUnit) || '')
    const unit = String(info.petUnit ?? unitLabel).toLowerCase()
    const prefix = unit.includes('suv') || unit.includes('sul') || unit.includes('g/ml') ? 'SUV' : 'PET'
    return `${prefix}:${minValue.toFixed(2)}--${maxValue.toFixed(2)}${unitLabel}`.trim()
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

  function isPetWindowCornerLine(line: string): boolean {
    const value = line.trim()
    return /^(?:SUV|PET)\s*:/i.test(value) || /^W\s*:/i.test(value) || /^WW\b/i.test(value)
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
    return candidates.find((line) => /^(?:SUV|PET)\s*:/i.test(line.trim())) ?? null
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

  function normalizeFusionInfoPayload(value: unknown, fallback: FusionInfo): FusionInfo {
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
      { petUnit, petUnitLabel }
    )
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
      fusionWindowTarget: (record.fusionWindowTarget ?? record.fusion_window_target) === 'pet'
        ? 'pet'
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
    await Promise.all(updates.map((update) => postViewSizeUpdate(update, renderOnBind)))
  }

  async function postViewSizeUpdate(update: ViewSizeUpdate | null, renderOnBind = true): Promise<void> {
    if (!update) {
      return
    }
    if (getSliceViewport(update.viewId)) {
      resizeSliceViewport(update.viewId, update.size.width, update.size.height)
      viewSizeCache.set(update.viewId, `${update.size.width}x${update.size.height}`)
      return
    }

    const requestGeneration = (viewSizeRequestGenerations.get(update.viewId) ?? 0) + 1
    viewSizeRequestGenerations.set(update.viewId, requestGeneration)
    await viewSizeUpdateDeduper.run(update, renderOnBind, async () => {
      const { postApi } = await loadTypedApi()
      if (renderOnBind) {
        await postApi('SetViewSizeApiV1ViewSetSizePost', {
          opType: VIEW_OPERATION_TYPES.setSize,
          size: update.size,
          viewId: update.viewId,
          imageFormat: VIEWER_IMAGE_TRANSPORT_FORMAT
        })
        bindView(update.viewId)
        return
      }

      await bindViewSilentlyWithAck(update.viewId)
      await postApi('SetViewSizeApiV1ViewSetSizePost', {
        opType: VIEW_OPERATION_TYPES.setSize,
        size: update.size,
        viewId: update.viewId,
        imageFormat: VIEWER_IMAGE_TRANSPORT_FORMAT
      })
    })
    if (viewSizeRequestGenerations.get(update.viewId) === requestGeneration) {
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
      await postLayoutViewSizeUpdates(collectLayoutViewSizeUpdates(tab.layoutSlots, force))
      return
    }

    if (!tab.viewId) {
      return
    }

    await postViewSizeUpdate(collectViewSizeUpdate(tab.viewId, resolveSingleViewportElement(), force))
  }

  function renderTab(tabKey: string, force = false): Promise<void> {
    return renderTabScheduler.schedule(tabKey, force)
  }

  async function renderTabInBackground(tabKey: string, force = false): Promise<void> {
    const tab = options.viewerTabs.value.find(item => item.key === tabKey)
    if (!tab) return
    const viewIds = getTabViewIds(tab)
    try {
      await renderTab(tabKey, force)
    } catch (error) {
      const active = options.viewerTabs.value.find(item => item.key === options.activeTabKey.value)
      if (!active || active.key !== tabKey || !getTabViewIds(active).some(id => viewIds.includes(id))) return
      const detail = resolveBackendErrorDetail(error)
      const title = viewMessage('影像渲染失败，请重试或重新加载序列。', 'Could not render the image. Retry or reload the series.')
      const message = detail ? title + ' ' + detail : title
      options.message.value = message
      options.onBackgroundRenderError?.(message)
    }
  }

  async function ensureMprVolumeView(tabKey: string): Promise<void> {
    const tab = options.viewerTabs.value.find((item) => item.key === tabKey)
    if (!tab || tab.viewType !== 'MPR' || tab.viewId) {
      return
    }

    const pending = mprVolumeRequests.get(tabKey)
    if (pending) return pending
    const request = loadTypedApi().then(async ({ postApi }) => {
      const data = await postApi('CreateViewApiV1ViewCreatePost', {
        seriesId: tab.seriesId,
        viewType: '3D'
      })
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
              volumeRenderOptions: normalizeVolumeRenderOptions(tab.volumeRenderOptions, createDefaultVolumeRenderOptions())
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
      if (!await ensureRequestedVolumeViewAvailable(seriesId, '4D', session.current) || !session.current()) return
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
      const { phaseCount, phaseItems } = await resolveFourDPhaseItems(seriesId)
      if (!session.current()) return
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
      console.error(error)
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

    options.selectedSeriesId.value = seriesId
    if (viewType === '4D') return openFourDSeriesView(seriesId)
    const targetSeries = options.seriesList.value.find((item) => item.seriesId === seriesId) ?? null
    const isPetBackedView =
      viewType === 'PET' ||
      ((viewType === 'Montage' || viewType === 'MPR' || viewType === '3D') && isPetSeries(targetSeries))
    if (
      (viewType === 'MPR' || viewType === '3D') &&
      !(await ensureRequestedVolumeViewAvailable(seriesId, viewType))
    ) {
      return
    }
    const registeredSeries = options.seriesList.value.find(item => item.seriesId === seriesId)
    if (!registeredSeries || registeredSeries.sourceRevision !== targetSeries?.sourceRevision) return
    if (!isSeriesViewSupported(targetSeries, viewType)) {
      options.message.value = viewMessage(`当前序列不支持 ${viewType} 视图。`, `${viewType} view is not supported for this series.`)
      return
    }

    const existingTab = findTab(seriesId, viewType)
    const hasExistingView =
      viewType === 'Tag' || viewType === 'Montage'
        ? Boolean(existingTab)
        : viewType === 'MPR'
          ? Object.values(existingTab?.viewportViewIds ?? {}).some(Boolean)
          : Boolean(existingTab?.viewId)
    if (hasExistingView && existingTab) {
      options.activeTabKey.value = existingTab.key
      if (viewType === 'Tag' && !(existingTab.tagItems?.length) && !existingTab.tagIsLoading) {
        await loadTagTab(existingTab.key, existingTab.tagIndex ?? resolveInitialTagIndex(seriesId))
      }
      if (viewType === '3D' && !existingTab.imageSrc) {
        options.activeViewportKey.value = 'volume'
        options.isViewLoading.value = false
        await nextTick()
        await renderTab(existingTab.key, true)
      }
      if ((viewType === 'Stack' || viewType === 'PET') && !existingTab.imageSrc) {
        options.activeViewportKey.value = 'single'
        options.isViewLoading.value = false
        await nextTick()
        await renderTab(existingTab.key, true)
      }
      return
    }

    const tabKey = ensureTab(seriesId, viewType)
    if (!tabKey) {
      return
    }


    const request = paneOpenRequests.start(tabKey)
    const current = () => paneOpenRequests.isCurrent(tabKey, request.token)
    const loading = { tabKey }
    beginViewLoading(loading)

    try {
      if (viewType === 'Tag') {
        const tabKey = existingTab?.key ?? ensureTab(seriesId, viewType)
        if (!tabKey) {
          return
        }

        const series = options.seriesList.value.find((item) => item.seriesId === seriesId)
        if (!series) {
          return
        }

        const initialIndex = resolveInitialTagIndex(seriesId)
        options.viewerTabs.value = options.viewerTabs.value.map((item) =>
          item.key === tabKey
            ? {
                ...item,
                viewType,
                title: buildTabTitle(series, viewType, item.seriesId),
                seriesTitle: getSeriesDisplayName(series, item.seriesId),
                tagIndex: initialIndex,
                tagTotal: Math.max(1, series.instanceCount),
                tagItems: [],
                tagFilePath: null,
                tagSopInstanceUid: null,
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
        await loadTagTab(tabKey, initialIndex)
        return
      }

      const defaultTransformState = createDefaultTransformInfo()
      const seriesCornerInfo = withRuntimeCornerInfo(
        await options.ensureSeriesCornerInfo(seriesId),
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
        montageDisplayConfig = await loadMontageDisplayConfig(seriesId, sharedPetDisplayInfo?.petUnit)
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
        const { postApi } = await loadTypedApi()
        const data = await postApi('CreateViewApiV1ViewCreatePost', {
          seriesId,
          viewType
        })
        nextViewId = data.viewId
      }
      if (!current()) {
        releaseBackendViews([nextViewId, ...Object.values(nextViewportViewIds)])
        return
      }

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
              volumeRenderOptions: createDefaultVolumeRenderOptions()
            }
          : item
      )

      if (viewType !== 'MPR' && nextViewId) {
        await bindViewSilentlyWithAck(nextViewId)
        if (!current()) return
        if (isPetBackedView) {
          await emitInitialPetConfigOperation(
            nextViewId,
            initialPseudocolorPreset,
            viewType === 'PET' ? sharedPetDisplayInfo : null
          )
        } else {
          await emitInitialPseudocolorOperation(nextViewId, initialPseudocolorPreset)
        }
      }

      if (!current() || options.activeTabKey.value !== tabKey) return
      options.activeViewportKey.value = viewType === 'MPR' ? 'mpr-ax' : viewType === '3D' ? 'volume' : 'single'
      if (viewType === 'MPR') {
        finishViewLoading(loading)
        await bindMprViewIdsSilentlyWithAck(nextViewportViewIds)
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
      options.message.value = ''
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
      console.error(error)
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
    try {
      const sharedPetInfo = findSharedPetDisplayInfo(tab.seriesId)
      const config = await loadMontageDisplayConfig(tab.seriesId, sharedPetInfo?.petUnit)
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
      const detail = resolveBackendErrorDetail(error) || viewMessage('平铺显示配置加载失败。', 'Failed to load montage display configuration.')
      options.viewerTabs.value = options.viewerTabs.value.map((item) =>
        item.key === tabKey
          ? { ...item, montageDisplayConfigLoading: false, montageDisplayConfigError: detail }
          : item
      )
      options.message.value = detail
    }
  }

  async function openPetCtFusion(ctSeriesId: string, petSeriesId: string): Promise<void> {
    if (!ctSeriesId || !petSeriesId || ctSeriesId === petSeriesId) {
      return
    }

    const ctSeries = options.seriesList.value.find((item) => item.seriesId === ctSeriesId) ?? null
    const petSeries = options.seriesList.value.find((item) => item.seriesId === petSeriesId) ?? null
    if (!ctSeries || !petSeries) {
      options.message.value = viewMessage('PET/CT 融合序列不存在或已被移除。', 'The PET/CT fusion series does not exist or has been removed.')
      return
    }

    options.selectedSeriesId.value = ctSeriesId
    const tabKey = createPetCtFusionTabKey(ctSeriesId, petSeriesId)
    const existingTab = options.viewerTabs.value.find((item) => item.key === tabKey)
    const hasExistingViews = FUSION_PANE_KEYS.every((paneKey) => Boolean(existingTab?.fusionViewIds?.[paneKey]))
    if (existingTab && hasExistingViews) {
      options.activeTabKey.value = existingTab.key
      options.activeViewportKey.value = FUSION_OVERLAY_AXIAL_PANE_KEY
      await nextTick()
      await waitForFusionViewportLayout(existingTab.fusionViewIds ?? {})
      await renderTab(existingTab.key, true)
      return
    }

    if (!existingTab) {
      const tab: ViewerTabItem = {
        ...createTab(ctSeries, 'PETCTFusion'),
        key: tabKey,
        title: `${getSeriesDisplayName(ctSeries, ctSeriesId)} + ${getSeriesDisplayName(petSeries, petSeriesId)} · PET/CT`,
        viewType: 'PETCTFusion',
        seriesId: ctSeriesId,
        seriesTitle: getSeriesDisplayName(ctSeries, ctSeriesId),
        viewId: '',
        imageSrc: '',
        fusionSeriesIds: { ctSeriesId, petSeriesId },
        fusionSeriesDescriptions: {
          ct: getSeriesDisplayName(ctSeries, ctSeriesId),
          pet: getSeriesDisplayName(petSeries, petSeriesId)
        },
        fusionViewIds: createEmptyFusionViewIds(),
        fusionImages: createEmptyFusionImages(),
        fusionLayerImages: createEmptyFusionLayerImages(),
        fusionComposites: createEmptyFusionComposites(),
        fusionSliceLabels: createEmptyFusionSliceLabels(),
        fusionWindowLabels: createEmptyFusionWindowLabels(),
        fusionScaleBars: createEmptyFusionScaleBars(),
        fusionCornerInfos: createEmptyFusionCornerInfos(),
        fusionOrientations: createEmptyFusionOrientations(),
        fusionTransformStates: createEmptyFusionTransformStates(),
        fusionPseudocolorPresets: createEmptyFusionPseudocolorPresets(),
        fusionProjections: createEmptyFusionProjections(),
        fusionLoadingProgress: createEmptyFusionLoadingProgress(),
        fusionInfo: createDefaultFusionInfo(ctSeriesId, petSeriesId),
        fusionManualRegistration: false,
        fusionRegistrationDragActive: false
      }
      options.viewerTabs.value = [...options.viewerTabs.value, tab]
    }

    options.activeTabKey.value = tabKey
    options.activeViewportKey.value = FUSION_OVERLAY_AXIAL_PANE_KEY
    const request = paneOpenRequests.start(tabKey)
    const current = () => paneOpenRequests.isCurrent(tabKey, request.token)
    const loading = { tabKey }
    beginViewLoading(loading)

    try {
      const [ctCornerInfo, petCornerInfo] = await Promise.all([
        options.ensureSeriesCornerInfo(ctSeriesId),
        options.ensureSeriesCornerInfo(petSeriesId)
      ])
      if (!current()) return
      const nextFusionViewIds = await createFusionViewIds(ctSeriesId, petSeriesId, tabKey)
      if (!current()) {
        releaseBackendViews(Object.values(nextFusionViewIds))
        return
      }
      options.viewerTabs.value = options.viewerTabs.value.map((item) =>
        item.key === tabKey
          ? {
              ...item,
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
                ct: getSeriesDisplayName(ctSeries, ctSeriesId),
                pet: getSeriesDisplayName(petSeries, petSeriesId)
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
          : item
      )

      finishViewLoading(loading)
      await nextTick()
      await waitForFusionViewportLayout(nextFusionViewIds)
      if (!current()) return
      await bindFusionViewIdsSilentlyWithAck(nextFusionViewIds)
      if (!current()) return
      await renderTab(tabKey, true)
      options.message.value = ''
    } catch (error) {
      if (!current()) return
      finishViewLoading(loading)
      closeIncompleteTab(tabKey)
      const detail = resolveBackendErrorDetail(error)
      options.message.value = detail
        ? viewMessage(`PET/CT 融合浏览打开失败：${detail}`, `Failed to open PET/CT fusion view: ${detail}`)
        : viewMessage('PET/CT 融合浏览打开失败。', 'Failed to open PET/CT fusion view.')
      console.error(error)
    } finally {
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
      await nextTick()
      await waitForCompareViewportLayout(existingTab.compareViewIds ?? {})
      await renderTab(existingTab.key, true)
      const refreshedTab = options.viewerTabs.value.find((item) => item.key === existingTab.key) ?? existingTab
      await emitComparePseudocolorOperations(refreshedTab.compareViewIds ?? {}, refreshedTab)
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
    const current = () => paneOpenRequests.isCurrent(tabKey, request.token)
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

      finishViewLoading(loading)
      await waitForCompareViewportLayout(nextCompareViewIds)
      if (!current()) return
      await renderTab(tabKey, true)
      const refreshedTab = options.viewerTabs.value.find((item) => item.key === tabKey)
      if (refreshedTab) {
        await emitComparePseudocolorOperations(nextCompareViewIds, refreshedTab)
      }
      options.message.value = ''
    } catch (error) {
      if (!current()) return
      finishViewLoading(loading)
      closeIncompleteTab(tabKey)
      options.message.value = viewMessage('2D 对比视图打开失败。', 'Failed to open the 2D compare view.')
      console.error(error)
    } finally {
      finishViewLoading(loading)
      paneOpenRequests.finish(tabKey, request.token)
    }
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
    for (const slot of activeTab?.layoutSlots ?? []) layoutSlotRequests.cancel(JSON.stringify([sourceKey, slot.id]))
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
      if (current()) options.message.value = resolveBackendErrorDetail(error) || viewMessage('布局窗口加载失败。', 'Failed to load the layout viewport.')
      return
    } finally {
      layoutOpenRequests.finish(sourceKey, request.token)
    }
    const title = `${getSeriesDisplayName(sourceSeries, sourceSeries.seriesId)} - Layout ${layoutTemplate.label}`
    let nextTabKey = ''

    if (activeTab) {
      nextTabKey = createInlineLayoutTabKey(activeTab)
      if (activeTab.viewType !== 'Layout') {
        paneOpenRequests.cancel(sourceKey)
        mprVolumeRequests.delete(sourceKey)
        if (loadingOwner?.tabKey === sourceKey) finishViewLoading(loadingOwner)
        transferTabRenderResourcesToLayout(activeTab, layoutSlots)
      } else {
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
    await waitForLayoutViewportLayout(layoutSlots)
    await renderTab(nextTabKey, true)
    await emitLayoutPseudocolorOperations(layoutSlots)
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
      const seriesCornerInfo = await options.ensureSeriesCornerInfo(payload.series.seriesId)
      if (!current()) return false
      const nextSlot = await createLayoutSlotView({
        ...previousSlot,
        seriesId: payload.series.seriesId,
        seriesTitle,
        viewType: isPetSeries(payload.series) ? 'PET' : 'Stack',
        sourceViewType: isPetSeries(payload.series) ? 'PET' : 'Stack',
        viewportKey: 'single',
        imageSrc: '',
        ownsImageSrc: false,
        sliceLabel: getSeriesLayoutSliceLabel(payload.series),
        windowLabel: '',
        currentWindowInfo: null,
        cornerInfo: seriesCornerInfo,
        orientation: createEmptyOrientationInfo(),
        scaleBar: null,
        transformState: createDefaultTransformInfo(),
        pseudocolorPreset: normalizePseudocolorPresetKey(
          isPetSeries(payload.series)
            ? defaultPetPseudocolorKey.value
            : defaultCtPseudocolorKey.value
        )
      }, true)
      if (!current()) {
        releaseBackendViews([nextSlot.viewId])
        return false
      }

      options.viewerTabs.value = options.viewerTabs.value.map((item) => {
        if (item.key !== payload.tabKey || item.viewType !== 'Layout') {
          return item
        }

        return {
          ...item,
          viewportMeasurements: {
            ...(item.viewportMeasurements ?? {}),
            [payload.slotId]: []
          },
          mtfState: item.mtfState
            ? {
                items: item.mtfState.items.filter((mtfItem) => mtfItem.viewportKey !== payload.slotId),
                selectedMtfId:
                  item.mtfState.selectedMtfId &&
                  item.mtfState.items.some((mtfItem) => mtfItem.viewportKey !== payload.slotId && mtfItem.mtfId === item.mtfState?.selectedMtfId)
                    ? item.mtfState.selectedMtfId
                    : null
              }
            : item.mtfState,
          layoutSlots: (item.layoutSlots ?? []).map((slot) => {
            if (slot.id !== payload.slotId) {
              return slot
            }

            if (slot.ownsImageSrc) {
              revokeObjectUrlIfNeeded(slot.imageSrc)
            }

            return nextSlot
          })
        }
      })
      releaseBackendViews([previousSlot.viewId])
      if (payload.activateSlot !== false && options.activeTabKey.value === tab.key) {
        options.activeViewportKey.value = payload.slotId
      }
      await nextTick()
      await waitForLayoutViewportLayout([nextSlot])
      if (!current()) return false
      await renderTab(tab.key, true)
      if (!current()) return false
      await emitLayoutPseudocolorOperations([nextSlot])
      return current()
    } catch (error) {
      if (current()) {
        options.message.value = resolveBackendErrorDetail(error) || viewMessage('布局窗口加载失败。', 'Failed to load the layout viewport.')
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
    if (options.activeTabKey.value !== tabKey) {
      options.clearActiveMprCrosshairDragLock?.()
    }
    options.activeTabKey.value = tabKey
    const tab = options.viewerTabs.value.find((item) => item.key === tabKey)
    if (tab) {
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

  function releaseBackendViews(viewIds: Array<string | null | undefined>): void {
    const uniqueViewIds = Array.from(new Set(viewIds.filter((viewId): viewId is string => Boolean(viewId))))
    uniqueViewIds.forEach((viewId) => {
      viewSizeCache.delete(viewId)
      imagingModeController.clearRemoteFrameIdentity(viewId)
      if (options.onReleaseView?.(viewId)) return
      void loadTypedApi()
        .then(({ postApi }) => postApi('CloseViewApiV1ViewClosePost', { viewId }))
        .catch(() => undefined)
    })
  }

  function closeTab(tabKey: string): void {
    const currentIndex = options.viewerTabs.value.findIndex((item) => item.key === tabKey)
    if (currentIndex < 0) {
      return
    }

    const closingTab = options.viewerTabs.value[currentIndex]
    if (loadingOwner?.tabKey === tabKey) finishViewLoading(loadingOwner)
    for (const phaseKey of [null, ...Object.keys(closingTab.fourDPhaseViewIds ?? {})]) {
      const scopeKey = JSON.stringify([tabKey, phaseKey])
      const pending = pendingMprFrameBatches.get(latestMprFrameBatchIds.get(scopeKey) ?? '')
      if (pending) discardMprFrameBatch(pending)
      latestMprFrameBatchIds.delete(scopeKey)
      latestMprFrameBatchOrder.delete(scopeKey)
    }
    options.onBeforeCloseTab?.(closingTab)

    fourDPhaseRenderTracker.clearTab(tabKey)
    paneOpenRequests.cancel(tabKey)
    mprVolumeRequests.delete(tabKey)
    layoutOpenRequests.cancel(tabKey)
    for (const slot of closingTab.layoutSlots ?? []) layoutSlotRequests.cancel(JSON.stringify([tabKey, slot.id]))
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

  function removeSeries(seriesId: string): void {
    petSeriesDisplayStates.delete(seriesId)
    fourDManifestRequests.delete(seriesId)
    invalidateCachedSeries(seriesId)
    const nextSeries = options.seriesList.value.filter((item) => item.seriesId !== seriesId)
    options.seriesList.value = nextSeries

    const nextSeriesCornerInfoMap = { ...options.seriesCornerInfoMap.value }
    delete nextSeriesCornerInfoMap[seriesId]
    options.seriesCornerInfoMap.value = nextSeriesCornerInfoMap

    const relatedTabs = options.viewerTabs.value.filter(
      (item) =>
        item.seriesId === seriesId ||
        item.fusionSeriesIds?.ctSeriesId === seriesId ||
        item.fusionSeriesIds?.petSeriesId === seriesId ||
        Object.values(item.compareSeriesIds ?? {}).includes(seriesId) ||
        item.layoutSlots?.some(slot => slot.seriesId === seriesId) ||
        item.fourDPhaseItems?.some(phase => phase.seriesId === seriesId)
    )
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
    retryMontageDisplayConfig,
    rebindOpenViews,
    removeSeries,
    rememberPetSeriesDisplayInfo,
    renderTab,
    renderTabInBackground,
    setFourDPhase,
    setLayoutSlotSeries,
    setTagTabIndex,
    selectSeries,
    updateMprState,
    queueMprFrameBatch,
    failMprFrameBatch,
    updateTabImage,
    updateViewProgress
  }
}
