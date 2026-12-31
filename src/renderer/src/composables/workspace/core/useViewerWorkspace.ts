import { ChangedSeries, changedSeriesMessage, sourcesOfView } from '../views/changedSeries'
import { boundedZoom, fittedScale, zoomRange } from '../views/zoomRange'
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch, type ComputedRef, type Ref } from 'vue'
import { checkedClipToken, clipOrigin, type ClipStroke } from '../volume/volumeClipFrame'
import { viewerDiagnostic } from '../../../services/viewerDiagnostic'
import { formatWindowBounds, parseWindowPresetValue } from '../../../utils/windowValue'
import { LOCAL_AI_TARGET } from '../../segmentation/localAiTarget'
import { ORGAN_MASKS, useOrganMasks } from '../../segmentation/useOrganMasks'
import { WORKSPACE_DOCUMENT, useWorkspaceDocumentAccess } from './workspaceDocumentAccess'
import { BACKEND_RESTART, createBackendRestartGuard } from './backendRestart'
import { createStackWorkspaceStaging } from './stackWorkspaceStaging'
import { registrationTarget } from '../export/fusionRegistrationSource'
import { useFusionRegistrationLoad } from '../export/useFusionRegistrationLoad'
import { useSessionRegistrationSave } from '../export/useSessionRegistrationSave'
import { getWorkspaceId, onWorkspaceIdRotation, pinWorkspaceRequest } from '../../../services/workspaceIdentity'
import { acknowledgeRegistration, currentRegistration, onDicomRegistrationStart, type UploadViewGroup } from '../../../services/dicomRegistration'
import { invalidateApiSession } from '../../../services/apiBase'
import { createDicomLoadNotices } from './dicomLoadNotices'
import { webUploadError } from '../../../platform/webUploadError'
import type { SliceHeader } from '../../../rendering/slice/protocol'
import { acceptNumericMetrics, acceptSlice, applyLocalSliceOperation, cancelLocalSliceDrag, clientSlicesEnabled, discardPendingMprBatches, getSliceViewport, hoverSlice, isClientSlicesEnabled, missingStackInstance, releaseSliceViewport, rollbackRemoteStackNavigation, slicePresentation, subscribeSliceErrors, subscribeSlices } from '../../../rendering/slice/runtime'
import { createCompareSliceNavigation } from '../slices/compareSliceNavigation'
import {
  DRAG_ACTION_TYPES,
  STACK_DEFAULT_OPERATION,
  STACK_DRAG_OPERATIONS,
  type ViewOperationType,
  VIEW_OPERATION_TYPES
} from '@shared/viewerConstants'
import { DESKTOP_DEV_BACKEND_ORIGIN, DESKTOP_STARTUP_TIMEOUT_MS } from '@shared/appConfig'
import { createMprGesturePreview, MPR_GESTURE_PREVIEW } from '../segmentation/mprGesturePreview'
import { wireMprSegmentationConfig } from '../../measurements/mprSegmentationThreshold'
import { petRangeRequest, petAutoRange, petWindowGuard, petWindowTarget } from '../operations/petIntensityRange'
import { deliveryVersion, interruptSegmentation, MPR_SEGMENTATION_OFFLINE, segmentationOffline, segmentationRejected, segmentationRejectionText, settleSegmentation, type SegmentationDelivery } from '../segmentation/mprSegmentationDelivery'
import { DRAWING_WARNING, isVolumeDataVersion, getDrawingFrameIdentity, getPresentedFrameIdentity, getPresentedMprDataVersion } from '../../../rendering/presentedExportFrame'
import { rejectAnnotationEdit } from '../../annotations/annotationEditor'
import type { DicomUploadProgress, LoadFolderResponse, postDicomUpload } from '../../../services/typedApi'
import {
  bindViewSilentlyWithAck,
  emitCheckedDrawing,
  submitMprSegmentation,
  emitFourDPlaybackFps,
  emitFourDPlaybackStart,
  emitFourDPlaybackStop,
  emitMprCrosshairState,
  emitViewOperation as emitSocketViewOperation,
  emitViewOperationWithAck,
  rebindViewTransport,
  type ViewOperationInput,
  type ViewOperationPayload
} from '../../../services/socket'
import {
  FUSION_CT_AXIAL_PANE_KEY,
  FUSION_PANE_KEYS,
  FUSION_OVERLAY_AXIAL_PANE_KEY,
  FUSION_PET_AXIAL_PANE_KEY,
  FUSION_PET_CORONAL_MIP_PANE_KEY,
  createEmptyMprCrosshairs,
  createEmptyMprOrientations,
  createEmptyCornerInfo,
  createEmptyMprScaleBars,
  isCompareStackPaneKey,
  isFusionPaneKey,
  isMprViewportKey,
  normalizeCornerInfo
} from '../views/viewerWorkspaceTabs'
import {
  hasOperableView,
  isMprLikeViewType,
  isStackLikeViewType,
  resolveComparePaneKey,
  resolveFusionPaneKey,
  resolveMprResetOperationViewIds,
  resolveOperationTargets,
  resolveViewportPetTarget,
  selectedPetPaneViewId,
  resolveVolumeTarget,
  canRemoveVolumeBed,
  resolveRotate3dResetViewId,
  resolveViewIdForTabViewport,
  usesContinuousDragPreview
} from '../views/viewerViewportTargets'
import { withViewSyncValue } from '../sync/viewSyncConfig'
import { retainWindowTargets, windowGuard } from '../sync/windowSync'
import { shouldRenderOnViewportReady } from './viewportReadyRender'
import { automaticPetLowerBound, petDisplayReset } from '../operations/petDisplayReset'
import {
  applyPseudocolorToTabTargets,
  applyTransformPatchToTabTargets,
  applyTransformToTabTargets,
  resetTabViewStateTargets
} from '../operations/viewTabPatches'
import type { ViewerToolbarActionPayload, ViewerTransformResetScope } from '../operations/viewActionTypes'
import {
  advanceMontageDisplayRevision,
  applyMontageWindowInfoToTab,
  commitMontagePseudocolor,
  commitMontageWindowInfo,
  normalizeMontageWindowInfo
} from '../operations/montageDisplayState'
import { useViewerWorkspaceConnection } from '../connection/useViewerWorkspaceConnection'
import {
  applyThreeDFrameTransportUpdate,
  initializeThreeDTransport,
  restartThreeDWebRtcTransports
} from '../../../services/threeDWebRtcTransport'
import { useViewerWorkspaceHover, type HoverCornerSample, type HoverViewportChange } from '../hover/useViewerWorkspaceHover'
import { getTabViewportCrosshairGeometry } from '../views/mprFrameGeometry'
import {
  resolveOptimisticMprCrosshairCenter,
  resolveOptimisticMprCrosshairRotation,
  shouldPreserveLocalMprCrosshair,
  type ActiveMprCrosshairDragLock,
  type IncomingMprViewportUpdate
} from '../views/mprInteractionGuard'
import {
  getImageUpdateRenderRevision, normalizeImageUpdateRenderIntent, resolveLocalAiDisplayTarget, useViewerWorkspaceViews
} from '../views/useViewerWorkspaceViews'
import { MPR_VIEWPORT_KEYS } from '../views/fourDPhaseState'
import { createFusionReading, FUSION_READING } from '../views/fusionReading'
import { createMprSlabReading, MPR_SLAB_READING, type SamplingReceipt } from '../views/mprSlabReading'
import { createKeyedLatestRequestGuard, createLatestRequestGuard } from '../requests/latestRequest'
import {
  createLayoutTemplateFromHangingProtocolRule,
  findMatchingHangingProtocolRule
} from '../layout/hangingProtocolRules'
import { mergeLoadedFolderSeries } from './folderSeriesMerge'
import { isLayoutStackDropSeriesSupported, resolveLayoutStackDropSeries } from './layoutDropSeries'
import { createResizeRenderScheduler, VIEW_RESIZE_BUSY } from './resizeRenderScheduler'
import { createFusionAlphaCommitScheduler } from './fusionAlphaCommitScheduler'
import {
  createMprInteractionOperationScheduler,
  resolveViewDragPreviewFeedbackMode
} from './mprInteractionOperationScheduler'
import { isViewerPerfDebugEnabled } from './viewerPerfDebug'
import { applyMtfAnalysisResultToTabs, buildMtfAnalysisRequest, matchesMtfPlane } from './mtfAnalysisState'
import { parseSliceLabel } from '../slices/useKeySliceStars'
import { requestKeySliceIdentity, useKeySliceNavigation } from '../slices/useKeySliceNavigation'
import { isFourDSourceConflict, resolveInitialSeriesViewType, resolvePrimaryTwoDimensionalViewType } from '../views/seriesViewSupport'
import {
  DEFAULT_MONTAGE_TRANSFORM,
  normalizeMontageTransform,
  resetMontageTransform
} from '../views/montageTransform'
import {
  viewerRuntime,
  type BackendStatus,
  type DicomDropInput,
  type DicomLoadSelection,
  type DicomLoadSource,
  type DicomUploadItem,
  type WebUploadPickMode
} from '../../../platform/runtime'
import {
  DEFAULT_FUSION_PET_PSEUDOCOLOR_PRESET,
  DEFAULT_FUSION_PET_WINDOW_MAX,
  DEFAULT_FUSION_PET_WINDOW_MIN,
  DEFAULT_FUSION_PET_STANDALONE_PSEUDOCOLOR_PRESET,
  DEFAULT_PSEUDOCOLOR_PRESET,
  normalizeFusionPetPseudocolorPresetKey,
  normalizePseudocolorPresetKey
} from '../../../constants/pseudocolor'
import {
  createDefaultVolumeRenderOptions,
  createDefaultMprMipConfig,
  createDefaultMprSegmentationConfig,
  supportsHuInterval,
  createDefaultMprSegmentationPanelState,
  normalizeMprSegmentationConfig,
  normalizeMprSegmentationPanelState,
  normalizeVolumeRenderOptions,
  recolorMprSegmentationConfig
} from '../../../types/viewer'
import { useUiPreferences } from '../../ui/useUiPreferences'
import { useUiLocale } from '../../ui/useUiLocale'
import { useVolumeConfigSync } from '../volume/useVolumeConfigSync'
import {
  normalizeVolumePresetKey,
  normalizeVolumeRenderConfig
} from '../volume/volumeRenderConfig'
import {
  createSurfaceRenderPresetConfig,
  needsSourceThresholdInput,
  normalizeRender3DMode,
  normalizeSurfacePresetKey,
  normalizeSurfaceRenderConfig,
  validSurfaceThreshold
} from '../volume/surfaceRenderConfig'
import { isVolumeOrientationFace } from '../volume/volumeOrientation'
import type {
  CornerInfo,
  ConnectionState,
  CompareStackPaneKey,
  CompareSyncSettingKey,
  DrawingScope,
  FolderSeriesItem,
  FourDPlaybackPhaseEvent,
  FourDPlaybackStateEvent,
  MtfCurvePoint,
  MtfMetrics,
  MtfQualityWarning,
  MeasurementDraftPoint,
  MeasurementOverlay,
  MeasurementToolType,
  MontageTransformInfo,
  MprLayoutKey,
  MprCrosshairInteractionPayload,
  MprCrosshairMode,
  MprMipConfig,
  MprMipOperationConfig,
  MprSegmentationConfig,
  MprSegmentationPanelState,
  MprViewportKey,
  ViewImageResponse,
  ViewProgressInfo,
  ViewerLayoutTemplate,
  ViewTransformInfo,
  ViewerMtfItem,
  MtfCommitPayload,
  ViewerTabItem,
  ViewUnavailableNotice,
  ViewType,
  WindowLevelInfo,
  SurfaceRenderConfig,
  VolumeRenderConfig,
  VolumeRenderOptions,
  WorkspaceReadyPayload
} from '../../../types/viewer'

let typedApiModulePromise: Promise<typeof import('../../../services/typedApi')> | null = null

function loadTypedApi() {
  typedApiModulePromise ??= import('../../../services/typedApi')
  return typedApiModulePromise
}

export function normalizeViewportWheelScrollDelta(deltaY: number, exact = false): number {
  if (!Number.isFinite(deltaY)) {
    return 0
  }
  if (exact) {
    return Math.trunc(deltaY)
  }
  return deltaY > 0 ? 1 : deltaY < 0 ? -1 : 0
}

const TRACKPAD_SCROLL_STEP_PX = 36
const TRACKPAD_MOUSE_WHEEL_NOTCH_PX = 80
const TRACKPAD_PINCH_END_DELAY_MS = 120

type ViewportWheelInput = number | {
  viewportKey: string
  deltaY: number
  exact?: boolean
  compareSlice?: number
  deltaX?: number
  deltaMode?: number
  ctrlKey?: boolean
  canvasX?: number
  canvasY?: number
  canvasWidth?: number
  canvasHeight?: number
  onFourDScrollRejected?: () => void
}

interface ViewerWorkspaceState {
  workspaceEpoch: Ref<number>
  activeOperation: Ref<string>
  activeTab: ComputedRef<ViewerTabItem | null>
  activeTabKey: Ref<string>
  activateTab: (tabKey: string) => void
  applyLoadedDicomSeries: (data: LoadFolderResponse, options?: LoadFolderSeriesOptions) => Promise<FolderSeriesItem[]>
  chooseFolder: (mode?: WebUploadPickMode) => Promise<void>
  closeTab: (tabKey: string) => void
  closeOtherTabs: (tabKey: string) => void
  connectionState: Ref<ConnectionState>
  hasSelectedSeries: ComputedRef<boolean>
  handleViewportWheel: (payload: ViewportWheelInput) => void
  handleViewportDrag: (payload: {
    deltaX: number
    deltaY: number
    opType: ViewOperationType
    phase: 'start' | 'move' | 'end'
    viewportKey: string
    canvasX?: number
    canvasY?: number
    canvasWidth?: number
    canvasHeight?: number
    interactionId?: string
    anchorX?: number
    anchorY?: number
  }) => void
  handleFusionRegistrationDrag: (payload: {
    deltaX: number
    deltaY: number
    phase: 'start' | 'move' | 'end'
    interrupted?: boolean
    subOpType: 'translate' | 'rotate'
    viewportKey: string
    anchorX?: number
    anchorY?: number
    currentX?: number
    currentY?: number
    pivotX?: number
    pivotY?: number
    rotationDeltaDegrees?: number
  }) => void
  handleFusionConfigChange: (payload: {
    manualRegistration?: boolean
    pseudocolorPreset?: string
    petUnit?: string
    petWindowMin?: number
    petWindowMax?: number
    dismissFrameOfReferenceWarning?: boolean
    action?: 'reset' | 'save'
  }) => void
  handleHoverViewportChange: (payload: HoverViewportChange) => void
  handleMeasurementDraft: (payload: {
    viewportKey: string
    toolType: MeasurementToolType
    phase: 'start' | 'move' | 'end'
    points: MeasurementDraftPoint[]
    scope?: DrawingScope
  }) => void
  handleMprCrosshair: (payload: MprCrosshairInteractionPayload) => void
  handleMeasurementCreate: (payload: {
    onUnconfirmed?: () => void
    viewportKey: string
    toolType: MeasurementToolType
    points: MeasurementDraftPoint[]
    measurementId?: string
    labelLines?: string[]
    scope?: DrawingScope
  }) => void
  handleMeasurementDelete: (payload: { viewportKey: string; measurementId: string }) => void
  handleAnnotationOperation: (payload: {
    viewportKey: string
    annotationId?: string
    actionType: 'end' | 'delete'
    toolType?: string
    points?: MeasurementDraftPoint[]
    text?: string
    color?: string
    size?: string
    scope?: DrawingScope
    sliceIndex?: number | null
  }) => void
  handleTagIndexChange: (payload: { tabKey: string; index: number }) => Promise<void>
  handleMtfClear: (payload?: { mtfId?: string | null }) => void
  handleMtfCommit: (payload: { viewportKey: string; points: MeasurementDraftPoint[]; mtfId?: string; scope?: DrawingScope }) => Promise<void>
  handleMtfCopy: (payload?: { mtfId?: string | null }) => Promise<boolean>
  handleMtfSelect: (payload: { mtfId: string | null }) => void
  handleFourDPhaseChange: (payload: { tabKey: string; phaseIndex: number }) => void
  handleFourDFpsChange: (payload: { tabKey: string; fps: number }) => void
  handleFourDPlaybackChange: (payload: { tabKey: string; isPlaying: boolean }) => Promise<boolean>
  handleMontageStateChange: (payload: {
    tabKey: string
    columnCount?: number
    selectedSliceIndex?: number
    scrollTop?: number
    transform?: MontageTransformInfo
    windowInfo?: WindowLevelInfo
    commonInfoExpanded?: boolean
  }) => void
  retryMontageDisplayConfig: (tabKey: string) => Promise<void>
  handleCompareSyncChange: (payload: { tabKey: string; key: CompareSyncSettingKey; value: boolean }) => void
  handleViewportLayoutChange: (payload?: { layoutKey?: MprLayoutKey | null }) => Promise<void>
  handleLayoutSlotDicomDrop: (payload: { tabKey: string; slotId: string; drop: DicomDropInput }) => Promise<void>
  handleLayoutSlotSeriesDrop: (payload: {
    tabKey: string
    slotId: string
    seriesId: string
    folderPath?: string
    seriesInstanceUid?: string | null
  }) => Promise<void>
  handleVolumeConfigChange: (config: VolumeRenderConfig, sourceViewId?: string | null) => void
  handleSurfaceConfigChange: (config: SurfaceRenderConfig, sourceViewId?: string | null) => void
  handleVolumeClip: (payload: ClipStroke | { viewportKey: string; mode: 'reset' }) => void
  isLoadingFolder: Ref<boolean>
  isSidebarCollapsed: Ref<boolean>
  isViewLoading: Ref<boolean>
  loadDroppedDicomFiles: (drop: DicomDropInput) => Promise<void>
  loadDicomPaths: (paths: string[]) => Promise<void>
  message: Ref<string>
  openSeriesCompare: (sourceSeriesId: string, targetSeriesId: string) => Promise<void>
  openPetCtFusion: (ctSeriesId: string, petSeriesId: string, requested?: () => boolean) => Promise<void>
  openKeySlice: ReturnType<typeof useKeySliceNavigation>['openKeySlice']
  openSeriesView: (seriesId: string, viewType: ViewType, options?: OpenSeriesViewOptions) => Promise<void>
  openLayoutView: (template: ViewerLayoutTemplate) => Promise<void>
  openView: (viewType: ViewType) => Promise<void>
  removeSeries: (seriesId: string) => void
  getUploadViewGroups: () => UploadViewGroup[]
  selectSeries: (seriesId: string) => void
  selectedSeriesId: Ref<string>
  seriesList: Ref<FolderSeriesItem[]>
  setActiveOperation: (value: string) => void
  setActiveViewportKey: (viewportKey: string) => void
  setViewerStage: (payload: WorkspaceReadyPayload) => void
  statusToast: Ref<WorkspaceStatusToast | null>
  viewUnavailableNotice: Ref<ViewUnavailableNotice | null>
  dismissViewUnavailableNotice: () => void
  dismissStatusToast: () => void
  showStatusToast: (messageText: string, tone?: WorkspaceStatusToastTone, options?: WorkspaceStatusToastOptions) => void
  toggleSidebar: () => void
  triggerViewAction: (payload: ViewerToolbarActionPayload) => void
  viewerFolderSourceMode: 'desktop-picker' | 'web-upload' | 'server-sample'
  viewerPlatform: 'desktop' | 'web'
  viewerStage: Ref<HTMLElement | null>
  viewerTabs: Ref<ViewerTabItem[]>
}

type WorkspaceStatusToastTone = 'info' | 'success' | 'warning' | 'error'

interface WorkspaceStatusToast {
  sourceChanged?: boolean
  id: number
  message: string
  tone: WorkspaceStatusToastTone
  detail?: string | null
  directoryPath?: string | null
  filePath?: string | null
  canOpenLocation?: boolean
  busy?: boolean
  progressLabel?: string | null
  progressPercent?: number | null
}

interface WorkspaceStatusToastOptions {
  detail?: string | null
  directoryPath?: string | null
  filePath?: string | null
  canOpenLocation?: boolean
  busy?: boolean
  progressLabel?: string | null
  progressPercent?: number | null
  durationMs?: number
}

interface LoadFolderSeriesOptions {
  // PACS replies can also contain updates to related rows. A hidden PR has no target to open.
  requestedSeriesId?: string | null
  openFirstSeriesView?: boolean
  selectLoadedSeries?: boolean
}

interface OpenSeriesViewOptions {
  useHangingProtocol?: boolean
  montageSliceIndex?: number
}

interface DicomUploadToastProgress {
  loaded: number
  total: number
  percent: number | null
}

type ReviewWebUpload = (
  files: DicomUploadItem[],
  origin: string,
  send: typeof postDicomUpload,
  ownerSignal: AbortSignal
) => Promise<LoadFolderResponse | null>

export function useViewerWorkspace(reviewWebUpload?: ReviewWebUpload): ViewerWorkspaceState {
  // These operations can be adjusted continuously from sliders/draggers. The UI
  // stays optimistic, while the backend receives only the last value in a burst.
  const VOLUME_CONFIG_DEBOUNCE_MS = 120
  const PREVIEW_PERF_IDLE_GAP_MS = 5000
  const VOLUME_UNTAGGED_FRAME_TIMEOUT_MS = 2500
  const FUSION_PET_WINDOW_DRAG_RANGE_FRACTION = 0.01
  // During MPR crosshair drag, incoming render frames may lag behind the pointer.
  // Keep the active viewport locally anchored, with the timer as a missing-end fallback.
  const MPR_CROSSHAIR_DRAG_LOCK_TTL_MS = 10_000
  // After pointerup, the final PNG may arrive behind one or more stale previews.
  // Keep protecting the active viewport until the authoritative final frame lands.
  const MPR_CROSSHAIR_SETTLING_FALLBACK_TTL_MS = 10_000
  const FOUR_D_FPS_MIN = 1
  const FOUR_D_FPS_MAX = 30
  const FOUR_D_DEFAULT_FPS = 2
  const POINT_SET_CLOSE_EPSILON = 0.0005
  const backendOrigin = ref(DESKTOP_DEV_BACKEND_ORIGIN)
  const message = ref('')
  const statusToast = ref<WorkspaceStatusToast | null>(null)
  const viewUnavailableNotice = ref<ViewUnavailableNotice | null>(null)
  const isSidebarCollapsed = ref(false)
  const isLoadingFolder = ref(false)
  const isViewLoading = ref(false)
  const seriesList = ref<FolderSeriesItem[]>([])
  const registeredVersions = computed(() => new Map(seriesList.value.map(s => [s.seriesId, s.dataVersion])))
  const selectedSeriesId = ref('')
  const viewerTabs = ref<ViewerTabItem[]>([])
  const activeTabKey = ref('')
  const activeOperation = ref(STACK_DEFAULT_OPERATION)
  const viewerStage = ref<HTMLElement | null>(null)
  const activeViewportKey = ref('single')
  const viewportElements = ref<Partial<Record<string, HTMLElement | null>>>({})
  const seriesCornerInfoMap = ref<Record<string, CornerInfo>>({})
  const loadingSeriesCornerInfo = new Map<string, Promise<CornerInfo>>()
  const mtfAnalysisRequestGuard = createKeyedLatestRequestGuard<string>()
  const stageReadyRenderKeys = new Set<string>()
  const DEFAULT_VIEW_TRANSFORM: ViewTransformInfo = {
    rotationDegrees: 0,
    horFlip: false,
    verFlip: false,
    zoom: 1,
    offsetX: 0,
    offsetY: 0
  }
  const {
    hangingProtocolRules,
    mprSegmentationStylePreference,
    selectedPseudocolorKey,
    defaultCtPseudocolorKey,
    defaultPetPseudocolorKey,
    setWorkspaceDockPreference,
    workspaceDockPreference
  } = useUiPreferences()
  isSidebarCollapsed.value = workspaceDockPreference.value.leftCollapsed
  const { locale, workspaceStatusCopy } = useUiLocale()
  let statusToastId = 0
  let statusToastTimer: ReturnType<typeof window.setTimeout> | null = null
  let hasStartedBackendConnection = false
  let backendConnectionPromise: Promise<void> | null = null
  let removeBackendOriginChangedListener: (() => void) | null = null
  let removeBackendStatusChangedListener: (() => void) | null = null
  let backendNotice = 0
  let removeWorkspaceRotationListener: (() => void) | undefined
  let removeRegistrationListener: (() => void) | undefined
  const mprSegmentationStatsTimeouts = new Map<string, ReturnType<typeof window.setTimeout>>()
  const petUnitRefreshTimers = new Map<string, number>()
  const selectedSeries = computed(
    () => seriesList.value.find((item) => item.seriesId === selectedSeriesId.value) ?? null
  )
  const activeTab = computed(() => viewerTabs.value.find((item) => item.key === activeTabKey.value) ?? null)
  const seriesRegistrations = ref(new Map<string, number>())
  let registrationSequence = 0
  const localAiDisplayTarget = computed(() => {
    const target = resolveLocalAiDisplayTarget(activeTab.value, activeViewportKey.value, isViewLoading.value)
    if (!target) return null
    const registration = Math.max(seriesRegistrations.value.get(target.seriesId) ?? 0,
      target.fourDSourceSeriesId ? seriesRegistrations.value.get(target.fourDSourceSeriesId) ?? 0 : 0)
    return { ...target, registration }
  })
  provide(LOCAL_AI_TARGET, localAiDisplayTarget)
  provide(MPR_GESTURE_PREVIEW, createMprGesturePreview(() => activeTab.value))
  const organMasks = useOrganMasks(localAiDisplayTarget, undefined, navigateReviewPoint)
  provide(ORGAN_MASKS, organMasks)
  const backendOwner = () => ({ origin: backendOrigin.value, workspace: getWorkspaceId() })
  const workspaceEpoch = ref(0)
  let socketOwner: ReturnType<typeof backendOwner> | undefined
  const socketMatchesOwner = () => socketOwner?.origin === backendOrigin.value && socketOwner.workspace === getWorkspaceId()
  const stackStaging = createStackWorkspaceStaging({
    owner: backendOwner, series: () => seriesList.value, tabs: () => viewerTabs.value,
    enabled: () => isClientSlicesEnabled(),
    stageSize: () => {
      const bounds = (viewportElements.value.single ?? viewerStage.value)?.getBoundingClientRect()
      const width = Math.round(bounds?.width ?? 0), height = Math.round(bounds?.height ?? 0)
      return width > 0 && height > 0 ? { width, height } : null
    },
    bind: id => socketMatchesOwner() && connectionState.value === 'connected'
      ? bindViewSilentlyWithAck(id) : Promise.resolve(false)
  })
  const workspaceDocument = useWorkspaceDocumentAccess({
    seriesCornerInfoMap,
    captureStack: stackStaging.captureStack, stageStack: stackStaging.stageStack,
    series:seriesList,tabs:viewerTabs,active:activeTabKey,selected:selectedSeriesId,
    externalBusy:computed(()=>isLoadingFolder.value || isViewLoading.value),
    scope:()=>JSON.stringify([backendOrigin.value,getWorkspaceId()]),
    async identify(seriesIds,signal) {
      const pinned=pinWorkspaceRequest({origin:backendOrigin.value,workspace:getWorkspaceId()},signal)
      const {postApi}=await loadTypedApi()
      try {
        return (await postApi('SourceIdentitiesApiV1WorkspaceSourceIdentitiesPost',{seriesIds},{...pinned,timeout:120000})).sources
      } catch (error) {
        const status=(error as {response?:{status:number}} | null)?.response?.status
        throw new Error(status===409 || status===404 ? 'workspace-changed' : status===429 ? 'workspace-busy' : 'workspace-unavailable')
      }
    },
    async tags(seriesId,index,signal,expectedDataVersion) {
      const pinned=pinWorkspaceRequest({origin:backendOrigin.value,workspace:getWorkspaceId()},signal)
      const {postApi}=await loadTypedApi()
      try {return await postApi('GetDicomTagsApiV1DicomTagsPost',{seriesId,index,expectedDataVersion},pinned)}
      catch {throw new Error('workspace-unavailable')}
    },
    async locate(signal) {
      const workspace=getWorkspaceId(), origin=backendOrigin.value
      const valid=()=>!signal.aborted && getWorkspaceId()===workspace && backendOrigin.value===origin &&
        !viewerTabs.value.length && !isLoadingFolder.value && !isViewLoading.value
      const {chooseWorkspaceDirectory}=await import('../../../platform/workspaceRelink')
      if (!valid()) throw new Error('workspace-changed')
      let located=false
      await chooseWorkspaceDirectory(viewerRuntime,()=>backendOrigin.value,async source=>{
        if (!valid()) throw new Error('workspace-changed')
        const result = await loadDicomSourceData(source, signal, { origin, workspace })
        if (!result) return
        if (!valid()) throw new Error('workspace-changed')
        const added=await applyLoadedDicomSeries(result,{selectLoadedSeries:false})
        if (!added.length) throw new Error('workspace-source-missing')
        located=true
      },signal)
      return located
    },
    resetViewport:()=>{activeViewportKey.value='single'}
  })
  provide(WORKSPACE_DOCUMENT, workspaceDocument)
  provide(BACKEND_RESTART, createBackendRestartGuard(() =>
    workspaceDocument.busy.value || isLoadingFolder.value || isViewLoading.value || Boolean(statusToast.value?.busy) ||
    organMasks.working.value || organMasks.batchBusy.value || organMasks.measuring.value || organMasks.detecting.value ||
    organMasks.locating.value || viewerTabs.value.some(tab => {
      if (tab.fusionRegistrationDragActive || tab.tagIsLoading || tab.loadingProgress) return true
      const pose = tab.fusionInfo?.registration
      // An untouched registration is also marked unsaved by the server.
      return pose?.saved === false && Boolean(pose.translateRowMm || pose.translateColMm || pose.rotationDegrees)
    })
  ))
  const hasSelectedSeries = computed(() => Boolean(selectedSeriesId.value))

  watch(
    () => [mprSegmentationStylePreference.value.thresholdColor, mprSegmentationStylePreference.value.voiColor] as const,
    ([thresholdColor, voiColor], [previousThresholdColor, previousVoiColor]) => {
      if (thresholdColor === previousThresholdColor && voiColor === previousVoiColor) {
        return
      }
      viewerTabs.value = viewerTabs.value.map((tab) => {
        const config = tab.viewType === 'MPR' ? tab.mprSegmentationConfig : null
        if (!config) {
          return tab
        }
        return {
          ...tab,
          mprSegmentationConfig: recolorMprSegmentationConfig(config, thresholdColor, voiColor)
        }
      })
    }
  )

  let resizeObserver: ResizeObserver | null = null
  let observedSurfaces = new Set<HTMLElement>()
  let activeMprCrosshairDragLockTimer: ReturnType<typeof window.setTimeout> | null = null
  const folderLoadRequestGuard = createLatestRequestGuard()
  const loadNotices = createDicomLoadNotices(statusToast, dismissStatusToast)
  const fourDPlaybackStartTokens = new Map<string, symbol>()
  const requestedPlayback = new Map<string, symbol>()
  let playbackFailureId: number | undefined
  function dismissPlaybackFailure(): void {
    if (playbackFailureId === statusToast.value?.id && playbackFailureId !== undefined) dismissStatusToast()
    playbackFailureId = undefined
  }
  watch(activeTabKey, dismissPlaybackFailure, { flush: 'sync' })
  const FOUR_D_SHARED_MPR_OPERATION_TYPES = new Set<string>()
  const activeMprCrosshairDragLock = ref<ActiveMprCrosshairDragLock | null>(null)
  let fusionPetWindowDrag: { viewId: string; interactionId: string; originMax: number } | null = null
  watch([activeTabKey, () => activeTab.value?.fusionInfo?.petUnit], () => {
    fusionPetWindowDrag = null
  }, { flush: 'sync' })

  function dismissStatusToast(): void {
    if (statusToastTimer != null) {
      window.clearTimeout(statusToastTimer)
      statusToastTimer = null
    }
    statusToast.value = null
  }

  function showStatusToast(messageText: string, tone: WorkspaceStatusToastTone = 'info', options: WorkspaceStatusToastOptions = {}): void {
    if (statusToastTimer != null) {
      window.clearTimeout(statusToastTimer)
    }
    statusToastId += 1
    const id = statusToastId
    statusToast.value = {
      id,
      message: messageText,
      tone,
      detail: options.detail ?? null,
      directoryPath: options.directoryPath ?? null,
      filePath: options.filePath ?? null,
      canOpenLocation: Boolean(options.canOpenLocation),
      busy: Boolean(options.busy),
      progressLabel: options.progressLabel ?? null,
      progressPercent:
        typeof options.progressPercent === 'number' && Number.isFinite(options.progressPercent)
          ? Math.max(0, Math.min(100, options.progressPercent))
          : null
    }
    const durationMs = options.durationMs ?? (options.detail || options.canOpenLocation ? 9000 : 3600)
    if (durationMs > 0) {
      statusToastTimer = window.setTimeout(() => {
        if (statusToast.value?.id === id) {
          statusToast.value = null
        }
        statusToastTimer = null
      }, durationMs)
    } else {
      statusToastTimer = null
    }
  }

  function notifyLayoutSlotLoaded(tabKey: string, slotId: string): void {
    if (activeTabKey.value !== tabKey || loadNotices.owns('upload-progress') || statusToast.value?.sourceChanged) return
    const slot = activeTab.value?.layoutSlots?.find(item => item.id === slotId)
    if (!slot?.viewId || !getPresentedFrameIdentity(slot.viewId, slotId)) return
    showStatusToast(locale.value === 'zh-CN' ? '布局视口已加载' : 'Layout slot loaded', 'success')
  }

  // A successful upload or bind can precede decoding. Retire only the warning
  // for this recovery, once a replacement is actually visible in the active pane.
  let reopenWarning: {
    id: number
    tabKey?: string
    missingViewId?: string
    changedSources?: Map<string, string | undefined>
  } | undefined
  function showRenderError(detail: string, changedSources?: readonly string[]): void {
    showStatusToast(detail, 'error')
    if (changedSources?.length) {
      if (statusToast.value) statusToast.value.sourceChanged = true
      reopenWarning = {
        id: statusToastId,
        changedSources: new Map(changedSources.map(id => [id, registeredVersions.value.get(id)]))
      }
    }
  }
  watch(() => {
    const toast = statusToast.value
    if (!toast || toast.id !== reopenWarning?.id) return
    const tab = activeTab.value
    if (!tab || (reopenWarning.tabKey && reopenWarning.tabKey !== tab.key)) return
    const viewId = getActiveViewIdForTab(tab)
    if (!viewId || viewId === reopenWarning.missingViewId) return
    const frame = getPresentedFrameIdentity(viewId, activeViewportKey.value)
    if (!frame) return
    const sources = reopenWarning.changedSources
    if (sources) {
      // Do not dismiss on an unrelated tab, a successful upload alone or
      // a frame that still belongs to the previous registration.
      const ids = sourcesOfView(tab, viewId)
      if (!ids.some(id => sources.has(id) && registeredVersions.value.get(id) !== sources.get(id))) return
      if (!ids.every(id => (ids.length === 1 ? frame.dataVersion : frame.sourceDataVersions?.[id]) ===
        registeredVersions.value.get(id))) return
    }
    return toast.id
  }, id => {
    if (id !== undefined && statusToast.value?.id === id) dismissStatusToast()
  }, { flush: 'post' })

  function resolveBackendErrorDetail(error: unknown): string {
    const responseData = (error as { response?: { data?: unknown } } | null)?.response?.data
    if (responseData && typeof responseData === 'object' && 'detail' in responseData) {
      const detail = (responseData as { detail?: unknown }).detail
      if (typeof detail === 'string' && detail.trim()) {
        return detail.trim()
      }
    }

    if (error instanceof Error && error.message.trim()) {
      return error.message.trim()
    }

    return ''
  }

  function resolveMtfAnalysisError(error: unknown): {
    code: string | null
    message: string
    suggestion: string | null
  } {
    const responseData = (error as { response?: { data?: unknown } } | null)?.response?.data
    const detail =
      responseData && typeof responseData === 'object' && 'detail' in responseData
        ? (responseData as { detail?: unknown }).detail
        : null
    if (detail && typeof detail === 'object') {
      const structured = detail as { code?: unknown }
      const code = typeof structured.code === 'string' && structured.code.trim() ? structured.code.trim() : null
      const localized: Record<string, { zh: string; en: string; suggestionZh?: string; suggestionEn?: string }> = {
        'mtf-view-not-supported': {
          zh: 'MTF 点源分析仅支持原始二维 Stack 或 PET 视图。',
          en: 'MTF point-source analysis is only available in original 2D Stack or PET views.',
          suggestionZh: '请在原始二维序列中重新选择点源 ROI。',
          suggestionEn: 'Open the original 2D series and select the point-source ROI there.'
        },
        'mtf-roi-points-missing': {
          zh: 'MTF ROI 缺少完整的两个角点。',
          en: 'The MTF ROI does not contain both required corner points.',
          suggestionZh: '请重新框选包含完整点源的矩形区域。',
          suggestionEn: 'Draw a rectangular ROI around the complete point source.'
        },
        'mtf-source-too-small': {
          zh: '源影像尺寸不足，无法进行 MTF 分析。',
          en: 'The source image is too small for MTF analysis.',
          suggestionZh: '请选择像素矩阵至少为 9 x 9 的源影像。',
          suggestionEn: 'Use a source image with a pixel matrix of at least 9 x 9.'
        },
        'mtf-unstable-direct-dc': {
          zh: '扣除背景后，有符号信号的直流分量不为正或不稳定。',
          en: 'Signed DC is nonpositive or unstable after background subtraction.',
          suggestionZh: '检查点源周围是否有足够背景，或切换到原拟合平面法进行比较。',
          suggestionEn: 'Check the background around the point or compare the fitted-plane method.'
        },
        'mtf-no-detectable-source': {
          zh: 'ROI 中没有检测到可稳定计算的点源。',
          en: 'No stable point source could be detected in the ROI.',
          suggestionZh: '请框选一个孤立的亮点或暗点，并保留足够的周围背景。',
          suggestionEn: 'Select one isolated bright or dark point source with enough surrounding background.'
        },
        'mtf-roi-empty': {
          zh: '选框内没有源图像的像素中心。',
          en: 'The selection contains no source pixel centers.',
          suggestionZh: '请在源图像内重新框选点源。',
          suggestionEn: 'Draw the ROI around the point source inside the image.'
        },
        'mtf-source-outside-selection': {
          zh: '检测到的点源位于选框外，未生成 MTF 结果。',
          en: 'The detected source is outside the selection. No MTF result was generated.',
          suggestionZh: '请将点源框在区域内，并在四周留出背景。',
          suggestionEn: 'Include the point source and leave background on all sides.'
        },
        'mtf-background-incomplete': {
          zh: '源切片内没有足够的真实背景，未计算加权 MTF。',
          en: 'Insufficient acquired background for weighted MTF.',
          suggestionZh: '请选择四周有足够背景的点源；改变屏幕缩放不会增加源像素。',
          suggestionEn: 'Choose a point with background on every side. Zooming does not add source pixels.'
        },
        'mtf-fallback-background-incomplete': {
          zh: '检测到负旁瓣，不能用高斯拟合；源切片也缺少加权 FFT 所需的背景。',
          en: 'Negative sidelobes preclude a Gaussian fit, and the source lacks background for the weighted FFT.',
          suggestionZh: '请选择四周有足够真实背景的点源。',
          suggestionEn: 'Choose an isolated point with sufficient acquired background on all sides.'
        },
        'mtf-snr-too-low': {
          zh: 'ROI 中点源的信噪比过低，无法可靠计算。',
          en: 'The point-source SNR is too low for a reliable calculation.',
          suggestionZh: '请使用更清晰的切片，或扩大 ROI 以包含更多背景。',
          suggestionEn: 'Use a cleaner slice or enlarge the ROI to include more background.'
        },
        'mtf-non-finite-roi': {
          zh: 'ROI 包含无效像素值。',
          en: 'The ROI contains invalid pixel values.',
          suggestionZh: '请在有效的源切片上重新选择 ROI。',
          suggestionEn: 'Choose another ROI on a valid source slice.'
        },
        'mtf-source-unavailable': {
          zh: '无法读取用于 MTF 分析的源影像。',
          en: 'The source image for MTF analysis could not be read.',
          suggestionZh: '请等待源影像加载完成后重试。',
          suggestionEn: 'Wait for the source image to finish loading and retry.'
        },
        'mtf-source-slice-unavailable': {
          zh: '用于 MTF 分析的源切片已不可用。',
          en: 'The source slice for MTF analysis is no longer available.',
          suggestionZh: '请返回源切片并重新框选点源 ROI。',
          suggestionEn: 'Return to the source slice and select the point-source ROI again.'
        }
      }
      const copy = code && Object.hasOwn(localized, code) ? localized[code] : null
      if (copy) return {
        code,
        message: locale.value === 'zh-CN' ? copy.zh : copy.en,
        suggestion: (locale.value === 'zh-CN' ? copy.suggestionZh : copy.suggestionEn) ?? null
      }
    }

    return {
      code: null,
      message: locale.value === 'zh-CN' ? 'MTF 分析失败。' : 'MTF analysis failed.',
      suggestion:
        locale.value === 'zh-CN'
          ? '请重新框选一个包含完整孤立点源的 ROI。'
          : 'Select a new ROI containing one complete isolated point source.'
    }
  }

  function buildLoadFailureToastMessage(error: unknown): string {
    const fallbackMessage = workspaceStatusCopy.value.folderLoadFailed
    const detail = resolveBackendErrorDetail(error)
    return detail ? `${fallbackMessage} ${detail}` : fallbackMessage
  }

  function formatUploadBytes(value: number): string {
    const safeValue = Math.max(0, Number.isFinite(value) ? value : 0)
    const units = ['B', 'KB', 'MB', 'GB']
    let nextValue = safeValue
    let unitIndex = 0
    while (nextValue >= 1024 && unitIndex < units.length - 1) {
      nextValue /= 1024
      unitIndex += 1
    }
    const fractionDigits = unitIndex === 0 || nextValue >= 100 ? 0 : 1
    return `${nextValue.toFixed(fractionDigits)} ${units[unitIndex]}`
  }

  function getUploadSourceTotalBytes(source: DicomLoadSource): number {
    if (source.kind !== 'files') {
      return 0
    }
    return source.files.reduce((total, item) => total + Math.max(0, item.file.size || 0), 0)
  }

  function normalizeUploadProgress(progress: DicomUploadProgress, fallbackTotal: number): DicomUploadToastProgress {
    const loaded = Math.max(0, progress.loaded || 0)
    const total = Math.max(0, progress.total ?? fallbackTotal)
    return {
      loaded,
      total,
      percent: total > 0 ? Math.max(0, Math.min(100, Math.round((loaded / total) * 100))) : null
    }
  }

  function showDicomUploadToast(progress: DicomUploadToastProgress): void {
    const isUploadComplete = progress.percent != null && progress.percent >= 100
    showStatusToast(
      isUploadComplete ? workspaceStatusCopy.value.uploadDicomParsing : workspaceStatusCopy.value.uploadDicomProgress,
      'info',
      {
        busy: true,
        progressPercent: progress.percent,
        progressLabel: progress.total > 0
          ? `${formatUploadBytes(progress.loaded)} / ${formatUploadBytes(progress.total)}`
          : formatUploadBytes(progress.loaded),
        durationMs: 0
      }
    )
    loadNotices.mark('upload-progress')
  }

  function getActiveViewIdForTab(tab: ViewerTabItem, viewportKey = activeViewportKey.value): string {
    return resolveViewIdForTabViewport(tab, viewportKey)
  }

  function getActiveVolumeViewId(tab: ViewerTabItem, viewportKey = activeViewportKey.value): string {
    if (tab.viewType === '3D' || tab.viewType === 'MPR') {
      return tab.viewId
    }
    if (tab.viewType === 'Layout') {
      const slots = tab.layoutSlots ?? []
      const activeSlot = slots.find((slot) => slot.id === viewportKey) ?? slots.find((slot) => Boolean(slot.viewId))
      if (activeSlot && (activeSlot.viewType === '3D' || activeSlot.sourceViewType === '3D')) {
        return activeSlot.viewId ?? ''
      }
    }
    return ''
  }

  function setActiveVolumePreprocessProgress(messageText: string, progressPercent = 70): void {
    const tab = activeTab.value
    const viewId = tab ? getActiveVolumeViewId(tab) : ''
    if (!tab || !viewId) {
      return
    }
    const progress: ViewProgressInfo = {
      viewId,
      phase: 'preprocess',
      progressPercent,
      message: messageText
    }
    viewerTabs.value = viewerTabs.value.map((item) =>
      item.key === tab.key
        ? {
            ...item,
            loadingProgress: progress
          }
        : item
    )
  }

  function normalizeMprCrosshairMode(value: unknown): MprCrosshairMode {
    return value === 'double-oblique' ? 'double-oblique' : 'orthogonal'
  }

  function getActiveMprOperationViewId(tab: ViewerTabItem): string {
    if (isMprViewportKey(activeViewportKey.value)) {
      return tab.viewportViewIds?.[activeViewportKey.value] ?? ''
    }
    return Object.values(tab.viewportViewIds ?? {}).find((viewId): viewId is string => Boolean(viewId)) ?? ''
  }

  function getMprViewIdForPreferredViewport(
    viewIds: Partial<Record<MprViewportKey, string>> | undefined,
    preferredViewportKey: MprViewportKey
  ): string {
    const fallbackViewId = MPR_VIEWPORT_KEYS.map((viewportKey) => viewIds?.[viewportKey] ?? '').find(Boolean)
    return viewIds?.[preferredViewportKey] || fallbackViewId || ''
  }

  function getMprCrosshairModeTargetViewIds(tab: ViewerTabItem, fallbackViewId: string): string[] {
    if (tab.viewType !== '4D') {
      return fallbackViewId ? [fallbackViewId] : []
    }

    const preferredViewportKey = isMprViewportKey(activeViewportKey.value) ? activeViewportKey.value : 'mpr-ax'
    const phaseViewIds = Object.values(tab.fourDPhaseViewIds ?? {})
    const candidateViewIds = [
      fallbackViewId,
      getMprViewIdForPreferredViewport(tab.viewportViewIds, preferredViewportKey),
      ...phaseViewIds.map((viewIds) => getMprViewIdForPreferredViewport(viewIds, preferredViewportKey))
    ]

    return Array.from(new Set(candidateViewIds.filter(Boolean)))
  }

  function isFourDPlaybackLocked(tab: ViewerTabItem | null | undefined): boolean {
    return Boolean(tab?.viewType === '4D' && tab.fourDIsPlaying)
  }

  function navigateReviewPoint(operation: ViewOperationPayload): Promise<boolean> {
    const tab = activeTab.value
    if (tab?.viewType === '4D') {
      if (isFourDPlaybackLocked(tab) || !Object.values(tab.viewportViewIds ?? {}).includes(operation.viewId)) return Promise.resolve(false)
      views.invalidateFourDMprState(tab.key)
    }
    return emitViewOperationWithAck(operation)
  }

  function clearActiveMprCrosshairDragLock(): void {
    const lock = activeMprCrosshairDragLock.value
    if (activeMprCrosshairDragLockTimer != null) {
      window.clearTimeout(activeMprCrosshairDragLockTimer)
      activeMprCrosshairDragLockTimer = null
    }
    activeMprCrosshairDragLock.value = null
    if (lock) {
      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === lock.tabKey && item.optimisticViewportCrosshairs
          ? { ...item, optimisticViewportCrosshairs: undefined }
          : item
      )
    }
  }

  function armActiveMprCrosshairDragLockTimer(ttlMs: number): void {
    if (activeMprCrosshairDragLockTimer != null) {
      window.clearTimeout(activeMprCrosshairDragLockTimer)
    }
    activeMprCrosshairDragLockTimer = window.setTimeout(() => {
      activeMprCrosshairDragLockTimer = null
      const timedOutLock = activeMprCrosshairDragLock.value
      clearActiveMprCrosshairDragLock()
      if (timedOutLock) {
        void views.renderTabInBackground(timedOutLock.tabKey, true)
      }
    }, ttlMs)
  }

  function completeActiveMprCrosshairDragLock(update: IncomingMprViewportUpdate): void {
    const lock = activeMprCrosshairDragLock.value
    if (lock?.status !== 'settling' || !shouldPreserveLocalMprCrosshair(lock, update)) {
      return
    }
    clearActiveMprCrosshairDragLock()
  }

  function getCurrentMprCrosshairPhaseKey(tab: ViewerTabItem): string | null {
    return tab.viewType === '4D' ? String(Math.max(0, Math.trunc(tab.fourDPhaseIndex ?? 0))) : null
  }

  function getFinitePositiveNumber(value: number | null | undefined): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
  }

  function getOptimisticMprCrosshairPointer(payload: MprCrosshairInteractionPayload): {
    x: number
    y: number
    canvasWidth?: number
    canvasHeight?: number
  } {
    return {
      x: payload.x,
      y: payload.y,
      canvasWidth: getFinitePositiveNumber(payload.canvasWidth) ?? undefined,
      canvasHeight: getFinitePositiveNumber(payload.canvasHeight) ?? undefined
    }
  }

  function getMprPointerAngleRad(pointer: { x: number; y: number; canvasWidth?: number; canvasHeight?: number }, centerX: number, centerY: number): number {
    const canvasWidth = getFinitePositiveNumber(pointer.canvasWidth) ?? 1
    const canvasHeight = getFinitePositiveNumber(pointer.canvasHeight) ?? 1
    return Math.atan2((pointer.y - centerY) * canvasHeight, (pointer.x - centerX) * canvasWidth)
  }

  function refreshActiveMprCrosshairDragLock(payload: MprCrosshairInteractionPayload): void {
    const tab = activeTab.value
    if (!tab || !isMprLikeViewType(tab.viewType) || !isMprViewportKey(payload.viewportKey)) {
      clearActiveMprCrosshairDragLock()
      return
    }

    const phaseKey = getCurrentMprCrosshairPhaseKey(tab)
    const mode = payload.mode === 'rotate' ? 'rotate' : 'move'
    const previousLock = activeMprCrosshairDragLock.value
    const optimisticPointer = getOptimisticMprCrosshairPointer(payload)

    if (payload.phase === DRAG_ACTION_TYPES.end) {
      const shouldSettlePrevious =
        previousLock != null &&
        previousLock.tabKey === tab.key &&
        previousLock.viewportKey === payload.viewportKey &&
        previousLock.phaseKey === phaseKey &&
        previousLock.mode === mode
      if (!shouldSettlePrevious) {
        clearActiveMprCrosshairDragLock()
        return
      }

      activeMprCrosshairDragLock.value = {
        ...previousLock,
        status: 'settling',
        line: payload.line ?? previousLock.line ?? null,
        lastPointerX: optimisticPointer.x,
        lastPointerY: optimisticPointer.y,
        canvasWidth: optimisticPointer.canvasWidth ?? previousLock.canvasWidth,
        canvasHeight: optimisticPointer.canvasHeight ?? previousLock.canvasHeight,
        interactionId: payload.interactionId,
        endedAt: Date.now()
      }
      armActiveMprCrosshairDragLockTimer(MPR_CROSSHAIR_SETTLING_FALLBACK_TTL_MS)
      return
    }

    const shouldReusePreviousOffsets =
      payload.phase !== DRAG_ACTION_TYPES.start &&
      previousLock != null &&
      previousLock.tabKey === tab.key &&
      previousLock?.viewportKey === payload.viewportKey &&
      previousLock?.phaseKey === phaseKey &&
      previousLock?.mode === mode

    const nextLock: ActiveMprCrosshairDragLock = shouldReusePreviousOffsets
      ? {
          ...previousLock,
          status: 'dragging',
          lastPointerX: optimisticPointer.x,
          lastPointerY: optimisticPointer.y,
          canvasWidth: optimisticPointer.canvasWidth ?? previousLock.canvasWidth,
          canvasHeight: optimisticPointer.canvasHeight ?? previousLock.canvasHeight,
          interactionId: payload.interactionId
        }
      : (() => {
          const geometry = getTabViewportCrosshairGeometry(tab, payload.viewportKey)
          const currentCrosshair = tab.viewportCrosshairs?.[payload.viewportKey] ?? null
          if (mode === 'move') {
            return {
              tabKey: tab.key,
              viewportKey: payload.viewportKey,
              phaseKey,
              mode,
              status: 'dragging',
              lastPointerX: optimisticPointer.x,
              lastPointerY: optimisticPointer.y,
              canvasWidth: optimisticPointer.canvasWidth,
              canvasHeight: optimisticPointer.canvasHeight,
              interactionId: payload.interactionId,
              pointerOffsetX: (geometry?.center.x ?? optimisticPointer.x) - optimisticPointer.x,
              pointerOffsetY: (geometry?.center.y ?? optimisticPointer.y) - optimisticPointer.y
            }
          }

          const centerX = geometry?.center.x ?? optimisticPointer.x
          const centerY = geometry?.center.y ?? optimisticPointer.y
          return {
            tabKey: tab.key,
            viewportKey: payload.viewportKey,
            phaseKey,
            mode,
            status: 'dragging',
            line: payload.line ?? null,
            centerX,
            centerY,
            lastPointerX: optimisticPointer.x,
            lastPointerY: optimisticPointer.y,
            canvasWidth: optimisticPointer.canvasWidth,
            canvasHeight: optimisticPointer.canvasHeight,
            interactionId: payload.interactionId,
            startPointerAngleRad: getMprPointerAngleRad(optimisticPointer, centerX, centerY),
            startHorizontalAngleRad: geometry?.horizontalAngleRad ?? 0,
            startVerticalAngleRad: geometry?.verticalAngleRad ?? Math.PI / 2,
            isDoubleOblique: tab.mprCrosshairMode === 'double-oblique'
          }
        })()
    activeMprCrosshairDragLock.value = nextLock
    armActiveMprCrosshairDragLockTimer(MPR_CROSSHAIR_DRAG_LOCK_TTL_MS)
  }

  function findFourDTab(tabKey: string): ViewerTabItem | null {
    const tab = viewerTabs.value.find((item) => item.key === tabKey)
    return tab?.viewType === '4D' ? tab : null
  }

  function getFourDPhaseCount(tab: ViewerTabItem): number {
    const phaseItemsCount = tab.fourDPhaseItems?.length ?? 0
    const phaseCount = phaseItemsCount || tab.fourDPhaseCount || 1
    return Math.max(1, Math.trunc(Number(phaseCount) || 1))
  }

  function clampFourDFps(value: number | null | undefined, fallback = FOUR_D_DEFAULT_FPS): number {
    const numericValue = typeof value === 'number' && Number.isFinite(value) ? value : fallback
    return Math.max(FOUR_D_FPS_MIN, Math.min(FOUR_D_FPS_MAX, Math.trunc(numericValue)))
  }

  function generateMtfId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
    return `mtf-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  }

  function clampNormalizedPoint(point: MeasurementDraftPoint): MeasurementDraftPoint {
    return {
      x: Math.max(0, Math.min(1, point.x)),
      y: Math.max(0, Math.min(1, point.y))
    }
  }

  function offsetMtfPoints(points: MeasurementDraftPoint[], delta: number): MeasurementDraftPoint[] {
    const shiftedPoints = points.map((point) =>
      clampNormalizedPoint({
        x: point.x + delta,
        y: point.y + delta
      })
    )

    const changed = shiftedPoints.some((point, index) => point.x !== points[index]?.x || point.y !== points[index]?.y)
    if (changed) {
      return shiftedPoints
    }

    return points.map((point) =>
      clampNormalizedPoint({
        x: point.x - delta,
        y: point.y - delta
      })
    )
  }

  function arePointSetsClose(a: MeasurementDraftPoint[], b: MeasurementDraftPoint[]): boolean {
    if (a.length !== b.length) {
      return false
    }

    return a.every((point, index) => {
      const otherPoint = b[index]
      return (
        otherPoint != null &&
        Math.abs(point.x - otherPoint.x) < POINT_SET_CLOSE_EPSILON &&
        Math.abs(point.y - otherPoint.y) < POINT_SET_CLOSE_EPSILON
      )
    })
  }

  function updateHoverCornerInfoByViewId(viewId: string, sample: HoverCornerSample): void {
    viewerTabs.value = viewerTabs.value.map((item) => {
      if (item.viewId === viewId && (item.viewType === 'Stack' || item.viewType === 'PET')) {
        return {
          ...item,
          cornerInfo: withHoverCornerInfo(item.cornerInfo, sample)
        }
      }

      const compareViewportKey = Object.entries(item.compareViewIds ?? {}).find(([, candidateViewId]) => candidateViewId === viewId)?.[0]
      if (item.viewType === 'CompareStack' && compareViewportKey && isCompareStackPaneKey(compareViewportKey)) {
        return {
          ...item,
          compareCornerInfos: {
            ...(item.compareCornerInfos ?? {}),
            [compareViewportKey]: withHoverCornerInfo(item.compareCornerInfos?.[compareViewportKey] ?? item.cornerInfo, sample)
          }
        }
      }

      if (item.viewType === 'Layout' && (item.layoutSlots ?? []).some((slot) => slot.viewId === viewId)) {
        return {
          ...item,
          layoutSlots: (item.layoutSlots ?? []).map((slot) =>
            slot.viewId === viewId
              ? {
                  ...slot,
                  cornerInfo: withHoverCornerInfo(slot.cornerInfo ?? item.cornerInfo, sample)
                }
              : slot
          )
        }
      }

      const fusionViewportKey = Object.entries(item.fusionViewIds ?? {}).find(([, candidateViewId]) => candidateViewId === viewId)?.[0]
      if (item.viewType === 'PETCTFusion' && fusionViewportKey && isFusionPaneKey(fusionViewportKey)) {
        return {
          ...item,
          fusionCornerInfos: {
            ...(item.fusionCornerInfos ?? {}),
            [fusionViewportKey]: withHoverCornerInfo(item.fusionCornerInfos?.[fusionViewportKey] ?? item.cornerInfo, sample)
          }
        }
      }

      const viewportKey = Object.entries(item.viewportViewIds ?? {}).find(([, candidateViewId]) => candidateViewId === viewId)?.[0] as
        | MprViewportKey
        | undefined
      if (!viewportKey || !isMprLikeViewType(item.viewType)) {
        return item
      }

      return {
        ...item,
        viewportCornerInfos: {
          ...(item.viewportCornerInfos ?? {}),
          [viewportKey]: withHoverCornerInfo(item.viewportCornerInfos?.[viewportKey] ?? item.cornerInfo, sample)
        }
      }
    })
  }

  function toggleSidebar(): void {
    const nextCollapsed = !isSidebarCollapsed.value
    isSidebarCollapsed.value = nextCollapsed
    setWorkspaceDockPreference({
      ...workspaceDockPreference.value,
      leftCollapsed: nextCollapsed
    })
  }

  function setActiveOperation(value: string): void {
    activeOperation.value = value
  }

  const outstandingSettings = new Map<string, ViewOperationPayload>()
  async function sendCheckedVolumeSetting(payload: ViewOperationPayload): Promise<void> {
    const { viewId, opType } = payload
    const key = opType + ':' + viewId
    outstandingSettings.set(key, payload)
    const table = opType === VIEW_OPERATION_TYPES.volumeRenderOptions
    const clip = opType === VIEW_OPERATION_TYPES.volumeClip
    const progress = table || clip ? activeTab.value?.loadingProgress : null
    const drag = volumeInteractionByView.get(viewId)
    if (drag) drag.pendingChecks++
    const accepted = await emitViewOperationWithAck(payload).catch(() => false)
    if (drag) drag.pendingChecks--
    if (outstandingSettings.get(key) !== payload) return
    outstandingSettings.delete(key)
    if (accepted) {
      // A refused setting leaves the previous camera's final still valid.
      // A later gesture replaces this entry before an old acknowledgement can retire it.
      if (drag && !drag.pendingPetConfig) drag.id = null
      return
    }
    if (progress?.viewId === viewId) {
      viewerTabs.value = viewerTabs.value.map(item =>
        item.loadingProgress === progress ? { ...item, loadingProgress: null } : item)
    }
    const tab = activeTab.value
    if (!tab || getActiveVolumeViewId(tab) !== viewId) return
    const zh = locale.value === 'zh-CN'
    if (clip) {
      showStatusToast(zh
        ? '未能确认裁剪。请检查最新画面和连接后再操作。'
        : 'Could not confirm the cut. Check the latest image and connection before retrying.', 'warning')
      return
    }
    showStatusToast(table
      ? (zh ? '未能确认床板显示设置。请检查 CT 图像和连接。' : 'Could not confirm the table setting. Check the CT images and connection.')
      : (zh ? '未能确认表面参数。请检查阈值范围和连接。' : 'Could not confirm the surface settings. Check the threshold and connection.'),
      'error')
  }

  const { clearPendingVolumeConfig, discardAllPendingVolumeConfig, flushAllPendingVolumeConfig, scheduleVolumeConfigEmit } = useVolumeConfigSync<VolumeRenderConfig>({
    debounceMs: VOLUME_CONFIG_DEBOUNCE_MS,
    emitVolumeConfig: (viewId, config) => {
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.volumeConfig,
        volumeConfig: config
      })
    }
  })
  const {
    clearPendingVolumeConfig: clearPendingSurfaceConfig,
    discardAllPendingVolumeConfig: discardAllPendingSurfaceConfig,
    flushAllPendingVolumeConfig: flushAllPendingSurfaceConfig,
    scheduleVolumeConfigEmit: scheduleSurfaceConfigEmit
  } = useVolumeConfigSync<SurfaceRenderConfig>({
    debounceMs: VOLUME_CONFIG_DEBOUNCE_MS,
    emitVolumeConfig: (viewId, config) => {
      void sendCheckedVolumeSetting({
        viewId,
        opType: VIEW_OPERATION_TYPES.surfaceConfig,
        surfaceConfig: config
      })
    }
  })

  function normalizeQuarterTurnRotation(rotationDegrees: number): number {
    const normalized = ((Math.round(rotationDegrees / 90) * 90) % 360 + 360) % 360
    return normalized
  }

  function getCurrentViewportTransform(tab: ViewerTabItem, viewportKey: string): ViewTransformInfo {
    if (isMprVolumeViewport(tab, viewportKey)) return tab.transformState ?? DEFAULT_VIEW_TRANSFORM
    if (isMprLikeViewType(tab.viewType)) {
      return tab.viewportTransformStates?.[viewportKey as MprViewportKey] ?? DEFAULT_VIEW_TRANSFORM
    }
    if (tab.viewType === 'CompareStack') {
      return tab.compareTransformStates?.[resolveComparePaneKey(viewportKey)] ?? DEFAULT_VIEW_TRANSFORM
    }
    if (tab.viewType === 'PETCTFusion') {
      return tab.fusionTransformStates?.[resolveFusionPaneKey(viewportKey)] ?? DEFAULT_VIEW_TRANSFORM
    }
    if (tab.viewType === 'Layout') {
      return tab.layoutSlots?.find((slot) => slot.id === viewportKey)?.transformState ?? DEFAULT_VIEW_TRANSFORM
    }
    return tab.transformState ?? DEFAULT_VIEW_TRANSFORM
  }

  function normalizeViewTransform(transform: ViewTransformInfo | null | undefined): ViewTransformInfo {
    return {
      rotationDegrees: transform?.rotationDegrees ?? DEFAULT_VIEW_TRANSFORM.rotationDegrees,
      horFlip: transform?.horFlip ?? DEFAULT_VIEW_TRANSFORM.horFlip,
      verFlip: transform?.verFlip ?? DEFAULT_VIEW_TRANSFORM.verFlip,
      zoom: transform?.zoom ?? DEFAULT_VIEW_TRANSFORM.zoom,
      ...(transform?.fitZoom != null ? { fitZoom: fittedScale(transform.fitZoom) } : {}),
      offsetX: transform?.offsetX ?? DEFAULT_VIEW_TRANSFORM.offsetX,
      offsetY: transform?.offsetY ?? DEFAULT_VIEW_TRANSFORM.offsetY
    }
  }

  function resetViewTransformByScope(transform: ViewTransformInfo, scope: ViewerTransformResetScope): ViewTransformInfo {
    const normalized = normalizeViewTransform(transform)
    if (scope === 'pan') {
      return {
        ...normalized,
        offsetX: DEFAULT_VIEW_TRANSFORM.offsetX,
        offsetY: DEFAULT_VIEW_TRANSFORM.offsetY
      }
    }
    if (scope === 'zoom') {
      return {
        ...normalized,
        zoom: fittedScale(normalized.fitZoom)
      }
    }
    return normalized.fitZoom == null
      ? DEFAULT_VIEW_TRANSFORM
      : { ...DEFAULT_VIEW_TRANSFORM, zoom: normalized.fitZoom, fitZoom: normalized.fitZoom }
  }

  function buildTransformResetPayload(transform: ViewTransformInfo, scope: ViewerTransformResetScope): ViewOperationInput {
    const payload: ViewOperationInput = {
      opType: VIEW_OPERATION_TYPES.transform2d
    }
    if (scope === 'all') {
      return {
        ...payload,
        rotationDegrees: transform.rotationDegrees ?? 0,
        zoom: transform.zoom ?? 1,
        x: transform.offsetX ?? 0,
        y: transform.offsetY ?? 0,
        hor_flip: transform.horFlip ?? false,
        ver_flip: transform.verFlip ?? false
      }
    }
    if (scope === 'pan') {
      return {
        ...payload,
        x: transform.offsetX ?? 0,
        y: transform.offsetY ?? 0
      }
    }
    return {
      ...payload,
      zoom: transform.zoom ?? 1
    }
  }

  function createMprMipOperationConfig(config: MprMipConfig): MprMipOperationConfig {
    if (!config.enabled) {
      return { enabled: false }
    }

    return config
  }

  const slabReadings = createMprSlabReading(
    key => viewerTabs.value.find(tab => tab.key === key),
    key => {
      if (activeTabKey.value !== key || !socketMatchesOwner() || statusToast.value?.sourceChanged) return
      showStatusToast(locale.value === 'zh-CN' ? '厚层设置未确认，正在重新获取影像。'
        : 'Slab change not confirmed. Reloading the image.', 'warning')
      void views.renderTabInBackground(key, true)
    },
    () => activeTab.value,
    key => {
      if (activeTabKey.value !== key || !socketMatchesOwner() || statusToast.value?.sourceChanged) return
      showStatusToast(locale.value === 'zh-CN' ? '翻层未确认，请核对当前显示的层号。'
        : 'Slice change not confirmed. Check the displayed slice number.', 'warning')
    }
  )
  provide(MPR_SLAB_READING, slabReadings)
  const fusionReadings = createFusionReading(id => views.findTabByViewId(id), id => {
    if (!activeTab.value || getActiveViewIdForTab(activeTab.value, activeViewportKey.value) !== id) return
    if (statusToast.value?.sourceChanged) return
    showStatusToast(locale.value === 'zh-CN' ? '融合图像更新未确认，请核对显示的层号和色表。'
      : 'Fusion update not confirmed. Check the displayed slice and palette.', 'warning')
  })
  provide(FUSION_READING, fusionReadings)
  const samplingReceipts = new WeakMap<ViewOperationPayload, SamplingReceipt>()
  function emitMprMipConfig(tab: ViewerTabItem, viewId: string, config: MprMipConfig, actionType: 'move' | 'end'): void {
    const payload = { viewId, opType: VIEW_OPERATION_TYPES.mprMipConfig, actionType,
      mprMipConfig: createMprMipOperationConfig(config) }
    const receipt = slabReadings.begin(tab, config, actionType)
    if (receipt) samplingReceipts.set(payload, receipt)
    viewInteractionOperationScheduler.emit(viewId, payload)
  }

  function emitMprSegmentationConfig(
    viewId: string, config: MprSegmentationConfig, actionType: 'move' | 'end', delivery: SegmentationDelivery | null
  ): void {
    viewInteractionOperationScheduler.emit(viewId, {
      viewId,
      opType: VIEW_OPERATION_TYPES.mprSegmentation,
      actionType,
      ...(delivery && { expectedSegmentationDataVersion: delivery.dataVersion }),
      mprSegmentationConfig: wireMprSegmentationConfig(config)
    })
  }

  function deriveMprSegmentationPanelState(
    config: MprSegmentationConfig,
    previousState?: MprSegmentationPanelState | null
  ): MprSegmentationPanelState {
    const normalizedState = normalizeMprSegmentationPanelState(previousState)
    if (config.selectedVoi && config.selectedVoiId) {
      return normalizeMprSegmentationPanelState({
        ...normalizedState,
        selectedKind: 'voi',
        expandedRegionId: null,
        expandedVoiId: config.selectedVoiId
      })
    }
    if (config.selectedRegionId) {
      return normalizeMprSegmentationPanelState({
        ...normalizedState,
        selectedKind: 'threshold',
        expandedRegionId: config.selectedRegionId,
        expandedVoiId: null
      })
    }
    return normalizeMprSegmentationPanelState({
      ...normalizedState,
      selectedKind: null,
      expandedRegionId: null,
      expandedVoiId: null
    })
  }

  function scheduleMprSegmentationStatsTimeout(tabKey: string, config: MprSegmentationConfig): void {
    const revision = config.clientRevision ?? 0
    const timeoutKey = `${tabKey}:${revision}`
    const previousTimeout = mprSegmentationStatsTimeouts.get(timeoutKey)
    if (previousTimeout != null) {
      window.clearTimeout(previousTimeout)
    }
    mprSegmentationStatsTimeouts.set(
      timeoutKey,
      window.setTimeout(() => {
        mprSegmentationStatsTimeouts.delete(timeoutKey)
        viewerTabs.value = viewerTabs.value.map((item) => {
          if (item.key !== tabKey || item.mprSegmentationConfig?.clientRevision !== revision ||
              segmentationRejected(item.mprSegmentationDelivery)) {
            return item
          }
          const currentConfig = normalizeMprSegmentationConfig(item.mprSegmentationConfig)
          const hasPendingStats = currentConfig.thresholdRegions.some(
            (region) => region.enabled && region.stats == null
          )
          if (!hasPendingStats) {
            return item
          }
          return {
            ...item,
            viewportLoadingProgress: MPR_VIEWPORT_KEYS.reduce<
              Partial<Record<MprViewportKey, ViewProgressInfo | null>>
            >((progress, viewportKey) => {
              progress[viewportKey] = null
              return progress
            }, { ...(item.viewportLoadingProgress ?? {}) }),
            mprSegmentationConfig: {
              ...currentConfig,
              thresholdRegions: currentConfig.thresholdRegions.map((region) =>
                !region.enabled || region.stats != null
                  ? region
                  : {
                      ...region,
                      stats: {
                        status: 'error',
                        message:
                          locale.value === 'zh-CN'
                            ? '分割体积指标计算超时，请重试。'
                            : 'Segmentation volume metric calculation timed out. Retry.',
                        huMean: null,
                        huMin: null,
                        huMax: null,
                        huStdDev: null,
                        volumeCm3: 0,
                        sampleCount: 0,
                        effectiveThresholdHu: null,
                        effectiveThresholdValue: null,
                        ...(region.upperThreshold !== undefined && { effectiveUpperThreshold: region.upperThreshold }),
                        intensityContext: currentConfig.intensityContext
                      }
                    }
              )
            }
          }
        })
      }, 15_000)
    )
  }

  function emitMprCrosshairMode(viewId: string, mode: MprCrosshairMode): void {
    emitViewOperation({
      viewId,
      opType: VIEW_OPERATION_TYPES.mprCrosshairMode,
      mprCrosshairMode: mode
    })
  }

  function hasVolumeView(tab: ViewerTabItem): boolean {
    return Boolean(getActiveVolumeViewId(tab))
  }

  function getRotationResetViewId(tab: ViewerTabItem): string {
    return isMprLikeViewType(tab.viewType)
      ? resolveRotate3dResetViewId(tab, activeViewportKey.value)
      : getActiveVolumeViewId(tab)
  }

  function isMprVolumeViewport(tab: ViewerTabItem, viewportKey: string): boolean {
    return tab.viewType === 'MPR' && viewportKey === 'volume' && Boolean(tab.viewId)
  }

  function isLayoutVolumeViewport(tab: ViewerTabItem, viewportKey: string): boolean {
    if (tab.viewType !== 'Layout') {
      return false
    }
    const slot = tab.layoutSlots?.find((item) => item.id === viewportKey)
    return Boolean(slot?.viewId && (slot.viewType === '3D' || slot.sourceViewType === '3D'))
  }

  function clearActiveTabMeasurementOverlays(): void {
    const tab = activeTab.value
    if (!tab) {
      return
    }
    viewerTabs.value = viewerTabs.value.map((item) =>
      item.key === tab.key
        ? {
            ...item,
            measurements: [],
            viewportMeasurements: {}
          }
        : item
    )
  }

  function clearActiveTabAnnotationOverlays(): void {
    const tab = activeTab.value
    if (!tab) {
      return
    }
    viewerTabs.value = viewerTabs.value.map((item) =>
      item.key === tab.key
        ? {
            ...item,
            annotations: [],
            viewportAnnotations: {}
          }
        : item
    )
  }

  function resetMontageDisplayState(tab: ViewerTabItem): ViewerTabItem {
    const resetWindowInfo =
      normalizeMontageWindowInfo(tab.initialWindowInfo) ??
      normalizeMontageWindowInfo(tab.currentWindowInfo)
    const resetPseudocolorPreset = tab.petInfo
      ? normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value)
      : normalizePseudocolorPresetKey(defaultCtPseudocolorKey.value)
    const nextTab: ViewerTabItem = {
      ...tab,
      montageTransformState: DEFAULT_MONTAGE_TRANSFORM,
      pseudocolorPreset: resetPseudocolorPreset,
      ...(tab.petInfo
        ? {
            petInfo: {
              ...tab.petInfo,
              pseudocolorPreset: resetPseudocolorPreset
            }
          }
        : {})
    }
    const resetTab = resetWindowInfo
      ? applyMontageWindowInfoToTab(nextTab, resetWindowInfo, { seedInitial: true })
      : {
          ...nextTab,
          currentWindowInfo: null,
          windowLabel: '',
          cornerInfo: {
            ...nextTab.cornerInfo,
            tags: {
              ...(nextTab.cornerInfo.tags ?? {}),
              windowLevel: []
            }
          }
        }
    return advanceMontageDisplayRevision(resetTab)
  }

  function volumeDisconnected(): boolean {
    return hasStartedBackendConnection && connectionState.value !== 'connected'
  }

  function triggerViewAction(payload: ViewerToolbarActionPayload): void {
    const tab = activeTab.value
    if (!tab) {
      return
    }

    // Guard before changing local zoom, clearing measurements or queuing a reset.
    if (volumeDisconnected() && payload.action !== 'displayOverlay' &&
        (tab.viewType === '3D' || isMprVolumeViewport(tab, activeViewportKey.value) ||
         isLayoutVolumeViewport(tab, activeViewportKey.value) || payload.action === 'volumeOrientation')) return
    if (fusionReadings.recovering(tab.fusionViewIds?.[FUSION_OVERLAY_AXIAL_PANE_KEY])) return
    if (isFourDPlaybackLocked(tab)) {
      return
    }

    if (['clearAnnotations', 'clearMeasurements', 'clearMtf'].includes(payload.action) &&
        slabReadings.pending(getActiveViewIdForTab(tab, activeViewportKey.value)) != null) return

    if ((payload.action === 'reset' || payload.action === 'resetAll') && tab.viewType !== 'Montage' && !isStackLikeViewType(tab.viewType) && tab.viewType !== '3D' && !isMprLikeViewType(tab.viewType)) {
      return
    }

    if ((payload.action === 'transformReset' || payload.action === 'transformZoomPreset') && tab.viewType !== 'Montage' && !isStackLikeViewType(tab.viewType) && tab.viewType !== '3D' && !isMprLikeViewType(tab.viewType)) {
      return
    }

    if ((payload.action === 'volumePreset' || payload.action === 'surfacePreset' || payload.action === 'render3dMode' || payload.action === 'volumeBlendMode' || payload.action === 'volumeOrientation') && !hasVolumeView(tab)) {
      return
    }

    if (payload.action === 'rotate' && !isStackLikeViewType(tab.viewType) && !isMprLikeViewType(tab.viewType)) {
      return
    }

    if (payload.action === 'pseudocolor' && tab.viewType !== 'Montage' && !isStackLikeViewType(tab.viewType) && !isMprLikeViewType(tab.viewType)) {
      return
    }

    if (payload.action === 'windowPreset' && tab.viewType !== 'Montage' && !isStackLikeViewType(tab.viewType) && !isMprLikeViewType(tab.viewType)) {
      return
    }

    if (payload.action === 'mprMipConfig' && !isMprLikeViewType(tab.viewType)) {
      return
    }

    if ((payload.action === 'mprSegmentation' || payload.action === 'mprSegmentationPanelState') && tab.viewType !== 'MPR') {
      return
    }

    if (payload.action === 'mprCrosshairMode' && !isMprLikeViewType(tab.viewType)) {
      return
    }

    if (payload.action === 'mprCrosshairReset' && !isMprLikeViewType(tab.viewType)) {
      return
    }

    if (payload.action === 'rotate3dReset' && !getRotationResetViewId(tab)) {
      return
    }

    if (payload.action === 'displayOverlay' && tab.viewType !== 'Stack' && tab.viewType !== 'PET' && tab.viewType !== 'Montage' && tab.viewType !== 'PETCTFusion' && tab.viewType !== 'Layout' && tab.viewType !== '3D' && !isMprLikeViewType(tab.viewType)) {
      return
    }

    if ((payload.action === 'clearMeasurements' || payload.action === 'clearMtf' || payload.action === 'clearAnnotations') && !isStackLikeViewType(tab.viewType) && !isMprLikeViewType(tab.viewType) && tab.viewType !== '3D') {
      return
    }

    if (payload.action === 'displayOverlay') {
      const overlay = payload.overlay
      if (overlay !== 'cornerInfo' && overlay !== 'scaleBar' && overlay !== 'pseudocolorBar' && overlay !== 'sliceSlider' && overlay !== 'crosshair' && overlay !== 'volumeOrientationCube') {
        return
      }
      if (overlay === 'pseudocolorBar' && tab.viewType === 'PETCTFusion') {
        return
      }
      if (overlay === 'crosshair' && !isMprLikeViewType(tab.viewType)) {
        return
      }
      if (overlay === 'volumeOrientationCube' && !hasVolumeView(tab)) {
        return
      }

      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key
          ? {
              ...item,
              ...(overlay === 'cornerInfo'
                ? { showCornerInfo: payload.enabled ?? item.showCornerInfo === false }
                : overlay === 'scaleBar'
                  ? { showScaleBar: payload.enabled ?? item.showScaleBar === false }
                  : overlay === 'pseudocolorBar'
                    ? { showPseudocolorBar: payload.enabled ?? item.showPseudocolorBar === false }
                    : overlay === 'sliceSlider'
                      ? { showSliceSlider: payload.enabled ?? item.showSliceSlider === false }
                      : overlay === 'crosshair'
                        ? { showCrosshair: payload.enabled ?? item.showCrosshair === false }
                        : { showVolumeOrientationCube: payload.enabled ?? item.showVolumeOrientationCube === false })
            }
          : item
      )
      return
    }

    if (payload.action === 'fusionManualRegistration') {
      if (tab.viewType !== 'PETCTFusion') {
        return
      }
      handleFusionConfigChange({ manualRegistration: payload.enabled ?? !(tab.fusionManualRegistration === true) })
      return
    }

    if (payload.action === 'fusionRegistrationLoad') {
      if (tab.viewType !== 'PETCTFusion' || !payload.registrationFile) {
        return
      }
      void handleFusionRegistrationLoad(payload.registrationFile)
      return
    }

    if (payload.action === 'fusionRegistrationExported') {
      if (payload.value) markRegistrationSaved(payload.value)
      return
    }
    if (payload.action === 'fusionRegistrationReset' || payload.action === 'fusionRegistrationSave') {
      if (tab.viewType !== 'PETCTFusion') {
        return
      }
      handleFusionConfigChange({ action: payload.action === 'fusionRegistrationReset' ? 'reset' : 'save' })
      return
    }

    if (payload.action === 'fusionPanePseudocolor' && payload.value) {
      if (tab.viewType !== 'PETCTFusion') {
        return
      }
      const match = payload.value.match(/^fusionPanePseudocolor:([^:]+):(.+)$/)
      if (!match) {
        return
      }
      const targets = match[1].split(',').filter(isFusionPaneKey)
      if (targets.length === 0) {
        return
      }
      const presetKey = normalizePseudocolorPresetKey(match[2])
      const viewId = tab.fusionViewIds?.[targets[0]]
        ?? tab.fusionViewIds?.[FUSION_OVERLAY_AXIAL_PANE_KEY]
        ?? Object.values(tab.fusionViewIds ?? {}).find(Boolean)
        ?? ''
      if (viewId) {
        emitViewOperation({
          viewId,
          opType: VIEW_OPERATION_TYPES.pseudocolor,
          pseudocolorPreset: presetKey,
          fusionPseudocolorTargets: targets
        })
      }
      return
    }

    if (payload.action === 'fusionPseudocolor' && payload.value) {
      if (tab.viewType !== 'PETCTFusion') {
        return
      }
      handleFusionConfigChange({ pseudocolorPreset: payload.value.replace(/^fusionPseudocolor:/, '') })
      return
    }

    if (payload.action === 'fusionPetPanePseudocolor' && payload.value) {
      if (tab.viewType !== 'PETCTFusion') {
        return
      }
      handleFusionConfigChange({
        petPanePseudocolorPreset: payload.value.replace(/^fusionPetPanePseudocolor:/, '')
      })
      return
    }

    if (payload.action === 'fusionWindowTarget' && payload.value) {
      if (tab.viewType !== 'PETCTFusion') {
        return
      }
      handleFusionConfigChange({
        windowTarget: payload.value.endsWith(':pet') ? 'pet' : 'ct'
      })
      return
    }

    if (payload.action === 'fusionAlpha' && payload.value) {
      if (tab.viewType !== 'PETCTFusion') {
        return
      }
      const alpha = Number(payload.value.replace(/^fusionAlpha:/, ''))
      if (Number.isFinite(alpha)) {
        handleFusionConfigChange({ alpha })
      }
      return
    }

    if (payload.action === 'fusionAlphaCommit' && payload.value) {
      if (tab.viewType !== 'PETCTFusion') {
        return
      }
      const alpha = Number(payload.value.replace(/^fusionAlphaCommit:/, ''))
      if (Number.isFinite(alpha)) {
        handleFusionConfigChange({ alpha })
        fusionAlphaCommitScheduler.flush()
      }
      return
    }

    if (payload.action === 'fusionPetUnit' && payload.value) {
      if (tab.viewType !== 'PETCTFusion') {
        return
      }
      handleFusionConfigChange({ petUnit: payload.value.replace(/^fusionPetUnit:/, '') })
      return
    }

    if (payload.action === 'fusionPetWindow' && payload.value) {
      if (tab.viewType !== 'PETCTFusion') {
        return
      }
      const [, maxValue] = payload.value.replace(/^fusionPetWindow:/, '').split(':')
      const petWindowMax = Number(maxValue)
      if (Number.isFinite(petWindowMax)) {
        handleFusionConfigChange({ petWindowMin: 0, petWindowMax })
      }
      return
    }

    if (payload.action === 'fusionPetControlWindowMax' && payload.value) {
      if (tab.viewType !== 'PETCTFusion') {
        return
      }
      const value = Number(payload.value.replace(/^fusionPetControlWindowMax:/, ''))
      if (Number.isFinite(value) && value > 0) {
        handleFusionConfigChange({ petControlWindowMax: value })
      }
      return
    }

    if (payload.action === 'fusionPetDisplayReset') {
      if (tab.viewType !== 'PETCTFusion' || tab.pendingFusionPetUnit) {
        return
      }
      const reset = petDisplayReset(tab.petInfo, tab.fusionInfo?.petUnit)
      handleFusionConfigChange({ pseudocolorPreset: DEFAULT_FUSION_PET_PSEUDOCOLOR_PRESET })
      handleFusionConfigChange({
        petPanePseudocolorPreset: normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value)
      })
      handleFusionConfigChange(reset)
      return
    }

    if (payload.action === 'petPseudocolor' && payload.value) {
      if (!['PET', 'MPR', 'Montage', '3D', 'Layout', 'CompareStack'].includes(tab.viewType)) {
        return
      }
      handlePetConfigChange({
        pseudocolorPreset: payload.value.replace(/^petPseudocolor:/, '')
      })
      return
    }

    if (payload.action === 'petUnit' && payload.value) {
      if (!['PET', 'MPR', 'Montage', '3D', 'Layout', 'CompareStack'].includes(tab.viewType)) {
        return
      }
      handlePetConfigChange({ petUnit: payload.value.replace(/^petUnit:/, '') })
      return
    }

    if (payload.action === 'petWindow' && payload.value) {
      if (tab.viewType === 'CompareStack' || tab.viewType === 'Layout') {
        if (!selectedPetPaneViewId(tab, activeViewportKey.value)) return
        const range = petRangeRequest(payload.value)
        if (range?.petWindowMin === 0) handlePetConfigChange(range)
        return
      }
      if ((tab.viewType !== 'PET' && tab.viewType !== 'MPR' && tab.viewType !== 'Montage' && tab.viewType !== '3D') || !tab.petInfo) {
        return
      }
      if ((tab.viewType === 'PET' || tab.viewType === 'MPR') && tab.petInfo.supportsPetWindowCheck) {
        const range = payload.value === 'petWindow:auto' ? petAutoRange(tab.petInfo) : petRangeRequest(payload.value)
        if (range) applyCheckedPetConfig(tab, range)
        return
      }
      const [, maxValue] = payload.value.replace(/^petWindow:/, '').split(':')
      const petWindowMax = Number(maxValue)
      if (Number.isFinite(petWindowMax)) {
        handlePetConfigChange({ petWindowMin: 0, petWindowMax })
      }
      return
    }

    if (payload.action === 'petControlWindowMax' && payload.value) {
      const value = Number(payload.value.replace(/^petControlWindowMax:/, ''))
      if (Number.isFinite(value) && value > 0) {
        handlePetConfigChange({ petControlWindowMax: value })
      }
      return
    }

    if (payload.action === 'petDisplayReset') {
      if ((tab.viewType !== 'PET' && tab.viewType !== 'MPR' && tab.viewType !== 'Montage' && tab.viewType !== '3D') || !tab.petInfo) {
        return
      }
      handlePetConfigChange({
        pseudocolorPreset: normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value),
        ...petDisplayReset(tab.petInfo)
      })
      return
    }

    if (tab.viewType !== 'Montage' && !hasOperableView(tab) && !isMprLikeViewType(tab.viewType)) {
      return
    }

    const activeVolumeViewId = getActiveVolumeViewId(tab)
    if (activeVolumeViewId) {
      clearPendingVolumeConfig(activeVolumeViewId)
      clearPendingSurfaceConfig(activeVolumeViewId)
    }

    if (payload.action === 'reset' || payload.action === 'resetAll') {
      clearActiveMprCrosshairDragLock()
      viewInteractionOperationScheduler.cancel()
    }

    if (payload.action === 'clearMtf' || payload.action === 'resetAll') {
      clearActiveTabMtf()
      if (payload.action === 'clearMtf') {
        const viewId = getActiveViewIdForTab(tab)
        if (!viewId) {
          return
        }
        emitViewOperation({
          viewId,
          opType: VIEW_OPERATION_TYPES.reset,
          subOpType: 'mtf'
        })
        return
      }
    }

    if (payload.action === 'clearAnnotations') {
      clearActiveTabAnnotationOverlays()
      const viewId = getActiveViewIdForTab(tab)
      if (!viewId) {
        return
      }
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.reset,
        subOpType: 'annotations'
      })
      return
    }

    if (payload.action === 'clearMeasurements') {
      clearActiveTabMeasurementOverlays()
      const viewId = getActiveViewIdForTab(tab)
      if (!viewId) {
        return
      }

      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.reset,
        subOpType: 'measurements'
      })
      return
    }

    if (payload.action === 'transformReset') {
      const transformScope = payload.transformScope ?? 'all'
      if (tab.viewType === 'Montage') {
        viewerTabs.value = viewerTabs.value.map((item) =>
          item.key === tab.key
            ? {
                ...item,
                montageTransformState: resetMontageTransform(
                  item.montageTransformState,
                  transformScope
                )
              }
            : item
        )
        return
      }
      // The transport uses transform2d for absolute values. Resolve linked panes
      // by the control the user chose, not by the generic wire operation.
      const scopeOperation = transformScope === 'zoom' ? VIEW_OPERATION_TYPES.zoom
        : transformScope === 'pan' ? VIEW_OPERATION_TYPES.pan : VIEW_OPERATION_TYPES.transform2d
      const targets = resolveOperationTargets(tab, activeViewportKey.value, scopeOperation)
      if (!targets.length) {
        return
      }

      const nextTransformsByViewportKey = new Map<string, ViewTransformInfo>()
      targets.forEach((target) => {
        nextTransformsByViewportKey.set(
          target.viewportKey,
          resetViewTransformByScope(getCurrentViewportTransform(tab, target.viewportKey), transformScope)
        )
      })

      viewInteractionOperationScheduler.cancel()
      clearActiveMprCrosshairDragLock()
      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key
          ? applyTransformPatchToTabTargets(
              item,
              targets,
              DEFAULT_VIEW_TRANSFORM,
              (currentTransform, viewportKey) =>
                nextTransformsByViewportKey.get(viewportKey) ?? resetViewTransformByScope(currentTransform, transformScope)
            )
          : item
      )

      targets.forEach((target) => {
        const nextTransform = nextTransformsByViewportKey.get(target.viewportKey) ?? DEFAULT_VIEW_TRANSFORM
        emitViewOperation({
          viewId: target.viewId,
          ...buildTransformResetPayload(nextTransform, transformScope)
        })
      })
      if (tab.viewType === '4D') {
        views.invalidateFourDMprState(tab.key)
      }
      return
    }

    if (payload.action === 'transformZoomPreset') {
      const requested = Number(payload.transformZoom ?? 1)
      if (!Number.isFinite(requested) || requested <= 0) return
      const targetZoom = (key: string) => {
        const volume = tab.viewType === '3D' || isMprVolumeViewport(tab, key) || isLayoutVolumeViewport(tab, key)
        const basis = volume || tab.viewType === 'Montage' ? 1 : fittedScale(getCurrentViewportTransform(tab, key).fitZoom)
        return boundedZoom(zoomRange(tab.viewType, volume), requested * basis)
      }
      if (tab.viewType === 'Montage') {
        viewerTabs.value = viewerTabs.value.map((item) =>
          item.key === tab.key
            ? {
                ...item,
                montageTransformState: normalizeMontageTransform({
                  ...(item.montageTransformState ?? DEFAULT_MONTAGE_TRANSFORM),
                  zoom: targetZoom(activeViewportKey.value)
                })
              }
            : item
        )
        return
      }
      const targets = resolveOperationTargets(tab, activeViewportKey.value, VIEW_OPERATION_TYPES.zoom)
      if (!targets.length) {
        return
      }

      viewInteractionOperationScheduler.cancel()
      clearActiveMprCrosshairDragLock()
      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key
          ? applyTransformPatchToTabTargets(
              item,
              targets,
              DEFAULT_VIEW_TRANSFORM,
              (currentTransform, key) => ({
                ...normalizeViewTransform(currentTransform),
                zoom: targetZoom(key)
              })
            )
          : item
      )

      targets.forEach((target) => {
        emitViewOperation({
          viewId: target.viewId,
          opType: VIEW_OPERATION_TYPES.transform2d,
          zoom: targetZoom(target.viewportKey)
        })
      })
      if (tab.viewType === '4D') {
        views.invalidateFourDMprState(tab.key)
      }
      return
    }

    if (payload.action === 'mprCrosshairMode') {
      const mode = normalizeMprCrosshairMode(payload.mode ?? payload.value)
      const viewId = getActiveMprOperationViewId(tab)
      const targetViewIds = getMprCrosshairModeTargetViewIds(tab, viewId)
      if (!targetViewIds.length) {
        return
      }

      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key
          ? {
              ...item,
              mprCrosshairMode: mode
            }
          : item
      )
      targetViewIds.forEach((targetViewId) => {
        emitMprCrosshairMode(targetViewId, mode)
      })
      if (tab.viewType === '4D') {
        views.invalidateFourDMprState(tab.key)
      }
      return
    }

    if (payload.action === 'mprCrosshairReset') {
      const viewId = getActiveMprOperationViewId(tab)
      if (!viewId) {
        return
      }
      clearActiveMprCrosshairDragLock()
      viewInteractionOperationScheduler.cancel()
      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key
          ? {
              ...item,
              mprCrosshairMode: 'orthogonal'
            }
          : item
      )
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.reset,
        subOpType: 'mprCrosshair'
      })
      if (tab.viewType === '4D') {
        views.invalidateFourDMprState(tab.key)
      }
      return
    }

    if (payload.action === 'rotate3dReset') {
      const viewId = getRotationResetViewId(tab)
      if (!viewId) {
        return
      }
      viewInteractionOperationScheduler.cancel()
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.reset,
        subOpType: 'rotate3d'
      })
      if (tab.viewType === '4D') {
        views.invalidateFourDMprState(tab.key)
      }
      return
    }

    if (payload.action === 'volumeOrientation' && payload.value) {
      const face = payload.value.toUpperCase()
      if (!isVolumeOrientationFace(face)) {
        return
      }
      const viewportKey = payload.viewportKey ?? activeViewportKey.value
      const viewId = getActiveVolumeViewId(tab, viewportKey)
      if (!viewId) {
        return
      }
      // The request may fail or be superseded. The displayed frame owns its pose.
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.rotate3d,
        subOpType: `orientation:${face}`
      })
      return
    }

    if (payload.action === 'mprMipConfig' && payload.config) {
      const viewId = getActiveMprOperationViewId(tab)
      if (!viewId) {
        return
      }
      const previousConfig = tab.mprMipConfig ?? createDefaultMprMipConfig()
      // An explicit end is also a retry. The previous flag may reflect
      // a dropped disable command while the displayed slab is still active.
      const shouldEmitDisabled = previousConfig.enabled || payload.actionType === DRAG_ACTION_TYPES.end
      const actionType = payload.actionType === DRAG_ACTION_TYPES.move ? DRAG_ACTION_TYPES.move : DRAG_ACTION_TYPES.end

      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key
          ? {
              ...item,
              mprMipConfig: payload.config
            }
          : item
      )

      if (!payload.config.enabled) {
        if (shouldEmitDisabled) {
          viewInteractionOperationScheduler.cancel()
          emitMprMipConfig(tab, viewId, payload.config, DRAG_ACTION_TYPES.end)
        }
        return
      }

      emitMprMipConfig(tab, viewId, payload.config, actionType)
      return
    }

    if (payload.action === 'mprSegmentation' && payload.segmentationConfig) {
      // A local edit would increment clientRevision and hide the conversion
      // response even if the server rejected the edit in the previous unit.
      if (tab.pendingMprPetUnit || segmentationOffline(connectionState.value)) return
      const viewId = getActiveMprOperationViewId(tab)
      if (!viewId) {
        return
      }
      const previousConfig = tab.mprSegmentationConfig ?? createDefaultMprSegmentationConfig()
      const normalizedConfig = normalizeMprSegmentationConfig(payload.segmentationConfig, previousConfig)
      if (previousConfig.supportsDataVersionCheck === true) normalizedConfig.supportsDataVersionCheck = true
      else delete normalizedConfig.supportsDataVersionCheck
      // Only a response for this CT view can authorize a second threshold.
      if (previousConfig.supportsUpperThreshold !== true) delete normalizedConfig.supportsUpperThreshold
      if (payload.segmentationConfig.thresholdRegions?.some(region => region.upperThreshold !== undefined) &&
          (tab.petInfo || !supportsHuInterval(previousConfig) || !supportsHuInterval(normalizedConfig) ||
           normalizedConfig.thresholdRegions.length !== payload.segmentationConfig.thresholdRegions.length)) {
        showStatusToast(locale.value === 'zh-CN' ? '请在已确认 HU 的 CT 影像中设置上限。' :
          'Use a CT volume with confirmed HU to set an upper bound.', 'warning')
        return
      }
      if (normalizedConfig.thresholdRegions.length && tab.petInfo?.petUnit &&
          normalizedConfig.intensityContext?.unit && normalizedConfig.intensityContext.unit !== tab.petInfo.petUnit) return
      if (payload.actionType === 'local' || payload.actionType === 'select' || payload.actionType === 'style') {
        viewerTabs.value = viewerTabs.value.map((item) =>
          item.key === tab.key
            ? {
                ...item,
                mprSegmentationConfig: normalizedConfig,
                mprSegmentationPanelState: deriveMprSegmentationPanelState(normalizedConfig, item.mprSegmentationPanelState)
              }
            : item
        )
        return
      }
      const nextConfig = normalizeMprSegmentationConfig({
        ...normalizedConfig,
        clientRevision: Math.max(previousConfig.clientRevision ?? 0, normalizedConfig.clientRevision ?? 0) + 1
      }, normalizedConfig)
      const shouldEmitDisabled = previousConfig.enabled && !nextConfig.enabled
      const actionType = payload.actionType === DRAG_ACTION_TYPES.move ? DRAG_ACTION_TYPES.move : DRAG_ACTION_TYPES.end
      const target = deliveryVersion(tab, getPresentedMprDataVersion(tab.viewportViewIds))
      if (target === null) {
        showStatusToast(locale.value === 'zh-CN' ? '等待影像显示后再调整分割。' : 'Wait for the image to appear before editing.', 'warning')
        return
      }
      const delivery: SegmentationDelivery | null = target && (nextConfig.enabled || shouldEmitDisabled)
        ? { revision: nextConfig.clientRevision, dataVersion: target, viewId, state: actionType === 'move' ? 'moving' : 'waiting' }
        : null
      const shouldShowSegmentationProgress =
        nextConfig.enabled && nextConfig.thresholdRegions.some((region) => region.enabled)
      const shouldUpdateSegmentationProgress =
        actionType === DRAG_ACTION_TYPES.end

      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key
          ? {
              ...item,
              viewportLoadingProgress: shouldUpdateSegmentationProgress
                ? MPR_VIEWPORT_KEYS.reduce<Partial<Record<MprViewportKey, ViewProgressInfo | null>>>(
                    (progress, viewportKey) => {
                      progress[viewportKey] = shouldShowSegmentationProgress
                        ? {
                            viewId,
                            phase: 'render',
                            progressPercent: null,
                            message: null
                          }
                        : null
                      return progress
                    },
                    {
                      ...(item.viewportLoadingProgress ?? {})
                    }
                  )
                : item.viewportLoadingProgress,
              mprSegmentationConfig: nextConfig,
              mprSegmentationDelivery: delivery,
              mprSegmentationBeforeMove: actionType === DRAG_ACTION_TYPES.move
                ? item.mprSegmentationBeforeMove ?? previousConfig : null,
              mprSegmentationPreviewRevision: actionType === DRAG_ACTION_TYPES.move ? nextConfig.clientRevision : null,
              mprSegmentationPanelState: deriveMprSegmentationPanelState(nextConfig, item.mprSegmentationPanelState)
            }
          : item
      )
      if (actionType === DRAG_ACTION_TYPES.end && shouldShowSegmentationProgress) {
        scheduleMprSegmentationStatsTimeout(tab.key, nextConfig)
      }

      if (!nextConfig.enabled) {
        if (shouldEmitDisabled) {
          viewInteractionOperationScheduler.cancel()
          emitMprSegmentationConfig(viewId, nextConfig, DRAG_ACTION_TYPES.end, delivery)
        }
        return
      }

      emitMprSegmentationConfig(viewId, nextConfig, actionType, delivery)
      return
    }

    if (payload.action === 'mprSegmentationPanelState' && payload.segmentationPanelState) {
      viewerTabs.value = viewerTabs.value.map((item) => {
        if (item.key !== tab.key || item.viewType !== 'MPR') {
          return item
        }
        return {
          ...item,
          mprSegmentationPanelState: normalizeMprSegmentationPanelState(
            payload.segmentationPanelState,
            normalizeMprSegmentationPanelState(item.mprSegmentationPanelState)
          )
        }
      })
      return
    }

    const isActiveVolumeViewport =
      tab.viewType === '3D' ||
      isMprVolumeViewport(tab, activeViewportKey.value) ||
      isLayoutVolumeViewport(tab, activeViewportKey.value)
    if ((payload.action === 'reset' || payload.action === 'resetAll') && isActiveVolumeViewport) {
      const viewId = getActiveVolumeViewId(tab)
      if (!viewId) {
        return
      }
      // Presets, color and scalar ranges are chosen from the source by the
      // renderer. Keep the previous configuration until its replacement arrives.
      if (payload.action === 'resetAll') {
        emitViewOperation({
          viewId,
          opType: VIEW_OPERATION_TYPES.reset,
          subOpType: 'all'
        })
        return
      }
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.reset,
        subOpType: 'view'
      })
      return
    }

    const volume = resolveVolumeTarget(tab, activeViewportKey.value)
    if (payload.action === 'volumeBlendMode' || (payload.action === 'render3dMode' && volume.isPet)) {
      // PET MIP and VR are blend modes within the same volume renderer.
      // The displayed image stays authoritative if rendering fails or is delayed.
      const config = volume.source?.volumeRenderConfig
      if (!activeVolumeViewId || !volume.isPet || !config) return
      const blendMode = payload.value === 'volumeBlendMode:mip' ? 'mip'
        : payload.value === 'volumeBlendMode:composite' || payload.value === 'render3dMode:volume'
          ? 'composite' : null
      if (!blendMode) return
      emitViewOperation({
        viewId: activeVolumeViewId,
        opType: VIEW_OPERATION_TYPES.volumeConfig,
        volumeConfig: { ...config, blendMode }
      })
      return
    }
    if ((volume.isPet || volume.isMr) &&
      (payload.action === 'surfacePreset' || payload.action === 'volumeRenderOptions' ||
       (payload.action === 'render3dMode' && payload.value !== 'render3dMode:volume'))) return

    if (payload.action === 'render3dMode' && payload.value) {
      const viewId = getActiveVolumeViewId(tab)
      if (!viewId) {
        return
      }
      const render3dMode = normalizeRender3DMode(payload.value.replace(/^render3dMode:/, ''))
      setActiveVolumePreprocessProgress(
        render3dMode === 'surface'
          ? (locale.value === 'zh-CN' ? '正在切换到 Surface 渲染...' : 'Switching to Surface rendering...')
          : (locale.value === 'zh-CN' ? '正在切换到 VR 渲染...' : 'Switching to volume rendering...'),
        render3dMode === 'surface' ? 70 : 82
      )

      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.render3dMode,
        render3dMode
      })
      return
    }

    if (payload.action === 'volumePreset' && payload.value) {
      const viewId = getActiveVolumeViewId(tab)
      if (!viewId) {
        return
      }
      const presetKey = normalizeVolumePresetKey(payload.value)
      if (volume.isPet || (volume.isMr && !presetKey.startsWith('mr'))) return
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.volumePreset,
        subOpType: presetKey
      })
      return
    }

    if (payload.action === 'surfacePreset' && payload.value) {
      const viewId = getActiveVolumeViewId(tab)
      if (!viewId) {
        return
      }
      const presetKey = normalizeSurfacePresetKey(payload.value)
      const surfaceConfig = createSurfaceRenderPresetConfig(presetKey)
      setActiveVolumePreprocessProgress(
        locale.value === 'zh-CN' ? '正在应用 Surface 预设...' : 'Applying Surface preset...',
        68
      )

      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.surfaceConfig,
        subOpType: `surfacePreset:${presetKey}`,
        surfaceConfig
      })
      return
    }

    if (payload.action === 'volumeRenderOptions') {
      if (!canRemoveVolumeBed(volume.source, activeViewportKey.value)) return
      const viewId = getActiveVolumeViewId(tab)
      if (!viewId) {
        return
      }
      const previousOptions = normalizeVolumeRenderOptions(volume.source?.volumeRenderOptions, createDefaultVolumeRenderOptions())
      const nextOptions: VolumeRenderOptions = {
        ...previousOptions,
        removeBed: payload.enabled ?? !previousOptions.removeBed
      }

      setActiveVolumePreprocessProgress(
        nextOptions.removeBed
          ? (locale.value === 'zh-CN' ? '正在过滤床板...' : 'Filtering the patient table...')
          : (locale.value === 'zh-CN' ? '正在恢复床板显示...' : 'Restoring the patient table...'),
        72
      )

      void sendCheckedVolumeSetting({
        viewId,
        opType: VIEW_OPERATION_TYPES.volumeRenderOptions,
        volumeRenderOptions: { removeBed: nextOptions.removeBed, clip: nextOptions.clip }
      })
      return
    }

    if (payload.action === 'volumeClipReset') {
      const viewId = getActiveVolumeViewId(tab)
      if (!viewId) {
        return
      }
      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key
          ? {
              ...item,
              volumeRenderOptions: normalizeVolumeRenderOptions({
                ...(item.volumeRenderOptions ?? createDefaultVolumeRenderOptions()),
                clip: null
              })
            }
          : item
      )

      setActiveVolumePreprocessProgress(
        locale.value === 'zh-CN' ? '正在重置 3D 裁剪...' : 'Resetting 3D crop...',
        76
      )

      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.volumeClip,
        subOpType: 'reset'
      })
      return
    }

    if (payload.action === 'rotate' && payload.value) {
      const currentTransform = getCurrentViewportTransform(tab, activeViewportKey.value)
      let nextTransform: ViewTransformInfo = currentTransform

      if (payload.value === 'rotate:cw90') {
        nextTransform = {
          ...currentTransform,
          rotationDegrees: normalizeQuarterTurnRotation(currentTransform.rotationDegrees + 90)
        }
      } else if (payload.value === 'rotate:ccw90') {
        nextTransform = {
          ...currentTransform,
          rotationDegrees: normalizeQuarterTurnRotation(currentTransform.rotationDegrees - 90)
        }
      } else if (payload.value === 'rotate:mirror-h') {
        nextTransform = {
          ...currentTransform,
          horFlip: !currentTransform.horFlip
        }
      } else if (payload.value === 'rotate:mirror-v') {
        nextTransform = {
          ...currentTransform,
          verFlip: !currentTransform.verFlip
        }
      } else if (payload.value === 'rotate:reset') {
        nextTransform = {
          ...currentTransform,
          rotationDegrees: 0,
          horFlip: false,
          verFlip: false
        }
      } else {
        return
      }

      const targets = resolveOperationTargets(tab, activeViewportKey.value, VIEW_OPERATION_TYPES.transform2d)
      if (!targets.length) {
        return
      }

      viewerTabs.value = viewerTabs.value.map((item) => {
        if (item.key !== tab.key) {
          return item
        }
        return applyTransformToTabTargets(item, targets, nextTransform)
      })

      targets.forEach((target) => {
        emitViewOperation({
          viewId: target.viewId,
          opType: VIEW_OPERATION_TYPES.transform2d,
          rotationDegrees: nextTransform.rotationDegrees,
          hor_flip: nextTransform.horFlip,
          ver_flip: nextTransform.verFlip
        })
      })
      return
    }

    if (payload.action === 'pseudocolor' && payload.value) {
      const presetKey = normalizePseudocolorPresetKey(payload.value)
      const { petInfo, isPet } = resolveViewportPetTarget(tab, activeViewportKey.value)
      if (petInfo) {
        handlePetConfigChange({ pseudocolorPreset: presetKey })
        return
      }
      if (tab.viewType === 'Montage') {
        viewerTabs.value = viewerTabs.value.map((item) =>
          item.key === tab.key && item.viewType === 'Montage'
            ? commitMontagePseudocolor(item, presetKey)
            : item
        )
        return
      }
      const targets = tab.viewType === 'MPR'
        ? MPR_VIEWPORT_KEYS.flatMap((viewportKey) => {
            const viewId = tab.viewportViewIds?.[viewportKey]
            return viewId
              ? [{ viewId, viewportKey, kind: 'mpr' as const }]
              : []
          })
        : resolveOperationTargets(tab, activeViewportKey.value, VIEW_OPERATION_TYPES.pseudocolor)
      if (!targets.length) {
        return
      }

      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key ? applyPseudocolorToTabTargets(item, targets, presetKey) : item
      )

      targets.forEach((target) => {
        emitViewOperation({
          viewId: target.viewId,
          opType: isPet ? VIEW_OPERATION_TYPES.petConfig : VIEW_OPERATION_TYPES.pseudocolor,
          pseudocolorPreset: presetKey
        })
      })
      return
    }

    if (payload.action === 'windowPreset' && payload.value) {
      const values = parseWindowPresetValue(payload.value)
      if (!values) return
      const { ww, wl } = values
      if (tab.viewType === 'Montage') {
        const nextWindowInfo = payload.restoreSourceWindow && tab.initialWindowInfo?.sourceVoiLut
          ? tab.initialWindowInfo : { ww, wl }
        viewerTabs.value = viewerTabs.value.map((item) =>
          item.key === tab.key && item.viewType === 'Montage'
            ? commitMontageWindowInfo(item, nextWindowInfo, { seedInitial: false })
            : item
        )
        return
      }
      const viewId = getActiveViewIdForTab(tab)
      if (!viewId) {
        return
      }

      const targets = resolveOperationTargets(tab, activeViewportKey.value, VIEW_OPERATION_TYPES.window, payload.restoreSourceWindow)
      if (!targets.length) warnWindowChanged()
      targets.forEach((target) => {
        const guard = windowGuard(target)
        const original = payload.restoreSourceWindow ? target.window?.initial : null
        if (payload.restoreSourceWindow && applyLocalSliceOperation({
          viewId: target.viewId, opType: 'reset', subOpType: 'window', ...guard
        }, warnWindowChanged)) return
        emitViewOperation({
          viewId: target.viewId,
          opType: VIEW_OPERATION_TYPES.window,
          ...guard,
          ...(payload.restoreSourceWindow ? { subOpType: 'restoreSourceWindow' } : {}),
          ww: original?.ww ?? ww,
          wl: original?.wl ?? wl
        })
      })
      return
    }

    if (payload.action === 'reset' || payload.action === 'resetAll') {
      if (tab.viewType === 'Montage') {
        viewerTabs.value = viewerTabs.value.map((item) =>
          item.key === tab.key && item.viewType === 'Montage'
            ? resetMontageDisplayState(item)
            : item
        )
        return
      }
      if (isMprLikeViewType(tab.viewType)) {
        const viewportKey = activeViewportKey.value as MprViewportKey
        const mprResetTargetViewIds = resolveMprResetOperationViewIds(tab, viewportKey)
        const viewId = mprResetTargetViewIds[0] ?? ''
        if (!viewId) {
          return
        }
        const petResetPreset = tab.petInfo
          ? normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value)
          : null
        const petResetUnit = tab.petInfo
          ? (['SUVbw', 'SUL', 'SUVbsa', 'kBqml', 'source']
              .find((unit) => tab.petInfo?.unitOptions?.some((option) => option.unit === unit && option.available))
            ?? tab.petInfo.petUnit
            ?? 'source')
          : null
        const petResetWindowMin = tab.petInfo?.autoWindowMin ?? DEFAULT_FUSION_PET_WINDOW_MIN
        const petResetWindowMax = tab.petInfo?.autoWindowMax ?? DEFAULT_FUSION_PET_WINDOW_MAX
        viewInteractionOperationScheduler.cancel()

        viewerTabs.value = viewerTabs.value.map((item) => {
          if (item.key !== tab.key) {
            return item
          }

          return {
            ...item,
            mprCursor: item.mprCursor ?? null,
            mprFrame: item.mprFrame ?? null,
            mprMipConfig: createDefaultMprMipConfig(),
            mprSegmentationConfig: createDefaultMprSegmentationConfig(),
            mprSegmentationPanelState: createDefaultMprSegmentationPanelState(),
            mprCrosshairMode: 'orthogonal',
            pseudocolorPreset: item.petInfo
              ? (petResetPreset ?? normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value))
              : normalizePseudocolorPresetKey(defaultCtPseudocolorKey.value),
            petInfo: item.petInfo
              ? {
                  ...item.petInfo,
                  pseudocolorPreset: petResetPreset ?? normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value),
                  ...(petResetUnit ? { petUnit: petResetUnit } : {}),
                  petWindowMin: petResetWindowMin,
                  petWindowMax: petResetWindowMax
                }
              : item.petInfo,
            viewportCrosshairs: item.viewportCrosshairs ?? createEmptyMprCrosshairs(),
            viewportScaleBars: item.viewportScaleBars ?? createEmptyMprScaleBars(),
            viewportOrientations: item.viewportOrientations ?? createEmptyMprOrientations(),
            viewportTransformStates: item.viewportTransformStates ?? {
              'mpr-ax': DEFAULT_VIEW_TRANSFORM,
              'mpr-cor': DEFAULT_VIEW_TRANSFORM,
              'mpr-sag': DEFAULT_VIEW_TRANSFORM
            },
            viewportPseudocolorPresets: {
              'mpr-ax': item.petInfo
                ? normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value)
                : normalizePseudocolorPresetKey(defaultCtPseudocolorKey.value),
              'mpr-cor': item.petInfo
                ? normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value)
                : normalizePseudocolorPresetKey(defaultCtPseudocolorKey.value),
              'mpr-sag': item.petInfo
                ? normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value)
                : normalizePseudocolorPresetKey(defaultCtPseudocolorKey.value)
            }
          }
        })
        if (tab.viewType === '4D') {
          views.invalidateFourDMprState(tab.key)
        }

        mprResetTargetViewIds.forEach((targetViewId) => {
          emitViewOperation({
            viewId: targetViewId,
            opType: VIEW_OPERATION_TYPES.reset,
            subOpType: payload.action === 'resetAll' ? 'all' : 'view',
            ...(tab.viewType === 'MPR' && tab.petInfo && petResetPreset
              ? {
                  pseudocolorPreset: petResetPreset,
                  ...(petResetUnit ? { petUnit: petResetUnit } : {}),
                  petWindowMin: petResetWindowMin,
                  petWindowMax: petResetWindowMax
                }
              : {})
          })
        })
        return
      }

      const targets = resolveOperationTargets(tab, activeViewportKey.value, VIEW_OPERATION_TYPES.reset)
      if (!targets.length) {
        return
      }

      const standalonePetResetPreset = tab.viewType === 'PET'
        ? normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value)
        : null

      viewerTabs.value = viewerTabs.value.map((item) => {
        if (item.key !== tab.key) {
          return item
        }
        const resetItem = {
          ...resetTabViewStateTargets(item, targets, DEFAULT_VIEW_TRANSFORM),
          ...(item.viewType === 'Montage'
            ? { montageTransformState: DEFAULT_MONTAGE_TRANSFORM }
            : {})
        }
        if (!standalonePetResetPreset || item.viewType !== 'PET') {
          return resetItem
        }
        return {
          ...resetItem,
          pseudocolorPreset: standalonePetResetPreset,
          petInfo: item.petInfo
            ? {
                ...item.petInfo,
                pseudocolorPreset: standalonePetResetPreset
              }
            : item.petInfo
        }
      })

      targets.forEach((target) => {
        emitViewOperation({
          viewId: target.viewId,
          opType: VIEW_OPERATION_TYPES.reset,
          subOpType: payload.action === 'resetAll' ? 'all' : 'view',
          ...(standalonePetResetPreset
            ? { pseudocolorPreset: standalonePetResetPreset }
            : {})
        })
      })
      return
    }

    if (isMprLikeViewType(tab.viewType)) {
      const viewportKey = activeViewportKey.value as MprViewportKey
      const mprResetTargetViewIds = resolveMprResetOperationViewIds(tab, viewportKey)
      const viewId = mprResetTargetViewIds[0] ?? ''
      if (!viewId) {
        return
      }
      const petResetPreset = tab.petInfo
        ? normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value)
        : null
      const petResetUnit = tab.petInfo
        ? (['SUVbw', 'SUL', 'SUVbsa', 'kBqml', 'source']
            .find((unit) => tab.petInfo?.unitOptions?.some((option) => option.unit === unit && option.available))
          ?? tab.petInfo.petUnit
          ?? 'source')
        : null
      const petResetWindowMin = tab.petInfo?.autoWindowMin ?? DEFAULT_FUSION_PET_WINDOW_MIN
      const petResetWindowMax = tab.petInfo?.autoWindowMax ?? DEFAULT_FUSION_PET_WINDOW_MAX
      viewInteractionOperationScheduler.cancel()

      viewerTabs.value = viewerTabs.value.map((item) => {
        if (item.key !== tab.key) {
          return item
        }

        return {
          ...item,
          mprCursor: item.mprCursor ?? null,
          mprFrame: item.mprFrame ?? null,
          mprMipConfig: createDefaultMprMipConfig(),
          mprSegmentationConfig: createDefaultMprSegmentationConfig(),
          mprSegmentationPanelState: createDefaultMprSegmentationPanelState(),
          pseudocolorPreset: item.petInfo
            ? (petResetPreset ?? normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value))
            : normalizePseudocolorPresetKey(defaultCtPseudocolorKey.value),
          petInfo: item.petInfo
            ? {
                ...item.petInfo,
                pseudocolorPreset: petResetPreset ?? normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value),
                ...(petResetUnit ? { petUnit: petResetUnit } : {}),
                petWindowMin: petResetWindowMin,
                petWindowMax: petResetWindowMax
              }
            : item.petInfo,
          viewportCrosshairs: item.viewportCrosshairs ?? createEmptyMprCrosshairs(),
          viewportScaleBars: item.viewportScaleBars ?? createEmptyMprScaleBars(),
          viewportOrientations: item.viewportOrientations ?? createEmptyMprOrientations(),
          viewportTransformStates: item.viewportTransformStates ?? {
            'mpr-ax': DEFAULT_VIEW_TRANSFORM,
            'mpr-cor': DEFAULT_VIEW_TRANSFORM,
            'mpr-sag': DEFAULT_VIEW_TRANSFORM
          },
          viewportPseudocolorPresets: {
            'mpr-ax': item.petInfo
              ? normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value)
              : normalizePseudocolorPresetKey(defaultCtPseudocolorKey.value),
            'mpr-cor': item.petInfo
              ? normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value)
              : normalizePseudocolorPresetKey(defaultCtPseudocolorKey.value),
            'mpr-sag': item.petInfo
              ? normalizePseudocolorPresetKey(defaultPetPseudocolorKey.value)
              : normalizePseudocolorPresetKey(defaultCtPseudocolorKey.value)
          }
        }
      })

      mprResetTargetViewIds.forEach((targetViewId) => {
        emitViewOperation({
          viewId: targetViewId,
          opType: VIEW_OPERATION_TYPES.reset,
          ...(tab.viewType === 'MPR' && tab.petInfo && petResetPreset
            ? {
                pseudocolorPreset: petResetPreset,
                ...(petResetUnit ? { petUnit: petResetUnit } : {}),
                petWindowMin: petResetWindowMin,
                petWindowMax: petResetWindowMax
              }
            : {})
        })
      })
      return
    }
  }

  function handleVolumeConfigChange(config: VolumeRenderConfig, sourceViewId?: string | null): void {
    const tab = activeTab.value
    const viewId = tab ? getActiveVolumeViewId(tab) : ''
    if (volumeDisconnected() || !tab || !viewId || (sourceViewId !== undefined && sourceViewId !== viewId)) {
      return
    }

    const { isPet, isMr } = resolveVolumeTarget(tab, activeViewportKey.value)
    const normalizedConfig = normalizeVolumeRenderConfig(config, config.preset)
    if (isPet || (isMr && !normalizedConfig.preset.startsWith('mr'))) return
    viewerTabs.value = viewerTabs.value.map((item) =>
      item.key === tab.key
        ? {
            ...item,
            volumePreset: `volumePreset:${normalizedConfig.preset}`,
            volumeRenderConfig: normalizedConfig
          }
        : item
    )

    scheduleVolumeConfigEmit(viewId, normalizedConfig)
  }

  function handleSurfaceConfigChange(config: SurfaceRenderConfig, sourceViewId?: string | null): void {
    const tab = activeTab.value
    const viewId = tab ? getActiveVolumeViewId(tab) : ''
    if (volumeDisconnected() || !tab || !viewId || (sourceViewId !== undefined && sourceViewId !== viewId)) {
      return
    }

    const { isPet, isMr, source } = resolveVolumeTarget(tab, activeViewportKey.value)
    if (isPet || isMr || !validSurfaceThreshold(config.isoValue)) return
    if (sourceViewId && (source?.render3dMode !== 'surface' || source.surfaceRenderConfig?.preset !== config.preset)) return
    const normalizedConfig = normalizeSurfaceRenderConfig(config, config.preset)
    const previous = source?.surfaceRenderConfig
    // Thresholds in source units can only be validated against the actual
    // volume. A blur or Enter commits one value, then waits for fresh pixels.
    if (previous && previous.isoValue !== normalizedConfig.isoValue &&
        (source?.volumeValueUnit !== 'HU' || needsSourceThresholdInput(previous.isoValue) ||
        needsSourceThresholdInput(normalizedConfig.isoValue))) {
      clearPendingSurfaceConfig(viewId)
      void sendCheckedVolumeSetting({
        viewId,
        opType: VIEW_OPERATION_TYPES.surfaceConfig,
        surfaceConfig: normalizedConfig
      })
      return
    }
    viewerTabs.value = viewerTabs.value.map((item) =>
      item.key === tab.key
        ? {
            ...item,
            render3dMode: 'surface',
            surfaceRenderConfig: normalizedConfig
          }
        : item
    )

    scheduleSurfaceConfigEmit(viewId, normalizedConfig)
  }

  function handleVolumeClip(payload: ClipStroke | { viewportKey: string; mode: 'reset' }): void {
    const tab = activeTab.value
    const viewId = tab ? getActiveVolumeViewId(tab, payload.viewportKey) : ''
    if (!tab || !viewId) return
    if (payload.mode === 'reset') {
      emitViewOperation({ viewId, opType: VIEW_OPERATION_TYPES.volumeClip, subOpType: 'reset', viewportKey: payload.viewportKey })
      return
    }

    const current = clipOrigin(tab, payload.viewportKey)
    const token = checkedClipToken(payload.origin, current)
    const zh = locale.value === 'zh-CN'
    if (!token || viewId !== current?.viewId) {
      if (current && payload.origin && !current.token && !payload.origin.token) {
        showStatusToast(zh
          ? '当前图像没有裁剪校验信息。请等待清晰帧，若仍不可用请升级服务器。'
          : 'This image lacks camera verification. Wait for the final frame or update the server before clipping.', 'warning')
      } else {
        showStatusToast(zh
          ? '画面已变化，未执行裁剪。请等画面稳定后重新勾画。'
          : 'The image changed. The cut was cancelled. Wait for the image to settle and draw again.', 'warning')
      }
      return
    }
    const points = payload.points.map(({ x, y }) => ({
      x: Math.max(0, Math.min(1, Number(x))),
      y: Math.max(0, Math.min(1, Number(y)))
    }))
    if (points.length < 3 || points.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y))) return

    // Only an updated frame confirms the clip state. A rejected or delayed
    // acknowledgement must not replace the previous visible selection.
    setActiveVolumePreprocessProgress(zh ? '正在应用 3D 裁剪...' : 'Applying 3D crop...', 78)
    void sendCheckedVolumeSetting({
      viewId, opType: VIEW_OPERATION_TYPES.volumeClip, subOpType: payload.mode, points,
      volumeClipToken: token, viewportKey: payload.viewportKey
    })
  }

  function handleCompareSyncChange(payload: { tabKey: string; key: CompareSyncSettingKey; value: boolean }): void {
    if (payload.key === 'scroll') compareNavigation.forget(payload.tabKey)
    viewerTabs.value = viewerTabs.value.map((item) =>
      item.key === payload.tabKey ? withViewSyncValue(item, payload.key, payload.value) : item
    )
  }

  async function handleViewportLayoutChange(payload: { layoutKey?: MprLayoutKey | null } = {}): Promise<void> {
    const epoch = workspaceEpoch.value
    const tab = activeTab.value
    if (!tab || isViewLoading.value) {
      return
    }

    await ensureBackendConnection()
    if (workspaceEpoch.value !== epoch) return
    if (tab.viewType === 'MPR' && payload.layoutKey === 'mpr-3d') {
      await views.ensureMprVolumeView(tab.key)
    }
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
    if (workspaceEpoch.value === epoch) await views.renderTabInBackground(tab.key, true)
  }

  function setActiveViewportKey(viewportKey: string): void {
    activeViewportKey.value = viewportKey
    const tab = activeTab.value
    if (tab?.viewType === 'CompareStack' && isCompareStackPaneKey(viewportKey)) {
      const nextPetInfo = tab.comparePetInfos?.[viewportKey] ?? null
      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key ? { ...item, petInfo: nextPetInfo } : item
      )
    } else if (tab?.viewType === 'Layout') {
      const nextPetInfo = tab.layoutSlots?.find((slot) => slot.id === viewportKey)?.petInfo ?? null
      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key ? { ...item, petInfo: nextPetInfo } : item
      )
    }
  }

  function getMprOperationContext(viewportKey: string): {
    tab: ViewerTabItem
    viewId: string
    viewportKey: MprViewportKey
  } | null {
    const tab = activeTab.value
    if (!tab || !isMprLikeViewType(tab.viewType) || !isMprViewportKey(viewportKey) || isFourDPlaybackLocked(tab)) {
      return null
    }

    const viewId = tab.viewportViewIds?.[viewportKey] ?? ''
    if (!viewId) {
      return null
    }

    return {
      tab,
      viewId,
      viewportKey
    }
  }

  function getFourDSharedMprViewIds(tab: ViewerTabItem, viewportKey: MprViewportKey, fallbackViewId: string): string[] {
    const viewIds = [
      fallbackViewId,
      ...Object.values(tab.fourDPhaseViewIds ?? {}).map((phaseViewIds) => phaseViewIds?.[viewportKey] ?? '')
    ]
    return Array.from(new Set(viewIds.filter(Boolean)))
  }

  function emitScheduledViewOperation(payload: ViewOperationPayload): void {
    // Local display frames have no backend feedback to release the socket queue.
    if (payload.opType !== VIEW_OPERATION_TYPES.reset && applyLocalSliceOperation(payload)) return
    if (
      payload.opType === VIEW_OPERATION_TYPES.window &&
      (
        payload.actionType === DRAG_ACTION_TYPES.start ||
        payload.actionType === DRAG_ACTION_TYPES.move ||
        payload.actionType === DRAG_ACTION_TYPES.end
      )
    ) {
      emitViewOperation(payload)
      return
    }
    viewInteractionOperationScheduler.emit(payload.viewId, payload)
  }

  function emitMprViewOperation(
    viewportKey: string,
    payload: ViewOperationInput,
    onFourDScrollRejected?: () => void
  ): void {
    const context = getMprOperationContext(viewportKey)
    if (!context) {
      return
    }

    const viewIds =
      context.tab.viewType === '4D' && FOUR_D_SHARED_MPR_OPERATION_TYPES.has(payload.opType)
        ? getFourDSharedMprViewIds(context.tab, context.viewportKey, context.viewId)
        : [context.viewId]

    if (context.tab.viewType === '4D' && payload.opType === VIEW_OPERATION_TYPES.scroll) {
      views.invalidateFourDMprState(context.tab.key)
    }
    viewIds.forEach((viewId) => {
      const operation = { ...payload, viewId }
      // 4D has a separate phase cache: the requested phase can differ from the
      // visible one. Only ordinary MPR binds a scroll to a single sampling group.
      if (context.tab.viewType === 'MPR' && payload.opType === VIEW_OPERATION_TYPES.scroll) {
        const receipt = slabReadings.scroll(context.tab, context.viewportKey)
        if (!receipt) return
        samplingReceipts.set(operation, receipt)
      } else if (onFourDScrollRejected && context.tab.viewType === '4D' && viewId === context.viewId) {
        // Only the active phase owns this range. Keep the callback local and
        // let the phase cache publish successful frames as usual.
        samplingReceipts.set(operation, revision => {
          if (revision === false) onFourDScrollRejected()
        })
      }
      emitScheduledViewOperation(operation)
    })
  }

  function drawingWarning(reason: 'upgrade' | 'changed' | 'unconfirmed'): void {
    const messages = {
      upgrade: ['此服务器无法核对当前影像。请升级服务器后再测量或标注。', 'Update the server to verify the displayed image before measuring or annotating.'],
      changed: ['画面已变化，未保存此次操作。请等影像稳定后重新操作。', 'The image changed. Nothing was saved. Wait for it to settle and try again.'],
      unconfirmed: ['未收到保存确认。请先核对影像和结果，避免重复提交。', 'Save not confirmed. Check the image and results before trying again.']
    } as const
    showStatusToast(messages[reason][locale.value === 'zh-CN' ? 0 : 1], 'warning')
  }

  provide(DRAWING_WARNING, drawingWarning)

  function checkedFrameId(viewId: string, viewportKey: string): string | null {
    const frame = getDrawingFrameIdentity(viewId, viewportKey)
    if (frame?.mode !== 'remote' || !frame.frameId?.trim() || !frame.dataVersion?.trim()) {
      drawingWarning('changed')
      return null
    }
    if (frame.supportsFrameCheck !== true) {
      drawingWarning('upgrade')
      return null
    }
    return frame.frameId
  }

  // Only a confirmed image update owns persistent remote overlays.
  // Local scalar layers retain their own navigation and edit contracts.
  function routeRemoteDrawing(tab: ViewerTabItem, viewportKey: string, operation: ViewOperationInput, onUnconfirmed?: () => void): boolean {
    const viewId = getActiveViewIdForTab(tab, viewportKey)
    if (!viewId) {
      if (onUnconfirmed) queueMicrotask(onUnconfirmed)
      return true
    }
    const discard = () => {
      if (operation.annotationId) rejectAnnotationEdit(viewId, viewportKey, operation.annotationId)
    }
    if (slabReadings.pending(viewId) != null || fusionReadings.pending(viewId)) {
      discard()
      if (onUnconfirmed) queueMicrotask(onUnconfirmed)
      return true
    }
    const numeric = getSliceViewport(viewId)
    if (numeric) {
      if (operation.opType === 'annotation') {
        const shown = getDrawingFrameIdentity(viewId, viewportKey)
        if (shown?.mode !== 'numeric' || shown.frameId !== numeric.frame.header.frameId ||
            shown.dataVersion !== numeric.frame.header.dataVersion ||
            (numeric.requestedIndex != null && numeric.requestedIndex !== numeric.frame.header.metadata.slice_info?.current)) {
          discard()
          drawingWarning('changed')
          return true
        }
      }
      return false
    }
    const expected = checkedFrameId(viewId, viewportKey)
    if (!expected) {
      discard()
      // Allow the synchronous pointer-up handler to finish selecting its draft.
      if (onUnconfirmed) queueMicrotask(onUnconfirmed)
      return true
    }
    const editing = operation.actionType === 'end' || operation.actionType === 'delete'
    const samePane = () => activeTab.value?.key === tab.key && getActiveViewIdForTab(activeTab.value, viewportKey) === viewId
    const refuse = (status: 'changed' | 'unconfirmed') => {
      if (!editing) return
      onUnconfirmed?.()
      if (samePane()) {
        discard()
        drawingWarning(status)
      }
    }
    void emitCheckedDrawing({ ...operation, viewId }, expected).then(
      status => { if (status !== 'accepted') refuse(status) },
      () => refuse('unconfirmed')
    )
    return true
  }

  function emitMeasurementOperation(payload: {
    freeformMode?: 'smooth' | 'polygon'
    viewportKey: string
    toolType: MeasurementToolType
    phase: 'start' | 'move' | 'end'
    points: MeasurementDraftPoint[]
    measurementId?: string
    scope?: DrawingScope
    sliceIndex?: number | null
  }, onUnconfirmed?: () => void): void {
    const tab = activeTab.value
    if (!tab || isFourDPlaybackLocked(tab) || (!isStackLikeViewType(tab.viewType) && !isMprLikeViewType(tab.viewType)) || !payload.points.length) {
      if (onUnconfirmed) queueMicrotask(onUnconfirmed)
      return
    }

    const operationPayload: ViewOperationInput = {
      opType: VIEW_OPERATION_TYPES.measurement,
      ...(payload.freeformMode ? {freeformMode:payload.freeformMode} : {}),
      measurementId: payload.measurementId,
      subOpType: payload.toolType,
      actionType: payload.phase,
      viewportKey: payload.viewportKey,
      points: payload.points,
      scope: payload.scope ?? 'image',
      sliceIndex: payload.sliceIndex ?? resolveCurrentSliceIndex(tab, payload.viewportKey)
    }

    if (routeRemoteDrawing(tab, payload.viewportKey, operationPayload, onUnconfirmed)) return
    if (isMprLikeViewType(tab.viewType)) {
      emitMprViewOperation(payload.viewportKey, operationPayload)
      return
    }

    const viewId = getActiveViewIdForTab(tab, payload.viewportKey)
    if (!viewId) {
      return
    }

    emitViewOperation({
      viewId,
      ...operationPayload
    })
  }

  function emitAnnotationOperation(payload: {
    viewportKey: string
    annotationId?: string
    actionType: 'end' | 'delete'
    toolType?: string
    points?: MeasurementDraftPoint[]
    text?: string
    color?: string
    size?: string
    scope?: DrawingScope
    sliceIndex?: number | null
  }): void {
    const tab = activeTab.value
    if (!tab || isFourDPlaybackLocked(tab) || (!isStackLikeViewType(tab.viewType) && !isMprLikeViewType(tab.viewType))) {
      return
    }

    if (payload.actionType !== 'delete' && !payload.points?.length) {
      return
    }

    const operationPayload: ViewOperationInput = {
      opType: VIEW_OPERATION_TYPES.annotation,
      annotationId: payload.annotationId,
      subOpType: payload.toolType ?? 'arrow',
      toolType: payload.toolType ?? 'arrow',
      actionType: payload.actionType,
      viewportKey: payload.viewportKey,
      points: payload.points,
      text: payload.text,
      color: payload.color,
      size: payload.size,
      scope: payload.scope ?? 'image',
      sliceIndex: payload.sliceIndex ?? resolveCurrentSliceIndex(tab, payload.viewportKey)
    }
    if ((tab.viewType === 'Stack' || tab.viewType === 'PET') && payload.actionType === 'end' && !getSliceViewport(tab.viewId)) {
      stackStaging.noteAnnotation(tab.viewId)
    }

    if (routeRemoteDrawing(tab, payload.viewportKey, operationPayload)) return
    if (isMprLikeViewType(tab.viewType)) {
      emitMprViewOperation(payload.viewportKey, operationPayload)
      return
    }

    const viewId = getActiveViewIdForTab(tab, payload.viewportKey)
    if (!viewId) {
      return
    }

    emitViewOperation({
      viewId,
      ...operationPayload
    })
  }

  function resolveViewIdForViewport(viewportKey: string): string | null {
    const tab = activeTab.value
    if (!tab) {
      return null
    }

    if (isMprLikeViewType(tab.viewType)) {
      if (!isMprViewportKey(viewportKey)) {
        return null
      }
      return tab.viewportViewIds?.[viewportKey] ?? null
    }

    if (tab.viewType === 'CompareStack') {
      return tab.compareViewIds?.[resolveComparePaneKey(viewportKey)] ?? null
    }

    if (tab.viewType === 'Layout') {
      return resolveViewIdForTabViewport(tab, viewportKey) || null
    }

    if (tab.viewType !== 'Stack' && tab.viewType !== 'PET') {
      return null
    }

    return tab.viewId || null
  }

  function updateActiveTabMtfState(updater: (current: ViewerTabItem) => ViewerTabItem): void {
    const tab = activeTab.value
    if (!tab) {
      return
    }

    viewerTabs.value = viewerTabs.value.map((item) => (item.key === tab.key ? updater(item) : item))
  }

  function updateTabMtfState(tabKey: string, updater: (current: ViewerTabItem) => ViewerTabItem): void {
    viewerTabs.value = viewerTabs.value.map((item) => (item.key === tabKey ? updater(item) : item))
  }

  function findMtfItem(item: ViewerTabItem, mtfId?: string | null): ViewerMtfItem | null {
    if (!mtfId) {
      return null
    }

    return item.mtfState?.items.find((candidate) => candidate.mtfId === mtfId) ?? null
  }

  function updateMtfItemCollection(
    item: ViewerTabItem,
    nextMtfItem: ViewerMtfItem,
    options: {
      remove?: boolean
      selectMtfId?: string | null
    } = {}
  ): ViewerTabItem {
    const previousItems = item.mtfState?.items ?? []
    const nextItems = options.remove
      ? previousItems.filter((candidate) => candidate.mtfId !== nextMtfItem.mtfId)
      : (() => {
          const index = previousItems.findIndex((candidate) => candidate.mtfId === nextMtfItem.mtfId)
          if (index === -1) {
            return [...previousItems, nextMtfItem]
          }

          return previousItems.map((candidate, currentIndex) => (currentIndex === index ? nextMtfItem : candidate))
        })()

    if (!nextItems.length) {
      return {
        ...item,
        mtfState: null
      }
    }

    const fallbackSelectedId =
      item.mtfState?.selectedMtfId && nextItems.some((candidate) => candidate.mtfId === item.mtfState?.selectedMtfId)
        ? item.mtfState.selectedMtfId
        : nextItems[nextItems.length - 1]?.mtfId ?? null
    const selectedMtfId =
      options.selectMtfId === undefined
        ? fallbackSelectedId
        : options.selectMtfId && nextItems.some((candidate) => candidate.mtfId === options.selectMtfId)
          ? options.selectMtfId
          : fallbackSelectedId

    return {
      ...item,
      mtfState: {
        items: nextItems,
        selectedMtfId
      }
    }
  }

  async function handleMtfCommit(payload: MtfCommitPayload): Promise<void> {
    const tab = activeTab.value
    if (!tab || isFourDPlaybackLocked(tab) || (tab.viewType !== 'Stack' && tab.viewType !== 'PET')) {
      return
    }

    const viewId = resolveViewIdForViewport(payload.viewportKey)
    if (!viewId) {
      return
    }

    const mtfId = payload.mtfId ?? generateMtfId()
    const tabKey = tab.key
    const analysisKey = `${tabKey}:${mtfId}`
    const nextSelectedMtfId = mtfId
    const sliceIndex = payload.sourceSliceIndex ?? resolveCurrentSliceIndex(tab, payload.viewportKey)
    const plane = tab.mtfPlane
    const analysisMethod = payload.analysisMethod ?? findMtfItem(tab, mtfId)?.analysisMethod ?? (plane ? 'direct_fft' : undefined)
    const numeric = getSliceViewport(viewId)
    if (sliceIndex == null || (numeric?.requestedIndex != null && numeric.requestedIndex !== sliceIndex) ||
        (payload.sourceSopInstanceUid || plane) && (!plane || plane.sopInstanceUid !== payload.sourceSopInstanceUid ||
          plane.sliceIndex !== sliceIndex)) {
      return
    }
    const expectedFrameId = numeric ? undefined : checkedFrameId(viewId, payload.viewportKey)
    if (expectedFrameId === null) return
    const previous = findMtfItem(tab, mtfId)
    const baseline = payload.checkStability ? previous : undefined
    if (payload.checkStability && (!baseline?.metrics || baseline.status !== 'ready' ||
        baseline.stabilityStatus === 'pending' || baseline.actualMethod !== 'tukey_fft' ||
        !plane || baseline.sourceSopInstanceUid !== plane.sopInstanceUid || baseline.sliceIndex !== sliceIndex)) return
    const { token: analysisRevision, signal } = mtfAnalysisRequestGuard.start(analysisKey)
    const scope: DrawingScope = 'image'
    if (baseline) {
      updateTabMtfState(tabKey, item => updateMtfItemCollection(item, {...baseline, stabilityStatus:'pending'}))
    } else updateTabMtfState(tabKey, (item) =>
      updateMtfItemCollection(
        item,
        {
          mtfId,
          viewportKey: payload.viewportKey,
          points: payload.points,
          status: 'calculating',
          analysisMethod,
          sourceSopInstanceUid:payload.sourceSopInstanceUid,
          metrics: null,
          curve: [],
          qualityWarnings: [],
          errorCode: null,
          errorMessage: null,
          errorSuggestion: null,
          scope,
          sliceIndex
        },
        {
          selectMtfId: nextSelectedMtfId
        }
      )
    )

    const stale = () => {
      const current = getDrawingFrameIdentity(viewId, payload.viewportKey)
      return current?.mode !== 'remote' || current.frameId !== expectedFrameId || !current.supportsFrameCheck
    }
    const changed = new Error('displayed-frame-changed')
    try {
      await ensureBackendConnection()
      const { postApi } = await loadTypedApi()
      if (!mtfAnalysisRequestGuard.isCurrent(analysisKey, analysisRevision)) return
      if (expectedFrameId && stale()) throw changed
      const request = buildMtfAnalysisRequest({
        viewId,
        viewportKey: payload.viewportKey,
        points: baseline?.points ?? payload.points,
        plane,
        analysisMethod: baseline?.analysisMethod ?? analysisMethod,
        checkStability: payload.checkStability,
        sourceSliceIndex: sliceIndex
      })
      const data = await postApi('AnalyzeMtfApiV1ViewMtfAnalyzePost', {
        ...request, ...(expectedFrameId && { expectedFrameId })
      }, pinWorkspaceRequest(backendOwner(), signal))
      if (expectedFrameId && (stale() || data.frameId !== expectedFrameId ||
          data.viewId !== viewId || data.viewportKey !== payload.viewportKey)) throw changed

      if (!mtfAnalysisRequestGuard.isCurrent(analysisKey, analysisRevision)) {
        return
      }
      if (baseline?.metrics) {
        const rows = data.metrics.sensitivity
        const sameBaseline = data.actualMethod === baseline.actualMethod && data.analysisMethod === baseline.analysisMethod &&
          (['mtf50W','mtf10W','mtf50H','mtf10H','sampleCount','unit'] as const).every(k => baseline.metrics![k] === data.metrics[k])
        if (!sameBaseline || rows?.map(r=>r.variant).join(',') !== 'baseline110,window90,window100,background55') {
          throw new Error('MTF comparison does not match the source measurement')
        }
        viewerTabs.value = applyMtfAnalysisResultToTabs(viewerTabs.value, tabKey, mtfId, item =>
          updateMtfItemCollection(item, {...baseline, stabilityStatus:undefined, metrics:{...baseline.metrics!, sensitivity:rows}}))
        mtfAnalysisRequestGuard.finish(analysisKey, analysisRevision)
        return
      }
      viewerTabs.value = applyMtfAnalysisResultToTabs(viewerTabs.value, tabKey, mtfId, (item) =>
        updateMtfItemCollection(
          item,
          {
            mtfId,
            viewportKey: data.viewportKey,
            points: plane ? payload.points : data.points,
            sourceSopInstanceUid:payload.sourceSopInstanceUid,
            status: 'ready',
            metrics: data.metrics as MtfMetrics,
            curve: data.curve as MtfCurvePoint[],
            curveW: data.curveW,
            analysisMethod: data.analysisMethod,
            actualMethod: data.actualMethod,
            curveH: data.curveH,
            qualityWarnings: (data.qualityWarnings ?? []) as MtfQualityWarning[],
            errorCode: null,
            errorMessage: null,
            errorSuggestion: null,
            isPlaceholder: data.isPlaceholder ?? false,
            scope,
            sliceIndex
          },
          {
            selectMtfId: nextSelectedMtfId
          }
        )
      )
      mtfAnalysisRequestGuard.finish(analysisKey, analysisRevision)
    } catch (error) {
      if (!mtfAnalysisRequestGuard.isCurrent(analysisKey, analysisRevision)) {
        return
      }
      const code = (error as { response?: { data?: { detail?: { code?: string } } } } | null)?.response?.data?.detail?.code
      if (error === changed || code === 'displayed-frame-changed') {
        viewerTabs.value = applyMtfAnalysisResultToTabs(viewerTabs.value, tabKey, mtfId, item => {
          const pending = findMtfItem(item, mtfId)
          if (!pending) return item
          return updateMtfItemCollection(item, previous ?? pending, { remove: !previous })
        })
        mtfAnalysisRequestGuard.finish(analysisKey, analysisRevision)
        if (activeTabKey.value === tabKey) drawingWarning('changed')
        return
      }
      if (baseline) {
        viewerTabs.value = applyMtfAnalysisResultToTabs(viewerTabs.value, tabKey, mtfId, item =>
          updateMtfItemCollection(item, {...baseline, stabilityStatus:'failed'}))
        mtfAnalysisRequestGuard.finish(analysisKey, analysisRevision)
        return
      }
      const analysisError = resolveMtfAnalysisError(error)

      viewerTabs.value = applyMtfAnalysisResultToTabs(viewerTabs.value, tabKey, mtfId, (item) =>
        updateMtfItemCollection(
          item,
          {
            mtfId,
            viewportKey: payload.viewportKey,
            points: payload.points,
            status: 'error',
            analysisMethod,
            sourceSopInstanceUid:payload.sourceSopInstanceUid,
            metrics: null,
            curve: [],
            qualityWarnings: [],
            errorCode: analysisError.code,
            errorMessage: analysisError.message,
            errorSuggestion: analysisError.suggestion,
            scope,
            sliceIndex
          },
          {
            selectMtfId: nextSelectedMtfId
          }
        )
      )
      mtfAnalysisRequestGuard.finish(analysisKey, analysisRevision)
    }
  }

  function handleMtfSelect(payload: { mtfId: string | null }): void {
    updateActiveTabMtfState((item) => {
      const mtfItems = item.mtfState?.items ?? []
      if (!mtfItems.length) {
        return item
      }

      const selectedMtfId =
        payload.mtfId === null
          ? null
          : payload.mtfId && mtfItems.some((candidate) => candidate.mtfId === payload.mtfId)
            ? payload.mtfId
            : mtfItems[mtfItems.length - 1]?.mtfId ?? null

      return {
        ...item,
        mtfState: {
          items: mtfItems,
          selectedMtfId
        }
      }
    })
  }

  async function handleFourDPhaseChange(payload: { tabKey: string; phaseIndex: number }): Promise<void> {
    const tab = findFourDTab(payload.tabKey)
    if (!tab || tab.fourDIsPlaying) {
      return
    }
    const phaseIndex = Number.isFinite(payload.phaseIndex) ? Math.max(0, Math.trunc(payload.phaseIndex)) : 0
    fourDPlaybackStartTokens.delete(payload.tabKey)
    if (!await views.verifyFourDTab(payload.tabKey)) return
    try {
      await views.setFourDPhase(payload.tabKey, phaseIndex)
    } catch (error) {
      console.error(viewerDiagnostic('Failed to switch 4D phases.', error))
      if (await views.verifyFourDTab(payload.tabKey)) {
        showStatusToast(locale.value === 'zh-CN' ? '无法切换时相，请重试。' : 'Could not change phase. Please try again.', 'error')
      }
    }
  }

  function handleFourDFpsChange(payload: { tabKey: string; fps: number }): void {
    const fps = clampFourDFps(payload.fps)
    viewerTabs.value = viewerTabs.value.map((item) =>
      item.key === payload.tabKey && item.viewType === '4D'
        ? {
            ...item,
            fourDPlaybackFps: fps
          }
        : item
    )

    const tab = findFourDTab(payload.tabKey)
    if (tab?.fourDIsPlaying) {
      emitFourDPlaybackFps({
        tabKey: payload.tabKey,
        fps
      })
    }
  }

  async function startFourDPlaybackAfterPreload(tabKey: string): Promise<boolean> {
    if (activeTabKey.value === tabKey) dismissPlaybackFailure()
    const token = Symbol()
    fourDPlaybackStartTokens.set(tabKey, token)
    try {
      if (!await views.verifyFourDTab(tabKey) || fourDPlaybackStartTokens.get(tabKey) !== token) {
        if (fourDPlaybackStartTokens.get(tabKey) === token) fourDPlaybackStartTokens.delete(tabKey)
        return false
      }
      await views.preloadFourDPhases(tabKey)
    } catch (error) {
      if (fourDPlaybackStartTokens.get(tabKey) !== token) return false
      fourDPlaybackStartTokens.delete(tabKey)
      reportPlaybackFailure(tabKey, error)
      return false
    }
    if (fourDPlaybackStartTokens.get(tabKey) !== token) {
      return false
    }
    fourDPlaybackStartTokens.delete(tabKey)

    const refreshedTab = findFourDTab(tabKey)
    if (!refreshedTab || refreshedTab.fourDIsPlaying || activeTabKey.value !== tabKey) {
      return false
    }

    requestedPlayback.set(tabKey, token)
    emitFourDPlaybackStart({
      tabKey,
      phaseIndex: Math.max(0, Math.trunc(refreshedTab.fourDPhaseIndex ?? 0)),
      phaseCount: getFourDPhaseCount(refreshedTab),
      fps: clampFourDFps(refreshedTab.fourDPlaybackFps)
    })
    return true
  }

  // A server may publish the registration even if the user stops waiting for
  // its response. Pause at dispatch, not when the file picker opens.
  function pausePlaybackForRegistration(): (() => void) | undefined {
    let recheck: (() => void) | undefined
    for (const tab of viewerTabs.value) {
      if (tab.viewType !== '4D') continue
      const running = tab.fourDIsPlaying || fourDPlaybackStartTokens.has(tab.key) || requestedPlayback.has(tab.key)
      if (!running && tab.key !== activeTabKey.value) continue
      const current = views.interruptFourDTab(tab)
      if (running) {
        fourDPlaybackStartTokens.delete(tab.key)
        requestedPlayback.delete(tab.key)
        tab.fourDIsPlaying = false
        emitFourDPlaybackStop({ tabKey: tab.key })
      }
      if (tab.key !== activeTabKey.value) continue
      recheck = () => {
        if (current() && activeTabKey.value === tab.key) void views.verifyFourDTab(tab.key, { passive: true })
      }
    }
    return recheck
  }

  // True only when a start request was sent. Playback itself is confirmed by the socket.
  async function handleFourDPlaybackChange(payload: { tabKey: string; isPlaying: boolean }): Promise<boolean> {
    const tab = findFourDTab(payload.tabKey)
    if (!tab) return false
    if (payload.isPlaying) return startFourDPlaybackAfterPreload(payload.tabKey)
    fourDPlaybackStartTokens.delete(payload.tabKey)
    requestedPlayback.delete(payload.tabKey)
    tab.fourDIsPlaying = false
    emitFourDPlaybackStop({ tabKey: payload.tabKey })
    return false
  }

  function reportPlaybackFailure(tabKey: string, error: unknown): void {
    console.error(viewerDiagnostic('Failed to load a 4D playback phase.', error))
    if (activeTabKey.value === tabKey && findFourDTab(tabKey)) {
      showStatusToast(locale.value === 'zh-CN'
        ? '无法加载时相，播放已停止。请重试。'
        : 'Could not load a phase. Playback stopped. Please try again.', 'error')
      playbackFailureId = statusToastId
    }
  }

  async function applyPlaybackPhase(tabKey: string, phaseIndex: number, cycle: symbol): Promise<void> {
    try {
      await views.setFourDPhase(tabKey, phaseIndex)
    } catch (error) {
      // A rejected plane may arrive after pause, close or a new play request.
      if (requestedPlayback.get(tabKey) !== cycle) return
      void handleFourDPlaybackChange({ tabKey, isPlaying: false })
      reportPlaybackFailure(tabKey, error)
    }
  }

  function handleFourDPhaseIndex(payload: FourDPlaybackPhaseEvent | undefined): void {
    if (!payload?.tabKey) return
    const cycle = requestedPlayback.get(payload.tabKey)
    if (!cycle || !findFourDTab(payload.tabKey)) return
    const phaseIndex = Number.isFinite(payload.phaseIndex) ? Math.max(0, Math.trunc(payload.phaseIndex)) : 0
    void applyPlaybackPhase(payload.tabKey, phaseIndex, cycle)
  }

  function handleFourDPlaybackState(payload: FourDPlaybackStateEvent | undefined): void {
    if (!payload?.tabKey) {
      return
    }

    if (payload.code === 'phase-source-conflict') {
      const tab = findFourDTab(payload.tabKey)
      if (tab) views.withdrawFourDTab(tab)
      return
    }
    const cycle = requestedPlayback.get(payload.tabKey)
    if (!cycle) return
    if (!payload.isPlaying) requestedPlayback.delete(payload.tabKey)

    const normalizedPhaseIndex =
      typeof payload.phaseIndex === 'number' && Number.isFinite(payload.phaseIndex)
        ? Math.max(0, Math.trunc(payload.phaseIndex))
        : null

    viewerTabs.value = viewerTabs.value.map((item) =>
      item.key === payload.tabKey && item.viewType === '4D'
        ? {
            ...item,
            fourDIsPlaying: Boolean(payload.isPlaying),
            fourDPlaybackFps:
              typeof payload.fps === 'number' && Number.isFinite(payload.fps)
                ? clampFourDFps(payload.fps)
                : item.fourDPlaybackFps
          }
        : item
    )

    if (normalizedPhaseIndex !== null) {
      void applyPlaybackPhase(payload.tabKey, normalizedPhaseIndex, cycle)
    }
  }

  function handleMtfClear(payload?: { mtfId?: string | null }): void {
    updateActiveTabMtfState((item) => {
      const targetMtfId = payload?.mtfId ?? item.mtfState?.selectedMtfId ?? null
      const targetItem = findMtfItem(item, targetMtfId)
      if (!targetItem) {
        return item
      }

      return updateMtfItemCollection(item, targetItem, {
        remove: true
      })
    })
  }

  async function handleMtfCopy(payload?: { mtfId?: string | null }): Promise<boolean> {
    const tab = activeTab.value
    if (!tab?.mtfState?.items.length) {
      return false
    }

    const sourceItem = findMtfItem(tab, payload?.mtfId ?? tab.mtfState.selectedMtfId ?? null)
    if (!sourceItem || !matchesMtfPlane(sourceItem,tab.mtfPlane)) {
      return false
    }

    const occupiedPointSets = tab.mtfState.items.map((item) => item.points)
    let copiedPoints = sourceItem.points
    for (let attempt = 1; attempt <= 12; attempt += 1) {
      const candidate = offsetMtfPoints(sourceItem.points, 0.01 * attempt)
      if (!occupiedPointSets.some((points) => arePointSetsClose(points, candidate))) {
        copiedPoints = candidate
        break
      }
    }

    await handleMtfCommit({
      viewportKey: sourceItem.viewportKey,
      points: copiedPoints,
      mtfId: generateMtfId(),
      sourceSliceIndex:sourceItem.sliceIndex,
      analysisMethod:sourceItem.analysisMethod,
      sourceSopInstanceUid:sourceItem.sourceSopInstanceUid,
      scope: sourceItem.scope ?? 'image'
    })

    return true
  }

  function renderActiveTabWhenViewportReady(payload: WorkspaceReadyPayload): void {
    const tab = activeTab.value
    if (!tab || !shouldRenderOnViewportReady(tab, payload, isViewLoading.value) || stageReadyRenderKeys.has(tab.key)) {
      return
    }

    stageReadyRenderKeys.add(tab.key)
    void views.renderTabInBackground(tab.key).finally(() => {
      stageReadyRenderKeys.delete(tab.key)
    })
  }

  function setViewerStage(payload: WorkspaceReadyPayload): void {
    const nextElement = payload.element ?? null
    viewerStage.value = nextElement
    viewportElements.value = payload.viewportElements ?? {}
    observeSurfaces(payload)
    if (nextElement) {
      renderActiveTabWhenViewportReady(payload)
    }
  }

  async function ensureSeriesCornerInfo(seriesId: string): Promise<CornerInfo> {
    const cached = seriesCornerInfoMap.value[seriesId]
    if (cached) {
      return cached
    }

    const pending = loadingSeriesCornerInfo.get(seriesId)
    if (pending) {
      return pending
    }

    const pinned = pinWorkspaceRequest(backendOwner())
    const expected = registeredVersions.value.get(seriesId)
    const request = loadTypedApi()
      .then(({ getSeriesCorners }) => getSeriesCorners(seriesId, pinned))
      .catch(error => {
        if (error?.response?.status === 409) throw new ChangedSeries()
        throw error
      })
      .then(({ data, version }) => {
        if (loadingSeriesCornerInfo.get(seriesId) !== request) return createEmptyCornerInfo()
        if (expected !== registeredVersions.value.get(seriesId) ||
            (expected !== undefined && (!isVolumeDataVersion(version) || version !== expected))) throw new ChangedSeries()
        const normalized = normalizeCornerInfo(data)
        seriesCornerInfoMap.value = {
          ...seriesCornerInfoMap.value,
          [seriesId]: normalized
        }
        return normalized
      })
      .finally(() => {
        if (loadingSeriesCornerInfo.get(seriesId) === request) loadingSeriesCornerInfo.delete(seriesId)
      })

    loadingSeriesCornerInfo.set(seriesId, request)
    return request
  }

  const {
    cleanupHover,
    resetRemoteHover,
    clearHoverSample,
    getLastHoverSample,
    refreshRemoteHover,
    refreshNumericHover,
    handleHoverInfo,
    handleHoverViewportChange,
    stripHoverCornerInfo,
    withHoverCornerInfo
  } =
    useViewerWorkspaceHover({
      activeTab,
      activeViewportKey,
      sampleNumericHover: hoverSlice,
      updateHoverCornerInfoByViewId
    })

  const compareNavigation = createCompareSliceNavigation()
  const views = useViewerWorkspaceViews({
    activeTabKey,
    activeViewportKey,
    activeMprCrosshairDragLock,
    clearPendingVolumeConfig,
    completeActiveMprCrosshairDragLock,
    clearActiveMprCrosshairDragLock,
    ensureBackendConnection,
    ensureSeriesCornerInfo,
    isViewLoading,
    message,
    onBackgroundRenderError: showRenderError,
    onLayoutReset: discardLayoutDrops,
    onViewUnavailable: (notice) => {
      viewUnavailableNotice.value = notice
    },
    onBeforeCloseTab: (tab) => {
      discardLayoutDrops(tab.key)
      compareNavigation.forget(tab.key)
      if (tab.viewType === '4D') {
        fourDPlaybackStartTokens.delete(tab.key)
        requestedPlayback.delete(tab.key)
        emitFourDPlaybackStop({ tabKey: tab.key })
      }
    },
    onReleaseView: (viewId) => {
      volumeInteractionByView.delete(viewId)
      slabReadings.release(viewId)
      fusionReadings.release(viewId)
      clearHoverSample(viewId)
      clearPendingVolumeConfig(viewId)
      clearPendingSurfaceConfig(viewId)
      const dispose = stackStaging.disposer(viewId)
      if (dispose) {
        void dispose().catch(error => console.error(viewerDiagnostic('Workspace view release failed', error)))
        return true
      }
      stackStaging.forget(viewId)
      releaseSliceViewport(viewId)
      return false
    },
    selectedSeries,
    selectedSeriesId,
    seriesCornerInfoMap,
    seriesList,
    stripHoverCornerInfo,
    getLastHoverSample,
    refreshRemoteHover,
    viewerStage,
    viewerTabs,
    viewportElements,
    withHoverCornerInfo
  })
  const resizeRenderScheduler = createResizeRenderScheduler({
    getActiveTab: () => activeTab.value,
    isViewLoading: () => isViewLoading.value,
    renderTab: (tabKey) => views.renderTab(tabKey)
  })
  provide(VIEW_RESIZE_BUSY, resizeRenderScheduler.busy)
  const viewInteractionOperationScheduler = createMprInteractionOperationScheduler<ViewOperationPayload>({
    emit: (_operationKey, payload) => emitViewOperation(payload)
  })
  const implicitDragInteractionIds = new Map<string, string>()
  const pendingWindowAcks = new Map<string, symbol>()
  type ViewportDrag = {
    tabKey: string
    viewId: string
    interactionId: string
    opType: ViewOperationType
    targets: ReturnType<typeof resolveOperationTargets>
    remote: Set<string>
    petGuard?: NonNullable<ReturnType<typeof petWindowGuard>>
  }
  let viewportDrag: ViewportDrag | undefined
  function interruptTarget(drag: ViewportDrag, target: ViewportDrag['targets'][number]): void {
    cancelLocalSliceDrag(target.viewId, drag.interactionId)
    if (!drag.remote.has(target.viewId) || getSliceViewport(target.viewId)) return
    const owner = viewerTabs.value.find(item => item.key === drag.tabKey)
    if (!owner || getActiveViewIdForTab(owner, target.viewportKey) !== target.viewId) return
    // A bitmap preview needs its full-resolution frame even on interruption.
    // Omitting canvas size and deltas ends only the original interaction
    // without replaying the pointer's final position in a changed viewport.
    emitScheduledViewOperation({
      viewId: target.viewId, opType: drag.opType, interactionId: drag.interactionId,
      actionType: 'end', ...windowGuard(target), ...drag.petGuard
    })
  }
  function interruptViewportDrag(): void {
    interruptRegistrationDrag()
    const drag = viewportDrag
    if (!drag) return
    viewportDrag = undefined
    const key = `${drag.viewId}:${drag.opType}`
    if (implicitDragInteractionIds.get(key) === drag.interactionId) implicitDragInteractionIds.delete(key)
    if (fusionPetWindowDrag?.interactionId === drag.interactionId) fusionPetWindowDrag = null
    if (trackpadZoomSession?.interactionId === drag.interactionId) {
      if (trackpadZoomSession.timeout != null) window.clearTimeout(trackpadZoomSession.timeout)
      trackpadZoomSession = null
    }
    for (const target of drag.targets) interruptTarget(drag, target)
  }
  function interruptHiddenViewportDrag(): void {
    if (document.hidden) interruptViewportDrag()
  }
  const portrait = window.matchMedia?.('(orientation: portrait)')
  watch([activeTabKey, activeViewportKey], () => {
    interruptViewportDrag()
    pendingWindowAcks.clear()
  }, { flush: 'sync' })

  function warnWindowChanged(): void {
    showStatusToast(locale.value === 'zh-CN'
      ? '部分窗值调整未确认。请等影像加载完成后核对并重试。'
      : 'Some window adjustments were not confirmed. Wait for the images to load, then check and retry.', 'warning')
  }
  const wheelScrollAccumulatorByViewport = new Map<string, number>()
  let trackpadZoomSession: {
    anchorX: number
    anchorY: number
    canvasHeight: number
    canvasWidth: number
    interactionId: string
    timeout: ReturnType<typeof window.setTimeout> | null
    totalDeltaY: number
    viewportKey: string
  } | null = null
  // The server owns one camera interaction per volume, not one per tool.
  // A second finger can supersede the first rotation before it gets a still.
  // Keep a settled entry (null ID) so a late preview cannot undo a full frame.
  const volumeInteractionByView = new Map<string, {
    id: string | null; startedAt: number; pendingChecks: number; pendingPetConfig?: boolean
  }>()

  function emitViewOperation(payload: ViewOperationPayload): void {
    if (fusionReadings.recovering(payload.viewId)) return
    if (!payload.actionType && !payload.interactionId) {
      const camera = volumeInteractionByView.get(payload.viewId)
      // An unchanged PET setting can succeed without producing another frame.
      // Keep the gesture's still eligible until a replacement actually arrives.
      if (camera?.id && payload.opType === VIEW_OPERATION_TYPES.petConfig) camera.pendingPetConfig = true
      else if (camera) camera.id = null
    }
    recordInteractivePreviewSendTiming(payload)
    const { previewFeedbackMode: _previewFeedbackMode, ...socketPayload } = payload
    let samplingReceipt = samplingReceipts.get(payload)
    if (activeTab.value?.viewType === 'PETCTFusion' && Object.values(activeTab.value.fusionViewIds ?? {}).includes(payload.viewId)) {
      const tab = activeTab.value
      if (payload.opType === VIEW_OPERATION_TYPES.scroll) {
        samplingReceipt = fusionReadings.scroll(tab, payload.delta)
      } else if (payload.opType === VIEW_OPERATION_TYPES.pseudocolor && payload.pseudocolorPreset && payload.fusionPseudocolorTargets) {
        samplingReceipt = fusionReadings.palette(tab, payload.fusionPseudocolorTargets, payload.pseudocolorPreset)
      } else if (payload.opType === VIEW_OPERATION_TYPES.fusionConfig) {
        if (payload.fusionPetPanePseudocolorPreset) {
          samplingReceipt = fusionReadings.palette(tab, [FUSION_PET_AXIAL_PANE_KEY], payload.fusionPetPanePseudocolorPreset)
        } else if (payload.pseudocolorPreset) {
          samplingReceipt = fusionReadings.palette(tab, [FUSION_OVERLAY_AXIAL_PANE_KEY], payload.pseudocolorPreset)
        }
      }
    }
    if (samplingReceipt) return emitSocketViewOperation(socketPayload, undefined, samplingReceipt)
    if (payload.opType === VIEW_OPERATION_TYPES.mprSegmentation && payload.expectedSegmentationDataVersion) {
      const owner = viewerTabs.value.find(tab => tab.mprSegmentationDelivery?.viewId === payload.viewId)
      const edit = owner?.mprSegmentationDelivery
      if (!owner || !edit || edit.dataVersion !== payload.expectedSegmentationDataVersion ||
          edit.revision !== payload.mprSegmentationConfig?.clientRevision) return
      const receipt = submitMprSegmentation(socketPayload)
      if (edit.state === 'waiting') void receipt.then(result => {
        viewerTabs.value = viewerTabs.value.map(tab => {
          if (tab.key !== owner.key) return tab
          const next = settleSegmentation(tab, edit, result)
          if (next !== tab && result !== 'applied' && activeTabKey.value === tab.key) {
            showStatusToast(segmentationRejectionText(result, locale.value === 'zh-CN'), 'warning')
          }
          return next
        })
      })
      return
    }
    if (payload.expectedWindowDomain !== undefined || payload.expectedPetUnit !== undefined) {
      const id = payload.viewId
      if (payload.actionType === 'start') pendingWindowAcks.delete(id)
      if (!payload.actionType || payload.actionType === 'end') {
        const attempt = Symbol()
        pendingWindowAcks.set(id, attempt)
        emitSocketViewOperation(socketPayload, () => {
          if (pendingWindowAcks.get(id) !== attempt) return
          pendingWindowAcks.delete(id)
          if (payload.expectedPetUnit && payload.petUnit) {
            viewerTabs.value = viewerTabs.value.map(tab => {
              if (tab.pendingMprPetUnit?.unit !== payload.petUnit || !tab.pendingMprPetUnit?.views.includes(id) ||
                  tab.petInfo?.petUnit !== payload.expectedPetUnit) return tab
              return { ...tab, pendingMprPetUnit: null }
            })
          }
          warnWindowChanged()
        })
        return
      }
    }
    emitSocketViewOperation(socketPayload)
  }

  const fusionAlphaCommitScheduler = createFusionAlphaCommitScheduler({
    debounceMs: 80,
    emit: ({ viewId, alpha }) => {
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.fusionConfig,
        fusionAlpha: alpha
      })
    }
  })

  function recordInteractivePreviewSendTiming(payload: ViewOperationPayload): void {
    if (
      !isViewerPerfDebugEnabled() ||
      !payload.viewId ||
      payload.actionType !== 'move' ||
      payload.previewFeedbackMode !== 'cadence' ||
      (
        payload.opType !== VIEW_OPERATION_TYPES.pan &&
        payload.opType !== VIEW_OPERATION_TYPES.zoom &&
        payload.opType !== VIEW_OPERATION_TYPES.rotate3d
      )
    ) {
      return
    }
    const tab = views.findTabByViewId(payload.viewId)
    if (!tab || tab.viewType !== '3D') {
      return
    }
    const key = `volume:${payload.viewId}`
    const sentAt = performance.now()
    interactivePreviewSendTimingByView.set(key, {
      actionType: payload.actionType,
      opType: payload.opType,
      sentAt
    })
    console.debug('[volume perf] view_operation sent', {
      actionType: payload.actionType,
      opType: payload.opType,
      viewId: payload.viewId
    })
  }

  function normalizeImageBinary(value: unknown): ArrayBuffer | Uint8Array | null {
    if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
      return value
    }

    if (Array.isArray(value) && value.every((item) => typeof item === 'number')) {
      return new Uint8Array(value)
    }

    return null
  }

  function getPayloadInteractionId(payload: Partial<ViewImageResponse>): string | null {
    const raw = payload.interactionId ?? ((payload as { interaction_id?: unknown }).interaction_id ?? null)
    return typeof raw === 'string' && raw.trim() ? raw : null
  }

  function shouldDropStaleVolumeImageUpdate(tab: ViewerTabItem, payload: Partial<ViewImageResponse>): boolean {
    if (tab.viewType !== '3D' || !payload.viewId) {
      return false
    }
    const guard = volumeInteractionByView.get(payload.viewId)
    if (!guard) {
      return false
    }
    const interactionId = getPayloadInteractionId(payload)
    if (guard.id && guard.pendingPetConfig) {
      const current = tab.imageUpdateRevisions?.[payload.viewId]
      const incoming = getImageUpdateRenderRevision(payload)
      if ((current != null && incoming != null && incoming < current) ||
          isInteractivePreviewPayload(payload) || normalizeImageUpdateRenderIntent(payload) !== 'full') return true
    }
    if (interactionId !== guard.id) {
      if (interactionId) return true
      // A checked setting may publish its untagged result before its ACK.
      // Keep the timeout as a fallback only for frames without an ID.
      if (!guard.pendingChecks && !guard.pendingPetConfig) {
        return performance.now() - guard.startedAt <= VOLUME_UNTAGGED_FRAME_TIMEOUT_MS
      }
    }
    if (!isInteractivePreviewPayload(payload)) {
      guard.id = null
      guard.pendingPetConfig = false
    }
    return false
  }

  function normalizeExtraImageBinaries(value: unknown): Record<string, ArrayBuffer | Uint8Array> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {}
    }

    const normalized: Record<string, ArrayBuffer | Uint8Array> = {}
    Object.entries(value as Record<string, unknown>).forEach(([key, binaryValue]) => {
      const binary = normalizeImageBinary(binaryValue)
      if (binary) {
        normalized[key] = binary
      }
    })
    return normalized
  }

  function normalizeImageUpdateArgs(
    args: unknown[]
  ): { payload: Partial<ViewImageResponse>; imageBinary?: ArrayBuffer | Uint8Array; extraImageBinaries: Record<string, ArrayBuffer | Uint8Array> } | null {
    if (!args.length) {
      return null
    }

    if (Array.isArray(args[0])) {
      const [payload, imageBinary, extraImageBinaries] = args[0] as [Partial<ViewImageResponse> | undefined, unknown, unknown]
      return payload
        ? {
            payload,
            imageBinary: normalizeImageBinary(imageBinary) ?? undefined,
            extraImageBinaries: normalizeExtraImageBinaries(extraImageBinaries)
          }
        : null
    }

    const [payload, imageBinary, extraImageBinaries] = args as [Partial<ViewImageResponse> | undefined, unknown, unknown]
    return payload
      ? {
          payload,
          imageBinary: normalizeImageBinary(imageBinary) ?? undefined,
          extraImageBinaries: normalizeExtraImageBinaries(extraImageBinaries)
        }
      : null
  }

  // A registration may have succeeded even if its response was lost. A
  // cached series label or an unchanged logical ID cannot authenticate pixels.
  function reportChangedView(tab: ViewerTabItem, viewId: string): void {
    views.markSourceChanged(viewId)
    const sources = sourcesOfView(tab, viewId)
    if (tab.key === activeTabKey.value) showRenderError(changedSeriesMessage(locale.value), sources)
    if (tab.viewType === 'Stack' || tab.viewType === 'PET') {
      if (!tab.imageSrc) views.closeTab(tab.key)
      else rollbackRemoteStackNavigation(viewId)
    } else if (tab.viewType === 'CompareStack' || tab.viewType === 'Layout') {
      rollbackRemoteStackNavigation(viewId)
    }
  }

  function rejectChangedFrame(
    tab: ViewerTabItem, viewId: string, version?: string | null, seriesId?: string | null,
    paired?: Record<string, string>
  ): boolean {
    const sources = sourcesOfView(tab, viewId)
    const changed = sources.some(id => {
      const expected = registeredVersions.value.get(id)
      if (expected === undefined) return false
      const received = sources.length === 1 ? version : paired?.[id]
      return !isVolumeDataVersion(received) || expected !== received ||
        (sources.length === 1 && !!seriesId && id !== seriesId)
    })
    if (changed) reportChangedView(tab, viewId)
    return changed
  }

  function handleImageUpdate(...args: unknown[]): void {
    const normalized = normalizeImageUpdateArgs(args)
    if (!normalized) {
      return
    }

    const { payload, imageBinary, extraImageBinaries } = normalized
    const viewId = payload.viewId
    if (!viewId || !imageBinary) {
      return
    }

    const tab = views.findTabByViewId(viewId)
    if (!tab) {
      return
    }
    if (rejectChangedFrame(tab, viewId, payload.dataVersion, null, payload.sourceDataVersions) || shouldDropStaleVolumeImageUpdate(tab, payload)) {
      return
    }
    applyThreeDFrameTransportUpdate(payload)

    logInteractivePreviewReceiveInterval(tab, payload, imageBinary)
    logFusionRegistrationImageReceive(tab, payload, imageBinary, extraImageBinaries)
    if (isInteractivePreviewPayload(payload)) {
      const rawMprRevision = payload.mprRevision ?? ((payload as { mpr_revision?: unknown }).mpr_revision ?? null)
      viewInteractionOperationScheduler.recordBackendPreview(
        viewId,
        typeof rawMprRevision === 'number' && Number.isFinite(rawMprRevision) ? rawMprRevision : null
      )
    }
    if (
      (tab.viewType === 'MPR' || tab.viewType === '4D') &&
      views.queueMprFrameBatch(tab.key, payload, imageBinary, extraImageBinaries)
    ) {
      return
    }
    // Palette changes may produce no reply. The next bitmap owns its own
    // overlays and export proof, even if it is already for another slice.
    views.updateTabImage(tab.key, payload, imageBinary, extraImageBinaries)
    if (connectionState.value === 'connected' && fusionReadings.recovering(viewId)) {
      const current = views.findTabByViewId(viewId)
      const pane = FUSION_PANE_KEYS.find(key => current?.fusionViewIds?.[key] === viewId)
      const source = pane && current?.fusionImages?.[pane]
      if (pane && source && source !== tab.fusionImages?.[pane]) fusionReadings.received(viewId, source, payload.dataVersion)
    }
  }

  function observeSocketSlice(header: SliceHeader): void {
    stackStaging.observeFrame(header)
    if (connectionState.value !== 'connected') return
    if (!header.metadata.petInfo && !header.metadata.fusionInfo) return
    // A local resize or a cache hit also publishes a numeric slice. Only
    // a frame committed from this connection can recover an interrupted tab.
    const current = getSliceViewport(header.viewId)
    if (current?.frame.header !== header) return
    if (header.metadata.fusionInfo) {
      fusionReadings.received(header.viewId, current.source, header.dataVersion)
      return
    }
    const tab = views.findTabByViewId(header.viewId)
    if (tab?.petFrameVersion !== null) return
    const installed = tab.viewType === 'PET' ? tab.imageSrc === current.source :
      tab.viewType === 'MPR' && Object.values(tab.viewportImages ?? {}).includes(current.source)
    if (installed) tab.petFrameVersion = header.dataVersion
  }

  function handleSliceResult(header: SliceHeader, binary: ArrayBuffer | Uint8Array): void {
    if (!socketMatchesOwner() || !header.viewId) return
    const tab = views.findTabByViewId(header.viewId)
    if (!tab || rejectChangedFrame(tab, header.viewId, header.dataVersion, header.metadata?.seriesId, header.metadata?.sourceDataVersions)) return
    try {
      const view = acceptSlice(header, binary)
      if (view && socketMatchesOwner()) observeSocketSlice(header)
    } catch (error) { handleImageError({ viewId: header.viewId, message: String(error) }) }
  }
  const unsubscribeSlices = subscribeSlices(view => {
    const tab = views.findTabByViewId(view.frame.header.viewId)
    if (!tab) return
    const resetWindow = tab.viewType === 'PET' && stackStaging.disposer(tab.viewId) ? tab.initialWindowInfo : null
    const { viewId } = view.frame.header
    // A stationary pointer also crosses source planes when a reconstruction scrolls.
    refreshNumericHover(viewId, view.source + ':' + (view.display.petUnit ?? ''))
    const presentation = slicePresentation(view)
    if (presentation.petInfo) presentation.dataVersion = view.frame.header.dataVersion
    views.updateTabImage(tab.key, presentation, new Uint8Array(), {}, view.source)
    if (resetWindow) {
      // The PET reducer treats its incoming VOI as initial, even on a resize.
      // Keep the source reset preset separate from the restored display.
      const updated = views.findTabByViewId(tab.viewId)
      if (updated) updated.initialWindowInfo = resetWindow
    }
  })
  onBeforeUnmount(unsubscribeSlices)
  const unsubscribeSliceErrors = subscribeSliceErrors(error => {
    // Stack navigation failures are shown on the affected canvas, including Compare.
    if (error.reason === 'source-changed') {
      const tab = views.findTabByViewId(error.viewId)
      if (tab) reportChangedView(tab, error.viewId)
    } else if (!error.reason) handleImageError(error)
  })
  onBeforeUnmount(unsubscribeSliceErrors)

  function handleImageMetadataUpdate(payload: Partial<ViewImageResponse> | undefined): void {
    const viewId = payload?.viewId
    if (!viewId || !payload) {
      return
    }
    const tab = views.findTabByViewId(viewId)
    if (!tab || rejectChangedFrame(tab, viewId, payload.dataVersion, null, payload.sourceDataVersions) || shouldDropStaleVolumeImageUpdate(tab, payload)) {
      return
    }
    applyThreeDFrameTransportUpdate(payload)
    // The video track owns the pixels. A zero-length placeholder lets the
    // established metadata reducer update overlays and revisions without
    // allocating or decoding another rendered image.
    views.updateTabImage(tab.key, payload, new Uint8Array())
  }

  function handleMprStateUpdate(payload: Partial<ViewImageResponse> | undefined): void {
    const viewId = payload?.viewId
    if (!viewId) {
      return
    }
    // Numeric pixels and their canonical overlays are committed together.
    if (acceptNumericMetrics(payload)) return

    const tab = views.findTabByViewId(viewId)
    if (!tab) {
      return
    }

    if (payload.mprBatchId) {
      return
    }

    views.updateMprState(tab.key, payload)
  }

  const interactivePreviewTimingByView = new Map<string, number>()
  const interactivePreviewSendTimingByView = new Map<string, {
    actionType: string | null
    opType: string
    sentAt: number
  }>()
  const fusionRegistrationDragTimingByView = new Map<string, {
    phase: 'start' | 'move' | 'end'
    sentAt: number
    sequence: number
    deltaX: number
    deltaY: number
    rotationDeltaDegrees: number | null
  }>()
  const fusionRegistrationImageReceiveTimingByView = new Map<string, number>()
  let fusionRegistrationDragSequence = 0

  function isInteractivePreviewPayload(payload: Partial<ViewImageResponse>): boolean {
    const rawFastPreview = payload.fastPreview ?? ((payload as { fast_preview?: unknown }).fast_preview ?? null)
    if (typeof rawFastPreview === 'boolean') {
      return rawFastPreview
    }
    return payload.imageFormat === 'jpeg'
  }

  function logInteractivePreviewReceiveInterval(
    tab: ViewerTabItem,
    payload: Partial<ViewImageResponse>,
    imageBinary?: ArrayBuffer | Uint8Array
  ): void {
    if (!isViewerPerfDebugEnabled() || !payload.viewId || !isInteractivePreviewPayload(payload)) {
      return
    }

    const perfScope = tab.viewType === 'PETCTFusion'
      ? 'fusion'
      : tab.viewType === '3D'
        ? 'volume'
        : isMprLikeViewType(tab.viewType)
          ? 'mpr'
          : isStackLikeViewType(tab.viewType)
            ? 'stack'
            : null
    if (!perfScope) {
      return
    }

    const key = `${perfScope}:${payload.viewId}`
    const now = performance.now()
    const previousAt = interactivePreviewTimingByView.get(key)
    interactivePreviewTimingByView.set(key, now)
    if (previousAt == null) {
      return
    }
    const deltaMs = now - previousAt
    if (deltaMs > PREVIEW_PERF_IDLE_GAP_MS) {
      console.debug(`[${perfScope} perf] image_update interval restarted`, {
        idleMs: Math.round(deltaMs * 10) / 10,
        fastPreview: payload.fastPreview,
        format: payload.imageFormat,
        viewType: tab.viewType,
        viewId: payload.viewId
      })
      return
    }
    const rawMprRevision = payload.mprRevision ?? ((payload as { mpr_revision?: unknown }).mpr_revision ?? null)
    const lastSendTiming = interactivePreviewSendTimingByView.get(key)
    const roundTripMs = lastSendTiming ? now - lastSendTiming.sentAt : null
    console.debug(`[${perfScope} perf] image_update interval`, {
      deltaMs: Math.round(deltaMs * 10) / 10,
      fastPreview: payload.fastPreview,
      format: payload.imageFormat,
      bytes: getBinaryByteLength(imageBinary),
      mprRevision: typeof rawMprRevision === 'number' && Number.isFinite(rawMprRevision) ? rawMprRevision : null,
      roundTripMs: roundTripMs == null ? null : Math.round(roundTripMs * 10) / 10,
      sentActionType: lastSendTiming?.actionType ?? null,
      sentOpType: lastSendTiming?.opType ?? null,
      metadataMode: payload.metadataMode ?? ((payload as { metadata_mode?: unknown }).metadata_mode ?? null),
      renderIntent: payload.renderIntent ?? ((payload as { render_intent?: unknown }).render_intent ?? null),
      viewType: tab.viewType,
      viewId: payload.viewId
    })
  }

  function getBinaryByteLength(binary: ArrayBuffer | Uint8Array | undefined): number | null {
    if (!binary) {
      return null
    }
    return binary.byteLength
  }

  function getPayloadFusionComposite(payload: Partial<ViewImageResponse>) {
    return payload.fusionComposite ?? ((payload as { fusion_composite?: ViewImageResponse['fusionComposite'] }).fusion_composite ?? null)
  }

  function getPayloadFusionInfo(payload: Partial<ViewImageResponse>) {
    return payload.fusionInfo ?? ((payload as { fusion_info?: ViewImageResponse['fusionInfo'] }).fusion_info ?? null)
  }

  function shouldLogFusionRegistrationImageReceive(
    tab: ViewerTabItem,
    payload: Partial<ViewImageResponse>,
    extraImageBinaries: Record<string, ArrayBuffer | Uint8Array>
  ): boolean {
    if (!isViewerPerfDebugEnabled() || tab.viewType !== 'PETCTFusion' || !payload.viewId) {
      return false
    }
    const overlayViewId = tab.fusionViewIds?.[FUSION_OVERLAY_AXIAL_PANE_KEY]
    if (payload.viewId !== overlayViewId) {
      return false
    }
    const fusionInfo = getPayloadFusionInfo(payload)
    if (fusionInfo?.paneRole && resolveFusionPaneKey(fusionInfo.paneRole) !== FUSION_OVERLAY_AXIAL_PANE_KEY) {
      return false
    }
    const fusionComposite = getPayloadFusionComposite(payload)
    if (!fusionComposite || fusionComposite.mode !== 'ctPetLayers' || !extraImageBinaries.pet) {
      return false
    }
    if (fusionComposite.primaryImageUnchanged === true) {
      return true
    }

    const latestDrag = fusionRegistrationDragTimingByView.get(payload.viewId)
    return latestDrag != null && performance.now() - latestDrag.sentAt <= 10_000
  }

  function logFusionRegistrationImageReceive(
    tab: ViewerTabItem,
    payload: Partial<ViewImageResponse>,
    imageBinary: ArrayBuffer | Uint8Array,
    extraImageBinaries: Record<string, ArrayBuffer | Uint8Array>
  ): void {
    if (!shouldLogFusionRegistrationImageReceive(tab, payload, extraImageBinaries) || !payload.viewId) {
      return
    }

    const now = performance.now()
    const latestDrag = fusionRegistrationDragTimingByView.get(payload.viewId)
    const previousReceiveAt = fusionRegistrationImageReceiveTimingByView.get(payload.viewId)
    fusionRegistrationImageReceiveTimingByView.set(payload.viewId, now)
    const fusionComposite = getPayloadFusionComposite(payload)
    const fusionInfo = getPayloadFusionInfo(payload)
    console.debug('[fusion registration perf] image_update received', {
      receiveAt: new Date().toISOString(),
      receiveAtMs: Math.round(now * 10) / 10,
      sinceLastDragSentMs: latestDrag ? Math.round((now - latestDrag.sentAt) * 10) / 10 : null,
      sincePreviousRegistrationImageMs: previousReceiveAt == null ? null : Math.round((now - previousReceiveAt) * 10) / 10,
      dragPhase: latestDrag?.phase ?? null,
      dragSequence: latestDrag?.sequence ?? null,
      deltaX: latestDrag?.deltaX ?? null,
      deltaY: latestDrag?.deltaY ?? null,
      rotationDeltaDegrees: latestDrag?.rotationDeltaDegrees ?? null,
      viewId: payload.viewId,
      tabKey: tab.key,
      fastPreview: payload.fastPreview ?? ((payload as { fast_preview?: unknown }).fast_preview ?? null),
      imageFormat: payload.imageFormat,
      primaryImageUnchanged: fusionComposite?.primaryImageUnchanged === true,
      fusionRevision: fusionComposite?.revision ?? fusionInfo?.revision ?? null,
      compositeSize: fusionComposite ? `${fusionComposite.width}x${fusionComposite.height}` : null,
      primaryBytes: getBinaryByteLength(imageBinary),
      petBytes: getBinaryByteLength(extraImageBinaries.pet)
    })
  }

  let pendingViewSizeRecovery = false

  async function recoverFromMissingViewSize(): Promise<void> {
    if (pendingViewSizeRecovery) {
      return
    }
    pendingViewSizeRecovery = true
    try {
      await nextTick()
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
      await views.renderTabInBackground(activeTabKey.value, true)
    } finally {
      pendingViewSizeRecovery = false
    }
  }

  function handleImageError(error: ({ message?: string; code?: string } & Partial<ViewImageResponse>) | undefined): void {
    if (error?.viewId && error.code === 'source-changed') {
      const tab = views.findTabByViewId(error.viewId)
      if (!tab) return
      if (error.mprBatchId) views.failMprFrameBatch(error)
      reportChangedView(tab, error.viewId)
      if ((tab.viewType === 'MPR' && !Object.values(tab.viewportImages ?? {}).some(Boolean)) ||
          (tab.viewType === '3D' && !tab.imageSrc)) views.closeTab(tab.key)
      return
    }
    if (error?.viewId && error.message === missingStackInstance) {
      rollbackRemoteStackNavigation(error.viewId)
      if (views.findTabByViewId(error.viewId)?.key === activeTabKey.value) {
        showStatusToast(locale.value === 'zh-CN'
          ? '所选切片缺少有效的 SOPInstanceUID，无法显示。请检查原始影像或选择其他切片。'
          : 'The selected slice has no valid SOPInstanceUID. Check the source images or select a different slice.', 'error')
      }
    }
    const failedViewId = views.failInitialStackFrame(error?.viewId)
    const failedOwner = failedViewId ? views.findTabByViewId(failedViewId) : undefined
    if (error?.mprBatchId) {
      views.failMprFrameBatch(error)
    }
    const mprLock = activeMprCrosshairDragLock.value
    if (
      mprLock &&
      error?.interactionId &&
      error.interactionId === mprLock.interactionId
    ) {
      const tabKey = mprLock.tabKey
      clearActiveMprCrosshairDragLock()
      void views.renderTabInBackground(tabKey, true)
    }
    if (failedOwner?.loadingProgress && (!failedOwner.loadingProgress.viewId || failedOwner.loadingProgress.viewId === failedViewId)) {
      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === failedOwner.key
          ? {
              ...item,
              loadingProgress: null
            }
          : item
      )
    }
    if (error?.message) {
      message.value = error.message
      if (error.message.toLowerCase().includes('view size has not been set')) {
        if (failedOwner?.key === activeTabKey.value) void recoverFromMissingViewSize()
        return
      }

      const failedTab = error.viewId
        ? viewerTabs.value.find((tab) => {
            if (tab.viewType === '3D') {
              return tab.viewId === error.viewId && !tab.imageSrc
            }
            if (tab.viewType === 'MPR') {
              const viewportKey = Object.entries(tab.viewportViewIds ?? {})
                .find(([, viewId]) => viewId === error.viewId)?.[0] as MprViewportKey | undefined
              return Boolean(viewportKey && !tab.viewportImages?.[viewportKey])
            }
            if (tab.viewType === '4D') {
              return Object.entries(tab.fourDPhaseViewIds ?? {}).some(([phaseKey, viewIds]) => {
                const viewportKey = Object.entries(viewIds ?? {})
                  .find(([, viewId]) => viewId === error.viewId)?.[0] as MprViewportKey | undefined
                return Boolean(viewportKey && !tab.fourDPhaseCache?.[phaseKey]?.viewportImages?.[viewportKey])
              })
            }
            return false
          })
        : null

      if (failedTab && (failedTab.viewType === 'MPR' || failedTab.viewType === '3D' || failedTab.viewType === '4D')) {
        viewUnavailableNotice.value = {
          viewType: failedTab.viewType,
          blockedCode: 'initial-render-failed',
          detail: error.message
        }
        views.closeTab(failedTab.key)
      }
    }
  }

  function handleViewProgress(payload: ViewProgressInfo | undefined): void {
    views.updateViewProgress(payload)
  }

  function interruptViewSession(): void {
    // A debounce timer can otherwise outlive the session that owns the edit.
    discardAllPendingVolumeConfig()
    discardAllPendingSurfaceConfig()
    fusionReadings.disconnect(viewerTabs.value)
    if (activeTab.value?.mprSegmentationBeforeMove) {
      showStatusToast(locale.value === 'zh-CN'
        ? '连接中断，分割预览已取消。重连后请核对选区并重新调整。'
        : 'Connection lost. Segmentation preview cancelled. Check the region and adjust it after reconnecting.', 'warning')
    }
    // A replacement socket may bind the same views before the last preview
    // timer fires. Cancel this operation only, across all open MPR panes.
    for (const tab of viewerTabs.value) {
      if (!tab.mprSegmentationBeforeMove) continue
      for (const id of Object.values(tab.viewportViewIds ?? {})) {
        if (id) viewInteractionOperationScheduler.cancelOperation(id, { opType: VIEW_OPERATION_TYPES.mprSegmentation, actionType: 'move' })
      }
    }
    if (viewportDrag && (volumeInteractionByView.has(viewportDrag.viewId) || fusionReadings.recovering(viewportDrag.viewId))) {
      // Never queue a synthetic end for replay on the replacement socket.
      viewInteractionOperationScheduler.cancelOperation(viewportDrag.viewId, viewportDrag)
      viewportDrag.remote.clear()
      interruptViewportDrag()
    }
    volumeInteractionByView.clear()
    resetRemoteHover()
    fourDPlaybackStartTokens.clear()
    requestedPlayback.clear()
    viewerTabs.value = viewerTabs.value.map(original => {
      const item = interruptSegmentation(original)
      if (item.viewType === '4D') return { ...item, fourDIsPlaying: false }
      if ((item.viewType === 'PET' || item.viewType === 'MPR') && item.petInfo?.supportsPetWindowCheck) {
        // A bitmap from the previous socket can still finish decoding.
        return { ...item, petFrameVersion: null }
      }
      return item
    })
  }

  const {
    cleanupSocketListeners,
    configureBackendOrigin,
    connectBackend,
    connectionState,
    updateConnectionState
  } = useViewerWorkspaceConnection({
    backendOrigin,
    onWorkspaceExpired: () => {
      if (!socketMatchesOwner()) return
      invalidateApiSession()
      retireWorkspace(true)
      applyBackendOrigin(backendOrigin.value, { connect: true })
    },
    onViewUnavailable: viewId => {
      const owner = views.findTabByViewId(viewId)
      if (!owner) return
      views.closeTab(owner.key)
      showStatusToast(locale.value === 'zh-CN'
        ? '先前的视图已失效。请从序列列表重新打开。'
        : 'The previous view is unavailable. Reopen it from the series list.', 'warning', { durationMs: 8000 })
      reopenWarning = { id: statusToastId, tabKey: owner.key, missingViewId: viewId }
    },
    onConnected: async (connected) => {
      const current = () => connected() && socketMatchesOwner()
      if (!current()) return
      slabReadings.reconnect()
      resetRemoteHover()
      const resumeVolumes = views.rebindOpenViews({ deferVolumes: true })
      await initializeThreeDTransport(current)
      if (!current()) return
      restartThreeDWebRtcTransports()
      resumeVolumes()
    },
    onDisconnected: () => {
      slabReadings.disconnect()
      interruptViewSession()
    },
    onReconnecting: interruptViewSession,
    onFourDPhaseIndex: handleFourDPhaseIndex,
    onFourDPlaybackState: handleFourDPlaybackState,
    onHoverInfo: handleHoverInfo,
    onImageError: handleImageError,
    onImageUpdate: handleImageUpdate,
    isCurrentOwner: socketMatchesOwner,
    discardPendingMprBatches: () => {
      discardPendingMprBatches()
      views.discardPendingMprFrames()
    },
    onSliceResult: handleSliceResult,
    onImageMetadataUpdate: handleImageMetadataUpdate,
    onMprStateUpdate: handleMprStateUpdate,
    onViewProgress: handleViewProgress
  })

  provide(MPR_SEGMENTATION_OFFLINE, computed(() => segmentationOffline(connectionState.value)))

  // A transport reconnect can rebind the same view IDs. A replacement
  // service (even on the same port) or workspace cannot own those IDs.
  function retireWorkspace(expired = false): void {
    const hadImages = Boolean(viewerTabs.value.length || seriesList.value.length)
    socketOwner = undefined
    cleanupSocketListeners(true)
    workspaceEpoch.value++
    volumeInteractionByView.clear()
    slabReadings.clear()
    fusionReadings.clear()
    dismissStatusToast()
    message.value = ''
    for (const tab of viewerTabs.value) compareNavigation.forget(tab.key)
    mtfAnalysisRequestGuard.cancelAll()
    workspaceDocument.cancel()
    stackStaging.retire()
    activeSelection = ++nextSelection
    folderLoadRequestGuard.cancel()
    pendingLayoutDrops.clear()
    isLoadingFolder.value = false
    loadingSeriesCornerInfo.clear()
    seriesRegistrations.value.clear()
    viewInteractionOperationScheduler.cancel()
    resizeRenderScheduler.cancel()
    fusionAlphaCommitScheduler.cancel()
    viewportDrag = undefined
    if (trackpadZoomSession?.timeout != null) window.clearTimeout(trackpadZoomSession.timeout)
    trackpadZoomSession = null
    implicitDragInteractionIds.clear()
    pendingWindowAcks.clear()
    wheelScrollAccumulatorByViewport.clear()
    clearRegistrationDrag()
    interruptedRegistrations.clear()
    fourDPlaybackStartTokens.clear()
    requestedPlayback.clear()
    petUnitRefreshTimers.forEach(timer => window.clearTimeout(timer))
    petUnitRefreshTimers.clear()
    outstandingSettings.clear()
    stageReadyRenderKeys.clear()
    viewUnavailableNotice.value = null
    resetRemoteHover()
    views.retireWorkspace()
    if (!hadImages) return
    if (expired) {
      showStatusToast(locale.value === 'zh-CN'
        ? '断线期间工作区已过期。请重新打开原片。'
        : 'The workspace expired while disconnected. Reopen the source images.', 'warning', { durationMs: 10000 })
      reopenWarning = { id: statusToastId }
      return
    }
    showStatusToast(locale.value === 'zh-CN'
      ? '服务或工作区已更换，请重新打开原片。'
      : 'The service or workspace changed. Reopen the source images.', 'warning')
  }

  function setBackendOrigin(origin: string): boolean {
    const nextOrigin = origin.trim().replace(/\/+$/, '')
    if (!nextOrigin) {
      return false
    }

    const changed = backendOrigin.value !== nextOrigin
    if (changed && socketOwner) retireWorkspace()
    backendOrigin.value = nextOrigin
    configureBackendOrigin(nextOrigin)
    return changed
  }

  function applyBackendOrigin(origin: string, options: { connect?: boolean } = {}): void {
    const changed = setBackendOrigin(origin)
    if (!options.connect) {
      return
    }

    const isConnectionActive =
      connectionState.value === 'connected' ||
      connectionState.value === 'connecting' ||
      connectionState.value === 'reconnecting'
    if (hasStartedBackendConnection && !changed && isConnectionActive && socketMatchesOwner()) {
      return
    }

    hasStartedBackendConnection = true
    socketOwner = backendOwner()
    connectBackend()
  }

  function applyBackendStatus(status: BackendStatus): void {
    if (status.ready) {
      applyBackendOrigin(status.origin, { connect: true })
      return
    }

    if (status.starting && socketOwner) {
      invalidateApiSession()
      retireWorkspace()
    }
    setBackendOrigin(status.origin)
    if (status.starting) {
      updateConnectionState('starting')
      return
    }

    if (status.error) {
      updateConnectionState('disconnected')
    }
  }

  async function waitForBackendReady(): Promise<BackendStatus> {
    let timeoutMs = 20_000
    const startedAt = Date.now()
    const revision = workspaceEpoch.value
    do {
      if (workspaceEpoch.value !== revision) throw new Error('workspace-changed')
      const notice = backendNotice
      const latestStatus = await viewerRuntime.getBackendStatus()
      if (workspaceEpoch.value !== revision) throw new Error('workspace-changed')
      if (notice === backendNotice) {
        applyBackendStatus(latestStatus)
        // Keep a folder picked during application startup until the desktop
        // host has reported success or failure. Web and idle checks stay short.
        if (viewerRuntime.platform === 'desktop' && latestStatus.starting) {
          timeoutMs = DESKTOP_STARTUP_TIMEOUT_MS + 5_000
        }
        if (latestStatus.ready || (!latestStatus.starting && latestStatus.error)) return latestStatus
      }
      await new Promise<void>((resolve) => window.setTimeout(resolve, 250))
    } while (Date.now() - startedAt < timeoutMs)
    throw new Error('Backend service is not ready.')
  }

  async function ensureBackendConnection(): Promise<void> {
    if (connectionState.value === 'connected' || connectionState.value === 'connecting' || connectionState.value === 'reconnecting') {
      return
    }

    if (!backendConnectionPromise) {
      backendConnectionPromise = (async () => {
        const status = await waitForBackendReady()
        if (!status.ready) {
          throw new Error(status.error || 'Backend service is not ready.')
        }
      })().finally(() => {
        backendConnectionPromise = null
      })
    }

    await backendConnectionPromise
  }

  function finishTrackpadZoomSession(): void {
    const session = trackpadZoomSession
    if (!session) {
      return
    }
    if (session.timeout != null) {
      window.clearTimeout(session.timeout)
    }
    trackpadZoomSession = null
    handleViewportDrag({
      viewportKey: session.viewportKey,
      opType: VIEW_OPERATION_TYPES.zoom,
      phase: DRAG_ACTION_TYPES.end,
      deltaX: 0,
      deltaY: session.totalDeltaY,
      anchorX: session.anchorX,
      anchorY: session.anchorY,
      canvasWidth: session.canvasWidth,
      canvasHeight: session.canvasHeight,
      interactionId: session.interactionId
    })
  }

  function handleTrackpadPinchZoom(payload: {
    viewportKey: string
    deltaY: number
    canvasX?: number
    canvasY?: number
    canvasWidth?: number
    canvasHeight?: number
  }): void {
    if (!Number.isFinite(payload.deltaY) || payload.deltaY === 0) {
      return
    }
    if (trackpadZoomSession && trackpadZoomSession.viewportKey !== payload.viewportKey) {
      finishTrackpadZoomSession()
    }
    if (!trackpadZoomSession) {
      const interactionId = globalThis.crypto?.randomUUID?.() ?? `trackpad-zoom-${Date.now().toString(36)}`
      trackpadZoomSession = {
        anchorX: Number.isFinite(payload.canvasX) ? Number(payload.canvasX) : Math.max(1, Number(payload.canvasWidth) || 1) / 2,
        anchorY: Number.isFinite(payload.canvasY) ? Number(payload.canvasY) : Math.max(1, Number(payload.canvasHeight) || 1) / 2,
        canvasHeight: Math.max(1, Number(payload.canvasHeight) || 1),
        canvasWidth: Math.max(1, Number(payload.canvasWidth) || 1),
        interactionId,
        timeout: null,
        totalDeltaY: 0,
        viewportKey: payload.viewportKey
      }
      handleViewportDrag({
        viewportKey: payload.viewportKey,
        opType: VIEW_OPERATION_TYPES.zoom,
        phase: DRAG_ACTION_TYPES.start,
        deltaX: 0,
        deltaY: 0,
        anchorX: trackpadZoomSession.anchorX,
        anchorY: trackpadZoomSession.anchorY,
        canvasWidth: trackpadZoomSession.canvasWidth,
        canvasHeight: trackpadZoomSession.canvasHeight,
        interactionId
      })
    }
    const session = trackpadZoomSession
    session.canvasWidth = Math.max(1, Number(payload.canvasWidth) || session.canvasWidth)
    session.canvasHeight = Math.max(1, Number(payload.canvasHeight) || session.canvasHeight)
    session.totalDeltaY += payload.deltaY
    handleViewportDrag({
      viewportKey: session.viewportKey,
      opType: VIEW_OPERATION_TYPES.zoom,
      phase: DRAG_ACTION_TYPES.move,
      deltaX: 0,
      deltaY: session.totalDeltaY,
      anchorX: session.anchorX,
      anchorY: session.anchorY,
      canvasWidth: session.canvasWidth,
      canvasHeight: session.canvasHeight,
      interactionId: session.interactionId
    })
    if (session.timeout != null) {
      window.clearTimeout(session.timeout)
    }
    session.timeout = window.setTimeout(finishTrackpadZoomSession, TRACKPAD_PINCH_END_DELAY_MS)
  }

  function resolveWheelSliceDelta(
    tabKey: string,
    viewportKey: string,
    deltaY: number,
    deltaMode = 0,
    exact = false
  ): number {
    if (exact) {
      return normalizeViewportWheelScrollDelta(deltaY, true)
    }
    if (!Number.isFinite(deltaY) || deltaY === 0) {
      return 0
    }
    if (deltaMode !== 0 || Math.abs(deltaY) >= TRACKPAD_MOUSE_WHEEL_NOTCH_PX) {
      return deltaY > 0 ? 1 : -1
    }
    const key = `${tabKey}:${viewportKey}`
    const accumulated = (wheelScrollAccumulatorByViewport.get(key) ?? 0) + deltaY
    const steps = Math.trunc(accumulated / TRACKPAD_SCROLL_STEP_PX)
    wheelScrollAccumulatorByViewport.set(key, accumulated - steps * TRACKPAD_SCROLL_STEP_PX)
    return steps
  }

  function handleViewportWheel(payload: ViewportWheelInput): void {
    const tab = activeTab.value
    if (!tab) {
      return
    }

    const viewportKey = typeof payload === 'number' ? activeViewportKey.value : payload.viewportKey
    const deltaY = typeof payload === 'number' ? payload : payload.deltaY
    if (fusionReadings.recovering(tab.fusionViewIds?.[FUSION_OVERLAY_AXIAL_PANE_KEY])) return
    if (typeof payload !== 'number' && payload.ctrlKey) {
      setActiveViewportKey(viewportKey)
      handleTrackpadPinchZoom(payload)
      return
    }
    const viewId = getActiveViewIdForTab(tab, viewportKey)
    if (!viewId || isFourDPlaybackLocked(tab) || (!isStackLikeViewType(tab.viewType) && !isMprLikeViewType(tab.viewType))) {
      return
    }

    const normalizedDelta = resolveWheelSliceDelta(
      tab.key,
      viewportKey,
      deltaY,
      typeof payload === 'number' ? 0 : payload.deltaMode ?? 0,
      typeof payload !== 'number' && payload.exact === true
    )
    const scroll = normalizedDelta > 0 ? normalizedDelta : normalizedDelta < 0 ? normalizedDelta : 0
    if (tab.viewType === 'CompareStack') {
      const selected = typeof payload !== 'number' && payload.exact ? payload.compareSlice : undefined
      const layer = selected != null && Number.isSafeInteger(selected) && selected > 0 ? selected : undefined
      if (!scroll && layer == null) return
      const targets = resolveOperationTargets(tab, viewportKey, VIEW_OPERATION_TYPES.scroll)
      compareNavigation.move(tab, targets, scroll, layer, (viewId, delta) =>
        emitViewOperation({ viewId, opType: VIEW_OPERATION_TYPES.scroll, delta }))
      return
    }
    if (!scroll) {
      return
    }

    if (isMprLikeViewType(tab.viewType)) {
      if (isMprVolumeViewport(tab, viewportKey)) {
        return
      }
      if (!organMasks.beginBrushScroll(viewId)) return
      emitMprViewOperation(viewportKey, {
        opType: VIEW_OPERATION_TYPES.scroll,
        delta: scroll
      }, typeof payload === 'number' ? undefined : payload.onFourDScrollRejected)
      return
    }

    resolveOperationTargets(tab, viewportKey, VIEW_OPERATION_TYPES.scroll).forEach((target) => {
      emitViewOperation({
        viewId: target.viewId,
        opType: VIEW_OPERATION_TYPES.scroll,
        delta: scroll
      })
    })
  }

  function isFusionPetDisplayPane(viewportKey: string): boolean {
    const paneKey = resolveFusionPaneKey(viewportKey)
    return paneKey === FUSION_PET_AXIAL_PANE_KEY || paneKey === FUSION_PET_CORONAL_MIP_PANE_KEY
  }

  function resolveFusionPetWindowMax(tab: ViewerTabItem): number {
    const value = Number(tab.fusionInfo?.petWindowMax ?? DEFAULT_FUSION_PET_WINDOW_MAX)
    return Number.isFinite(value) ? Math.max(DEFAULT_FUSION_PET_WINDOW_MIN, value) : DEFAULT_FUSION_PET_WINDOW_MAX
  }

  function resolveFusionPetWindowDragSensitivity(windowMax: number): number {
    return Math.max(0.001, Math.abs(windowMax) * FUSION_PET_WINDOW_DRAG_RANGE_FRACTION)
  }

  function applyOptimisticFusionPetWindowRange(tabKey: string, petWindowMax: number): void {
    viewerTabs.value = viewerTabs.value.map((item) =>
      item.key === tabKey
        ? {
            ...item,
            fusionInfo: item.fusionInfo
              ? {
                  ...item.fusionInfo,
                  petWindowMin: DEFAULT_FUSION_PET_WINDOW_MIN,
                  petWindowMax
                }
              : item.fusionInfo
          }
        : item
    )
  }

  function handleFusionPetWindowDrag(
    tab: ViewerTabItem,
    payload: {
      deltaX: number
      deltaY: number
      opType: ViewOperationType
      phase: 'start' | 'move' | 'end'
      viewportKey: string
    },
    interactionId: string | undefined
  ): boolean {
    if (tab.viewType !== 'PETCTFusion' || payload.opType !== VIEW_OPERATION_TYPES.window || !isFusionPetDisplayPane(payload.viewportKey)) {
      return false
    }

    const paneKey = resolveFusionPaneKey(payload.viewportKey)
    const viewId = tab.fusionViewIds?.[paneKey] ?? ''
    if (!viewId || !interactionId || tab.pendingFusionPetUnit ||
        (!tab.fusionImages?.[paneKey] && !getSliceViewport(viewId))) {
      return true
    }

    if (payload.phase === DRAG_ACTION_TYPES.start) {
      fusionPetWindowDrag = { viewId, interactionId, originMax: resolveFusionPetWindowMax(tab) }
      return true
    }

    const drag = fusionPetWindowDrag
    if (drag?.viewId !== viewId || drag.interactionId !== interactionId) {
      return true
    }
    if (payload.phase === DRAG_ACTION_TYPES.end) {
      fusionPetWindowDrag = null
    }

    // A preview can arrive between the final move and release. Both carry
    // total displacement, so neither operation needs the most recent image.
    const baseMax = drag.originMax
    const dragSensitivity = resolveFusionPetWindowDragSensitivity(baseMax)
    const petWindowMax = Math.max(
      DEFAULT_FUSION_PET_WINDOW_MIN,
      baseMax + (Number(payload.deltaX || 0) - Number(payload.deltaY || 0)) * dragSensitivity
    )
    applyOptimisticFusionPetWindowRange(tab.key, petWindowMax)
    emitScheduledViewOperation({
      viewId,
      opType: VIEW_OPERATION_TYPES.fusionConfig,
      actionType: payload.phase,
      fusionPetWindowMin: DEFAULT_FUSION_PET_WINDOW_MIN,
      fusionPetWindowMax: petWindowMax
    })
    return true
  }

  function handleViewportDrag(payload: {
    deltaX: number
    deltaY: number
    opType: ViewOperationType
    phase: 'start' | 'move' | 'end'
    viewportKey: string
    canvasX?: number
    canvasY?: number
    canvasWidth?: number
    canvasHeight?: number
    interactionId?: string
    anchorX?: number
    anchorY?: number
  }): void {
    const tab = activeTab.value
    if (!tab || isFourDPlaybackLocked(tab) || fusionReadings.recovering(tab.fusionViewIds?.[FUSION_OVERLAY_AXIAL_PANE_KEY])) {
      return
    }

    if (payload.opType === VIEW_OPERATION_TYPES.scroll) {
      if (payload.phase !== DRAG_ACTION_TYPES.move || !payload.deltaY) {
        return
      }
      handleViewportWheel({
        viewportKey: payload.viewportKey,
        deltaY: payload.deltaY > 0 ? 1 : -1,
        exact: true
      })
      return
    }

    if (!STACK_DRAG_OPERATIONS.includes(payload.opType as (typeof STACK_DRAG_OPERATIONS)[number])) {
      return
    }

    const viewId = getActiveViewIdForTab(tab, payload.viewportKey)
    if (!viewId) {
      return
    }

    const ownsDrag =
      payload.opType === VIEW_OPERATION_TYPES.pan ||
      payload.opType === VIEW_OPERATION_TYPES.zoom ||
      payload.opType === VIEW_OPERATION_TYPES.window ||
      payload.opType === VIEW_OPERATION_TYPES.rotate3d
    const interactionKey = `${viewId}:${payload.opType}`
    const windowing = payload.opType === VIEW_OPERATION_TYPES.window
    // The PET intensity tool is a tagged window drag on the same 3D view.
    const volumeDrag = tab.viewType === '3D' && ownsDrag
    if (volumeDrag && connectionState.value !== 'connected') return
    if (ownsDrag && payload.phase === 'start') interruptViewportDrag()
    let resolvedInteractionId = typeof payload.interactionId === 'string' && payload.interactionId.trim()
      ? payload.interactionId
      : undefined
    if (ownsDrag && !resolvedInteractionId) {
      if (payload.phase === DRAG_ACTION_TYPES.start) {
        resolvedInteractionId = globalThis.crypto?.randomUUID?.() ??
          `${payload.opType}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
        implicitDragInteractionIds.set(interactionKey, resolvedInteractionId)
      } else {
        resolvedInteractionId = implicitDragInteractionIds.get(interactionKey)
      }
    } else if (ownsDrag && payload.phase === DRAG_ACTION_TYPES.start && resolvedInteractionId) {
      implicitDragInteractionIds.set(interactionKey, resolvedInteractionId)
    }
    // A tab change can flush the old pointer's final event after the next
    // tab is already active. Check its owner before any view-specific routing.
    if (ownsDrag) {
      if (payload.phase === 'start' && resolvedInteractionId) {
        const petGuard = windowing && !isMprVolumeViewport(tab, payload.viewportKey)
          ? petWindowGuard(tab, payload.viewportKey, viewId) : undefined
        if (petGuard === null) {
          implicitDragInteractionIds.delete(interactionKey)
          return warnWindowChanged()
        }
        viewportDrag = {
          petGuard,
          tabKey: tab.key, viewId, interactionId: resolvedInteractionId, opType: payload.opType, remote: new Set(),
          targets: resolveOperationTargets(tab, payload.viewportKey, payload.opType)
        }
        if (volumeDrag) {
          volumeInteractionByView.set(viewId, { id: resolvedInteractionId, startedAt: performance.now(), pendingChecks: 0 })
        }
      }
      if (!viewportDrag || viewportDrag.tabKey !== tab.key || viewportDrag.viewId !== viewId ||
          viewportDrag.opType !== payload.opType || viewportDrag.interactionId !== resolvedInteractionId) return
    }
    const clearCompletedInteraction = (): void => {
      if (payload.phase === DRAG_ACTION_TYPES.end && implicitDragInteractionIds.get(interactionKey) === resolvedInteractionId) {
        implicitDragInteractionIds.delete(interactionKey)
        if (ownsDrag) viewportDrag = undefined
      }
    }

    if (handleFusionPetWindowDrag(tab, payload, resolvedInteractionId)) {
      clearCompletedInteraction()
      return
    }

    const supportsCanvasPosition =
      payload.opType === VIEW_OPERATION_TYPES.rotate3d ||
      payload.opType === VIEW_OPERATION_TYPES.pan ||
      payload.opType === VIEW_OPERATION_TYPES.zoom ||
      payload.opType === VIEW_OPERATION_TYPES.window
    const registeredViewportRect = viewportElements.value[payload.viewportKey]?.getBoundingClientRect()
    const resolvedCanvasWidth =
      typeof payload.canvasWidth === 'number' && Number.isFinite(payload.canvasWidth) && payload.canvasWidth > 0
        ? payload.canvasWidth
        : registeredViewportRect?.width
    const resolvedCanvasHeight =
      typeof payload.canvasHeight === 'number' && Number.isFinite(payload.canvasHeight) && payload.canvasHeight > 0
        ? payload.canvasHeight
        : registeredViewportRect?.height
    const hasCanvasSize =
      supportsCanvasPosition &&
      typeof resolvedCanvasWidth === 'number' &&
      Number.isFinite(resolvedCanvasWidth) &&
      resolvedCanvasWidth > 0 &&
      typeof resolvedCanvasHeight === 'number' &&
      Number.isFinite(resolvedCanvasHeight) &&
      resolvedCanvasHeight > 0
    const hasCanvasPosition =
      hasCanvasSize &&
      typeof payload.canvasX === 'number' &&
      Number.isFinite(payload.canvasX) &&
      typeof payload.canvasY === 'number' &&
      Number.isFinite(payload.canvasY)

    const canvasPositionPayload = hasCanvasSize
      ? {
          ...(hasCanvasPosition ? { canvasX: payload.canvasX, canvasY: payload.canvasY } : {}),
          canvasWidth: resolvedCanvasWidth,
          canvasHeight: resolvedCanvasHeight
        }
      : {}
    const continuousPreviewContext = usesContinuousDragPreview(tab, payload.viewportKey)
    const hasDragInteractionId =
      ownsDrag && typeof resolvedInteractionId === 'string' && resolvedInteractionId.length > 0
    const interactionPayload = hasDragInteractionId
      ? {
          interactionId: resolvedInteractionId
        }
      : {}
    const zoomAnchorPayload =
      payload.opType === VIEW_OPERATION_TYPES.zoom &&
      typeof payload.anchorX === 'number' && Number.isFinite(payload.anchorX) &&
      typeof payload.anchorY === 'number' && Number.isFinite(payload.anchorY)
        ? { anchorX: payload.anchorX, anchorY: payload.anchorY }
        : {}
    if (payload.phase === DRAG_ACTION_TYPES.move && !payload.deltaX && !payload.deltaY && !hasCanvasPosition) {
      return
    }

    if (isMprLikeViewType(tab.viewType) && !isMprVolumeViewport(tab, payload.viewportKey)) {
      emitMprViewOperation(payload.viewportKey, {
        ...(windowing ? viewportDrag?.petGuard : {}),
        opType: payload.opType,
        actionType: payload.phase,
        x: payload.deltaX,
        y: payload.deltaY,
        ...canvasPositionPayload,
        ...interactionPayload,
        ...zoomAnchorPayload,
        previewFeedbackMode: resolveViewDragPreviewFeedbackMode(payload.opType, continuousPreviewContext)
      })
      clearCompletedInteraction()
      return
    }

    let targets: ReturnType<typeof resolveOperationTargets>
    if (ownsDrag && viewportDrag) {
      if (windowing) {
        targets = retainWindowTargets(tab, viewportDrag.targets)
      } else {
        const live = resolveOperationTargets(tab, payload.viewportKey, payload.opType)
        targets = viewportDrag.targets.filter(prior => live.some(now =>
          now.viewId === prior.viewId && now.viewportKey === prior.viewportKey))
      }
      for (const prior of viewportDrag.targets) {
        if (!targets.includes(prior)) interruptTarget(viewportDrag, prior)
      }
      viewportDrag.targets = targets
      if (windowing && !targets.length && payload.phase === 'end') warnWindowChanged()
    } else {
      targets = resolveOperationTargets(tab, payload.viewportKey, payload.opType)
    }
    targets.forEach((target) => {
      if (ownsDrag && payload.phase === 'move' && !getSliceViewport(target.viewId)) {
        viewportDrag?.remote.add(target.viewId)
      }
      emitScheduledViewOperation({
        viewId: target.viewId,
        opType: payload.opType,
        ...windowGuard(target),
        ...(windowing && target.viewId === viewId ? viewportDrag?.petGuard : {}),
        actionType: payload.phase,
        x: payload.deltaX,
        y: payload.deltaY,
        ...canvasPositionPayload,
        ...interactionPayload,
        ...zoomAnchorPayload,
        previewFeedbackMode: resolveViewDragPreviewFeedbackMode(payload.opType, continuousPreviewContext)
      })
    })
    clearCompletedInteraction()
  }

  // A gesture belongs to its initiating connection and pair. A frame revision
  // can change during the drag, so keep the source IDs, not the preview ID.
  function registrationOwner(tab: ViewerTabItem | null): string {
    if (tab?.viewType !== 'PETCTFusion') return ''
    const view = tab.fusionViewIds?.[FUSION_OVERLAY_AXIAL_PANE_KEY]
    const pair = tab.fusionSeriesIds
    if (!view || !pair?.ctSeriesId || !pair.petSeriesId) return ''
    return JSON.stringify([backendOrigin.value, getWorkspaceId(), tab.key, view, pair.ctSeriesId, pair.petSeriesId])
  }
  let registrationDrag: { owner: string; last: ViewOperationPayload } | undefined
  const interruptedRegistrations = new Set<string>()
  let registrationNoticeId: number | undefined
  function registrationNotice(text: string, tone: WorkspaceStatusToastTone): void {
    showStatusToast(text, tone, tone === 'warning' ? { durationMs: 9000 } : {})
    registrationNoticeId = statusToast.value?.id
  }
  function clearRegistrationNotice(): void {
    if (registrationNoticeId != null && statusToast.value?.id === registrationNoticeId) dismissStatusToast()
    registrationNoticeId = undefined
  }
  function notifyRegistrationInterrupted(): void {
    if (!interruptedRegistrations.size || document.hidden || connectionState.value !== 'connected') return
    const tab = activeTab.value
    if (!tab || !interruptedRegistrations.delete(registrationOwner(tab))) return
    const zh = locale.value === 'zh-CN'
    const message = tab.fusionRegistrationDragActive
      ? (zh ? '配准中断未保存。请关闭手动配准，核对后重新启用或重置。'
        : 'Registration interrupted, not saved. Turn off manual registration, check the alignment, then re-enable it or reset.')
      : (zh ? '操作中断未保存。手动配准仍开启，请核对后继续或重置。'
        : 'Gesture interrupted, not saved. Manual registration is still on. Check the alignment before continuing or resetting.')
    registrationNotice(message, 'warning')
  }
  function clearRegistrationDrag(): void {
    const drag = registrationDrag
    registrationDrag = undefined
    if (drag) viewInteractionOperationScheduler.cancelOperation(drag.last.viewId, drag.last)
  }
  function interruptRegistrationDrag(): void {
    const drag = registrationDrag
    if (!drag) return
    clearRegistrationDrag()
    const tab = viewerTabs.value.find(item => registrationOwner(item) === drag.owner)
    if (!tab?.fusionRegistrationDragActive || !tab.fusionManualRegistration) return
    if (connectionState.value === 'connected') {
      // Finish on the original overlay with the last valid sample. Do not
      // reproject a finger-up after rotation, resize, or a change of tab.
      tab.fusionRegistrationDragActive = false
      emitScheduledViewOperation({ ...drag.last, actionType: 'end' })
      if (drag.last.actionType === 'start') return
    }
    // A lost connection can leave an active drag on the server. Never replay
    // it. Keep save blocked until the user explicitly exits or resets.
    interruptedRegistrations.add(drag.owner)
    notifyRegistrationInterrupted()
  }
  watch([connectionState, backendOrigin, activeTabKey, () => activeTab.value?.fusionViewIds?.[FUSION_OVERLAY_AXIAL_PANE_KEY]], () => {
    clearRegistrationNotice()
    interruptRegistrationDrag()
    notifyRegistrationInterrupted()
  }, { flush: 'sync' })

  function handleFusionRegistrationDrag(payload: Parameters<ViewerWorkspaceState['handleFusionRegistrationDrag']>[0]): void {
    const tab = activeTab.value
    if (!tab || tab.viewType !== 'PETCTFusion' || !tab.fusionManualRegistration) {
      return
    }
    const viewportKey = resolveFusionPaneKey(payload.viewportKey)
    if (viewportKey !== FUSION_OVERLAY_AXIAL_PANE_KEY) {
      return
    }
    const viewId = tab.fusionViewIds?.[viewportKey] ?? ''
    if (!viewId) {
      return
    }
    const owner = registrationOwner(tab)
    if (!owner || connectionState.value !== 'connected' || fusionReadings.recovering(viewId)) return
    if (payload.phase === 'start') {
      if (tab.fusionRegistrationDragActive) {
        interruptedRegistrations.add(owner)
        notifyRegistrationInterrupted()
        return
      }
      clearRegistrationNotice()
    } else if (registrationDrag?.owner !== owner || registrationDrag.last.subOpType !== payload.subOpType) {
      return
    }
    if (payload.interrupted) return interruptRegistrationDrag()
    if (isViewerPerfDebugEnabled()) {
      fusionRegistrationDragTimingByView.set(viewId, {
        phase: payload.phase,
        sentAt: performance.now(),
        sequence: ++fusionRegistrationDragSequence,
        deltaX: payload.deltaX,
        deltaY: payload.deltaY,
        rotationDeltaDegrees: typeof payload.rotationDeltaDegrees === 'number' && Number.isFinite(payload.rotationDeltaDegrees)
          ? payload.rotationDeltaDegrees
          : null
      })
    }
    const operation: ViewOperationPayload = {
      viewId,
      opType: VIEW_OPERATION_TYPES.fusionRegistration,
      actionType: payload.phase,
      subOpType: payload.subOpType,
      x: payload.deltaX,
      y: payload.deltaY,
      anchorX: payload.anchorX,
      anchorY: payload.anchorY,
      currentX: payload.currentX,
      currentY: payload.currentY,
      pivotX: payload.pivotX,
      pivotY: payload.pivotY,
      rotationDeltaDegrees: payload.rotationDeltaDegrees
    }
    tab.fusionRegistrationDragActive = payload.phase !== 'end'
    registrationDrag = payload.phase === 'end' ? undefined : { owner, last: operation }
    emitScheduledViewOperation(operation)
  }

  // Refresh only missing planes once, without repeating the conversion.
  // A missing image is not evidence that the old unit is safe to edit.
  function refreshMissingPetUnitViews(tabKey: string, petUnit: string): void {
    window.clearTimeout(petUnitRefreshTimers.get(tabKey))
    petUnitRefreshTimers.set(tabKey, window.setTimeout(() => {
      petUnitRefreshTimers.delete(tabKey)
      const current = viewerTabs.value.find(item => item.key === tabKey)
      if (!current || !socketMatchesOwner() || connectionState.value !== 'connected') return
      const fusion = current.viewType === 'PETCTFusion'
      const pending = fusion ? current.pendingFusionPetUnit : current.pendingMprPetUnit
      if (pending?.unit !== petUnit) return
      const viewIds = current.viewType === 'PET' ? [current.viewId]
        : Object.values((fusion ? current.fusionViewIds : current.viewportViewIds) ?? {})
      for (const id of pending.views) {
        if (viewIds.includes(id)) void rebindViewTransport(id, getSliceViewport(id) ? 'slice-v1' : undefined)
      }
    }, 5000))
  }

  function applyCheckedPetConfig(tab: ViewerTabItem, input: {
    petUnit?: string
    petWindowMin?: number
    petWindowMax?: number
    petControlWindowMax?: number
    pseudocolorPreset?: string
  }): void {
    const info = tab.petInfo
    if (!info?.supportsPetWindowCheck || tab.pendingMprPetUnit) return
    const target = petWindowTarget(tab, activeViewportKey.value)
    if (!target) return warnWindowChanged()
    const op: ViewOperationPayload = {
      opType: VIEW_OPERATION_TYPES.petConfig, viewId: target.viewId, ...target.guard,
      ...(input.pseudocolorPreset ? { pseudocolorPreset: normalizePseudocolorPresetKey(input.pseudocolorPreset) } : {})
    }
    const unit = input.petUnit
    if (unit && unit !== info.petUnit) {
      if (!info.unitOptions?.some(option => option.unit === unit && option.available)) return
      // Never send the previous unit's bounds with a conversion. MPR has a
      // single display owner; one request produces three matched replies.
      op.petUnit = unit
      const pendingMprPetUnit = { unit, views: target.views }
      viewerTabs.value = viewerTabs.value.map(item => item.key === tab.key ? { ...item, pendingMprPetUnit } : item)
      refreshMissingPetUnitViews(tab.key, unit)
    } else {
      const min = input.petWindowMin, max = input.petWindowMax
      const control = input.petControlWindowMax
      if (control != null) {
        if (!Number.isFinite(control) || control <= 0 || control <= (min ?? info.petWindowMin ?? 0)) return warnWindowChanged()
        op.petControlWindowMax = control
      }
      if (min != null || max != null) {
        if (min == null || max == null || !Number.isFinite(max - min) || !(max > min)) return warnWindowChanged()
        op.petWindowMin = min
        op.petWindowMax = max
        if (max > (op.petControlWindowMax ?? info.controlWindowMax ?? Infinity)) op.petControlWindowMax = max
      }
      if (min == null && max == null && control == null && !input.pseudocolorPreset) return
    }
    interruptViewportDrag()
    emitViewOperation(op)
  }

  function handlePetConfigChange(payload: {
    pseudocolorPreset?: string
    petUnit?: string
    petWindowMin?: number
    petWindowMax?: number
    petControlWindowMax?: number
  }, options: { commitMontageDisplay?: boolean } = {}): void {
    const tab = activeTab.value
    if (!tab || !['PET', 'MPR', 'Montage', '3D', 'Layout', 'CompareStack'].includes(tab.viewType)) {
      return
    }
    if ((tab.viewType === 'PET' || tab.viewType === 'MPR') && tab.petInfo?.supportsPetWindowCheck &&
        (payload.petUnit || payload.petWindowMin != null || payload.petWindowMax != null || payload.petControlWindowMax != null)) {
      applyCheckedPetConfig(tab, payload)
      return
    }
    const { layoutSlot, comparePaneKey, petInfo: activePetInfo } = resolveViewportPetTarget(tab, activeViewportKey.value)
    const activeViewId = tab.viewType === 'MPR'
      ? getActiveMprOperationViewId(tab)
      : layoutSlot?.viewId
        ?? (comparePaneKey ? tab.compareViewIds?.[comparePaneKey] : null)
        ?? tab.viewId
    const sharesStandalonePetIntensity = tab.viewType === 'PET' || tab.viewType === 'Montage'
    const targetViewIds = tab.viewType === 'MPR'
      ? Object.values(tab.viewportViewIds ?? {}).filter((candidate): candidate is string => Boolean(candidate))
      : sharesStandalonePetIntensity
        ? viewerTabs.value
            .filter((item) => item.seriesId === tab.seriesId && item.viewType === 'PET' && item.viewId)
            .map((item) => item.viewId)
      : activeViewId
        ? [activeViewId]
        : []
    if (!activePetInfo || tab.pendingMprPetUnit) {
      return
    }

    const petUnit = payload.petUnit
    const targetUnitOption = petUnit
      ? activePetInfo.unitOptions?.find((option) => option.unit === petUnit && option.available)
      : null
    if (petUnit && !targetUnitOption) {
      return
    }
    const pseudocolorPreset = payload.pseudocolorPreset
      ? normalizePseudocolorPresetKey(payload.pseudocolorPreset)
      : null
    const unitChanged = Boolean(petUnit && petUnit !== activePetInfo.petUnit)
    const convertedUnitWindowMin = unitChanged && Number.isFinite(targetUnitOption?.autoWindowMin)
      ? Number(targetUnitOption?.autoWindowMin)
      : null
    const convertedUnitWindowMax = unitChanged && Number.isFinite(targetUnitOption?.autoWindowMax)
      ? Number(targetUnitOption?.autoWindowMax)
      : null
    const convertedUnitControlMax = unitChanged && Number.isFinite(targetUnitOption?.controlWindowMax)
      ? Number(targetUnitOption?.controlWindowMax)
      : null
    let petWindowMin = Number.isFinite(payload.petWindowMin)
      ? Number(payload.petWindowMin)
      : (convertedUnitWindowMin ?? activePetInfo.petWindowMin ?? DEFAULT_FUSION_PET_WINDOW_MIN)
    let petWindowMax = Number.isFinite(payload.petWindowMax)
      ? Number(payload.petWindowMax)
      : (convertedUnitWindowMax ?? activePetInfo.petWindowMax ?? DEFAULT_FUSION_PET_WINDOW_MAX)
    const petControlWindowMax = Number.isFinite(payload.petControlWindowMax)
      ? Number(payload.petControlWindowMax)
      : (convertedUnitControlMax ?? activePetInfo.controlWindowMax)
    const controlWindowClampedDisplay =
      payload.petControlWindowMax != null &&
      petControlWindowMax != null &&
      Number.isFinite(petControlWindowMax) &&
      petWindowMax > petControlWindowMax
    if (controlWindowClampedDisplay) {
      petWindowMin = DEFAULT_FUSION_PET_WINDOW_MIN
      petWindowMax = petControlWindowMax
    }
    const petWindowChanged =
      payload.petWindowMin != null ||
      payload.petWindowMax != null ||
      unitChanged ||
      controlWindowClampedDisplay
    const sendPetConfiguration = (viewId: string) => {
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.petConfig,
        ...(pseudocolorPreset && (viewId === activeViewId || tab.viewType === 'MPR')
          ? { pseudocolorPreset }
          : {}),
        ...(petUnit ? { petUnit } : {}),
        ...(payload.petWindowMin != null || payload.petWindowMax != null || unitChanged
          ? {
              petWindowMin,
              petWindowMax
            }
          : {}),
        ...(petControlWindowMax != null ? { petControlWindowMax } : {})
      })
    }
    // PET MPR thresholds and VOI statistics share the group's unit. Let
    // the server convert the group before any pane adopts the new label.
    if (tab.viewType === 'MPR' && petUnit && unitChanged) {
      const viewId = activeViewId || targetViewIds[0]
      if (!viewId) return
      const waiting = new Set([viewId])
      for (const key of MPR_VIEWPORT_KEYS) {
        const id = tab.viewportViewIds?.[key]
        if (id && tab.viewportImages?.[key]) waiting.add(id)
      }
      const pendingMprPetUnit = { unit: petUnit, views: [...waiting] }
      viewerTabs.value = viewerTabs.value.map(item => item.key === tab.key ? { ...item, pendingMprPetUnit } : item)
      sendPetConfiguration(viewId)
      refreshMissingPetUnitViews(tab.key, petUnit)
      return
    }
    const petIntensityChanged = petWindowChanged || petUnit != null || payload.petControlWindowMax != null
    const optimisticPetInfoPatch = {
      ...(pseudocolorPreset ? { pseudocolorPreset } : {}),
      ...(petUnit
        ? {
            petUnit,
            petUnitLabel: targetUnitOption?.label ?? petUnit,
            ...(convertedUnitWindowMin != null ? { autoWindowMin: convertedUnitWindowMin } : {}),
            ...(convertedUnitWindowMax != null ? { autoWindowMax: convertedUnitWindowMax } : {})
          }
        : {}),
      ...(petWindowChanged
        ? { petWindowMin, petWindowMax }
        : {}),
      ...(petControlWindowMax != null ? { controlWindowMax: petControlWindowMax } : {})
    }

    viewerTabs.value = viewerTabs.value.map((item) => {
      const isActiveItem = item.key === tab.key
      const isSharedIntensityItem =
        sharesStandalonePetIntensity &&
        petIntensityChanged &&
        item.seriesId === tab.seriesId &&
        (item.viewType === 'PET' || item.viewType === 'Montage')
      if (!isActiveItem && !isSharedIntensityItem) {
        return item
      }
      const itemPetInfoPatch = isActiveItem
        ? optimisticPetInfoPatch
        : {
            ...(petUnit
              ? {
                  petUnit,
                  petUnitLabel: targetUnitOption?.label ?? petUnit,
                  ...(convertedUnitWindowMin != null ? { autoWindowMin: convertedUnitWindowMin } : {}),
                  ...(convertedUnitWindowMax != null ? { autoWindowMax: convertedUnitWindowMax } : {})
                }
              : {}),
            ...(petWindowChanged ? { petWindowMin, petWindowMax } : {}),
            ...(petControlWindowMax != null ? { controlWindowMax: petControlWindowMax } : {})
          }
      const pendingDisplayState = petIntensityChanged
        ? {
            ...(petUnit ? { petUnit } : {}),
            ...(petWindowChanged ? { petWindowMin, petWindowMax } : {}),
            ...(petControlWindowMax != null ? { controlWindowMax: petControlWindowMax } : {})
          }
        : item.petSeriesDisplayPending
      return (
      isActiveItem
        ? {
            ...item,
            petSeriesDisplayPending: pendingDisplayState,
            ...(item.viewType === 'Layout' && layoutSlot
              ? {
                  layoutSlots: (item.layoutSlots ?? []).map((slot) =>
                    slot.id === layoutSlot.id && slot.petInfo
                      ? {
                          ...slot,
                          petInfo: {
                            ...slot.petInfo,
                            ...optimisticPetInfoPatch
                          },
                          ...(pseudocolorPreset ? { pseudocolorPreset } : {})
                        }
                      : slot
                  )
                }
              : item.viewType === 'CompareStack' && comparePaneKey
                ? {
                    comparePetInfos: {
                      ...(item.comparePetInfos ?? {}),
                      [comparePaneKey]: {
                        ...activePetInfo,
                        ...optimisticPetInfoPatch
                      }
                    },
                    ...(pseudocolorPreset
                      ? {
                          comparePseudocolorPresets: {
                            ...(item.comparePseudocolorPresets ?? {}),
                            [comparePaneKey]: pseudocolorPreset
                          }
                        }
                      : {})
                  }
                : {
                    petInfo: {
                      seriesId: item.seriesId,
                      ...(item.petInfo ?? {}),
                      ...itemPetInfoPatch
                    }
                  }),
            ...(pseudocolorPreset && item.viewType !== 'Layout' && item.viewType !== 'CompareStack'
              ? {
                  pseudocolorPreset,
                  ...(item.viewType === 'MPR'
                    ? {
                        viewportPseudocolorPresets: {
                          'mpr-ax': pseudocolorPreset,
                          'mpr-cor': pseudocolorPreset,
                          'mpr-sag': pseudocolorPreset
                        }
                      }
                    : {})
                }
              : {}),
            ...(item.viewType === 'Montage' && (pseudocolorPreset || (petWindowChanged && options.commitMontageDisplay !== false))
              ? {
                  montageDisplayRevision: Math.max(0, Math.trunc(item.montageDisplayRevision ?? 0)) + 1
                }
              : {}),
            ...(item.viewType === 'Montage' && petWindowChanged
              ? {
                  currentWindowInfo: {
                    ww: Math.max(0.0001, petWindowMax - petWindowMin),
                    wl: (petWindowMax + petWindowMin) / 2
                  },
                  windowLabel: `${targetUnitOption?.label ?? item.petInfo?.petUnitLabel ?? item.petInfo?.petUnit ?? 'PET'} ${formatWindowBounds(petWindowMin, petWindowMax).join('-')}`
                }
              : {})
          }
        : {
            ...item,
            petSeriesDisplayPending: pendingDisplayState,
            petInfo: {
              ...(item.petInfo ?? activePetInfo),
              ...itemPetInfoPatch
            },
            ...(item.viewType === 'Montage' && petWindowChanged && options.commitMontageDisplay !== false
              ? {
                  montageDisplayRevision: Math.max(0, Math.trunc(item.montageDisplayRevision ?? 0)) + 1
                }
              : {}),
            ...(item.viewType === 'Montage' && petWindowChanged
              ? {
                  currentWindowInfo: {
                    ww: Math.max(0.0001, petWindowMax - petWindowMin),
                    wl: (petWindowMax + petWindowMin) / 2
                  }
                }
              : {})
          }
      )
    })

    if (sharesStandalonePetIntensity && petIntensityChanged) {
      const sharedItem = viewerTabs.value.find(
        (item) =>
          item.seriesId === tab.seriesId &&
          (item.viewType === 'PET' || item.viewType === 'Montage') &&
          item.petInfo?.unitOptions?.length
      )
      views.rememberPetSeriesDisplayInfo(sharedItem?.petInfo)
    }

    if (!targetViewIds.length) {
      return
    }
    targetViewIds.forEach(sendPetConfiguration)
  }

  function markRegistrationSaved(stamp: string, kind: 'export' | 'session' = 'export') {
    const tab = activeTab.value
    if (!tab?.fusionInfo) return
    const target = registrationTarget(tab, kind)
    if (typeof target === 'string' || target.stamp !== stamp) return
    const info = tab.fusionInfo
    viewerTabs.value = viewerTabs.value.map(item => item.key === tab.key
      ? { ...item, fusionInfo: { ...info, registration: { ...info.registration, saved: true } } }
      : item)
  }
  const saveSessionRegistration = useSessionRegistrationSave(
    () => activeTab.value, () => locale.value === 'zh-CN', registrationNotice, stamp => markRegistrationSaved(stamp, 'session')
  )

  function handleFusionConfigChange(payload: {
    manualRegistration?: boolean
    pseudocolorPreset?: string
    petUnit?: string
    petWindowMin?: number
    petWindowMax?: number
    petControlWindowMax?: number
    petPanePseudocolorPreset?: string
    dismissFrameOfReferenceWarning?: boolean
    windowTarget?: 'ct' | 'pet'
    alpha?: number
    action?: 'reset' | 'save'
  }): void {
    const tab = activeTab.value
    if (!tab || tab.viewType !== 'PETCTFusion') {
      return
    }
    if (payload.dismissFrameOfReferenceWarning === true) {
      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key
          ? { ...item, fusionFrameOfReferenceWarningDismissed: true }
          : item
      )
      return
    }
    const viewId = tab.fusionViewIds?.[FUSION_OVERLAY_AXIAL_PANE_KEY] ?? Object.values(tab.fusionViewIds ?? {}).find(Boolean) ?? ''
    if (!viewId || fusionReadings.recovering(viewId)) {
      return
    }

    if (tab.fusionRegistrationDragActive && connectionState.value !== 'connected' &&
        (payload.manualRegistration != null || payload.action)) {
      registrationNotice(locale.value === 'zh-CN'
        ? '连接已断开，配准未保存。请重连后关闭手动配准并核对位置。'
        : 'Disconnected. Registration was not saved. Reconnect, turn off manual registration and check the alignment.', 'warning')
      return
    }
    if (tab.fusionRegistrationDragActive && !registrationDrag &&
        (payload.action === 'save' || payload.manualRegistration === true)) {
      interruptedRegistrations.add(registrationOwner(tab))
      notifyRegistrationInterrupted()
      return
    }
    if (typeof payload.manualRegistration === 'boolean') {
      clearRegistrationNotice()
      if (!payload.manualRegistration) {
        clearRegistrationDrag()
        interruptedRegistrations.delete(registrationOwner(tab))
        tab.fusionRegistrationDragActive = false
      }
      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key
          ? {
              ...item,
              fusionManualRegistration: payload.manualRegistration
            }
          : item
      )
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.fusionConfig,
        fusionManualRegistration: payload.manualRegistration
      })
      return
    }

    if (payload.petPanePseudocolorPreset) {
      const presetKey = normalizePseudocolorPresetKey(payload.petPanePseudocolorPreset)
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.fusionConfig,
        fusionPetPanePseudocolorPreset: presetKey
      })
      return
    }

    if (payload.windowTarget) {
      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key && item.fusionInfo
          ? { ...item, fusionInfo: { ...item.fusionInfo, fusionWindowTarget: payload.windowTarget } }
          : item
      )
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.fusionConfig,
        fusionWindowTarget: payload.windowTarget
      })
      return
    }

    if (payload.alpha != null && Number.isFinite(payload.alpha)) {
      const alpha = Math.max(0, Math.min(1, Number(payload.alpha)))
      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key && item.fusionInfo
          ? {
              ...item,
              fusionInfo: { ...item.fusionInfo, alpha },
              fusionPendingAlpha: {
                value: alpha,
                baseRevision: item.fusionPendingAlpha?.baseRevision ?? item.fusionInfo.revision
              },
              fusionComposites: Object.fromEntries(
                Object.entries(item.fusionComposites ?? {}).map(([paneKey, composite]) => [
                  paneKey,
                  composite ? { ...composite, alpha } : composite
                ])
              )
            }
          : item
      )
      fusionAlphaCommitScheduler.schedule({ viewId, alpha })
      return
    }

    if (payload.pseudocolorPreset) {
      const presetKey = normalizeFusionPetPseudocolorPresetKey(payload.pseudocolorPreset)
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.fusionConfig,
        pseudocolorPreset: presetKey
      })
      return
    }

    if (tab.pendingFusionPetUnit && (payload.petUnit || payload.petWindowMin != null ||
        payload.petWindowMax != null || payload.petControlWindowMax != null)) return
    if (payload.petUnit) {
      const petUnit = payload.petUnit
      const unitOption = tab.petInfo?.unitOptions?.find((option) => option.unit === petUnit && option.available)
      if (!unitOption) {
        return
      }
      fusionPetWindowDrag = null
      if (tab.fusionInfo?.petUnit !== petUnit) {
        const waiting = new Set([viewId])
        for (const key of FUSION_PANE_KEYS) {
          const id = tab.fusionViewIds?.[key]
          if (id && (tab.fusionImages?.[key] || getSliceViewport(id))) waiting.add(id)
        }
        const pendingFusionPetUnit = { unit: petUnit, views: [...waiting] }
        viewerTabs.value = viewerTabs.value.map(item => item.key === tab.key ? { ...item, pendingFusionPetUnit } : item)
        refreshMissingPetUnitViews(tab.key, petUnit)
      }
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.fusionConfig,
        fusionPetUnit: petUnit,
        ...(Number.isFinite(payload.petWindowMax)
          ? {
              fusionPetWindowMin: automaticPetLowerBound(unitOption, payload.petWindowMin, payload.petWindowMax),
              fusionPetWindowMax: payload.petWindowMax
            }
          : {})
      })
      return
    }

    if (payload.petControlWindowMax != null && Number.isFinite(payload.petControlWindowMax)) {
      const petControlWindowMax = Math.max(0.000001, Number(payload.petControlWindowMax))
      const currentPetWindowMax = Number(tab.fusionInfo?.petWindowMax ?? DEFAULT_FUSION_PET_WINDOW_MAX)
      const clampDisplayWindow = Number.isFinite(currentPetWindowMax) && currentPetWindowMax > petControlWindowMax
      const petWindowMin = clampDisplayWindow
        ? DEFAULT_FUSION_PET_WINDOW_MIN
        : tab.fusionInfo?.petWindowMin ?? DEFAULT_FUSION_PET_WINDOW_MIN
      const petWindowMax = clampDisplayWindow ? petControlWindowMax : currentPetWindowMax
      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key
          ? {
              ...item,
              ...(item.fusionInfo
                ? {
                    fusionInfo: {
                      ...item.fusionInfo,
                      petWindowMin,
                      petWindowMax
                    }
                  }
                : {}),
              ...(item.petInfo
                ? {
                    petInfo: {
                      ...item.petInfo,
                      controlWindowMax: petControlWindowMax,
                      ...(clampDisplayWindow ? { petWindowMin, petWindowMax } : {})
                    }
                  }
                : {})
            }
          : item
      )
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.fusionConfig,
        fusionPetControlWindowMax: petControlWindowMax
      })
      return
    }

    if (payload.petWindowMin != null || payload.petWindowMax != null) {
      const petWindowMin = Number.isFinite(payload.petWindowMin)
        ? Number(payload.petWindowMin)
        : (tab.fusionInfo?.petWindowMin ?? DEFAULT_FUSION_PET_WINDOW_MIN)
      const petWindowMax = Number.isFinite(payload.petWindowMax)
        ? Number(payload.petWindowMax)
        : (tab.fusionInfo?.petWindowMax ?? DEFAULT_FUSION_PET_WINDOW_MAX)
      viewerTabs.value = viewerTabs.value.map((item) =>
        item.key === tab.key
          ? {
              ...item,
              fusionInfo: item.fusionInfo
                ? {
                    ...item.fusionInfo,
                    petWindowMin,
                    petWindowMax
                  }
                : item.fusionInfo
            }
          : item
      )
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.fusionConfig,
        fusionPetWindowMin: petWindowMin,
        fusionPetWindowMax: petWindowMax
      })
      return
    }

    if (payload.action === 'save') {
      void saveSessionRegistration()
      return
    }
    if (payload.action) {
      if (payload.action === 'reset') {
        clearRegistrationNotice()
        clearRegistrationDrag()
        interruptedRegistrations.delete(registrationOwner(tab))
        viewerTabs.value = viewerTabs.value.map((item) =>
          item.key === tab.key
            ? {
                ...item,
                fusionRegistrationDragActive: false,
                fusionRegistrationResetRevision: (item.fusionRegistrationResetRevision ?? 0) + 1,
                fusionInfo: item.fusionInfo
                  ? {
                      ...item.fusionInfo,
                      registration: {
                        ...item.fusionInfo.registration,
                        translateRowMm: 0,
                        translateColMm: 0,
                        rotationDegrees: 0
                      }
                    }
                  : item.fusionInfo
              }
            : item
        )
      }
      emitViewOperation({
        viewId,
        opType: VIEW_OPERATION_TYPES.fusionRegistration,
        actionType: 'end',
        subOpType: payload.action
      })
    }
  }

  const handleFusionRegistrationLoad = useFusionRegistrationLoad(
    () => fusionReadings.recovering(activeTab.value?.fusionViewIds?.[FUSION_OVERLAY_AXIAL_PANE_KEY]) ? null : activeTab.value,
    () => locale.value === 'zh-CN', showStatusToast
  )

  function applyOptimisticMprCrosshair(payload: MprCrosshairInteractionPayload): void {
    if (
      (payload.phase !== DRAG_ACTION_TYPES.move && payload.phase !== DRAG_ACTION_TYPES.end) ||
      !isMprViewportKey(payload.viewportKey)
    ) {
      return
    }

    const viewportKey = payload.viewportKey
    const isRotateDrag = payload.mode === 'rotate'
    const optimisticPointer = getOptimisticMprCrosshairPointer(payload)
    viewerTabs.value = viewerTabs.value.map((item) => {
      if (item.key !== activeTabKey.value || !isMprLikeViewType(item.viewType)) {
        return item
      }

      const previousCrosshair = item.optimisticViewportCrosshairs?.[viewportKey] ?? item.viewportCrosshairs?.[viewportKey] ?? null
      const geometry = getTabViewportCrosshairGeometry(item, viewportKey)
      const phaseKey = getCurrentMprCrosshairPhaseKey(item)
      const update = {
        tabKey: item.key,
        viewportKey,
        phaseKey
      }
      const nextCrosshair = isRotateDrag
        ? (() => {
            const rotation = resolveOptimisticMprCrosshairRotation({
              lock: activeMprCrosshairDragLock.value,
              pointerX: optimisticPointer.x,
              pointerY: optimisticPointer.y,
              canvasWidth: optimisticPointer.canvasWidth,
              canvasHeight: optimisticPointer.canvasHeight,
              line: payload.line,
              update,
              currentHorizontalAngleRad: previousCrosshair?.horizontalAngleRad ?? geometry?.horizontalAngleRad ?? null,
              currentVerticalAngleRad: previousCrosshair?.verticalAngleRad ?? geometry?.verticalAngleRad ?? null
            })
            if (!rotation) {
              return null
            }
            const centerX = previousCrosshair?.centerX ?? geometry?.center.x ?? 0.5
            const centerY = previousCrosshair?.centerY ?? geometry?.center.y ?? 0.5
            return {
              ...(previousCrosshair ?? {}),
              centerX,
              centerY,
              hitRadius: previousCrosshair?.hitRadius ?? 0.025,
              horizontalPosition: centerY,
              verticalPosition: centerX,
              horizontalAngleRad: rotation.horizontalAngleRad,
              verticalAngleRad: rotation.verticalAngleRad,
              // MIP slab offsets are backend geometry. Stale offsets paired with local rotation can jump.
              horizontalSlabOffsetX: null,
              horizontalSlabOffsetY: null,
              verticalSlabOffsetX: null,
              verticalSlabOffsetY: null
            }
          })()
        : (() => {
            const optimisticCenter = resolveOptimisticMprCrosshairCenter({
              lock: activeMprCrosshairDragLock.value,
              pointerX: optimisticPointer.x,
              pointerY: optimisticPointer.y,
              update
            })
            return {
              ...(previousCrosshair ?? {}),
              centerX: optimisticCenter.x,
              centerY: optimisticCenter.y,
              hitRadius: previousCrosshair?.hitRadius ?? 0.025,
              horizontalPosition: optimisticCenter.y,
              verticalPosition: optimisticCenter.x,
              horizontalAngleRad: previousCrosshair?.horizontalAngleRad ?? null,
              verticalAngleRad: previousCrosshair?.verticalAngleRad ?? null
            }
          })()
      if (!nextCrosshair) {
        return item
      }
      const optimisticViewportCrosshairs = {
        ...(item.optimisticViewportCrosshairs ?? {}),
        [viewportKey]: nextCrosshair
      }
      return {
        ...item,
        optimisticViewportCrosshairs
      }
    })
  }

  function handleMprCrosshair(payload: MprCrosshairInteractionPayload): void {
    const context = getMprOperationContext(payload.viewportKey)
    if (!context) return
    // Start only establishes the drag anchor. Both move and end can change the shared pose.
    if (context.tab.viewType === '4D' && payload.phase !== DRAG_ACTION_TYPES.start) {
      views.invalidateFourDMprState(context.tab.key)
    }
    refreshActiveMprCrosshairDragLock(payload)
    applyOptimisticMprCrosshair(payload)
    emitMprCrosshairState({
      viewId: context.viewId,
      opType: payload.mode === 'rotate' ? VIEW_OPERATION_TYPES.mprOblique : VIEW_OPERATION_TYPES.crosshair,
      actionType: payload.phase,
      x: payload.x,
      y: payload.y,
      canvasX: payload.canvasX,
      canvasY: payload.canvasY,
      canvasWidth: payload.canvasWidth,
      canvasHeight: payload.canvasHeight,
      interactionId: payload.interactionId,
      line: payload.line
    })
  }

  function resolveCurrentSliceIndex(tab: ViewerTabItem, viewportKey: string): number | null {
    if (isMprLikeViewType(tab.viewType)) {
      return parseSliceLabel(tab.viewportSliceLabels?.[viewportKey as MprViewportKey])?.index ?? null
    }
    if (tab.viewType === 'CompareStack') {
      return parseSliceLabel(tab.compareSliceLabels?.[resolveComparePaneKey(viewportKey)])?.index ?? null
    }
    if (tab.viewType === 'Layout') {
      const slot = (tab.layoutSlots ?? []).find((candidate) => candidate.id === viewportKey)
      return parseSliceLabel(slot?.sliceLabel)?.index ?? null
    }
    if (tab.viewType === 'PETCTFusion') {
      return parseSliceLabel(tab.fusionSliceLabels?.[resolveFusionPaneKey(viewportKey)])?.index ?? null
    }
    return parseSliceLabel(tab.sliceLabel)?.index ?? null
  }

  function upsertMeasurementOverlay(
    list: MeasurementOverlay[],
    payload: {
      toolType: MeasurementToolType
      points: MeasurementDraftPoint[]
      measurementId?: string
      labelLines?: string[]
      scope?: DrawingScope
      sliceIndex?: number | null
    }
  ): MeasurementOverlay[] {
    const nextMeasurementId = payload.measurementId?.trim()
    if (!nextMeasurementId) {
      return list
    }

    const nextOverlay: MeasurementOverlay = {
      measurementId: nextMeasurementId,
      toolType: payload.toolType,
      points: payload.points,
      labelLines: payload.labelLines ?? [],
      scope: payload.scope ?? 'image',
      sliceIndex: payload.sliceIndex ?? null
    }

    const index = list.findIndex((measurement) => measurement.measurementId === nextMeasurementId)
    if (index === -1) {
      return [
        ...list.filter(
          (measurement) =>
            measurement.toolType !== nextOverlay.toolType ||
            !arePointSetsClose(measurement.points, nextOverlay.points)
        ),
        nextOverlay
      ]
    }

    return list.map((measurement, currentIndex) => (currentIndex === index ? nextOverlay : measurement))
  }

  function handleMeasurementCreate({ onUnconfirmed, ...payload }: {
    onUnconfirmed?: () => void
    viewportKey: string
    toolType: MeasurementToolType
    points: MeasurementDraftPoint[]
    measurementId?: string
    labelLines?: string[]
    scope?: DrawingScope
  }): void {
    const tab = activeTab.value
    if (tab && slabReadings.pending(getActiveViewIdForTab(tab, payload.viewportKey)) != null) {
      if (onUnconfirmed) queueMicrotask(onUnconfirmed)
      return
    }
    if (tab && !isFourDPlaybackLocked(tab) && (isStackLikeViewType(tab.viewType) || isMprLikeViewType(tab.viewType)) &&
        payload.measurementId?.trim() && getSliceViewport(getActiveViewIdForTab(tab, payload.viewportKey))) {
      const overlayPayload = {
        ...payload,
        scope: payload.scope ?? 'image',
        sliceIndex: resolveCurrentSliceIndex(tab, payload.viewportKey)
      }
      viewerTabs.value = viewerTabs.value.map((item) => {
        if (item.key !== tab.key) {
          return item
        }

        if (isMprLikeViewType(item.viewType) || item.viewType === 'CompareStack' || item.viewType === 'Layout') {
          return {
            ...item,
            viewportMeasurements: {
              ...(item.viewportMeasurements ?? {}),
              [payload.viewportKey]: upsertMeasurementOverlay(
                item.viewportMeasurements?.[payload.viewportKey as MprViewportKey] ?? [],
                overlayPayload
              )
            }
          }
        }

        return {
          ...item,
          measurements: upsertMeasurementOverlay(item.measurements ?? [], overlayPayload)
        }
      })
    }

    emitMeasurementOperation({
      ...payload,
      phase: DRAG_ACTION_TYPES.end
    }, onUnconfirmed)
  }

  function handleMeasurementDelete(payload: { viewportKey: string; measurementId: string }): void {
    const tab = activeTab.value
    if (!tab || isFourDPlaybackLocked(tab) || (!isStackLikeViewType(tab.viewType) && !isMprLikeViewType(tab.viewType)) || !payload.measurementId) {
      return
    }

    const operationPayload: ViewOperationInput = {
      opType: VIEW_OPERATION_TYPES.measurement,
      actionType: 'delete',
      measurementId: payload.measurementId,
      viewportKey: payload.viewportKey
    }
    if (routeRemoteDrawing(tab, payload.viewportKey, operationPayload)) return

    viewerTabs.value = viewerTabs.value.map((item) => {
      if (item.key !== tab.key) {
        return item
      }

        if (isMprLikeViewType(item.viewType) || item.viewType === 'CompareStack' || item.viewType === 'Layout') {
          return {
            ...item,
            viewportMeasurements: {
            ...(item.viewportMeasurements ?? {}),
            [payload.viewportKey]: (item.viewportMeasurements?.[payload.viewportKey as MprViewportKey] ?? []).filter(
              (measurement) => measurement.measurementId !== payload.measurementId
            )
          }
        }
      }

      return {
        ...item,
        measurements: (item.measurements ?? []).filter((measurement) => measurement.measurementId !== payload.measurementId)
      }
    })

    if (isMprLikeViewType(tab.viewType)) {
      emitMprViewOperation(payload.viewportKey, operationPayload)
      return
    }

    const viewId = getActiveViewIdForTab(tab, payload.viewportKey)
    if (!viewId) {
      return
    }

    emitViewOperation({
      viewId,
      ...operationPayload
    })
  }

  function handleMeasurementDraft(payload: {
    viewportKey: string
    toolType: MeasurementToolType
    phase: 'start' | 'move' | 'end'
    points: MeasurementDraftPoint[]
    scope?: DrawingScope
  }): void {
    emitMeasurementOperation(payload)
  }

  function handleAnnotationOperation(payload: {
    viewportKey: string
    annotationId?: string
    actionType: 'end' | 'delete'
    toolType?: string
    points?: MeasurementDraftPoint[]
    text?: string
    color?: string
    size?: string
    scope?: DrawingScope
    sliceIndex?: number | null
  }): void {
    emitAnnotationOperation(payload)
  }

  function clearActiveTabMtf(): void {
    updateActiveTabMtfState((item) => ({
      ...item,
      mtfState: null
    }))
  }

  async function openSeriesViewWithHangingProtocol(
    seriesId: string,
    viewType: ViewType,
    options: OpenSeriesViewOptions = {}
  ): Promise<void> {
    const epoch = workspaceEpoch.value
    await ensureBackendConnection()
    if (workspaceEpoch.value !== epoch) return
    const series = seriesList.value.find((item) => item.seriesId === seriesId) ?? null
    if (series?.isImageSeries === false && viewType !== 'Tag') {
      await views.openSeriesView(seriesId, 'Tag')
      return
    }

    if (viewType !== 'Stack' || options.useHangingProtocol === false) {
      await views.openSeriesView(seriesId, viewType)
      if (workspaceEpoch.value !== epoch) return
      if (viewType === 'Montage' && Number.isFinite(options.montageSliceIndex)) {
        const requestedIndex = Math.max(0, Math.trunc(Number(options.montageSliceIndex)))
        viewerTabs.value = viewerTabs.value.map((item) =>
          item.viewType === 'Montage' && item.seriesId === seriesId
            ? {
                ...item,
                montageSelectedSliceIndex: Math.min(
                  requestedIndex,
                  Math.max(0, Number(item.montageSliceCount ?? 1) - 1)
                ),
                montageScrollRequestRevision: (item.montageScrollRequestRevision ?? 0) + 1
              }
            : item
        )
      }
      return
    }

    const rule = findMatchingHangingProtocolRule(hangingProtocolRules.value, series)
    if (!rule) {
      await views.openSeriesView(seriesId, viewType)
      return
    }

    await views.openSeriesView(seriesId, 'Stack')
    if (workspaceEpoch.value === epoch) await views.openLayoutView(createLayoutTemplateFromHangingProtocolRule(rule))
  }

  const { openKeySlice, cancelKeySlice } = useKeySliceNavigation({
    series: seriesList,
    active: activeTab,
    owner: () => JSON.stringify([workspaceEpoch.value, backendOrigin.value, getWorkspaceId()]),
    async identify(seriesId, index, expectedDataVersion, signal) {
      const request = pinWorkspaceRequest(backendOwner(), signal)
      await ensureBackendConnection()
      return requestKeySliceIdentity(seriesId, index, expectedDataVersion, request)
    },
    open: series => views.openSeriesView(series.seriesId, resolvePrimaryTwoDimensionalViewType(series)),
    requested: viewId => getSliceViewport(viewId)?.requestedIndex,
    jump: deltaY => handleViewportWheel({ viewportKey: 'single', deltaY, exact: true }),
    warn: () => showStatusToast(locale.value === 'zh-CN'
      ? '无法核对关键切片的原片，请重新载入完整序列或更新服务。'
      : 'Could not verify this key slice. Reload the full series or update the server.', 'warning')
  })

  function handleMontageStateChange(payload: {
    tabKey: string
    columnCount?: number
    selectedSliceIndex?: number
    scrollTop?: number
    transform?: MontageTransformInfo
    windowInfo?: WindowLevelInfo
    commonInfoExpanded?: boolean
  }): void {
    const sourceTab = viewerTabs.value.find((item) => item.key === payload.tabKey && item.viewType === 'Montage')
    viewerTabs.value = viewerTabs.value.map((item) => {
      if (item.key !== payload.tabKey || item.viewType !== 'Montage') {
        return item
      }
      const sliceCount = Math.max(0, Math.trunc(Number(item.montageSliceCount ?? 0)))
      const nextItem = {
        ...item,
        ...(Number.isFinite(payload.columnCount)
          ? { montageColumnCount: Math.min(6, Math.max(2, Math.trunc(Number(payload.columnCount)))) }
          : {}),
        ...(Number.isFinite(payload.selectedSliceIndex)
          ? {
              montageSelectedSliceIndex: Math.min(
                Math.max(0, Math.trunc(Number(payload.selectedSliceIndex))),
                Math.max(0, sliceCount - 1)
              )
            }
          : {}),
        ...(Number.isFinite(payload.scrollTop)
          ? { montageScrollTop: Math.max(0, Number(payload.scrollTop)) }
          : {}),
        ...(payload.transform
          ? { montageTransformState: normalizeMontageTransform(payload.transform) }
          : {}),
        ...(typeof payload.commonInfoExpanded === 'boolean'
          ? { montageCommonInfoExpanded: payload.commonInfoExpanded }
          : {})
      }
      return payload.windowInfo ? applyMontageWindowInfoToTab(nextItem, payload.windowInfo) : nextItem
    })
    if (sourceTab?.petInfo && payload.windowInfo && activeTabKey.value === payload.tabKey) {
      handlePetConfigChange({
        petWindowMin: payload.windowInfo.wl - payload.windowInfo.ww / 2,
        petWindowMax: payload.windowInfo.wl + payload.windowInfo.ww / 2
      }, { commitMontageDisplay: false })
    }
  }

  async function openViewWithHangingProtocol(viewType: ViewType): Promise<void> {
    if (!selectedSeriesId.value) {
      return
    }
    await openSeriesViewWithHangingProtocol(selectedSeriesId.value, viewType)
  }

  async function openLayoutViewWithBackend(template: ViewerLayoutTemplate): Promise<void> {
    const epoch = workspaceEpoch.value
    await ensureBackendConnection()
    if (workspaceEpoch.value === epoch) await views.openLayoutView(template)
  }

  async function openSeriesCompareWithBackend(sourceSeriesId: string, targetSeriesId: string): Promise<void> {
    const epoch = workspaceEpoch.value
    await ensureBackendConnection()
    if (workspaceEpoch.value === epoch) await views.openSeriesCompare(sourceSeriesId, targetSeriesId)
  }

  // Directory traversal can finish out of order. Only a nonempty selection
  // supersedes another batch. Dismissing the picker keeps a pending drop alive.
  let nextSelection = 0
  let activeSelection = 0

  // A sidebar drag has no upload. It can still replace a file drop whose
  // directory or registration is pending, even if the cell still looks empty.
  type LayoutDrop = { tabKey: string; slotId: string }
  const pendingLayoutDrops = new Set<LayoutDrop>()

  function discardLayoutDrops(tabKey: string, slotId?: string): void {
    for (const drop of pendingLayoutDrops) {
      if (tabKey === drop.tabKey && (slotId === undefined || slotId === drop.slotId)) {
        pendingLayoutDrops.delete(drop)
      }
    }
  }

  function chooseFolder(mode?: WebUploadPickMode): Promise<void> {
    return loadDicomSelection(viewerRuntime.chooseFolder(mode), 'sidebar')
  }

  function loadDroppedDicomFiles(drop: DicomDropInput): Promise<void> {
    return loadDicomSelection(viewerRuntime.resolveDroppedDicomSources(drop), 'sidebar')
  }

  function loadDicomPaths(paths: string[]): Promise<void> {
    return loadDicomSelection(viewerRuntime.resolveDicomPathSources(paths), 'launch')
  }

  async function handleLayoutSlotDicomDrop(payload: LayoutDrop & { drop: DicomDropInput }): Promise<void> {
    const target = { tabKey: payload.tabKey, slotId: payload.slotId }
    pendingLayoutDrops.add(target)
    try {
      await loadDicomSelection(viewerRuntime.resolveDroppedDicomSources(payload.drop), target)
    } finally {
      pendingLayoutDrops.delete(target)
    }
  }

  async function loadDicomSelection(
    pending: Promise<DicomLoadSelection | null>,
    target: 'sidebar' | 'launch' | LayoutDrop
  ): Promise<void> {
    const selectedWorkspace = getWorkspaceId()
    const selectionId = ++nextSelection
    const hasTarget = () => typeof target !== 'object' || pendingLayoutDrops.has(target)
    const selection = await pending
    if (!selection || selectionId < activeSelection || !hasTarget()) return
    const sources = Array.isArray(selection) ? selection : [selection]
    if (!sources.length) {
      message.value = ''
      showStatusToast(workspaceStatusCopy.value.folderLoadFailed, 'warning')
      return
    }

    activeSelection = selectionId
    // The cell can still be empty while the server is creating a view for
    // an earlier sidebar drop. Retire it before starting the new upload.
    if (typeof target === 'object') views.cancelLayoutSlotRequest(target.tabKey, target.slotId)
    let firstSeriesId = ''
    let selectNext = target === 'launch' || (target === 'sidebar' && !selectedSeriesId.value)
    for (const [index, source] of sources.entries()) {
      if (source.kind === 'files' && selectedWorkspace !== getWorkspaceId()) return
      const loadedSeries = await loadDicomSource(source, { selectLoadedSeries: selectNext }, hasTarget)
      // A cancelled source must not start the next upload, open a tab or
      // replace a later transfer's progress with an empty-selection warning.
      if (selectionId !== activeSelection || !hasTarget()) return
      if (!loadedSeries.length) continue
      if (selectNext) {
        firstSeriesId = selectedSeriesId.value
        selectNext = false
      }
      if (typeof target === 'object') {
        const series = resolveLayoutStackDropSeries(loadedSeries)
        if (!series) {
          if (index === sources.length - 1) showStatusToast(workspaceStatusCopy.value.noUsableSeries, 'warning')
          continue
        }
        const loaded = await views.setLayoutSlotSeries({
          tabKey: target.tabKey, slotId: target.slotId, series, activateSlot: false
        })
        if (loaded && selectionId === activeSelection && hasTarget()) notifyLayoutSlotLoaded(target.tabKey, target.slotId)
        return
      }
    }

    // Later files may replace the first registration and retire all its tabs.
    // Open launch files only after the final slice list is known.
    if (target !== 'launch' || !firstSeriesId) return
    const firstSeries = seriesList.value.find(series => series.seriesId === firstSeriesId)
    if (firstSeries) {
      views.selectSeries(firstSeriesId)
      await openSeriesViewWithHangingProtocol(firstSeriesId, resolveInitialSeriesViewType(firstSeries))
    }
  }

  function resolveDroppedLayoutSeries(payload: {
    seriesId: string
    folderPath?: string
    seriesInstanceUid?: string | null
  }): FolderSeriesItem | null {
    const candidates = seriesList.value.filter((item) => item.seriesId === payload.seriesId)
    const hasSnapshotIdentity = Boolean(payload.folderPath || payload.seriesInstanceUid)
    if (!hasSnapshotIdentity) {
      return candidates[0] ?? null
    }

    return (
      candidates.find((item) => {
        const folderMatches = payload.folderPath ? item.folderPath === payload.folderPath : true
        const uidMatches = payload.seriesInstanceUid ? item.seriesInstanceUid === payload.seriesInstanceUid : true
        return folderMatches && uidMatches
      }) ?? null
    )
  }

  async function handleLayoutSlotSeriesDrop(payload: {
    tabKey: string
    slotId: string
    seriesId: string
    folderPath?: string
    seriesInstanceUid?: string | null
  }): Promise<void> {
    const series = resolveDroppedLayoutSeries(payload)
    if (!series) {
      showStatusToast(workspaceStatusCopy.value.noUsableSeries, 'warning')
      return
    }
    if (!isLayoutStackDropSeriesSupported(series)) {
      showStatusToast(workspaceStatusCopy.value.noUsableSeries, 'warning')
      return
    }

    discardLayoutDrops(payload.tabKey, payload.slotId)
    const loaded = await views.setLayoutSlotSeries({
      tabKey: payload.tabKey,
      slotId: payload.slotId,
      series,
      activateSlot: false
    })
    if (loaded) notifyLayoutSlotLoaded(payload.tabKey, payload.slotId)
  }

  async function applyLoadedDicomSeries(
    data: LoadFolderResponse,
    options: LoadFolderSeriesOptions = {}
  ): Promise<FolderSeriesItem[]> {
    if (!currentRegistration(data)) return []
    const { openFirstSeriesView = false, selectLoadedSeries = true } = options
    const previousById = new Map(seriesList.value.map(series => [series.seriesId, series]))
    const removed = new Set(data.removedSeriesIds ?? [])
    const recovery = data.registrationRecovery
    if (recovery) {
      const active = new Set(recovery.activeSeriesIds)
      for (const series of previousById.values()) {
        if (!active.has(series.seriesId)) removed.add(series.seriesId)
        for (const phase of series.fourDPhases ?? []) {
          if (phase.seriesId && !active.has(phase.seriesId)) removed.add(phase.seriesId)
        }
      }
    }
    const retired = new Set([...(data.changedSeriesIds ?? []), ...removed])
    // A successful import can invalidate a cycle without changing the bytes
    // of its other members. Stop even cached playback before replacing the list.
    const conflicts = new Set(data.seriesList?.filter(item =>
      isFourDSourceConflict(item.viewCapabilities?.['4d'])
    ).map(item => item.seriesId))
    if (conflicts.size) {
      const invalidCycles = viewerTabs.value.filter(tab => tab.viewType === '4D' &&
        (conflicts.has(tab.seriesId) || tab.fourDPhaseItems?.some(phase => phase.seriesId && conflicts.has(phase.seriesId)))
      )
      if (invalidCycles.length) {
        invalidCycles.forEach(tab => views.closeTab(tab.key))
        viewUnavailableNotice.value = { viewType: '4D', blockedCode: 'phase-source-conflict' }
      }
    }
    views.clearWithdrawnLayoutSlots(retired)
    for (const id of retired) {
      loadingSeriesCornerInfo.delete(id)
      seriesRegistrations.value.delete(id)
      views.removeSeries(id)
    }
    const registered = Boolean(data.changedSeriesIds || data.removedSeriesIds || data.retiredMaskSeriesIds)
    const registration = ++registrationSequence
    // Linked image summaries can be returned when only their presentation state was registered.
    const retiredMasks = data.retiredMaskSeriesIds ?? (registered
      ? (data.seriesList ?? []).map(series => series.seriesId).filter(id => previousById.has(id))
      : [])
    for (const id of retiredMasks) {
      if (!removed.has(id)) seriesRegistrations.value.set(id, registration)
    }
    const batchRevision = `${performance.timeOrigin}-${registration}`
    // A cancelled selection may have replaced an existing image or its presentation.
    // Restore those sidebar entries without opening new sources from the cancelled import.
    const restored = recovery?.seriesList.filter(item => previousById.has(item.seriesId) && !removed.has(item.seriesId))
      .map(item => ({ ...item, sourceRevision: batchRevision }))
    if (restored?.length) seriesList.value = mergeLoadedFolderSeries(seriesList.value, restored).seriesList
    const incomingSeries: FolderSeriesItem[] = (data.seriesList ?? []).map(series => {
      const previous = previousById.get(series.seriesId)
      const sourceRevision = !retired.has(series.seriesId) && previous?.sourceRevision || (registered ? batchRevision : undefined)
      return sourceRevision ? { ...series, sourceRevision } : series
    })
    if (!incomingSeries.length) {
      acknowledgeRegistration(data)
      message.value = ''
      showStatusToast(workspaceStatusCopy.value.noUsableSeries, 'warning')
      return []
    }

    const { seriesList: nextSeriesList, loadedSeries, appendedSeries } = mergeLoadedFolderSeries(
      seriesList.value,
      incomingSeries
    )
    seriesList.value = nextSeriesList
    acknowledgeRegistration(data)

    const nextSeriesId = options.requestedSeriesId !== undefined
      ? loadedSeries.find(row => row.seriesId === options.requestedSeriesId)?.seriesId
      : appendedSeries[0]?.seriesId ?? loadedSeries[0]?.seriesId ?? selectedSeriesId.value
    const nextSeries = nextSeriesList.find((item) => item.seriesId === nextSeriesId) ?? null
    if (selectLoadedSeries && nextSeriesId) {
      views.selectSeries(nextSeriesId)
    }

    message.value = ''
    if (openFirstSeriesView && nextSeriesId) {
      await openSeriesViewWithHangingProtocol(nextSeriesId, resolveInitialSeriesViewType(nextSeries))
    }

    return loadedSeries
  }

  async function loadDicomSource(
    source: DicomLoadSource,
    options: LoadFolderSeriesOptions,
    hasTarget: () => boolean
  ): Promise<FolderSeriesItem[]> {
    const request = folderLoadRequestGuard.start()
    const loadKey = source.kind === 'path' ? 'path:' + source.path : source.kind
    loadNotices.clear('upload-progress')
    const selectedWorkspace = getWorkspaceId()
    const uploadTotalBytes = getUploadSourceTotalBytes(source)
    isLoadingFolder.value = true

    try {
      await ensureBackendConnection()
      if (!folderLoadRequestGuard.isCurrent(request.token)) return []
      if (source.kind === 'files' && (selectedWorkspace !== getWorkspaceId() || !hasTarget())) return []
      const data = await loadDicomSourceData(source, request.signal, undefined, {
        start() {
          if (!hasTarget()) throw new Error('workspace-changed')
          showDicomUploadToast({ loaded: 0, total: uploadTotalBytes, percent: uploadTotalBytes > 0 ? 0 : null })
        },
        progress(event) {
          if (folderLoadRequestGuard.isCurrent(request.token) && loadNotices.owns('upload-progress')) {
            showDicomUploadToast(normalizeUploadProgress(event, uploadTotalBytes))
          }
        }
      })

      if (!folderLoadRequestGuard.isCurrent(request.token)) return []
      if (!data) {
        loadNotices.clear('upload-progress')
        return []
      }

      const loadedSeries = await applyLoadedDicomSeries(data, options)
      if (folderLoadRequestGuard.isCurrent(request.token)) {
        loadNotices.clear('upload-progress')
        if (loadedSeries.length) loadNotices.clear(loadKey)
      }

      return loadedSeries
    } catch (error) {
      if (!folderLoadRequestGuard.isCurrent(request.token)) {
        return []
      }
      message.value = ''
      // Upload failures may include server responses or form data with patient and path information.
      const uploading = source.kind === 'files'
      showStatusToast(uploading ? webUploadError(error, locale.value === 'zh-CN') : buildLoadFailureToastMessage(error), 'error')
      loadNotices.mark(loadKey)
      if (!uploading) console.error(viewerDiagnostic('Failed to import DICOM data.', error))
      return []
    } finally {
      if (folderLoadRequestGuard.isCurrent(request.token)) {
        isLoadingFolder.value = false
        folderLoadRequestGuard.finish(request.token)
      }
    }
  }

  async function loadDicomSourceData(
    source: DicomLoadSource,
    signal: AbortSignal,
    pinned?: { origin: string; workspace: string },
    feedback?: { start(): void; progress(event: DicomUploadProgress): void }
  ) {
    const owner = pinned ?? backendOwner()
    const { postApi, postDicomUpload } = await loadTypedApi()
    if (signal.aborted) throw new Error('workspace-changed')
    const config=pinned ? pinWorkspaceRequest(pinned,signal) : {signal}
    if (source.kind === 'server-sample') {
      return postApi('LoadSampleFolderApiV1DicomLoadSamplePost', undefined, { signal })
    }

    if (source.kind === 'files') {
      if (!reviewWebUpload) throw new Error('Upload review unavailable')
      const valid = () => !signal.aborted && owner.workspace === getWorkspaceId() && owner.origin === backendOrigin.value
      if (!valid()) return null
      const result = await reviewWebUpload(source.files, owner.origin, (files, request, progress, retention, groups) => {
        if (!valid()) throw new Error('workspace-changed')
        feedback?.start()
        return postDicomUpload(files, request, event => {
          if (!valid() || request?.signal?.aborted) return
          progress?.(event)
          feedback?.progress(event)
        }, retention, groups)
      }, signal)
      return valid() ? result : null
    }

    return postApi(
      'LoadFolderApiV1DicomLoadFolderPost',
      {
        folderPath: source.path
      },
      config
    )
  }

  function observeSurfaces(payload: WorkspaceReadyPayload): void {
    if (typeof ResizeObserver === 'undefined' || (!payload.element && !resizeObserver)) {
      return
    }

    if (!resizeObserver) {
      resizeObserver = new ResizeObserver(() => {
        resizeRenderScheduler.schedule()
      })
    }

    // Promoting an MPR thumbnail changes two render sizes while the outer
    // phone viewport stays fixed. Reuse subscriptions across focus changes.
    const next = new Set<HTMLElement>()
    if (payload.element) {
      next.add(payload.element)
      for (const pane of Object.values(payload.viewportElements ?? {})) {
        if (pane) next.add(pane)
      }
    }
    for (const pane of observedSurfaces) {
      if (!next.has(pane)) resizeObserver.unobserve(pane)
    }
    for (const pane of next) {
      if (!observedSurfaces.has(pane)) resizeObserver.observe(pane)
    }
    observedSurfaces = next
  }

  watch(
    () =>
      viewerTabs.value.map((tab) => ({
        key: tab.key,
        revision: tab.mprSegmentationConfig?.clientRevision ?? 0,
        complete:
          tab.mprSegmentationConfig?.thresholdRegions
            .filter((region) => region.enabled)
            .every((region) => region.stats != null) ?? true
      })),
    (states) => {
      for (const [timeoutKey, timeout] of mprSegmentationStatsTimeouts) {
        const separatorIndex = timeoutKey.lastIndexOf(':')
        const tabKey = timeoutKey.slice(0, separatorIndex)
        const revision = Number(timeoutKey.slice(separatorIndex + 1))
        const state = states.find((candidate) => candidate.key === tabKey)
        if (!state || state.revision !== revision || state.complete) {
          window.clearTimeout(timeout)
          mprSegmentationStatsTimeouts.delete(timeoutKey)
        }
      }
    },
    { deep: true }
  )

  onMounted(() => {
    document.addEventListener('visibilitychange', interruptHiddenViewportDrag)
    document.addEventListener('visibilitychange', notifyRegistrationInterrupted)
    window.addEventListener('pagehide', interruptViewportDrag)
    portrait?.addEventListener?.('change', interruptViewportDrag)
    removeRegistrationListener = onDicomRegistrationStart(pausePlaybackForRegistration)
    // Duplicating a browser tab without an opener can resolve the copied ID
    // after the socket handshake. HTTP and the socket must follow the same ID.
    removeWorkspaceRotationListener = onWorkspaceIdRotation(() => {
      // A duplicate tab can already have a file picker or search open while
      // the first backend status request is still in flight.
      retireWorkspace()
      if (hasStartedBackendConnection && connectionState.value !== 'starting') {
        applyBackendOrigin(backendOrigin.value, { connect: true })
      }
    })
    removeBackendOriginChangedListener =
      window.viewerApi?.onBackendOriginChanged?.((origin) => {
        backendNotice++
        applyBackendOrigin(origin, { connect: hasStartedBackendConnection && connectionState.value !== 'starting' })
      }) ?? null
    removeBackendStatusChangedListener = window.viewerApi?.onBackendStatusChanged?.(status => {
      backendNotice++
      applyBackendStatus(status)
    }) ?? null
    const notice = backendNotice
    void (async () => {
      const backendStatus = await viewerRuntime.getBackendStatus()
      if (notice === backendNotice) applyBackendStatus(backendStatus)
    })()
  })

  onBeforeUnmount(() => {
    workspaceEpoch.value++
    slabReadings.clear()
    fusionReadings.clear()
    backendNotice++
    mtfAnalysisRequestGuard.cancelAll()
    document.removeEventListener('visibilitychange', interruptHiddenViewportDrag)
    document.removeEventListener('visibilitychange', notifyRegistrationInterrupted)
    window.removeEventListener('pagehide', interruptViewportDrag)
    portrait?.removeEventListener?.('change', interruptViewportDrag)
    interruptViewportDrag()
    activeSelection = ++nextSelection
    petUnitRefreshTimers.forEach(timer => window.clearTimeout(timer))
    petUnitRefreshTimers.clear()
    pendingLayoutDrops.clear()
    folderLoadRequestGuard.cancel()
    fourDPlaybackStartTokens.clear()
    requestedPlayback.clear()
    removeRegistrationListener?.()
    void stackStaging.disposeAll().then(results => {
      for (const result of results) {
        if (result.status === 'rejected') console.error(viewerDiagnostic('Workspace view release failed', result.reason))
      }
    })
    if (trackpadZoomSession?.timeout != null) {
      window.clearTimeout(trackpadZoomSession.timeout)
    }
    trackpadZoomSession = null
    implicitDragInteractionIds.clear()
    pendingWindowAcks.clear()
    wheelScrollAccumulatorByViewport.clear()
    viewInteractionOperationScheduler.cancel()
    mprSegmentationStatsTimeouts.forEach((timeout) => window.clearTimeout(timeout))
    mprSegmentationStatsTimeouts.clear()
    flushAllPendingVolumeConfig()
    flushAllPendingSurfaceConfig()
    outstandingSettings.clear()
    fusionAlphaCommitScheduler.flush()
    clearActiveMprCrosshairDragLock()
    cleanupHover()
    cleanupSocketListeners()
    removeBackendOriginChangedListener?.()
    removeBackendOriginChangedListener = null
    removeBackendStatusChangedListener?.()
    removeBackendStatusChangedListener = null
    removeWorkspaceRotationListener?.()
    dismissStatusToast()
    resizeObserver?.disconnect()
    observedSurfaces.clear()
    resizeRenderScheduler.cancel()
  })

  async function handleTagIndexChange(payload: { tabKey: string; index: number }): Promise<void> {
    await views.setTagTabIndex(payload.tabKey, payload.index)
  }

  return {
    activeOperation,
    workspaceEpoch,
    activeTab,
    activeTabKey,
    activateTab: views.activateTab,
    applyLoadedDicomSeries,
    chooseFolder,
    closeTab: views.closeTab,
    closeOtherTabs: views.closeOtherTabs,
    connectionState,
    handleHoverViewportChange,
    handleMeasurementCreate,
    handleMeasurementDelete,
    handleMeasurementDraft,
    handleAnnotationOperation,
    handleTagIndexChange,
    handleMtfClear,
    handleMtfCommit,
    handleMtfCopy,
    handleMtfSelect,
    handleFourDPhaseChange,
    handleFourDFpsChange,
    handleFourDPlaybackChange,
    handleMontageStateChange,
    handleFusionConfigChange,
    handleFusionRegistrationDrag,
    handleMprCrosshair,
    handleCompareSyncChange,
    handleViewportLayoutChange,
    handleLayoutSlotDicomDrop,
    handleLayoutSlotSeriesDrop,
    handleVolumeConfigChange,
    handleSurfaceConfigChange,
    handleVolumeClip,
    handleViewportDrag,
    handleViewportWheel(payload) {
      cancelKeySlice()
      handleViewportWheel(payload)
    },
    hasSelectedSeries,
    isLoadingFolder,
    isSidebarCollapsed,
    isViewLoading,
    loadDroppedDicomFiles,
    loadDicomPaths,
    message,
    openKeySlice,
    openSeriesView: openSeriesViewWithHangingProtocol,
    openLayoutView: openLayoutViewWithBackend,
    openPetCtFusion: views.openPetCtFusion,
    openSeriesCompare: openSeriesCompareWithBackend,
    openView: openViewWithHangingProtocol,
    removeSeries: views.removeSeries,
    getUploadViewGroups: views.getUploadViewGroups,
    retryMontageDisplayConfig: views.retryMontageDisplayConfig,
    selectSeries: views.selectSeries,
    selectedSeriesId,
    seriesList,
    setActiveOperation,
    setActiveViewportKey,
    setViewerStage,
    statusToast,
    viewUnavailableNotice,
    dismissViewUnavailableNotice: () => {
      viewUnavailableNotice.value = null
    },
    dismissStatusToast,
    showStatusToast,
    toggleSidebar,
    triggerViewAction,
    viewerFolderSourceMode: viewerRuntime.folderSourceMode,
    viewerPlatform: viewerRuntime.platform,
    viewerStage,
    viewerTabs
  }
}
