<script setup lang="ts">
import { pacsAvailable } from '../../platform/webPacs'
import { MPR_SLAB_READING } from '../../composables/workspace/views/mprSlabReading'
import { FUSION_READING, fusionNavigationLabel } from '../../composables/workspace/views/fusionReading'
import { getPresentedFrameIdentity, getPresentedMprDataVersion, getPresentedProbeFrame } from '../../rendering/presentedExportFrame'
import { petRangePresentation } from '../../composables/workspace/operations/petIntensityRange'
import PetIntensityRange from '../../components/workspace/shell/PetIntensityRange.vue'
import { MPR_SLAB_MM, uniformMprProjection, useMobileMprProjection } from './mobileMprProjection'
import { hasCompatibleFusionContext } from '../../utils/patientIdentity'
import { listTitles } from '../../utils/listTitles'
import { formatWindowNumber, hasValidWindow, readWindowValues } from '../../utils/windowValue'
import { createWindowPresetMemory, windowTarget } from '../../composables/workspace/views/windowSelection'
import { useViewerDialog } from '../../useViewerDialog'
import WorkspaceExportNotice from '../../components/workspace/export/WorkspaceExportNotice.vue'
import { lazyViewerDialog, lazyViewerPane } from '../../lazyViewerPane'
import ViewerDialogWait from '../../ViewerDialogWait.vue'
import { ctAiEnabled } from '../../composables/ui/ctAiPreference'
import { computed, defineAsyncComponent, inject, nextTick, onBeforeUnmount, onMounted, provide, ref, useTemplateRef, watch } from 'vue'
import { AIR_PLACEMENT } from '../../composables/qa/airPlacement'
import { matchesMtfPlane } from '../../composables/workspace/core/mtfAnalysisState'
import { WATER_CIRCLE } from '../../composables/qa/waterCircle'
import { STACK_OPERATION_PREFIX, VIEW_OPERATION_TYPES } from '@shared/viewerConstants'
import AppIcon from '../../components/AppIcon.vue'
import MobileReadingStatus from './MobileReadingStatus.vue'
import { useMobileTouchProbe } from './useMobileTouchProbe'
import MobileFusionPetDisplay from './MobileFusionPetDisplay.vue'
import WebUploadReview from '../../components/workspace/WebUploadReview.vue'
import { webUploadError } from '../../platform/webUploadError'
import {
  PSEUDOCOLOR_PRESET_OPTIONS,
  getPseudocolorGradient,
  normalizePseudocolorPresetKey
} from '../../constants/pseudocolor'
import { filterMeasurementOverlayByPreferences } from '../../composables/measurements/measurementLabelPreferences'
import { useUiLocale } from '../../composables/ui/useUiLocale'
import {
  MAX_CUSTOM_WINDOW_PRESETS,
  useUiPreferences,
  type WindowTemplatePreset
} from '../../composables/ui/useUiPreferences'
import type { useViewerWorkspace } from '../../composables/workspace/core/useViewerWorkspace'
import { createDicomLoadNotices } from '../../composables/workspace/core/dicomLoadNotices'
import { useWorkspaceViewExport } from '../../composables/workspace/export/useWorkspaceViewExport'
import type { ViewerExportFormat } from '../../composables/workspace/export/viewExport'
import { supportsExportOption } from '../../composables/workspace/export/viewExportFormat'
import { VIEWER_LAYOUT_PRESETS } from '../../composables/workspace/layout/viewerLayoutTemplates'
import { useVerifiedSliceStar } from '../../composables/workspace/slices/useVerifiedSliceStar'
import { keySliceSource, keySliceSourceKey, parseSliceLabel, useViewerKeySliceStars } from '../../composables/workspace/slices/useKeySliceStars'
import { cancelPlaybackStep, numericStackId, tickNumericPlayback, type SlicePlaybackTarget } from '../../composables/workspace/slices/numericStackPlayback'
import { beginStackRangeDrag, getSliceViewport, subscribeStackNavigation } from '../../rendering/slice/runtime'
import { provideVolumePresentation } from '../../composables/workspace/volume/useVolumePresentation'
import { isVolumeDataVersion } from '../../rendering/presentedExportFrame'
import { resolveTagSeries, resolveTagSource, virtualPhaseParent } from '../../composables/workspace/views/tagSource'
import { resolveFourDSelection } from '../../composables/workspace/views/fourDPhaseState'
import { usePaintedStack } from '../../composables/workspace/slices/usePaintedStack'
import { getViewSyncEnabled, VIEW_SYNC_OPTION_CONFIGS, ZH_SYNC_COPY } from '../../composables/workspace/sync/viewSyncConfig'
import { resetsLinkedWindows } from '../../composables/workspace/sync/windowSync'
import { VOLUME_PRESET_OPTIONS, createDefaultVolumeRenderConfig } from '../../composables/workspace/volume/volumeRenderConfig'
import {
  DEFAULT_VOLUME_ORIENTATION_FACE,
  getVolumeOrientationIcon,
  VOLUME_ORIENTATION_FACE_NAMES,
  VOLUME_ORIENTATION_FACES,
  resolveVolumeOrientationFace,
  type VolumeOrientationFace
} from '../../composables/workspace/volume/volumeOrientation'
import { createDefaultSurfaceRenderConfig } from '../../composables/workspace/volume/surfaceRenderConfig'
import { useWorkspaceAnnotations } from '../../composables/workspace/overlays/useWorkspaceAnnotations'
import { useWorkspaceQaWaterAnalysis } from '../../composables/workspace/overlays/useWorkspaceQaWaterAnalysis'
import { EXTERNAL_AIR_OPERATION, isPhantomQaOperation } from '../../composables/qa/qaOperations'
import { provideRampQa, RAMP_OPERATION } from '../../composables/qa/useRampQa'
import { provideSingleCtActivity } from '../../composables/segmentation/singleCtActivity'
import { getFourDSourceConflictMessage, isPetSeries, isSeriesViewSupported, resolveInitialSeriesViewType } from '../../composables/workspace/views/seriesViewSupport'
import {
  COMPARE_STACK_SOURCE_PANE_KEY,
  COMPARE_STACK_TARGET_PANE_KEY,
  createComparePaneRecord,
  createEmptyFusionPseudocolorPresets,
  FUSION_CT_AXIAL_PANE_KEY,
  FUSION_OVERLAY_AXIAL_PANE_KEY,
  FUSION_PET_AXIAL_PANE_KEY,
  FUSION_PET_CORONAL_MIP_PANE_KEY,
  getViewTypeDisplayLabel
} from '../../composables/workspace/views/viewerWorkspaceTabs'
import { setApiBaseURL } from '../../services/apiBase'
import type { LoadFolderResponse } from '../../services/typedApi'
import { webFilingLabel } from '../../platform/webFilingLabel'
import { viewerRuntime, type DicomLoadSelection, type DicomLoadSource } from '../../platform/runtime'
import { mobileViewerCapabilityProfile, supportsViewerDataSource, supportsViewerViewType } from '../../shell/viewerCapabilityProfile'
import type { AnnotationSize, CompareStackPaneKey, CompareSyncSettingKey, ConnectionState, DicomTagItem, FolderSeriesItem, FusionPaneKey, MeasurementOverlay, MeasurementToolType, MprSegmentationConfig, MprSegmentationConfigActionType, MprThresholdRegion, MprViewportKey, ViewerLayoutTemplate, ViewerMtfItem, ViewerTabItem, ViewType, WindowLevelInfo } from '../../types/viewer'
import ThresholdNumber from '../../components/workspace/ThresholdNumber.vue'
import { createSegmentationNumberReader } from '../../composables/measurements/mprSegmentationEdit'
import { segmentationOffline } from '../../composables/workspace/segmentation/mprSegmentationDelivery'
import { mprSegmentationSource, segmentationDepthMaximum, segmentationThreshold, thresholdEdit, withPetSegmentationContext } from '../../composables/measurements/mprSegmentationThreshold'
import { DEFAULT_MPR_SEGMENTATION_COLOR, DEFAULT_MPR_VOI_COLOR, MPR_SEGMENTATION_DEPTH_LIMITS, createDefaultMprSegmentationConfig } from '../../types/viewer'
import {
  MOBILE_STACK_PLAYBACK_FPS_OPTIONS,
  type MobileGestureSensitivity,
  type MobileOrientationLock,
  type MobileStackPlaybackFps,
  useMobileViewerPreferences
} from './useMobileViewerPreferences'

const RampQaPanel = lazyViewerPane('RampQaPanel', () => import('../../components/workspace/results/RampQaPanel.vue'), true)
const SurfaceRenderConfigPanel = lazyViewerPane('SurfaceRenderConfigPanel', () => import('../../components/workspace/SurfaceRenderConfigPanel.vue'), true)
const VolumeRenderConfigPanel = lazyViewerPane('VolumeRenderConfigPanel', () => import('../../components/workspace/VolumeRenderConfigPanel.vue'), true)
const WorkspaceExportNameDialog = lazyViewerDialog('WorkspaceExportNameDialog',
  () => import('../../components/workspace/export/WorkspaceExportNameDialog.vue'), 'cancel', true)
const WorkspacePngPreviewDialog = lazyViewerDialog('WorkspacePngPreviewDialog',
  () => import('../../components/workspace/export/WorkspacePngPreviewDialog.vue'), 'cancel', true)
const ViewUnavailableDialog = lazyViewerDialog('ViewUnavailableDialog',
  () => import('../../components/workspace/ViewUnavailableDialog.vue'), 'close', true)
const MobileCompareStackViewport = lazyViewerPane('MobileCompareStackViewport', () => import('./MobileCompareStackViewport.vue'), true)
const MobileMprViewport = lazyViewerPane('MobileMprViewport', () => import('./MobileMprViewport.vue'), true)
const MobilePetCtFusionViewport = lazyViewerPane('MobilePetCtFusionViewport', () => import('./MobilePetCtFusionViewport.vue'), true)
const MobileStackViewport = lazyViewerPane('MobileStackViewport', () => import('./MobileStackViewport.vue'), true)
const MobileVolumeViewport = lazyViewerPane('MobileVolumeViewport', () => import('./MobileVolumeViewport.vue'), true)
const MprSegmentationPanel = lazyViewerPane('MprSegmentationPanel', () => import('../../components/workspace/MprSegmentationPanel.vue'), true)
const OrganMaskPanel = lazyViewerPane('OrganMaskPanel', () => import('../../components/workspace/segmentation/OrganMaskPanel.vue'), true)
const RenalReviewFileDialog = defineAsyncComponent(() => import('../../components/workspace/segmentation/RenalReviewFileDialog.vue'))

let typedApiModulePromise: Promise<typeof import('../../services/typedApi')> | null = null

function loadTypedApi() {
  typedApiModulePromise ??= import('../../services/typedApi')
  return typedApiModulePromise
}

type MobileToolKey = 'scroll' | 'probe' | 'crosshair' | 'window' | 'pan' | 'zoom' | 'measure' | 'annotate' | 'qa' | 'rotate3d' | 'volumeOrientation' | 'play' | 'reset' | 'color' | 'transform' | 'layout' | 'volumeRemoveBed' | 'volumeClip' | 'volumeParams' | 'export' | 'tag' | 'compare' | 'fusion' | 'segmentation'
type MobileInlineToolKey = 'fusionRegistrationToggle' | 'fusionRegistrationTranslate' | 'fusionRegistrationRotate' | 'fusionRegistrationReset' | 'fusionRegistrationSave'
type MobileToolbarKey = MobileToolKey | MobileInlineToolKey | 'more'
type FusionRegistrationExitToolKey = Extract<MobileToolKey, 'pan' | 'zoom' | 'scroll' | 'crosshair' | 'rotate3d'>
type MobileInlineToolPanel = 'measure' | 'color' | 'transform' | 'layout' | 'segmentation' | 'qa' | 'playback' | 'fusion-registration' | 'volume-render' | 'volume-orientation' | 'volume-clip' | null
type MobileSheetKind = 'history' | 'series' | 'favorites' | 'window' | 'display' | 'transform' | 'color' | 'playback' | 'compare' | 'fusion' | 'fusionPet' | 'segmentation' | 'mpr' | 'measure' | 'annotate' | 'qa' | 'export' | 'volumeParams' | 'reset' | 'tag' | null
type MobileSheetTabKey = Exclude<MobileSheetKind, null>
type MobileSheetPresentation = 'menu' | 'focused'
type DisplayOverlayKey = 'cornerInfo' | 'scaleBar' | 'pseudocolorBar' | 'volumeOrientationCube'
type MobileScreenOrientationLockType = 'portrait-primary' | 'landscape-primary'
type LockableScreenOrientation = ScreenOrientation & {
  lock?: (orientation: MobileScreenOrientationLockType) => Promise<void>
  unlock?: () => void
}

interface MobileToolbarItem {
  key: MobileToolbarKey
  icon: string
  label: string
}

interface MobileInlineActionItem {
  key: string
  icon?: string
  label: string
  orientationLabel?: {
    initial: string
    suffix: string
  }
  orientationSecondaryLabel?: string
  active?: boolean
  disabled?: boolean
  iconOnly?: boolean
  tone?: 'danger' | 'warm'
  onClick: () => void
}

interface MobileMeasurementTool {
  toolType: MeasurementToolType
  icon: string
  zh: string
  en: string
  hintZh: string
  hintEn: string
}

interface MobileSliceSliderState {
  numericId?: string
  navigationGeneration?: number
  pendingCompareSlice?: number
  untouched?: boolean
  draftSlice: number
  isDragging: boolean
  lastSentSlice: number
  pendingDeltaY: number
  total: number
  viewportKey: string
}

interface MobileFavoriteSliceItem {
  dataVersion: string
  displaySlice: number
  label?: string
  series: FolderSeriesItem
  seriesId: string
  sliceIndex: number
  sourceKey: string
  total: number
}

interface MobileViewHistoryRecord {
  binding: string
  id: string
  openedAt: number
  seriesId: string
  targetSeriesId?: string
  viewType: ViewType
}

interface MobileViewHistoryItem extends MobileViewHistoryRecord {
  detail: string
  openable: boolean
  title: string
  viewLabel: string
}

const MAX_MOBILE_VIEW_HISTORY = 20
type MobileSampleMode = 'local-path' | 'server-sample'
const GESTURE_SCROLL_THRESHOLDS: Record<MobileGestureSensitivity, number> = {
  high: 18,
  low: 36,
  normal: 28
}

const MPR_VIEWPORT_OPTIONS: Array<{ key: MprViewportKey; label: string; desc: string }> = [
  { key: 'mpr-ax', label: 'AX', desc: 'Axial' },
  { key: 'mpr-cor', label: 'COR', desc: 'Coronal' },
  { key: 'mpr-sag', label: 'SAG', desc: 'Sagittal' }
]

const TRANSFORM_OPTIONS = [
  { value: 'rotate:cw90', icon: 'rotate-cw90', zh: '顺时针 90°', en: 'CW 90' },
  { value: 'rotate:ccw90', icon: 'rotate-ccw90', zh: '逆时针 90°', en: 'CCW 90' },
  { value: 'rotate:mirror-h', icon: 'mirror-h', zh: '水平镜像', en: 'Mirror H' },
  { value: 'rotate:mirror-v', icon: 'mirror-v', zh: '垂直镜像', en: 'Mirror V' }
]

const VOLUME_RENDER_MODE_OPTIONS = [
  { value: 'render3dMode:volume', icon: 'render-volume', label: 'VR', detail: 'Volume rendering' },
  { value: 'render3dMode:surface', icon: 'render-surface', label: 'Surface', detail: 'Bone surface mesh' }
]

const SURFACE_PRESET_OPTIONS = [
  { value: 'surfacePreset:bone', icon: 'render-surface', label: 'Bone' },
  { value: 'surfacePreset:softTissue', icon: 'volume-preset-muscle', label: 'Soft Tissue / Skin' },
  { value: 'surfacePreset:highDensity', icon: 'volume-preset-mip', label: 'High Density / Metal' }
]

const MOBILE_EXPORT_OPTIONS: Array<{ value: ViewerExportFormat; preview?: true; icon: string; zh: string; en: string; detailZh: string; detailEn: string }> = [
  { value: 'png', icon: 'export', zh: 'PNG', en: 'PNG', detailZh: '导出当前视图截图', detailEn: 'Export current view snapshot' },
  { value: 'png', preview: true, icon: 'export', zh: '预览 PNG', en: 'Preview PNG', detailZh: '保存前查看截图', detailEn: 'Review the snapshot before saving' },
  { value: 'dicom', icon: 'export', zh: 'DICOM SC', en: 'DICOM SC', detailZh: '当前画面二次采集，可能含患者信息', detailEn: 'Snapshot may contain patient data' },
  { value: 'dicom-sr', icon: 'export', zh: 'DICOM SR', en: 'DICOM SR', detailZh: '导出结构化测量报告', detailEn: 'Export structured measurement report' },
  { value: 'measurement-csv', icon:'export', zh:'当前切片测量 CSV', en:'Current slice measurements (CSV)', detailZh:'导出测量值与单位', detailEn:'Export measurement values and units' },
  { value: 'dicom-gsps', icon: 'export', zh: 'DICOM GSPS', en: 'DICOM GSPS', detailZh: '导出标注和测量叠加', detailEn: 'Export annotation and measurement overlay' }
]

const QaWaterResultPanelContent = lazyViewerPane('QaWaterResultPanelContent', () => import('../../components/workspace/results/QaWaterResultPanelContent.vue'), true)
const MOBILE_QA_TOOLS = [
  { value: 'qa:mtf', icon: 'mtf', zh: 'MTF', en: 'MTF', detailZh: '绘制 ROI 后生成空间分辨率曲线', detailEn: 'Draw an ROI to generate a spatial resolution curve' },
  { value: 'qa:water-phantom', icon: 'qa', zh: '水模 QA', en: 'Water QA', detailZh: '自动识别水模并显示质控指标', detailEn: 'Analyze the water phantom and show QA metrics' },
  { value: EXTERNAL_AIR_OPERATION, icon: 'qa', zh: '模体外空气', en: 'External air', detailZh: '测量有效空气区域的均值和标准差', detailEn: 'Measure external air mean and standard deviation' },
  { value: RAMP_OPERATION, icon: 'qa', zh: '线斜坡层厚', en: 'Wire ramp thickness', detailZh: '测量单条线斜坡剖面', detailEn: 'Measure one wire-ramp profile' }
]

const MOBILE_RESET_OPTIONS = [
  { value: 'reset:view', icon: 'reset', zh: '\u91cd\u7f6e\u89c6\u56fe', en: 'Reset View' },
  { value: 'reset:measurements', icon: 'reset', zh: '清除测量', en: 'Clear Measurements' },
  { value: 'reset:mtf', icon: 'reset', zh: '清除 MTF', en: 'Clear MTF' },
  { value: 'reset:annotations', icon: 'reset', zh: '清除标注', en: 'Clear Annotations' },
  { value: 'reset:all', icon: 'trash', zh: '\u5168\u90e8\u91cd\u7f6e', en: 'Reset All' }
]

const MOBILE_MEASUREMENT_TOOLS: MobileMeasurementTool[] = [
  {
    toolType: 'line',
    icon: 'measure-line',
    zh: '线段',
    en: 'Line',
    hintZh: '拖动生成线段测量',
    hintEn: 'Drag to create a line measurement'
  },
  {
    toolType: 'alignment-horizontal',
    icon: 'measure-angle',
    zh: '相对水平偏角',
    en: 'Deviation from Horizontal',
    hintZh: '沿床板或模体边缘拖动，测量相对 DICOM 物理水平的偏角',
    hintEn: 'Drag along an edge to measure deviation from the physical DICOM horizontal axis'
  },
  {
    toolType: 'alignment-vertical',
    icon: 'measure-angle',
    zh: '相对垂直偏角',
    en: 'Deviation from Vertical',
    hintZh: '沿床板或模体边缘拖动，测量相对 DICOM 物理垂直的偏角',
    hintEn: 'Drag along an edge to measure deviation from the physical DICOM vertical axis'
  },
  {
    toolType: 'rect',
    icon: 'measure-rect',
    zh: '矩形',
    en: 'Rect',
    hintZh: '拖动框选矩形 ROI',
    hintEn: 'Drag to draw a rectangular ROI'
  },
  {
    toolType: 'ellipse',
    icon: 'measure-ellipse',
    zh: '椭圆',
    en: 'Ellipse',
    hintZh: '拖动框选椭圆 ROI',
    hintEn: 'Drag to draw an elliptical ROI'
  },
  {
    toolType: 'angle',
    icon: 'measure-angle',
    zh: '角度',
    en: 'Angle',
    hintZh: '点选两段线完成角度',
    hintEn: 'Tap two segments to complete an angle'
  },
  {
    toolType: 'curve',
    icon: 'measure-curve',
    zh: '曲线',
    en: 'Curve',
    hintZh: '连续点选，双击结束',
    hintEn: 'Tap points, double-tap to finish'
  },
  {
    toolType: 'freeform',
    icon: 'measure-freeform',
    zh: '自由手绘',
    en: 'Freeform',
    hintZh: '连续点选 ROI，双击闭合',
    hintEn: 'Tap ROI points, double-tap to close'
  }
]

const { viewer } = defineProps<{ viewer: ReturnType<typeof useViewerWorkspace> }>()
// Retire outstanding commands immediately, even before the keyed shell is
// replaced, including when another endpoint reuses the same series IDs.
const lifetime = new AbortController()
const { signal } = lifetime
const loadNotices = createDicomLoadNotices(viewer.statusToast, viewer.dismissStatusToast)
const { locale, viewerCopy, workspaceExportCopy } = useUiLocale()
const mobileShellRef = useTemplateRef<HTMLElement>('mobileShellRef')
const sheet = useTemplateRef<HTMLElement>('sheet')
const windowDialog = useTemplateRef<HTMLDialogElement>('windowDialog')
const stackNoticeHost = useTemplateRef<HTMLElement>('stackNoticeHost')
const sliceSlider = useTemplateRef<HTMLInputElement>('sliceSlider')
const sliceSliderRevision = ref(0)
const uploadReview = useTemplateRef<InstanceType<typeof WebUploadReview>>('uploadReview')
const exportNameInputRef = ref<HTMLInputElement | null>(null)
const {
  addCustomWindowPreset,
  setLocale,
  getWindowPresetLabel,
  mprSegmentationStylePreference,
  removeCustomWindowPresets,
  qaWaterMetrics,
  roiStatOptions,
  selectedPseudocolorKey,
  selectedWindowPresetId,
  systemWindowPresets,
  windowPresets
} = useUiPreferences()
const {
  defaultShowCornerInfo,
  defaultShowPseudocolorBar,
  defaultShowScaleBar,
  gestureSensitivity,
  mprDefaultTool,
  mprDefaultViewport,
  mprShowReferenceThumbnails,
  orientationLock,
  stackDefaultTool,
  stackPlaybackFps,
  volumeDefaultTool
} = useMobileViewerPreferences()
const {
  getStarredSlices,
  hasUnverifiedStars,
  isSliceStarred,
  toggleSliceStar
} = useViewerKeySliceStars(locale)

const activeTool = ref<MobileToolKey>('scroll')
const activeSheetKind = ref<MobileSheetKind>(null)
let interactionRevision = 0
let openRequest = 0
let tabActivation = 0

function noteReaderInteraction(): void {
  interactionRevision++
}

const activeSheetPresentation = ref<MobileSheetPresentation | null>(null)
const activeInlineToolPanel = ref<MobileInlineToolPanel>(null)
const customPresetZhName = ref('')
const customPresetEnName = ref('')
const customPresetWw = ref('400')
const customPresetWl = ref('40')
const isCustomWindowDialogOpen = ref(false)
const selectedCustomPresetIds = ref<string[]>([])
const explicitWindows = createWindowPresetMemory()
const activeCompareViewportKey = ref<CompareStackPaneKey>(COMPARE_STACK_SOURCE_PANE_KEY)
const activeFusionViewportKey = ref<FusionPaneKey>(FUSION_OVERLAY_AXIAL_PANE_KEY)
const mobileViewHistory = ref<MobileViewHistoryRecord[]>([])
const mobileFusionRegistrationMode = ref<'translate' | 'rotate'>('translate')
const fusionSourceSeriesId = ref<string | null>(null)
const activeMprViewportKey = ref<MprViewportKey>(mprDefaultViewport.value)
const isLoadingDemo = ref(false)
const isLoadingLocal = ref(false)

const aiDialog = useViewerDialog('MobileLocalAiDialog', () => import('./MobileLocalAiDialog.vue'))
const { component: MobileLocalAiDialog, open: isLocalAiOpen } = aiDialog
const settingsDialog = useViewerDialog('MobileSettingsOverlay', () => import('./MobileSettingsOverlay.vue'))
const pacsDialog = useViewerDialog('PacsBrowserDialog', () => import('../../components/sidebar/PacsBrowserDialog.vue'))
const mtfDialog = useViewerDialog('MtfCurveDialog', () => import('../../components/viewer/overlays/MtfCurveDialog.vue'))
const { component: MobileSettingsOverlay, open: isSettingsOpen } = settingsDialog
const { component: PacsBrowserDialog, open: isPacsBrowserOpen } = pacsDialog
const { component: MtfCurveDialog, open: isMtfCurveDialogOpen } = mtfDialog
const pendingDialog = computed(() => [settingsDialog, pacsDialog, mtfDialog, aiDialog]
  .find(dialog => dialog.open.value && !dialog.component.value))
const dialogName = computed(() => {
  if (pendingDialog.value === aiDialog) return 'CT AI'
  if (pendingDialog.value === pacsDialog) return 'PACS'
  if (pendingDialog.value === mtfDialog) return isZh.value ? 'MTF 曲线' : 'MTF curve'
  return isZh.value ? '设置' : 'settings'
})

function cancelDialogLoad() {
  if (pendingDialog.value) pendingDialog.value.open.value = false
}

const localAiPrepared = ref(false)
const localAiDialog = ref<InstanceType<typeof import('./MobileLocalAiDialog.vue')['default']> | null>(null)
const renalFiles = ref<InstanceType<typeof RenalReviewFileDialog> | null>(null)
const batchMode = ref(false)
provideSingleCtActivity()

function openLocalAi(batch = false): void {
  if (!ctAiEnabled.value) return
  batchMode.value = batch
  closeSheet()
  localAiPrepared.value = true
  isLocalAiOpen.value = true
}

watch(ctAiEnabled, enabled => { if (!enabled) isLocalAiOpen.value = false }, { flush:'sync' })
watch(() => viewer.activeTab.value, (tab) => {
  if (!tab) {
    isLocalAiOpen.value = false
    localAiPrepared.value = false
  }
})
const isPlayingStack = ref(false)
const isPlayingMpr = ref(false)
const fourDPlaybackStarting = ref(false)
const compareSourceSeriesId = ref<string | null>(null)
const playbackFps = ref<MobileStackPlaybackFps>(stackPlaybackFps.value)
const sliceSliderState = ref<MobileSliceSliderState | null>(null)
const tagSearchQuery = ref('')
const orientationLockNoticeShown = ref(false)
// On entry follow the active series. A user can also collapse every row (null).
const seriesActionSeriesId = ref<string | null>()

let playbackTimer: ReturnType<typeof window.setInterval> | null = null
let fourDPlaybackStartingTimer: ReturnType<typeof window.setTimeout> | null = null
let sliceSliderFrame: number | null = null
let stackRangeDrag: ReturnType<typeof beginStackRangeDrag>
let activeSlicePlaybackTarget: SlicePlaybackTarget | null = null

const isZh = computed(() => locale.value === 'zh-CN')
const siteLabel = webFilingLabel()
const isWebPlatform = computed(() => viewerRuntime.platform === 'web')
// Explicit file and folder picks upload files even when the default source is a server sample.
const uploadsToServer = computed(() => isWebPlatform.value || viewerRuntime.folderSourceMode === 'web-upload')
const folderLabel = computed(() => uploadsToServer.value
  ? (isZh.value ? '上传文件夹' : 'Upload folder')
  : (isZh.value ? '本地文件夹' : 'Local folder'))
const activeStackTab = computed(() => (viewer.activeTab.value?.viewType === 'Stack' ? viewer.activeTab.value : null))
provideRampQa(activeStackTab,()=>viewer.viewerTabs?.value ?? [])
const activePetTab = computed(() => (viewer.activeTab.value?.viewType === 'PET' ? viewer.activeTab.value : null))
const activeStackLikeTab = computed(() => activeStackTab.value ?? activePetTab.value)
const activeCompareTab = computed(() => (viewer.activeTab.value?.viewType === 'CompareStack' ? viewer.activeTab.value : null))
const activeNumericStackId = computed(() =>
  numericStackId(activeStackLikeTab.value ?? activeCompareTab.value, activeCompareViewportKey.value)
)
const activeMprTab = computed(() => (viewer.activeTab.value?.viewType === 'MPR' ? viewer.activeTab.value : null))
const standalonePet = computed(() => activePetTab.value ?? (activeMprTab.value?.petInfo ? activeMprTab.value : null))
const petRangeState = computed(() => petRangePresentation(standalonePet.value))
function selectPetRange(value: string) {
  if (!standalonePet.value?.petInfo?.supportsPetWindowCheck || standalonePet.value.pendingMprPetUnit ||
      activeSheetKind.value !== 'window') return
  if (value.startsWith('petUnit:')) handleToolbarViewAction({ action: 'petUnit', value })
  else if (value.startsWith('petWindow:')) handleToolbarViewAction({ action: 'petWindow', value })
}
const activeVolumeTab = computed(() => (viewer.activeTab.value?.viewType === '3D' ? viewer.activeTab.value : null))
const activeLayoutTab = computed(() => (viewer.activeTab.value?.viewType === 'Layout' ? viewer.activeTab.value : null))
const activeFourDTab = computed(() => (viewer.activeTab.value?.viewType === '4D' ? viewer.activeTab.value : null))
const activeFusionTab = computed(() => (viewer.activeTab.value?.viewType === 'PETCTFusion' ? viewer.activeTab.value : null))
const isFusionRegistrationEnabled = computed(() => activeFusionTab.value?.fusionManualRegistration === true)
const activeMprLikeTab = computed(() => activeMprTab.value ?? activeFourDTab.value)
const activeTagTab = computed(() => (viewer.activeTab.value?.viewType === 'Tag' ? viewer.activeTab.value : null))
const activeImageTab = computed(() => activeStackLikeTab.value ?? activeCompareTab.value ?? activeMprTab.value ?? activeVolumeTab.value ?? activeLayoutTab.value ?? activeFourDTab.value ?? activeFusionTab.value)
const activeMobilePseudocolorKey = computed(() => {
  const tab = viewer.activeTab.value
  if (!tab) {
    return normalizePseudocolorPresetKey(selectedPseudocolorKey.value)
  }
  if (tab.viewType === 'MPR' || tab.viewType === '4D') {
    return normalizePseudocolorPresetKey(
      tab.viewportPseudocolorPresets?.[activeMprViewportKey.value] ??
      tab.pseudocolorPreset ??
      selectedPseudocolorKey.value
    )
  }
  if (tab.viewType === 'CompareStack') {
    return normalizePseudocolorPresetKey(
      tab.comparePseudocolorPresets?.[activeCompareViewportKey.value] ??
      tab.pseudocolorPreset ??
      selectedPseudocolorKey.value
    )
  }
  if (tab.viewType === 'Stack' || tab.viewType === 'Layout') {
    return normalizePseudocolorPresetKey(tab.pseudocolorPreset ?? selectedPseudocolorKey.value)
  }
  return normalizePseudocolorPresetKey(selectedPseudocolorKey.value)
})
const mobileSeriesList = computed(() => viewer.seriesList.value)
function mobileSeriesName(row: FolderSeriesItem): string {
  return row.seriesDescription?.trim() || (isZh.value ? '未命名序列' : 'Unnamed Series')
}

const unavailableSeries = computed(() => isZh.value ? '序列不可用' : 'Series unavailable')
// A row shows description and metadata. A reading pane may only show a
// patient name. Number both surfaces if either caption would be ambiguous.
const mobileSourceTitles = computed(() => {
  const rows = mobileSeriesList.value
  const id = (row: FolderSeriesItem) => row.seriesId
  const heading = (row: FolderSeriesItem) => row.patientName?.trim() || mobileSeriesName(row)
  const list = listTitles(rows, id, mobileSeriesName, formatSeriesMeta)
  const reading = listTitles(rows, id, heading, () => '')
  rows.forEach((row, index) => {
    const name = mobileSeriesName(row)
    const title = heading(row)
    if (list.get(row.seriesId) === name && reading.get(row.seriesId) === title) return
    const prefix = `[${index + 1}] `
    list.set(row.seriesId, prefix + name)
    reading.set(row.seriesId, prefix + title)
  })
  return { list, reading }
})
const mobileSeriesTitles = computed(() => mobileSourceTitles.value.list)

function mobileReadingTitle(seriesId?: string | null): string {
  return mobileSourceTitles.value.reading.get(seriesId ?? '') ?? unavailableSeries.value
}

const comparisonTitles = computed(() => createComparePaneRecord(key =>
  mobileReadingTitle(activeCompareTab.value?.compareSeriesIds?.[key])
))
const hasLoadedSeries = computed(() => mobileSeriesList.value.length > 0)
const seriesActionSeries = computed(() => {
  if (seriesActionSeriesId.value === null) return null
  const explicit = seriesActionSeriesId.value
    ? mobileSeriesList.value.find((series) => series.seriesId === seriesActionSeriesId.value)
    : null
  if (explicit) {
    return explicit
  }
  return mobileSeriesList.value.find((series) => series.seriesId === viewer.selectedSeriesId.value) ?? null
})
const canLoadDemo = computed(() => supportsViewerDataSource(mobileViewerCapabilityProfile, 'server-sample'))
const canLoadLocal = computed(() => (
  viewerRuntime.canChooseFolder &&
  (
    supportsViewerDataSource(mobileViewerCapabilityProfile, 'web-upload') ||
    supportsViewerDataSource(mobileViewerCapabilityProfile, 'desktop-picker')
  )
))
const canOpenPacs = computed(() => (
  pacsAvailable && supportsViewerDataSource(mobileViewerCapabilityProfile, 'pacs')
))
const isLoadingAnySource = computed(() => isLoadingDemo.value || isLoadingLocal.value)
const homeSources = computed(() => {
  const sample = {
    id: 'mobile-load-demo',
    icon: isLoadingDemo.value ? 'loading' : 'play',
    title: isLoadingDemo.value ? (isZh.value ? '正在加载…' : 'Loading…') : (isZh.value ? '示例影像' : 'Demo study'),
    enabled: canLoadDemo.value,
    open: loadDemoSeries
  }
  const files = {
    id: 'mobile-load-files',
    icon: 'file-upload',
    title: isZh.value ? '上传文件' : 'Upload files',
    enabled: canLoadLocal.value,
    open: (event: MouseEvent) => loadLocalSource('files', event)
  }
  const folder = {
    id: 'mobile-load-local',
    icon: 'folder-upload',
    title: folderLabel.value,
    enabled: canLoadLocal.value,
    open: (event: MouseEvent) => loadLocalSource('folder', event)
  }
  const pacs = {
    id: 'mobile-open-pacs',
    icon: 'pacs',
    title: 'PACS',
    enabled: canOpenPacs.value,
    open: () => { isPacsBrowserOpen.value = true }
  }
  const remote = canOpenPacs.value ? [pacs] : []
  if (!uploadsToServer.value) return [sample, folder, ...remote]
  // Keep visual, keyboard and screen reader order together.
  return viewerRuntime.folderSourceMode === 'web-upload' && canLoadLocal.value
    ? [files, folder, ...remote, sample]
    : [sample, files, folder, ...remote]
})
const canOpenStack = computed(() => supportsViewerViewType(mobileViewerCapabilityProfile, 'Stack'))
const canOpenPet = computed(() => supportsViewerViewType(mobileViewerCapabilityProfile, 'PET'))
const canOpenCompare = computed(() => supportsViewerViewType(mobileViewerCapabilityProfile, 'CompareStack'))
const canOpenMpr = computed(() => supportsViewerViewType(mobileViewerCapabilityProfile, 'MPR'))
const canOpenVolume = computed(() => supportsViewerViewType(mobileViewerCapabilityProfile, '3D'))
const canOpenFourD = computed(() => supportsViewerViewType(mobileViewerCapabilityProfile, '4D'))
const phaseSourceWarning = computed(() => canOpenFourD.value
  ? getFourDSourceConflictMessage(seriesActionSeries.value, isZh.value, isWebPlatform.value)
  : null
)
const phaseConflictNotice = computed(() => {
  const notice = viewer.viewUnavailableNotice.value
  return notice?.viewType === '4D' && notice.blockedCode === 'phase-source-conflict' ? notice : null
})
const canOpenFusion = computed(() => supportsViewerViewType(mobileViewerCapabilityProfile, 'PETCTFusion'))
const canOpenTag = computed(() => supportsViewerViewType(mobileViewerCapabilityProfile, 'Tag'))
const fourDSelection = computed(() => activeFourDTab.value ? resolveFourDSelection(activeFourDTab.value) : null)
const phaseLocked = computed(() => fourDSelection.value?.locked ?? false)
const activeSeriesId = computed(() => fourDSelection.value ? fourDSelection.value.seriesId :
  activeCompareTab.value?.compareSeriesIds?.[activeCompareViewportKey.value] ||
  (activeFusionTab.value ? resolveMobileFusionPaneSeriesId(activeFusionTab.value, activeFusionViewportKey.value) : null) ||
  activeImageTab.value?.seriesId ||
  activeTagTab.value?.seriesId ||
  viewer.selectedSeriesId.value
)

const tagOwner = computed(() => {
  const tab = activeTagTab.value
  if (!tab) return null
  const series = mobileSeriesList.value.find(row => row.seriesId === (tab.tagParentSeriesId ?? tab.seriesId))
  if (!series || tab.sourceRevision !== series.sourceRevision) return null
  // Phase versions belong to the child volume. Its parent covers all phases.
  if (!tab.tagParentSeriesId && series.dataVersion && tab.tagDataVersion && series.dataVersion !== tab.tagDataVersion) return null
  return series
})
const readingSeriesId = computed(() => {
  if (activeTagTab.value) return tagOwner.value?.seriesId
  const id = activeSeriesId.value
  if (!id || !activeFourDTab.value || mobileSourceTitles.value.reading.has(id)) return id
  return virtualPhaseParent(mobileSeriesList.value, activeFourDTab.value, id)?.seriesId
})
const activeModality = computed(() => {
  const series = viewer.seriesList.value.find(item => item.seriesId === readingSeriesId.value)
  return (series?.modality || activeVolumeTab.value?.seriesModality || '').trim().toUpperCase()
})
const segmentationSource = computed(() => mprSegmentationSource(activeMprTab.value, activeModality.value))
// Selecting an empty tool is local. Keep the button available during a
// repaint. Re-enabling existing regions also recomputes them on the server.
const emptySegmentation = computed(() => {
  const config = activeMprSegmentationConfig.value
  return !config.thresholdRegions.length && !config.voiSpheres.length && !config.voiSphere && !config.voiBox
})
const editorOffline = computed(() => segmentationOffline(viewer.connectionState?.value))
const segmentationReady = computed(() => {
  if (editorOffline.value) return false
  const tab = activeMprTab.value
  if (!segmentationSource.value || !tab || tab.pendingMprPetUnit) return false
  if (!tab.mprSegmentationConfig?.supportsDataVersionCheck) return true
  const key = activeMprViewportKey.value
  const viewId = tab.viewportViewIds?.[key]
  if (!viewId) return false
  const frame = getPresentedFrameIdentity(viewId, key)
  if (!frame) return emptySegmentation.value && !!tab.viewportImages?.[key]
  return frame.dataVersion === getPresentedMprDataVersion(tab.viewportViewIds)
})
const isActiveMr = computed(() => activeModality.value === 'MR' || (Boolean(activeVolumeTab.value) && activeModality.value === 'MRI'))
const canRemoveVolumeBed = computed(() => {
  const tab = activeVolumeTab.value
  const modality = tab?.seriesModality?.trim().toUpperCase()
  return Boolean(tab?.viewId && !tab.petInfo && (!modality || modality === 'CT') &&
    activeModality.value === 'CT' && tab.volumeRenderOptions?.supportsRemoveBed === true)
})
const isPetVolume = computed(() => Boolean(activeVolumeTab.value) && (
  activeModality.value === 'PT' || activeModality.value === 'PET' ||
  (!activeModality.value && Boolean(activeVolumeTab.value?.petInfo))
))

const activeTitle = computed(() => {
  const tab = viewer.activeTab.value
  if (!tab) return mobileSeriesTitles.value.get(viewer.selectedSeriesId.value ?? '') ?? 'DicomVision'
  const fusion = activeFusionTab.value?.fusionSeriesIds
  const title = fusion
    ? `${mobileReadingTitle(fusion.ctSeriesId)} + ${mobileReadingTitle(fusion.petSeriesId)}`
    : mobileReadingTitle(readingSeriesId.value)
  const label = tab.viewType === 'Layout' && tab.layoutTemplate
    ? `Layout ${tab.layoutTemplate.label}`
    : getHistoryViewLabel(tab.viewType)
  return `${title} · ${label}`
})
const hasActiveView = computed(() => Boolean(viewer.activeTabKey.value))

const { paintedLabel } = usePaintedStack()
const fusionReadings = inject(FUSION_READING, null)
const mprReadings = inject(MPR_SLAB_READING, null)
const activeSliceLabelSource = computed(() => {
  if (activeStackLikeTab.value) {
    return paintedLabel(activeNumericStackId.value, activeStackLikeTab.value.sliceLabel)
  }
  if (activeCompareTab.value) {
    return paintedLabel(activeNumericStackId.value, activeCompareTab.value.compareSliceLabels?.[activeCompareViewportKey.value] ?? '')
  }
  if (activeFusionTab.value) {
    const pane = activeFusionViewportKey.value
    return fusionReadings?.label(activeFusionTab.value.fusionViewIds?.[pane])
      ?? fusionNavigationLabel(activeFusionTab.value, pane)
  }
  if (activeMprLikeTab.value) {
    const key = activeMprViewportKey.value
    return paintedLabel(activeMprLikeTab.value.viewportViewIds?.[key], activeMprLikeTab.value.viewportSliceLabels?.[key] ?? '')
  }
  return ''
})
const activeSliceViewportKey = computed(() =>
  activeCompareTab.value ? activeCompareViewportKey.value : activeFusionTab.value ? activeFusionViewportKey.value : activeMprLikeTab.value ? activeMprViewportKey.value : 'single'
)
const activeWorkspaceViewportKey = computed(() => (activeVolumeTab.value ? 'volume' : activeSliceViewportKey.value))
const activeTagSourceId = computed(() => resolveTagSource(viewer.activeTab.value, activeWorkspaceViewportKey.value))
const activeTagSeries = computed(() => {
  const id = activeTagSourceId.value
  return id ? resolveTagSeries(viewer.seriesList.value, viewer.activeTab.value, id) : null
})
const activeSlice = computed(() => parseSliceLabel(activeSliceLabelSource.value))
const fusionCtGrid = computed(() => !!activeFusionTab.value && activeFusionViewportKey.value !== FUSION_PET_CORONAL_MIP_PANE_KEY)
const sliceControlLabel = computed(() => fusionCtGrid.value
  ? (isZh.value ? 'CT 切片' : 'CT slice')
  : (isZh.value ? '切片' : 'Slice'))
// Wheel messages resolve against the active tab at dispatch time. A pending
// input must never follow a new owner, even if both panes use "single".
const activeSliceViewId = computed(() =>
  activeCompareTab.value?.compareViewIds?.[activeCompareViewportKey.value]
    ?? activeFusionTab.value?.fusionViewIds?.[activeFusionViewportKey.value]
    ?? activeMprLikeTab.value?.viewportViewIds?.[activeMprViewportKey.value]
    ?? activeImageTab.value?.viewId
)
const sliceSliderOwner = computed(() => JSON.stringify([
  viewer.activeTabKey.value, activeImageTab.value?.seriesId, activeSliceViewportKey.value, activeSliceViewId.value
]))
const fusionDestination = computed(() => fusionCtGrid.value && activeSlice.value
  ? fusionReadings?.requested(activeSliceViewId.value, activeSlice.value.total) : undefined)
const displayedSlice = computed(() => {
  const slice = activeSlice.value
  const sliderState = sliceSliderState.value
  if (
    slice &&
    sliderState &&
    sliderState.viewportKey === activeSliceViewportKey.value &&
    sliderState.total === slice.total &&
    (sliderState.isDragging || sliderState.lastSentSlice !== slice.current)
  ) {
    return {
      ...slice,
      current: sliderState.draftSlice
    }
  }
  return slice && fusionDestination.value ? { ...slice, current: fusionDestination.value } : slice
})
const activeSliceLabel = computed(() => {
  const slice = activeSlice.value
  return slice ? `${slice.current} / ${slice.total}` : (activeSliceLabelSource.value || '--')
})
const sliceSliderValue = computed(() => displayedSlice.value?.current ?? 1)
const sliceSliderText = computed(() => {
  const shown = activeSlice.value
  if (!shown || shown.current === sliceSliderValue.value) return undefined
  return viewerCopy.value.loadingSlice(sliceSliderValue.value, shown.total, shown.current)
})
// A failed request or a reversal can restore the old plane without publishing
// a new label. A cache hit, on the other hand, can arrive synchronously.
// Keep the user's thumb at that destination until the canvas catches up.
onBeforeUnmount(subscribeStackNavigation(id => {
  const state = sliceSliderState.value
  if (!state) return
  if (!state.numericId) {
    const viewId = activeStackLikeTab.value?.viewId ?? activeCompareTab.value?.compareViewIds?.[activeCompareViewportKey.value]
    if (viewId === id) {
      discardSliceSlider()
    }
    return
  }
  if (state.numericId !== id) return
  const view = getSliceViewport(id)
  const target = view?.requestedIndex
  if (view && state.navigationGeneration !== view.navigationGeneration) {
    state.navigationGeneration = view.navigationGeneration
    // A canvas step may arrive before our animation frame or between
    // pointerdown and the range's final change. Retire the old input so
    // a late native commit cannot restore the layer it used to show.
    if (state.isDragging && (state.pendingDeltaY || state.pendingCompareSlice != null ||
        target == null || target + 1 !== state.lastSentSlice)) {
      retireSliceSlider()
      return
    }
  }
  if (state.pendingDeltaY || state.pendingCompareSlice != null) return
  if (target == null || target + 1 !== state.lastSentSlice || target + 1 === activeSlice.value?.current) {
    discardSliceSlider()
  }
}))
const activeStackSlice = computed(() => (activeStackLikeTab.value ? activeSlice.value : null))
const activeMprSlice = computed(() => (activeMprLikeTab.value ? activeSlice.value : null))
function currentStarSource() {
  const tab = activeStackLikeTab.value
  if (!tab?.imageSrc) return null
  return keySliceSource(getSeriesForHistory(tab.seriesId), tab.viewId)
}
const { toggleVerifiedStar, isCheckingStar } = useVerifiedSliceStar({
  series: () => viewer.seriesList.value,
  tabKey: () => viewer.activeTab.value?.key,
  isSliceStarred,
  toggleSliceStar,
  warn: () => viewer.showStatusToast(isZh.value
    ? '未添加标记，无法核对原片。请重新载入完整序列或更新服务。'
    : 'Mark not added. Reload the full series or update the server to verify the source.', 'warning')
})
const activeStarSource = computed(currentStarSource)
const checkingStar = computed(() => isCheckingStar(activeStarSource.value))
const activeStarKey = computed(() => {
  const source = activeStarSource.value
  return source ? keySliceSourceKey(source) + ':' + source.sliceIndex : 'unavailable'
})
const isCurrentStackSliceStarred = computed(() =>
  isSliceStarred(activeStarSource.value, activeStarSource.value?.sliceIndex)
)
const canPlayStack = computed(() => Boolean(activeStackSlice.value && activeStackSlice.value.total > 1 && activeStackLikeTab.value))
const canPlayMpr = computed(() => !mprOffline.value && !phaseLocked.value && Boolean(activeMprSlice.value && activeMprSlice.value.total > 1 && activeMprLikeTab.value))
const showSlicePanel = computed(() => Boolean(activeStackLikeTab.value || activeCompareTab.value || activeFusionTab.value || activeMprLikeTab.value))
const fourDPhaseCount = computed(() => Math.max(1, activeFourDTab.value?.fourDPhaseItems?.length ?? activeFourDTab.value?.fourDPhaseCount ?? 1))
const fourDPhaseSliderValue = computed(() => (fourDSelection.value?.requestedIndex ?? 0) + 1)
const fourDPhaseLabel = computed(() => {
  const displayed = fourDSelection.value?.displayedIndex ?? -1
  return `${displayed < 0 ? '—' : displayed + 1} / ${fourDPhaseCount.value}`
})
const fourDPhaseMessage = computed(() => {
  const pending = fourDSelection.value
  if (!pending?.locked) return ''
  const current = pending.displayedIndex + 1
  const target = pending.requestedIndex + 1
  const failed = activeFourDTab.value?.fourDPhaseCache?.[pending.requestedIndex]?.status === 'error'
  const showing = current ? (isZh.value ? `显示 ${current}` : `Showing ${current}`) : (isZh.value ? '画面未确认' : 'Unconfirmed')
  const requested = failed
    ? (isZh.value ? `时相 ${target} 加载失败` : `Phase ${target} failed`)
    : (isZh.value ? `请求 ${target}` : `Requested ${target}`)
  return `${showing} · ${requested}`
})
const isPlayingFourD = computed(() => Boolean(activeFourDTab.value?.fourDIsPlaying))
const canPlayFourD = computed(() => isPlayingFourD.value || Boolean(
  activeFourDTab.value && fourDPhaseCount.value > 1 && !mprOffline.value && !phaseLocked.value
))
const activePlaybackFps = computed(() => (activeFourDTab.value ? activeFourDTab.value.fourDPlaybackFps ?? 2 : playbackFps.value))
const activePlaybackFpsIndex = computed(() => {
  const index = MOBILE_STACK_PLAYBACK_FPS_OPTIONS.indexOf(activePlaybackFps.value as MobileStackPlaybackFps)
  return index >= 0 ? index : 0
})
const activePlaybackFpsLabel = computed(() => `${activePlaybackFps.value} FPS`)
const isPlayingActiveSlicePlayback = computed(() => (activeMprLikeTab.value ? isPlayingMpr.value : isPlayingStack.value))
const isAnyPlaybackActive = computed(() => isPlayingFourD.value || fourDPlaybackStarting.value || isPlayingActiveSlicePlayback.value)
const canPlayActive = computed(() => {
  if (activeFourDTab.value) {
    return canPlayFourD.value && !isPlayingActiveSlicePlayback.value
  }
  if (activeMprLikeTab.value) {
    return canPlayMpr.value
  }
  return canPlayStack.value
})
const canPlaySlicePlayback = computed(() => {
  if (activeMprLikeTab.value) {
    return canPlayMpr.value && !isPlayingFourD.value && !fourDPlaybackStarting.value
  }
  return canPlayStack.value
})
const showSlicePlayButton = computed(() => Boolean(activeStackLikeTab.value || activeMprLikeTab.value))
const activePlayLabel = computed(() => {
  if (activeFourDTab.value && fourDPlaybackStarting.value) {
    return isZh.value ? '加载' : 'Loading'
  }
  const isPlaying = activeFourDTab.value ? isPlayingFourD.value : isPlayingActiveSlicePlayback.value
  return isPlaying ? (isZh.value ? '暂停' : 'Pause') : (isZh.value ? '播放' : 'Play')
})
const activePlayIcon = computed(() => {
  if (activeFourDTab.value && fourDPlaybackStarting.value) {
    return 'play'
  }
  return (activeFourDTab.value ? isPlayingFourD.value : isPlayingActiveSlicePlayback.value) ? 'pause' : 'play'
})
const activeSlicePlayLabel = computed(() =>
  isPlayingActiveSlicePlayback.value
    ? (isZh.value ? '暂停切片播放' : 'Pause slice playback')
    : activeSlice.value && activeSlice.value.total > 1 && activeSlice.value.current === activeSlice.value.total
      ? (isZh.value ? '从头播放切片' : 'Replay slices from the beginning')
      : (isZh.value ? '播放切片' : 'Play slices')
)
const activeSlicePlayIcon = computed(() => (isPlayingActiveSlicePlayback.value ? 'pause' : 'play'))
const scrollDragThreshold = computed(() => GESTURE_SCROLL_THRESHOLDS[gestureSensitivity.value] ?? GESTURE_SCROLL_THRESHOLDS.normal)
const tagReadState = computed(() => {
  const tab = activeTagTab.value
  if (!tab || tab.tagIsLoading) return 'loading'
  if (tab.tagLoadError || !tagOwner.value) return 'blocked'
  if (tab.tagSourceStatus === 'unverified') return 'read-only'
  return tab.tagSourceStatus === 'verified' && isVolumeDataVersion(tab.tagDataVersion) ? 'verified' : 'blocked'
})
const canReadTagPage = computed(() => tagReadState.value === 'verified' || tagReadState.value === 'read-only')
const canFlipTagPage = computed(() => tagReadState.value === 'verified')
const filteredTagItems = computed(() => {
  if (!canReadTagPage.value) return []
  const items = activeTagTab.value?.tagItems ?? []
  const query = tagSearchQuery.value.trim().toLocaleLowerCase()
  if (!query) {
    return items
  }
  return items.filter((item) => matchesTagSearch(item, query))
})
const mobileShellClasses = computed(() => ({
  'mobile-shell--home': uploadsToServer.value && !viewer.activeTab.value,
  'mobile-shell--active-view': Boolean(activeImageTab.value),
  'mobile-shell--orientation-landscape': orientationLock.value === 'landscape',
  'mobile-shell--orientation-portrait': orientationLock.value === 'portrait'
}))
const hasLegacyFavorites = computed(() =>
  viewer.seriesList.value.some(row => hasUnverifiedStars(row.seriesId))
)
// Follow the current sidebar order. Buckets are already sorted by slice.
const favoriteSliceItems = computed<MobileFavoriteSliceItem[]>(() =>
  viewer.seriesList.value.flatMap(series => {
    const sourceKey = keySliceSourceKey(series)
    const { dataVersion, seriesId, instanceCount } = series
    if (!sourceKey || !dataVersion) return []
    return getStarredSlices(series).map(({ sliceIndex, label }) => ({
      displaySlice: sliceIndex + 1, series, seriesId, sliceIndex, total: instanceCount,
      sourceKey, dataVersion, label
    }))
  })
)
const favoriteSliceCount = computed(() => favoriteSliceItems.value.length)
const mobileViewHistoryItems = computed<MobileViewHistoryItem[]>(() =>
  mobileViewHistory.value.map(resolveMobileViewHistoryItem)
)
const mobileViewHistoryCount = computed(() => mobileViewHistoryItems.value.length)

function createMobileResetTool(): MobileToolbarItem {
  return { key: 'reset', icon: 'reset', label: isZh.value ? '\u91cd\u7f6e' : 'Reset' }
}

function withResetAfterMore(tools: MobileToolbarItem[]): MobileToolbarItem[] {
  const normalizedTools = tools.filter((tool) => tool.key !== 'reset' &&
    !(isActiveMr.value && tool.key === 'qa') &&
    !(tool.key === 'segmentation' && !segmentationSource.value) &&
    !(tool.key === 'volumeRemoveBed' && !canRemoveVolumeBed.value) &&
    !(isPetVolume.value && tool.key === 'volumeParams'))
  const moreIndex = normalizedTools.findIndex((tool) => tool.key === 'more')
  const resetTool = createMobileResetTool()
  if (moreIndex < 0) {
    return [...normalizedTools, resetTool]
  }
  return [
    ...normalizedTools.slice(0, moreIndex + 1),
    resetTool,
    ...normalizedTools.slice(moreIndex + 1)
  ]
}

function createMoreTool(): MobileToolbarItem {
  return { key: 'more', icon: 'dots-horizontal', label: isZh.value ? '更多' : 'More' }
}

const windowTool = computed<MobileToolbarItem>(() => ({ key: 'window', icon: 'window', label: isZh.value ? '调窗' : 'Window' }))
const panTool = computed<MobileToolbarItem>(() => ({ key: 'pan', icon: 'pan', label: isZh.value ? '平移' : 'Pan' }))
const zoomTool = computed<MobileToolbarItem>(() => ({ key: 'zoom', icon: 'zoom', label: isZh.value ? '缩放' : 'Zoom' }))
const scrollTool = computed<MobileToolbarItem>(() => ({ key: 'scroll', icon: 'page', label: isZh.value ? '翻页' : 'Scroll' }))
const crosshairTool = computed<MobileToolbarItem>(() => ({ key: 'crosshair', icon: 'crosshair', label: isZh.value ? '十字线' : 'Cross' }))
const measureTool = computed<MobileToolbarItem>(() => ({ key: 'measure', icon: 'measure', label: isZh.value ? '测量' : 'Measure' }))
const annotateTool = computed<MobileToolbarItem>(() => ({ key: 'annotate', icon: 'annotate', label: isZh.value ? '标注' : 'Annotate' }))
const displayedVolumeQuaternion = provideVolumePresentation()
const displayedVolume = computed(() => displayedVolumeQuaternion.frame(activeVolumeTab.value?.viewId ?? '', 'volume'))
const activeVolumeBlend = computed(() =>
  displayedVolume.value?.blendMode ?? activeVolumeTab.value?.volumeRenderConfig?.blendMode
)
const activeVolumeRenderModeValue = computed(() => {
  const frame = displayedVolume.value
  const tab = activeVolumeTab.value
  if (isPetVolume.value) {
    return activeVolumeBlend.value === 'mip' ? 'volumeBlendMode:mip' : 'volumeBlendMode:composite'
  }
  return (frame?.render3dMode ?? tab?.render3dMode) === 'surface' ? 'render3dMode:surface' : 'render3dMode:volume'
})
const activeMobileRenderModes = computed(() => {
  if (isPetVolume.value) {
    return [
      { value: 'volumeBlendMode:composite', icon: 'render-volume', label: 'PET VR', detail: isZh.value ? '体渲染' : 'Volume rendering' },
      { value: 'volumeBlendMode:mip', icon: 'mip', label: 'PET MIP', detail: isZh.value ? '最大强度投影' : 'Maximum intensity projection' }
    ]
  }
  if (isActiveMr.value) return []
  if (activeVolumeBlend.value === 'mip' && activeVolumeRenderModeValue.value === 'render3dMode:volume') {
    return [
      { value: 'render3dMode:volume', icon: 'mip', label: 'MIP', detail: isZh.value ? '最大强度投影' : 'Maximum intensity projection' },
      ...VOLUME_RENDER_MODE_OPTIONS.filter(option => option.value !== 'render3dMode:volume')
    ]
  }
  return VOLUME_RENDER_MODE_OPTIONS
})
const activeVolumeRenderModeIcon = computed(() => {
  if (isActiveMr.value && activeVolumeBlend.value === 'mip') return 'mip'
  return activeMobileRenderModes.value.find(mode => mode.value === activeVolumeRenderModeValue.value)?.icon ?? 'render-volume'
})
const mrProjectionLabel = computed(() => {
  if (!activeVolumeBlend.value) return 'MR'
  if (activeVolumeBlend.value === 'mip') return isZh.value ? 'MR · 最大强度投影 (MIP)' : 'MR · Maximum intensity projection (MIP)'
  return isZh.value ? 'MR · 体绘制 (VR)' : 'MR · Volume rendering (VR)'
})
const colorTool = computed<MobileToolbarItem>(() => ({
  key: 'color',
  icon: activeVolumeTab.value ? activeVolumeRenderModeIcon.value : 'pseudocolor',
  label: activeVolumeTab.value ? '3D' : (isZh.value ? '伪彩' : 'Color')
}))
const transformTool = computed<MobileToolbarItem>(() => ({ key: 'transform', icon: 'rotate', label: isZh.value ? '变换' : 'Transform' }))
const volumeOrientationTool = computed<MobileToolbarItem>(() => ({
  key: 'volumeOrientation',
  icon: getVolumeOrientationIcon(activeVolumeOrientationFace.value),
  label: activeVolumeOrientationFace.value
    ? VOLUME_ORIENTATION_FACE_NAMES[activeVolumeOrientationFace.value][isZh.value ? 'zh' : 'en']
    : volumeQuaternion.value ? (isZh.value ? '自由' : 'Free') : (isZh.value ? '朝向' : 'View')
}))

const primaryMobileTools = computed<MobileToolbarItem[]>(() => {
  if (activeVolumeTab.value) {
    return [
      panTool.value,
      zoomTool.value,
      { key: 'rotate3d', icon: 'rotate3d', label: isZh.value ? '旋转' : 'Rotate' },
      volumeOrientationTool.value,
      colorTool.value
    ]
  }

  if (activeFusionTab.value) {
    return [
      windowTool.value,
      panTool.value,
      zoomTool.value,
      scrollTool.value,
      { key: 'fusion', icon: 'crosshair', label: isZh.value ? '配准' : 'Register' }
    ]
  }

  if (activeFourDTab.value) {
    return [
      windowTool.value,
      panTool.value,
      zoomTool.value,
      crosshairTool.value,
      { key: 'play', icon: activePlayIcon.value, label: isZh.value ? '播放' : 'Play' }
    ]
  }

  const primaryTools = [
    windowTool.value,
    panTool.value,
    zoomTool.value,
    activeMprLikeTab.value ? crosshairTool.value : scrollTool.value
  ]
  if (activeStackTab.value || activeMprTab.value) {
    primaryTools.push(measureTool.value)
  }
  return primaryTools
})

const secondaryMobileTools = computed<MobileToolbarItem[]>(() => {
  if (activeVolumeTab.value) {
    return withResetAfterMore([
      {
        key: 'volumeRemoveBed',
        icon: activeVolumeTab.value?.volumeRenderOptions?.removeBed ? 'bed-hidden' : 'bed-visible',
        label: activeVolumeTab.value?.volumeRenderOptions?.removeBed
          ? (isZh.value ? '去床已开' : 'Bed filter on')
          : (isZh.value ? '去床板' : 'Remove Bed')
      },
      { key: 'volumeClip', icon: 'volume-clip', label: isZh.value ? '裁剪' : 'Clip' },
      { key: 'volumeParams', icon: 'settings', label: isZh.value ? '参数' : 'Params' },
      createMoreTool()
    ])
  }

  if (activeFusionTab.value) {
    return withResetAfterMore([
      measureTool.value,
      annotateTool.value,
      createMoreTool()
    ])
  }

  if (activeMprLikeTab.value) {
    if (activeMprTab.value) {
      return withResetAfterMore([
        { key: 'play', icon: activePlayIcon.value, label: isZh.value ? '播放' : 'Play' },
        annotateTool.value,
        colorTool.value,
        { key: 'segmentation', icon: 'segmentation', label: isZh.value ? '分割' : 'Seg' },
        createMoreTool()
      ])
    }
    return withResetAfterMore([
      measureTool.value,
      annotateTool.value,
      colorTool.value,
      createMoreTool()
    ])
  }

  return withResetAfterMore([
    ...(activeStackTab.value ? [{ key: 'play' as const, icon: activePlayIcon.value, label: isZh.value ? '播放' : 'Play' }] : []),
    ...(!activeStackTab.value ? [measureTool.value] : []),
    annotateTool.value,
    colorTool.value,
    transformTool.value,
    createMoreTool()
  ])
})

const visibleSecondaryMobileTools = computed<MobileToolbarItem[]>(() => secondaryMobileTools.value)

function getMobileInlineActionKey(prefix: string, value: string): string {
  return `${prefix}-${value.replace(/[^a-zA-Z0-9_-]+/g, '-')}`
}

function getInlinePanelParentToolKey(panel: MobileInlineToolPanel): MobileToolbarKey | null {
  if (panel === 'measure') {
    return 'measure'
  }
  if (panel === 'color' || panel === 'volume-render') {
    return 'color'
  }
  if (panel === 'volume-orientation') {
    return 'volumeOrientation'
  }
  if (panel === 'transform') {
    return 'transform'
  }
  if (panel === 'segmentation') {
    return 'segmentation'
  }
  if (panel === 'volume-clip') {
    return 'volumeClip'
  }
  if (panel === 'qa') {
    return 'qa'
  }
  if (panel === 'playback') {
    return 'play'
  }
  if (panel === 'fusion-registration') {
    return 'fusion'
  }
  return null
}

const activeMobileVolumePresetOptions = computed<Array<{ value: string; icon: string; label: string; group?: string }>>(() => {
  if (isPetVolume.value) return []
  if (isActiveMr.value) return VOLUME_PRESET_OPTIONS.filter(option => option.group === 'MR')
  return activeVolumeRenderModeValue.value === 'render3dMode:surface' ? SURFACE_PRESET_OPTIONS : VOLUME_PRESET_OPTIONS
})

const readingToolLabel = computed(() => {
  if (activeTool.value === 'probe') return isZh.value ? '取值' : 'Probe'
  if (activeFusionTab.value) {
    if (isFusionRegistrationEnabled.value && activeFusionViewportKey.value === FUSION_OVERLAY_AXIAL_PANE_KEY) {
      const rotate = mobileFusionRegistrationMode.value === 'rotate'
      return isZh.value ? (rotate ? '配准旋转' : '配准平移') : (rotate ? 'Register · Rotate' : 'Register · Move')
    }
    // A visible submenu is not itself a drag mode.
    return [...primaryMobileTools.value, ...secondaryMobileTools.value].find(tool => tool.key === activeTool.value)?.label
  }
  return [...primaryMobileTools.value, ...secondaryMobileTools.value].find(isToolbarItemActive)?.label
})

const activeMobileMeasurementTools = computed(() => {
  const viewType = viewer.activeTab.value?.viewType
  const supportsAlignment = viewType === 'Stack' || viewType === 'CompareStack' || viewType === 'Layout'
  return supportsAlignment
    ? MOBILE_MEASUREMENT_TOOLS
    : MOBILE_MEASUREMENT_TOOLS.filter(
        (tool) => tool.toolType !== 'alignment-horizontal' && tool.toolType !== 'alignment-vertical'
      )
})

function createVolumeOrientationInlineLabel(face: VolumeOrientationFace): { initial: string; suffix: string } {
  const label = VOLUME_ORIENTATION_FACE_NAMES[face].en
  return {
    initial: label.slice(0, 1).toUpperCase(),
    suffix: label.slice(1).toLowerCase()
  }
}

function shouldShowMobileVolumePresetGroupLabel(option: { group?: string }, optionIndex: number): boolean {
  const group = option.group
  if (isActiveMr.value || !group) {
    return false
  }
  const previous = activeMobileVolumePresetOptions.value[optionIndex - 1] as { group?: string } | undefined
  return group !== previous?.group
}

const activeInlineTools = computed<MobileInlineActionItem[]>(() => {
  if (activeInlineToolPanel.value === 'measure') {
    return activeMobileMeasurementTools.value.map((tool) => ({
      key: getMobileInlineActionKey('measure', tool.toolType),
      icon: tool.icon,
      label: isZh.value ? tool.zh : tool.en,
      active: viewer.activeOperation.value === `measure:${tool.toolType}`,
      onClick: () => setActiveMeasurementTool(tool.toolType, { closeSheet: false })
    }))
  }

  if (activeInlineToolPanel.value === 'color') {
    if (activeFusionTab.value) {
      return [
        ...PSEUDOCOLOR_PRESET_OPTIONS.map((preset) => ({
          key: getMobileInlineActionKey('fusion-color', preset.key),
          icon: 'pseudocolor',
          label: preset.label,
          active: activeFusionPseudocolorKey.value === preset.key,
          onClick: () => applyFusionPseudocolor(preset.key)
        })),
        {
          key: 'fusion-open-pet-display',
          icon: 'window',
          label: isZh.value ? 'PET 显示' : 'PET Display',
          onClick: () => openMenuSheet('fusionPet')
        }
      ]
    }

    return PSEUDOCOLOR_PRESET_OPTIONS.map((preset) => ({
      key: getMobileInlineActionKey('pseudocolor', preset.key),
      icon: 'pseudocolor',
      label: preset.label,
      active: activeMobilePseudocolorKey.value === preset.key,
      onClick: () => applyPseudocolor(`pseudocolor:${preset.key}`)
    }))
  }

  if (activeInlineToolPanel.value === 'volume-render') {
    const presetOptions = activeMobileVolumePresetOptions.value
    return [
      ...activeMobileRenderModes.value.map((option) => ({
        key: getMobileInlineActionKey('volume-render', option.value),
        icon: option.icon,
        label: option.label,
        active: activeVolumeRenderModeValue.value === option.value,
        onClick: () => applyVolumeRenderMode(option.value)
      })),
      ...presetOptions.map((preset) => ({
        key: getMobileInlineActionKey('volume-preset', preset.value),
        icon: preset.icon,
        label: preset.label,
        active: preset.value.startsWith('surfacePreset:')
          ? activeSurfacePresetValue.value === preset.value
          : activeVolumePresetValue.value === preset.value,
        onClick: () => {
          if (preset.value.startsWith('surfacePreset:')) {
            applySurfacePreset(preset.value)
            return
          }
          applyVolumePreset(preset.value)
        }
      })),
      {
        key: 'volume-render-details',
        icon: 'settings',
        label: isZh.value ? '参数' : 'Params',
        onClick: () => openFocusedSheet('volumeParams')
      }
    ]
  }

  if (activeInlineToolPanel.value === 'volume-orientation') {
    return VOLUME_ORIENTATION_FACES.map((face) => ({
      key: getMobileInlineActionKey('volume-orientation', face),
      label: isZh.value
        ? `${VOLUME_ORIENTATION_FACE_NAMES[face].en} ${VOLUME_ORIENTATION_FACE_NAMES[face].zh}`
        : VOLUME_ORIENTATION_FACE_NAMES[face].en,
      orientationLabel: createVolumeOrientationInlineLabel(face),
      orientationSecondaryLabel: isZh.value ? VOLUME_ORIENTATION_FACE_NAMES[face].zh : undefined,
      active: activeVolumeOrientationFace.value === face,
      onClick: () => applyVolumeOrientation(face)
    }))
  }

  if (activeInlineToolPanel.value === 'layout') {
    return VIEWER_LAYOUT_PRESETS.map((template) => ({
      key: getMobileInlineActionKey('layout', template.key),
      icon: 'layout',
      label: template.label,
      active: activeLayoutTab.value?.layoutTemplate?.rows === template.rows && activeLayoutTab.value?.layoutTemplate?.columns === template.columns,
      onClick: () => applyMobileLayoutTemplate(template)
    }))
  }

  if (activeInlineToolPanel.value === 'volume-clip') {
    const operation = getNormalizedMobileOperation(viewer.activeOperation.value)
    return [
      {
        key: 'volume-clip-inside',
        icon: 'volume-clip',
        label: isZh.value ? '裁剪内部' : 'Inside',
        active: operation === 'volumeClip:inside',
        onClick: () => setMobileVolumeClipMode('inside')
      },
      {
        key: 'volume-clip-outside',
        icon: 'volume-clip',
        label: isZh.value ? '裁剪外部' : 'Outside',
        active: operation === 'volumeClip:outside',
        onClick: () => setMobileVolumeClipMode('outside')
      }
    ]
  }

  if (activeInlineToolPanel.value === 'transform') {
    return TRANSFORM_OPTIONS.map((option) => ({
      key: getMobileInlineActionKey('transform', option.value),
      icon: option.icon,
      label: isZh.value ? option.zh : option.en,
      onClick: () => applyTransform(option.value)
    }))
  }

  if (activeInlineToolPanel.value === 'segmentation') {
    return [
      {
        key: 'segmentation-threshold',
        label: isZh.value ? '阈值分割' : 'Threshold',
        active: getNormalizedMobileOperation(viewer.activeOperation.value) === 'segmentation:threshold',
        onClick: () => handleMprSegmentationModeChange('segmentation:threshold', activeMprViewportKey.value)
      },
      {
        key: 'segmentation-voi',
        label: 'VOI',
        active: getNormalizedMobileOperation(viewer.activeOperation.value) === 'segmentation:voi',
        onClick: () => handleMprSegmentationModeChange('segmentation:voi', activeMprViewportKey.value)
      },
      {
        key: 'segmentation-details',
        icon: 'dots-vertical',
        label: isZh.value ? '详情' : 'Details',
        iconOnly: true,
        onClick: () => openFocusedSheet('segmentation')
      }
    ]
  }

  if (activeInlineToolPanel.value === 'qa') {
    return MOBILE_QA_TOOLS.map((tool) => ({
      key: getMobileInlineActionKey('qa', tool.value),
      icon: tool.icon,
      label: isZh.value ? tool.zh : tool.en,
      active: viewer.activeOperation.value === `${STACK_OPERATION_PREFIX}${tool.value}`,
      disabled: !activeStackTab.value,
      onClick: () => applyQaTool(tool.value)
    }))
  }

  if (activeInlineToolPanel.value === 'playback') {
    return [
      {
        key: 'playback-toggle',
        icon: activePlayIcon.value,
        label: activePlayLabel.value,
        disabled: !canPlayActive.value || fourDPlaybackStarting.value,
        onClick: toggleActivePlayback
      },
      ...MOBILE_STACK_PLAYBACK_FPS_OPTIONS.map((fps) => ({
        key: getMobileInlineActionKey('playback-fps', `${fps}`),
        icon: 'four-d',
        label: `${fps} FPS`,
        active: activePlaybackFps.value === fps,
        disabled: !canPlayActive.value,
        onClick: () => setPlaybackFps(fps)
      }))
    ]
  }

  if (activeInlineToolPanel.value === 'fusion-registration') {
    const registrationEnabled = isFusionRegistrationEnabled.value
    return [
      {
        key: 'fusionRegistrationToggle',
        icon: 'crosshair',
        label: isZh.value ? '启用' : 'Enable',
        disabled: !activeFusionTab.value,
        tone: registrationEnabled ? 'warm' : undefined,
        onClick: toggleFusionManualRegistration
      },
      {
        key: 'fusionRegistrationTranslate',
        icon: 'pan',
        label: isZh.value ? '平移' : 'Move',
        active: registrationEnabled && mobileFusionRegistrationMode.value === 'translate',
        disabled: !registrationEnabled,
        onClick: () => setFusionRegistrationMode('translate')
      },
      {
        key: 'fusionRegistrationRotate',
        icon: 'rotate',
        label: isZh.value ? '旋转' : 'Rotate',
        active: registrationEnabled && mobileFusionRegistrationMode.value === 'rotate',
        disabled: !registrationEnabled,
        onClick: () => setFusionRegistrationMode('rotate')
      },
      {
        key: 'fusionRegistrationReset',
        icon: 'reset',
        label: isZh.value ? '\u91cd\u7f6e' : 'Reset',
        disabled: !registrationEnabled,
        onClick: resetFusionRegistration
      },
      {
        key: 'fusionRegistrationSave',
        icon: 'save',
        label: isZh.value ? '存入会话' : 'Save in session',
        disabled: !registrationEnabled,
        onClick: saveFusionRegistration
      }
    ]
  }

  return []
})

const ICON_ONLY_INLINE_TOOL_PANELS = new Set<Exclude<MobileInlineToolPanel, null>>([
  'measure',
  'transform',
  'qa',
  'playback'
])

const isIconOnlyInlineToolPanel = computed(() => {
  const panel = activeInlineToolPanel.value
  return panel !== null && ICON_ONLY_INLINE_TOOL_PANELS.has(panel)
})

const mobileSheetTabs = computed<Array<{ key: MobileSheetTabKey; icon: string; label: string }>>(() => {
  const tabs: Array<{ key: MobileSheetTabKey; icon: string; label: string }> = [
    { key: 'history', icon: 'history', label: isZh.value ? '历史' : 'History' },
    { key: 'series', icon: 'series', label: isZh.value ? '序列' : 'Series' },
    { key: 'favorites', icon: 'star', label: isZh.value ? '关键切片' : 'Key Slices' }
  ]

  if (!activeImageTab.value) {
    return tabs
  }

  if (activeFusionTab.value) {
    tabs.push(
      { key: 'window', icon: 'window', label: isZh.value ? '窗宽窗位' : 'Window' },
      { key: 'display', icon: 'display', label: isZh.value ? '显示' : 'Display' },
      { key: 'fusion', icon: 'crosshair', label: isZh.value ? '配准' : 'Register' },
      { key: 'color', icon: 'pseudocolor', label: isZh.value ? '伪彩' : 'Color' },
      { key: 'fusionPet', icon: 'window', label: 'PET' },
      { key: 'measure', icon: 'measure', label: isZh.value ? '测量' : 'Measure' },
      { key: 'annotate', icon: 'annotate', label: isZh.value ? '标注' : 'Annotate' },
      { key: 'export', icon: 'export', label: isZh.value ? '导出' : 'Export' },
      { key: 'reset', icon: 'reset', label: isZh.value ? '\u91cd\u7f6e' : 'Reset' },
      { key: 'tag', icon: 'tag', label: 'Tag' }
    )
    return tabs
  }

  if (activeCompareTab.value) {
    tabs.push(
      { key: 'window', icon: 'window', label: isZh.value ? '窗宽窗位' : 'Window' },
      { key: 'display', icon: 'display', label: isZh.value ? '显示' : 'Display' },
      { key: 'compare', icon: 'compare', label: isZh.value ? '对比同步' : 'Compare' },
      { key: 'measure', icon: 'measure', label: isZh.value ? '测量' : 'Measure' },
      { key: 'annotate', icon: 'annotate', label: isZh.value ? '标注' : 'Annotate' },
      { key: 'color', icon: 'pseudocolor', label: isZh.value ? '伪彩' : 'Color' },
      { key: 'transform', icon: 'rotate', label: isZh.value ? '变换' : 'Transform' },
      { key: 'export', icon: 'export', label: isZh.value ? '导出' : 'Export' },
      { key: 'reset', icon: 'reset', label: isZh.value ? '\u91cd\u7f6e' : 'Reset' },
      { key: 'tag', icon: 'tag', label: 'Tag' }
    )
    return tabs
  }

  if (activeVolumeTab.value) {
    tabs.push(
      { key: 'display', icon: 'display', label: isZh.value ? '显示' : 'Display' },
      { key: 'color', icon: activeVolumeRenderModeIcon.value, label: '3D' },
      { key: 'volumeParams', icon: 'settings', label: isZh.value ? '参数' : 'Params' },
      { key: 'export', icon: 'export', label: isZh.value ? '导出' : 'Export' },
      { key: 'reset', icon: 'reset', label: isZh.value ? '\u91cd\u7f6e' : 'Reset' },
      { key: 'tag', icon: 'tag', label: 'Tag' }
    )
    return isPetVolume.value ? tabs.filter(tab => tab.key !== 'volumeParams') : tabs
  }

  tabs.push(
    { key: 'window', icon: 'window', label: standalonePet.value ? (isZh.value ? 'PET 范围' : 'PET range') : isZh.value ? '窗宽窗位' : 'Window' },
    { key: 'display', icon: 'display', label: isZh.value ? '显示' : 'Display' },
    { key: 'measure', icon: 'measure', label: isZh.value ? '测量' : 'Measure' },
    { key: 'annotate', icon: 'annotate', label: isZh.value ? '标注' : 'Annotate' },
    { key: 'color', icon: 'pseudocolor', label: isZh.value ? '伪彩' : 'Color' }
  )

  tabs.push({ key: 'reset', icon: 'reset', label: isZh.value ? '\u91cd\u7f6e' : 'Reset' })

  if (activeStackLikeTab.value) {
    tabs.push(
      { key: 'transform', icon: 'rotate', label: isZh.value ? '变换' : 'Transform' },
      { key: 'playback', icon: 'play', label: isZh.value ? '播放' : 'Playback' },
      { key: 'qa', icon: 'qa', label: 'QA' },
      { key: 'export', icon: 'export', label: isZh.value ? '导出' : 'Export' },
      { key: 'tag', icon: 'tag', label: 'Tag' }
    )
  }

  if (activeFourDTab.value) {
    tabs.push(
      { key: 'playback', icon: 'play', label: isZh.value ? '播放' : 'Playback' },
      { key: 'mpr', icon: 'crosshair', label: '4D MPR' },
      { key: 'export', icon: 'export', label: isZh.value ? '导出' : 'Export' },
      { key: 'tag', icon: 'tag', label: 'Tag' }
    )
  } else if (activeMprTab.value) {
    tabs.push(
      { key: 'playback', icon: 'play', label: isZh.value ? '播放' : 'Playback' },
      { key: 'mpr', icon: 'crosshair', label: 'MPR' },
      { key: 'segmentation', icon: 'segmentation', label: isZh.value ? '分割' : 'Seg' },
      { key: 'export', icon: 'export', label: isZh.value ? '导出' : 'Export' },
      { key: 'tag', icon: 'tag', label: 'Tag' }
    )
  }

  return tabs.filter(tab => !(tab.key === 'qa' && isActiveMr.value) && !(tab.key === 'segmentation' && !segmentationSource.value))
})

const sheetTitle = computed(() => {
  const titleMap: Record<MobileSheetTabKey, string> = {
    annotate: isZh.value ? '标注' : 'Annotate',
    color: activeVolumeTab.value ? '3D' : (isZh.value ? '伪彩' : 'Pseudocolor'),
    display: isZh.value ? '显示' : 'Display',
    favorites: isZh.value ? '关键切片' : 'Key Slices',
    export: isZh.value ? '导出' : 'Export',
    fusion: isZh.value ? 'PET/CT 融合' : 'PET/CT Fusion',
    fusionPet: isZh.value ? 'PET 显示' : 'PET Display',
    history: isZh.value ? '浏览记录' : 'Recent Views',
    mpr: activeSheetPresentation.value === 'focused' ? (isZh.value ? '厚层投影' : 'Slab projection') : 'MPR',
    measure: isZh.value ? '测量' : 'Measure',
    qa: 'QA',
    playback: isZh.value ? '播放' : 'Playback',
    compare: activeCompareTab.value ? (isZh.value ? '对比同步' : 'Compare Sync') : (isZh.value ? '选择对比序列' : 'Compare Target'),
    reset: isZh.value ? '\u91cd\u7f6e' : 'Reset',
    series: isZh.value ? '序列' : 'Series',
    segmentation: isZh.value ? '分割' : 'Segmentation',
    tag: 'DICOM Tag',
    transform: activeVolumeTab.value ? (isZh.value ? '3D 参数' : '3D Tools') : (isZh.value ? '变换' : 'Transform'),
    volumeParams: isZh.value ? '3D 参数' : '3D Parameters',
    window: standalonePet.value ? (isZh.value ? 'PET 强度范围' : 'PET range') : isZh.value ? '窗宽窗位' : 'Window Presets'
  }
  return activeSheetKind.value ? titleMap[activeSheetKind.value] : ''
})

const showSheetTabBar = computed(() => activeSheetPresentation.value === 'menu')

const displayOverlayOptions = computed<Array<{ key: DisplayOverlayKey; icon: string; label: string; enabled: boolean }>>(() => {
  const tab = activeImageTab.value
  const options: Array<{ key: DisplayOverlayKey; icon: string; label: string; enabled: boolean }> = [
    { key: 'cornerInfo', icon: 'info', label: isZh.value ? '四角信息' : 'Corner Info', enabled: activeImageTab.value?.showCornerInfo !== false }
  ]
  if (!activeVolumeTab.value) {
    options.push({
      key: 'scaleBar',
      icon: 'measure',
      label: isZh.value ? '比例尺' : 'Scale Bar',
      enabled: activeImageTab.value?.showScaleBar !== false
    })
  }
  if (tab?.viewType !== '3D' && tab?.viewType !== 'PETCTFusion') {
    options.push({
      key: 'pseudocolorBar',
      icon: 'pseudocolor',
      label: isZh.value ? '伪彩条' : 'Pseudocolor Bar',
      enabled: tab?.showPseudocolorBar !== false
    })
  }
  if (activeVolumeTab.value) {
    options.push({
      key: 'volumeOrientationCube',
      icon: 'render-mode',
      label: isZh.value ? '方向立方体' : 'Orientation Cube',
      enabled: activeVolumeTab.value.showVolumeOrientationCube !== false
    })
  }
  return options
})
const displayCustomWindowPresets = computed(() => windowPresets.value.filter((preset) => preset.source === 'custom'))
const selectedCustomPresetIdSet = computed(() => new Set(selectedCustomPresetIds.value))
const hasSelectedCustomPresets = computed(() => selectedCustomPresetIds.value.length > 0)
const areAllCustomPresetsSelected = computed(() =>
  displayCustomWindowPresets.value.length > 0 &&
  displayCustomWindowPresets.value.every((preset) => selectedCustomPresetIdSet.value.has(preset.id))
)
const canAddCustomWindowPreset = computed(() => displayCustomWindowPresets.value.length < MAX_CUSTOM_WINDOW_PRESETS)
const customWindowValues = computed(() => readWindowValues(customPresetWw.value, customPresetWl.value))
const customPresetLimitLabel = computed(() => `${displayCustomWindowPresets.value.length}/${MAX_CUSTOM_WINDOW_PRESETS}`)

const compareSyncOptions = computed(() =>
  VIEW_SYNC_OPTION_CONFIGS.map((option) => ({
    ...option,
    ...(isZh.value ? ZH_SYNC_COPY[option.value] : {}),
    enabled: activeCompareTab.value ? getViewSyncEnabled(activeCompareTab.value, option.key) : false
  }))
)
const compareSourceSeries = computed(() =>
  compareSourceSeriesId.value ? viewer.seriesList.value.find((series) => series.seriesId === compareSourceSeriesId.value) ?? null : null
)
const compareCandidateSeries = computed(() => {
  const source = compareSourceSeries.value
  if (!source) {
    return []
  }
  const sourceStudyUid = getSeriesStudyInstanceUid(source)
  const candidates = mobileSeriesList.value.filter((series) =>
    series.seriesId !== source.seriesId &&
    isSeriesActionSupported(series, 'CompareStack')
  )
  if (!sourceStudyUid) {
    return candidates
  }
  const sameStudy = candidates.filter((series) => getSeriesStudyInstanceUid(series) === sourceStudyUid)
  return sameStudy.length ? sameStudy : candidates
})
const fusionSourceSeries = computed(() =>
  fusionSourceSeriesId.value ? viewer.seriesList.value.find((series) => series.seriesId === fusionSourceSeriesId.value) ?? null : null
)
const fusionCandidateSeries = computed(() => getFusionCandidatesForSeries(fusionSourceSeries.value))
const fusionColorTargets = computed(() => [
  { key: FUSION_OVERLAY_AXIAL_PANE_KEY, label: isZh.value ? '融合' : 'Fusion' },
  { key: FUSION_PET_AXIAL_PANE_KEY, label: 'PET' },
  { key: FUSION_PET_CORONAL_MIP_PANE_KEY, label: 'MIP' }
])
// Picking a palette target must not change the viewport used by registration or drawing.
const fusionColorTarget = ref<FusionPaneKey>(FUSION_OVERLAY_AXIAL_PANE_KEY)
watch([activeSheetKind, activeFusionViewportKey], ([, pane]) => {
  fusionColorTarget.value = pane === FUSION_CT_AXIAL_PANE_KEY ? FUSION_OVERLAY_AXIAL_PANE_KEY : pane
})
const activeFusionPseudocolorKey = computed(() => {
  const tab = activeFusionTab.value
  const target = fusionColorTarget.value
  const info = tab?.fusionInfo
  const preset = tab?.fusionPseudocolorPresets?.[target] ?? (
    target === FUSION_PET_AXIAL_PANE_KEY ? info?.petPanePseudocolorPreset
      : target === FUSION_PET_CORONAL_MIP_PANE_KEY ? info?.mipPseudocolorPreset
        : info?.petPseudocolorPreset
  ) ?? createEmptyFusionPseudocolorPresets()[target]
  return preset === 'petct-rainbow' ? 'hotmetal' : preset
})
const activeMprSegmentationConfig = computed<MprSegmentationConfig>(() =>
  withPetSegmentationContext(
    activeMprTab.value?.mprSegmentationConfig ?? createDefaultMprSegmentationConfig(),
    activeMprTab.value?.petInfo
  )
)
const storedMobileThresholdRegion = computed<MprThresholdRegion | null>(() => {
  const config = activeMprSegmentationConfig.value
  if (!config.thresholdRegions.length) {
    return null
  }
  return config.thresholdRegions.find((region) => region.id === config.selectedRegionId) ?? config.thresholdRegions[0] ?? null
})
// Only the compact controls see edits between input and change. A tab,
// workspace or export must never observe an unsent threshold or depth.
const mobileRegionControl = useTemplateRef<HTMLElement>('mobileRegionControl')
const mobileRegionDraft = ref<Partial<MprThresholdRegion> | null>(null)
const selectedMobileThresholdRegion = computed(() => {
  const region = storedMobileThresholdRegion.value
  return region && mobileRegionDraft.value ? { ...region, ...mobileRegionDraft.value } : region
})
// A repaint with no frame may pause a decimal entry before the user
// presses ±. The last version owns that draft but never allows a write.
const mobileDraftVolume = ref<string | null>(null)
watch(() => {
  if (activeInlineToolPanel.value !== 'segmentation' || !segmentationReady.value) return null
  return getPresentedMprDataVersion(activeMprTab.value?.viewportViewIds)
}, version => {
  if (version) mobileDraftVolume.value = version
}, { flush: 'sync' })

const mobileRegionKey = computed(() => {
  if (activeInlineToolPanel.value !== 'segmentation') return ''
  const tab = activeMprTab.value
  const config = activeMprSegmentationConfig.value
  const region = storedMobileThresholdRegion.value
  return JSON.stringify([tab?.key, tab?.seriesId, tab?.viewportViewIds, mobileDraftVolume.value,
    region?.id, region?.thresholdMode, region?.upperThreshold, config.intensityContext?.unit])
})
const mobileDepthMaximum = computed(() => {
  const region = selectedMobileThresholdRegion.value
  return region
    ? segmentationDepthMaximum(region, activeMprTab.value?.viewportPlanes?.[region.box.sourceViewport])
    : MPR_SEGMENTATION_DEPTH_LIMITS.max
})
const mobileThreshold = computed(() => {
  const region = selectedMobileThresholdRegion.value
  if (!region) return null
  const context = activeMprSegmentationConfig.value.intensityContext
  const pet = segmentationSource.value === 'PT'
  const control = segmentationThreshold(region, pet)
  const unit = ['SUVbw', 'SUL'].includes(context?.unit ?? '') ? context?.unit : context?.label?.trim() || context?.unit?.trim()
  const label = control.relative ? '%' : pet ? (unit && unit.toUpperCase() !== 'HU' ? unit : 'PET') : 'HU'
  const description = control.mode === 'percentMax'
    ? (isZh.value ? '区域最大值百分比' : 'Percentage of regional maximum')
    : control.mode === 'percentile'
      ? (isZh.value ? '区域百分位数' : 'Regional percentile')
      : (isZh.value ? '分割阈值' : 'Segmentation threshold')
  const upper = control.mode === 'hu' ? region.upperThreshold : undefined
  const accessible = upper === undefined
    ? description + ' (' + label + ')'
    : (isZh.value ? '下限（不含）' : 'Lower limit (exclusive)') + ' · HU ≤ ' + upper
  return { ...control, label, accessible, upper }
})
const showMobileSegmentationInlineControl = computed(() =>
  segmentationSource.value && activeInlineToolPanel.value === 'segmentation' &&
  getNormalizedMobileOperation(viewer.activeOperation.value) === 'segmentation:threshold'
)
const mobileEditGeneration = ref(0)
let mobileInputPending = false
function retireMobileEdit() {
  mobileInputPending = false
  mobileRegionDraft.value = null
  mobileEditGeneration.value++
}
watch([mobileRegionKey, showMobileSegmentationInlineControl, editorOffline], retireMobileEdit, { flush: 'sync' })
// Keep keyboard focus on a normal commit. Retire an incomplete number or a
// drag when a different operation changes the box or selection criteria.
watch(() => {
  if (!showMobileSegmentationInlineControl.value) return null
  const region = storedMobileThresholdRegion.value
  return JSON.stringify([region?.box, region?.enabled, region?.componentMode,
    region?.thresholdValue ?? region?.thresholdHu, region?.thresholdPercentile, region?.thresholdPercentMax])
}, () => {
  if (mobileInputPending) retireMobileEdit()
}, { flush: 'sync' })
const mprSegmentationDefaultThresholdColor = computed(() => mprSegmentationStylePreference?.value?.thresholdColor ?? DEFAULT_MPR_SEGMENTATION_COLOR)
const mprSegmentationDefaultVoiColor = computed(() => mprSegmentationStylePreference?.value?.voiColor ?? DEFAULT_MPR_VOI_COLOR)
const currentConnectionState = computed<ConnectionState>(() => viewer.connectionState?.value ?? 'idle')
const canStartVolumeGesture = () => currentConnectionState.value === 'connected'
const volumeOffline = computed(() => !!activeVolumeTab.value && !canStartVolumeGesture())
const volumeOfflineMessage = computed(() => isZh.value
  ? '连接中断，恢复后可操作 3D' : '3D controls paused until reconnected')
const fusionReconnecting = computed(() => !!activeFusionTab.value &&
  (currentConnectionState.value !== 'connected' || !!fusionReadings?.recovering(activeSliceViewId.value)))
const mprOffline = computed(() => !!activeMprLikeTab.value && currentConnectionState.value !== 'connected')
const sliceNavigationBlocked = computed(() => fusionReconnecting.value || mprOffline.value)
const connectionIcon = computed(() => getConnectionIcon(currentConnectionState.value))
const connectionToneClass = computed(() => `mobile-shell__connection mobile-shell__connection--${getConnectionTone(currentConnectionState.value)}`)
const activeVolumePresetValue = computed(() => {
  const preset = displayedVolume.value?.volumePreset
  return preset ? `volumePreset:${preset}` : activeVolumeTab.value?.volumePreset
})
const activeSurfacePresetValue = computed(() => {
  const preset = displayedVolume.value?.surfacePreset ?? activeVolumeTab.value?.surfaceRenderConfig?.preset
  return preset ? `surfacePreset:${preset}` : undefined
})
const volumeQuaternion = computed(() => displayedVolumeQuaternion(activeVolumeTab.value?.viewId ?? '', 'volume'))
const activeVolumeOrientationFace = computed(() => resolveVolumeOrientationFace(volumeQuaternion.value))
const activeVolumeRenderConfig = computed(() => {
  if (isPetVolume.value || activeVolumeTab.value?.render3dMode === 'surface') {
    return null
  }
  const tab = activeVolumeTab.value
  if (isActiveMr.value) {
    const config = tab?.volumeRenderConfig
    const paintedPreset = displayedVolume.value?.volumePreset
    // A CT fallback must not be submitted while MR parameters are still arriving.
    if (!config?.preset.startsWith('mr') || (paintedPreset && paintedPreset !== config.preset)) return null
    return config
  }
  return tab?.volumeRenderConfig ?? createDefaultVolumeRenderConfig(tab?.volumePreset ?? 'aaa')
})
const activeSurfaceRenderConfig = computed(() => {
  if (isPetVolume.value || isActiveMr.value || activeVolumeTab.value?.render3dMode !== 'surface') {
    return null
  }
  return activeVolumeTab.value?.surfaceRenderConfig ?? createDefaultSurfaceRenderConfig()
})
const mobileExportOptions = computed(() =>
  MOBILE_EXPORT_OPTIONS.filter(option => supportsExportOption(option.value, activeImageTab.value, activeWorkspaceViewportKey.value))
)
const mobileExportSharedIcon = computed(() => {
  const icons = new Set(mobileExportOptions.value.map((option) => option.icon).filter(Boolean))
  return icons.size === 1 ? Array.from(icons)[0] : null
})
const shouldHideMobileExportRowIcons = computed(() => Boolean(mobileExportSharedIcon.value))
const sheetTitleIcon = computed(() => (
  activeSheetKind.value === 'export' ? mobileExportSharedIcon.value : null
))
const mobileResetOptions = computed(() =>
  MOBILE_RESET_OPTIONS.filter((option) => {
    if (activeVolumeTab.value) {
      return option.value === 'reset:view' || option.value === 'reset:all'
    }
    if (!activeStackLikeTab.value && !activeMprLikeTab.value) {
      return option.value !== 'reset:mtf'
    }
    return true
  })
)
const qaMtfItems = computed<ViewerMtfItem[]>(() => viewer.activeTab.value?.mtfState?.items ?? [])
const selectedMtfId = computed(() => viewer.activeTab.value?.mtfState?.selectedMtfId ?? null)
const selectedMtfItem = computed(() => {
  const id = selectedMtfId.value
  return id ? qaMtfItems.value.find((item) => item.mtfId === id) ?? null : null
})

const {
  clearAllAnnotationsForActiveTab,
  copySelectedAnnotation,
  deleteSelectedAnnotation,
  getAnnotations,
  getDraftAnnotation,
  handleAnnotationColorUpdate,
  handleAnnotationCopy,
  handleAnnotationDelete,
  handleAnnotationPointerCancel,
  handleAnnotationPointerDown,
  handleAnnotationPointerLeave,
  handleAnnotationPointerMove,
  handleAnnotationPointerUp,
  handleAnnotationSizeUpdate,
  handleAnnotationTextUpdate,
  isAnnotationOperationEnabled
} = useWorkspaceAnnotations({
  activeOperation: viewer.activeOperation,
  activeTab: viewer.activeTab,
  activeViewportKey: activeWorkspaceViewportKey,
  emitAnnotationOperation: viewer.handleAnnotationOperation,
  setActiveViewport: viewer.setActiveViewportKey
})

const { qaWaterAnalysis, airPlacement, waterGeometry, waterCircle } = useWorkspaceQaWaterAnalysis({
  activeOperation: viewer.activeOperation,
  activeTab: viewer.activeTab,
  qaWaterMetrics
})
provide(AIR_PLACEMENT, airPlacement)
provide(WATER_CIRCLE, waterCircle)
let returnToAirSource: string | undefined
watch(airPlacement.armed, armed => {
  if (armed) {
    returnToAirSource = qaWaterAnalysis.value?.source
    dismissSheet()
  } else if (!airPlacement.busy.value) returnToAirSource = undefined
})
watch(airPlacement.busy, (busy, previous) => {
  if (previous && !busy) {
    if (returnToAirSource && returnToAirSource === qaWaterAnalysis.value?.source && airPlacement.available.value) openFocusedSheet('qa')
    returnToAirSource = undefined
  }
})

const isMprSegmentationProcessing = computed(() =>
  MPR_VIEWPORT_OPTIONS.some(({ key }) => Boolean(viewer.activeTab.value?.viewportLoadingProgress?.[key]))
)

const isLocalAiEditing = computed(() =>
  isMprSegmentationProcessing.value || MPR_VIEWPORT_OPTIONS.some(({ key }) => Boolean(getDraftAnnotation(key))) ||
  viewer.activeOperation.value.startsWith('measure:')
)

function getCommittedMeasurements(viewportKey: string): MeasurementOverlay[] {
  const tab = viewer.activeTab.value
  if (!tab) {
    return []
  }
  if (tab.viewType === 'CompareStack' || tab.viewType === 'MPR' || tab.viewType === '4D' || tab.viewType === 'PETCTFusion') {
    return tab.viewportMeasurements?.[viewportKey] ?? []
  }
  return tab.measurements ?? []
}

function getExportMeasurements(viewportKey: string): MeasurementOverlay[] {
  return getCommittedMeasurements(viewportKey).map((measurement) => filterMeasurementOverlayByPreferences(measurement, roiStatOptions.value))
}

const {
  cancelExportNameDialog,
  pngPreview,
  cancelPngPreview,
  confirmPngPreview,
  cleanupExportUi,
  confirmExportNameDialog,
  exportNameDialogFormat,
  exportNameError,
  exportNameExtension,
  exportNameInput,
  exportNotice,
  handleExportCurrentView,
  handleOpenExportLocation,
  isExportNameDialogOpen
} = useWorkspaceViewExport({
  activeTab: viewer.activeTab,
  activeViewportKey: activeWorkspaceViewportKey,
  exportNameInputRef,
  getAnnotations,
  getExportMeasurements,
  workspaceExportCopy
})

function handleToolbarViewAction(payload: Parameters<typeof viewer.triggerViewAction>[0]): void {
  if (payload.action === 'clearAnnotations' || payload.action === 'resetAll') {
    clearAllAnnotationsForActiveTab()
  }
  viewer.triggerViewAction(payload)
}

function getConnectionTone(state: ConnectionState): 'connected' | 'connecting' | 'disconnected' {
  if (state === 'connected') {
    return 'connected'
  }
  if (state === 'starting' || state === 'connecting' || state === 'reconnecting') {
    return 'connecting'
  }
  return 'disconnected'
}

function getConnectionIcon(state: ConnectionState): string {
  const tone = getConnectionTone(state)
  if (tone === 'connected') {
    return 'connected'
  }
  if (tone === 'connecting') {
    return 'connecting'
  }
  return 'disconnected'
}

function normalizeToolOperation(tool: MobileToolKey): string {
  if (tool === 'fusion') {
    return viewer.activeOperation.value
  }
  if (tool === 'segmentation') {
    const currentSegmentationMode = getActiveMobileSegmentationMode()
    return `${STACK_OPERATION_PREFIX}${currentSegmentationMode ?? 'segmentation:threshold'}`
  }
  if (tool === 'measure') {
    return 'measure:line'
  }
  if (tool === 'annotate') {
    return `${STACK_OPERATION_PREFIX}annotate:arrow`
  }
  if (tool === 'qa') {
    return `${STACK_OPERATION_PREFIX}qa:mtf`
  }
  const operation = tool === 'scroll' ? VIEW_OPERATION_TYPES.scroll : tool
  return `${STACK_OPERATION_PREFIX}${operation}`
}

function getNormalizedMobileOperation(operation: string): string {
  return operation.startsWith(STACK_OPERATION_PREFIX) ? operation.slice(STACK_OPERATION_PREFIX.length) : operation
}

function getActiveMobileSegmentationMode(): 'segmentation:threshold' | 'segmentation:voi' | null {
  const operation = getNormalizedMobileOperation(viewer.activeOperation.value)
  if (operation === 'segmentation:threshold' || operation === 'segmentation:voi') {
    return operation
  }
  return null
}

function setActiveMobileTool(tool: MobileToolKey, options: { closeInlinePanel?: boolean; closeSheet?: boolean } = {}): void {
  if (tool === 'play') {
    toggleActivePlayback()
    return
  }

  activeTool.value = tool
  viewer.setActiveOperation(normalizeToolOperation(tool))
  if (options.closeInlinePanel !== false) {
    closeInlineToolPanel()
  }
  if (options.closeSheet !== false) {
    dismissSheet()
  }
}

function setActiveMeasurementTool(toolType: MeasurementToolType, options: { closeSheet?: boolean } = {}): void {
  activeTool.value = 'measure'
  viewer.setActiveOperation(`measure:${toolType}`)
  if (options.closeSheet !== false) {
    dismissSheet()
  }
}

function applyDefaultToolForView(viewType: ViewType): void {
  if (viewType === 'Stack' || viewType === 'PET' || viewType === 'CompareStack' || viewType === 'PETCTFusion') {
    setActiveMobileTool(stackDefaultTool.value, { closeSheet: false })
    return
  }
  if (viewType === 'MPR' || viewType === '4D') {
    setActiveMobileTool(mprDefaultTool.value, { closeSheet: false })
    return
  }
  if (viewType === '3D') {
    setActiveMobileTool(volumeDefaultTool.value, { closeSheet: false })
  }
}

function applyDisplayOverlayDefaults(): void {
  if (!activeImageTab.value) {
    return
  }

  viewer.triggerViewAction({
    action: 'displayOverlay',
    overlay: 'cornerInfo',
    enabled: defaultShowCornerInfo.value
  })
  viewer.triggerViewAction({
    action: 'displayOverlay',
    overlay: 'scaleBar',
    enabled: defaultShowScaleBar.value
  })
  viewer.triggerViewAction({
    action: 'displayOverlay',
    overlay: 'pseudocolorBar',
    enabled: defaultShowPseudocolorBar.value
  })
}

function applyMobileViewDefaults(viewType: ViewType): void {
  if (viewType === 'Stack' || viewType === 'PET' || viewType === 'CompareStack') {
    playbackFps.value = stackPlaybackFps.value
  }
  applyDefaultToolForView(viewType)
  applyDisplayOverlayDefaults()
}

function formatSeriesMeta(series: FolderSeriesItem): string {
  const parts = [
    series.modality,
    series.instanceCount ? `${series.instanceCount}` : ''
  ].filter(Boolean)
  return parts.join(' / ')
}

function isMobileViewTypeEnabled(viewType: ViewType): boolean {
  switch (viewType) {
    case 'Stack':
      return canOpenStack.value
    case 'PET':
      return canOpenPet.value
    case 'CompareStack':
      return canOpenCompare.value
    case 'MPR':
      return canOpenMpr.value
    case '3D':
      return canOpenVolume.value
    case '4D':
      return canOpenFourD.value
    case 'Tag':
      return canOpenTag.value
    case 'PETCTFusion':
      return canOpenFusion.value
    default:
      return false
  }
}

function isSeriesActionSupported(series: FolderSeriesItem | null | undefined, viewType: ViewType): boolean {
  return isMobileViewTypeEnabled(viewType) && isSeriesViewSupported(series, viewType)
}

function getSeriesStudyInstanceUid(series: FolderSeriesItem | null | undefined): string {
  const value = (series as { studyInstanceUid?: unknown } | null | undefined)?.studyInstanceUid
  return typeof value === 'string' ? value : ''
}

function normalizeSeriesModality(series: FolderSeriesItem | null | undefined): string {
  return String(series?.modality ?? '').trim().toUpperCase()
}

function isCtSeries(series: FolderSeriesItem | null | undefined): boolean {
  return normalizeSeriesModality(series) === 'CT'
}

function getFusionCandidatesForSeries(source: FolderSeriesItem | null | undefined): FolderSeriesItem[] {
  if (!source || source.isImageSeries === false || !canOpenFusion.value) {
    return []
  }
  const wantsPet = isCtSeries(source)
  const wantsCt = isPetSeries(source)
  if (!wantsPet && !wantsCt) {
    return []
  }
  return mobileSeriesList.value.filter((series) =>
    series.seriesId !== source.seriesId &&
    series.isImageSeries !== false &&
    hasCompatibleFusionContext(source, series) &&
    (wantsPet ? isPetSeries(series) : isCtSeries(series))
  )
}

function resolveFusionPair(source: FolderSeriesItem, target: FolderSeriesItem): { ctSeriesId: string; petSeriesId: string } | null {
  if (isCtSeries(source) && isPetSeries(target)) {
    return { ctSeriesId: source.seriesId, petSeriesId: target.seriesId }
  }
  if (isPetSeries(source) && isCtSeries(target)) {
    return { ctSeriesId: target.seriesId, petSeriesId: source.seriesId }
  }
  return null
}

function resolveMobileFusionPaneSeriesId(tab: ViewerTabItem, paneKey: FusionPaneKey): string | null {
  const ids = tab.fusionSeriesIds
  if (paneKey === FUSION_PET_AXIAL_PANE_KEY || paneKey === FUSION_PET_CORONAL_MIP_PANE_KEY) {
    return ids?.petSeriesId ?? null
  }
  if (paneKey === FUSION_CT_AXIAL_PANE_KEY || paneKey === FUSION_OVERLAY_AXIAL_PANE_KEY) {
    return ids?.ctSeriesId ?? tab.seriesId ?? null
  }
  return tab.seriesId ?? null
}

// History lives only in this workspace. A legacy server may not send a version.
// In that case even a replacement with the same id must be opened from the list.
const unversionedRows = new WeakMap<FolderSeriesItem, number>()
let rowToken = 0
function historyBinding(seriesId: string, targetSeriesId?: string): string {
  const revision = (id: string) => {
    const item = getSeriesForHistory(id)
    if (!item) return null
    if (item.dataVersion || item.sourceRevision) return [item.dataVersion || item.sourceRevision, item.instanceCount]
    if (!unversionedRows.has(item)) unversionedRows.set(item, ++rowToken)
    return [unversionedRows.get(item), item.instanceCount]
  }
  return JSON.stringify([revision(seriesId), targetSeriesId ? revision(targetSeriesId) : null])
}

function getHistoryRecordId(viewType: ViewType, seriesId: string, targetSeriesId?: string): string {
  return JSON.stringify([viewType, seriesId, targetSeriesId])
}

function shouldRememberMobileViewHistory(viewType: ViewType): boolean {
  return viewType !== 'Tag' && viewType !== 'Layout'
}

function rememberMobileViewHistory(viewType: ViewType, seriesId: string, targetSeriesId?: string): void {
  if (!shouldRememberMobileViewHistory(viewType)) {
    return
  }
  const id = getHistoryRecordId(viewType, seriesId, targetSeriesId)
  const record: MobileViewHistoryRecord = {
    binding: historyBinding(seriesId, targetSeriesId),
    id,
    openedAt: Date.now(),
    seriesId,
    targetSeriesId,
    viewType
  }
  mobileViewHistory.value = [
    record,
    ...mobileViewHistory.value.filter((item) => item.id !== id)
  ].slice(0, MAX_MOBILE_VIEW_HISTORY)
}

function getHistoryViewLabel(viewType: ViewType): string {
  return getViewTypeDisplayLabel(viewType, isZh.value ? 'zh-CN' : 'en-US')
}

function getSeriesForHistory(seriesId: string): FolderSeriesItem | null {
  return viewer.seriesList.value.find((series) => series.seriesId === seriesId) ?? null
}

function isMobileViewHistoryRecordOpenable(record: MobileViewHistoryRecord): boolean {
  if (record.binding !== historyBinding(record.seriesId, record.targetSeriesId)) return false
  const source = getSeriesForHistory(record.seriesId)
  if (!source) {
    return false
  }
  if (record.viewType === 'CompareStack') {
    const target = record.targetSeriesId ? getSeriesForHistory(record.targetSeriesId) : null
    return Boolean(target && canOpenCompare.value && isSeriesActionSupported(source, 'CompareStack') && isSeriesActionSupported(target, 'CompareStack'))
  }
  if (record.viewType === 'PETCTFusion') {
    const target = record.targetSeriesId ? getSeriesForHistory(record.targetSeriesId) : null
    return Boolean(target && canOpenFusion.value && resolveFusionPair(source, target))
  }
  return isSeriesActionSupported(source, record.viewType)
}

function resolveMobileViewHistoryItem(record: MobileViewHistoryRecord): MobileViewHistoryItem {
  if (record.binding !== historyBinding(record.seriesId, record.targetSeriesId)) {
    const viewLabel = getHistoryViewLabel(record.viewType)
    return { ...record, title: unavailableSeries.value, detail: viewLabel, viewLabel, openable: false }
  }
  const source = getSeriesForHistory(record.seriesId)
  const target = record.targetSeriesId ? getSeriesForHistory(record.targetSeriesId) : null
  const viewLabel = getHistoryViewLabel(record.viewType)
  const sourceName = mobileSeriesTitles.value.get(record.seriesId) ?? unavailableSeries.value
  const targetName = record.targetSeriesId
    ? mobileSeriesTitles.value.get(record.targetSeriesId) ?? unavailableSeries.value
    : ''
  const title = record.viewType === 'CompareStack'
    ? `${sourceName} vs ${targetName}`
    : record.viewType === 'PETCTFusion'
      ? `${sourceName} + ${targetName}`
      : sourceName
  const detailParts = [
    viewLabel,
    source ? formatSeriesMeta(source) : '',
    target ? formatSeriesMeta(target) : ''
  ].filter(Boolean)
  return {
    ...record,
    detail: detailParts.join(' · '),
    openable: isMobileViewHistoryRecordOpenable(record),
    title,
    viewLabel
  }
}

function removeMobileViewHistoryRecord(recordId: string): void {
  mobileViewHistory.value = mobileViewHistory.value.filter((item) => item.id !== recordId)
}

async function openMobileViewHistoryRecord(record: MobileViewHistoryRecord): Promise<void> {
  if (!isMobileViewHistoryRecordOpenable(record)) {
    return
  }
  if (record.viewType === 'CompareStack' && record.targetSeriesId) {
    viewer.selectSeries(record.seriesId)
    await openMobileComparison(record.seriesId, record.targetSeriesId)
    return
  }
  if (record.viewType === 'PETCTFusion' && record.targetSeriesId) {
    await openMobilePetCtFusion(record.seriesId, record.targetSeriesId)
    return
  }
  await openSeriesView(record.seriesId, record.viewType)
}

// The tab is usable before its first frame. Initialize tools on activation
// only, and keep late completions from changing a newer tab or selection.
function beginMobileOpen(viewType: ViewType, seriesId: string, targetSeriesId?: string): () => boolean {
  stopSlicePlayback()
  const request = ++openRequest
  const interaction = interactionRevision
  const binding = historyBinding(seriesId, targetSeriesId)
  const activation = tabActivation
  const previousKey = viewer.activeTab.value?.key
  return () => {
    const tab = viewer.activeTab.value
    if (binding !== historyBinding(seriesId, targetSeriesId)) return false
    if (request !== openRequest || tab?.viewType !== viewType || tab.seriesId !== seriesId ||
        tabActivation > activation + Number(previousKey !== tab.key)) return false
    if (viewType === 'CompareStack') {
      if (tab.compareSeriesIds?.[COMPARE_STACK_TARGET_PANE_KEY] !== targetSeriesId) return false
      viewer.setActiveViewportKey(activeCompareViewportKey.value)
    }
    if (viewType === 'PETCTFusion') {
      if (tab.fusionSeriesIds?.petSeriesId !== targetSeriesId) return false
      viewer.setActiveViewportKey(activeFusionViewportKey.value)
    }
    if (viewType === 'MPR' || viewType === '4D') viewer.setActiveViewportKey(activeMprViewportKey.value)
    rememberMobileViewHistory(viewType, seriesId, targetSeriesId)
    if (interaction !== interactionRevision) return false
    closeSheet()
    return true
  }
}

async function openSeriesView(seriesId: string, viewType: ViewType): Promise<boolean> {
  const listed = viewer.seriesList.value.find(item => item.seriesId === seriesId)
  const series = listed ?? (viewType === 'Tag' ? resolveTagSeries(viewer.seriesList.value, viewer.activeTab.value, seriesId) : null)
  if (!isSeriesActionSupported(series, viewType)) return false
  // Selecting a row can activate its background Stack instead of the visible
  // pane. Let the tag action bind the frame before it changes the selection.
  if (viewType !== 'Tag') viewer.selectSeries(seriesId)
  const finish = beginMobileOpen(viewType, seriesId)
  await viewer.openSeriesView(seriesId, viewType, { useHangingProtocol: false })
  return finish()
}

async function openSeriesStack(seriesId: string): Promise<void> {
  await openSeriesView(seriesId, 'Stack')
}

async function openSeriesPet(seriesId: string): Promise<void> {
  await openSeriesView(seriesId, 'PET')
}

function getCompareSourceSeriesId(): string | null {
  return (activeImageTab.value ? activeTagSourceId.value : viewer.selectedSeriesId.value) || null
}

function canStartCompareFromSeries(series: FolderSeriesItem): boolean {
  return canOpenCompare.value && isSeriesActionSupported(series, 'CompareStack')
}

function openComparePicker(sourceSeriesId = getCompareSourceSeriesId()): void {
  if (!sourceSeriesId || !canOpenCompare.value) {
    return
  }
  const source = viewer.seriesList.value.find((series) => series.seriesId === sourceSeriesId) ?? null
  if (!isSeriesActionSupported(source, 'CompareStack')) {
    return
  }
  // Selecting the source activates its cached tab and closes the picker.
  // openSeriesCompare commits the selection once both sources are chosen.
  compareSourceSeriesId.value = sourceSeriesId
  openFocusedSheet('compare')
}

async function openSeriesCompareTo(targetSeriesId: string): Promise<void> {
  const sourceSeriesId = compareSourceSeriesId.value || getCompareSourceSeriesId()
  if (!sourceSeriesId || sourceSeriesId === targetSeriesId) {
    return
  }

  await openMobileComparison(sourceSeriesId, targetSeriesId)
}

async function openMobileComparison(sourceSeriesId: string, targetSeriesId: string): Promise<void> {
  const finish = beginMobileOpen('CompareStack', sourceSeriesId, targetSeriesId)
  await viewer.openSeriesCompare(sourceSeriesId, targetSeriesId)
  finish()
}

function canOpenFusionFromSeries(series: FolderSeriesItem): boolean {
  return canOpenFusion.value && getFusionCandidatesForSeries(series).length > 0
}

function isFusionSeriesActive(seriesId: string): boolean {
  const ids = activeFusionTab.value?.fusionSeriesIds
  return Boolean(ids?.ctSeriesId === seriesId || ids?.petSeriesId === seriesId)
}

async function openMobilePetCtFusion(sourceSeriesId: string, targetSeriesId: string): Promise<void> {
  const source = viewer.seriesList.value.find((series) => series.seriesId === sourceSeriesId) ?? null
  const target = viewer.seriesList.value.find((series) => series.seriesId === targetSeriesId) ?? null
  if (!source || !target || !hasCompatibleFusionContext(source, target)) {
    return
  }
  const pair = resolveFusionPair(source, target)
  if (!pair) {
    viewer.showStatusToast(isZh.value ? '请选择一组 CT 和 PET 序列。' : 'Choose one CT series and one PET series.', 'error')
    return
  }

  const finish = beginMobileOpen('PETCTFusion', pair.ctSeriesId, pair.petSeriesId)
  const request = openRequest, interaction = interactionRevision, sheet = activeSheetKind.value
  await viewer.openPetCtFusion(pair.ctSeriesId, pair.petSeriesId, () =>
    request === openRequest && interaction === interactionRevision && sheet === activeSheetKind.value
  )
  finish()
}

async function openFusionForSeries(seriesId: string): Promise<void> {
  if (!canOpenFusion.value) {
    return
  }
  const source = viewer.seriesList.value.find((series) => series.seriesId === seriesId) ?? null
  if (!source) {
    return
  }
  const candidates = getFusionCandidatesForSeries(source)
  const autoCandidate = candidates.length === 1 ? candidates[0] : null
  if (autoCandidate) {
    await openMobilePetCtFusion(source.seriesId, autoCandidate.seriesId)
    return
  }
  if (candidates.length) {
    fusionSourceSeriesId.value = source.seriesId
    openFocusedSheet('fusion')
    return
  }
  viewer.showStatusToast(isZh.value ? '未找到可融合的 CT/PET 配对序列。' : 'No CT/PET fusion pair was found.', 'error')
}

async function openSeriesMpr(seriesId: string): Promise<void> {
  await openSeriesView(seriesId, 'MPR')
}

async function openSeriesVolume(seriesId: string): Promise<void> {
  await openSeriesView(seriesId, '3D')
}

async function openSeriesFourD(seriesId: string): Promise<void> {
  await openSeriesView(seriesId, '4D')
}

async function openSeriesTag(seriesId: string): Promise<void> {
  await openSeriesView(seriesId, 'Tag')
}

function getMobileDevSampleDicomPath(): string | null {
  if (!import.meta.env.DEV) {
    return null
  }

  const configuredPath = import.meta.env.VITE_MOBILE_DEV_SAMPLE_DICOM_PATH?.trim()
  return configuredPath || null
}

function resolveMobileSampleMode(): MobileSampleMode {
  const explicitMode = import.meta.env.VITE_MOBILE_SAMPLE_MODE?.trim().toLowerCase()
  if (explicitMode === 'local-path' || explicitMode === 'server-sample') {
    return explicitMode
  }
  return 'server-sample'
}

async function loadMobileDemoResponse() {
  const { postApi } = await loadTypedApi()
  if (signal.aborted) return null
  if (resolveMobileSampleMode() === 'local-path') {
    const devSamplePath = getMobileDevSampleDicomPath()
    if (!devSamplePath) {
      throw new Error('VITE_MOBILE_DEV_SAMPLE_DICOM_PATH is required when VITE_MOBILE_SAMPLE_MODE=local-path')
    }
    return postApi('LoadFolderApiV1DicomLoadFolderPost', { folderPath: devSamplePath })
  }

  return postApi('LoadSampleFolderApiV1DicomLoadSamplePost', undefined)
}

function normalizeMobileLoadSelection(selection: DicomLoadSelection): DicomLoadSource[] {
  return Array.isArray(selection) ? selection : [selection]
}

async function openFirstMobileLoadedSeries(loadedSeries: FolderSeriesItem[]): Promise<boolean> {
  const firstStackSeries = (
    loadedSeries.find((series) => series.isImageSeries !== false && isSeriesActionSupported(series, 'Stack')) ??
    loadedSeries.find((series) => series.isImageSeries !== false) ??
    loadedSeries[0] ??
    null
  )
  if (firstStackSeries) {
    const viewType = resolveInitialSeriesViewType(firstStackSeries)
    await openSeriesView(firstStackSeries.seriesId, viewType)
    return activeImageTab.value?.seriesId === firstStackSeries.seriesId
  }
  return false
}

async function applyMobileLoadResponse(response: LoadFolderResponse, source: 'demo' | 'local' | 'pacs'): Promise<void> {
  if (signal.aborted) return
  const requestedSeriesId = source === 'pacs' ? response.seriesId : undefined
  const loadedSeries = await viewer.applyLoadedDicomSeries(response, {
    openFirstSeriesView: false,
    selectLoadedSeries: requestedSeriesId !== null,
    ...(requestedSeriesId !== undefined ? { requestedSeriesId } : {})
  })
  if (signal.aborted) return
  const targets = requestedSeriesId === undefined ? loadedSeries : loadedSeries.filter(row => row.seriesId === requestedSeriesId)
  const interaction = interactionRevision
  let opened = false
  try {
    opened = await openFirstMobileLoadedSeries(targets)
    if (!signal.aborted && loadedSeries.length) loadNotices.clear(source)
  } finally {
    await nextTick()
    if (!signal.aborted && interaction === interactionRevision && mobileSeriesList.value.length &&
        (mobileSeriesList.value.length > 1 || !opened || !activeImageTab.value)) {
      openSheet('series')
    }
  }
}

async function loadMobileLocalSource(source: DicomLoadSource, origin: string): Promise<LoadFolderResponse | null> {
  const { postApi, postDicomUpload } = await loadTypedApi()
  if (signal.aborted) return null
  if (source.kind === 'files') {
    return uploadReview.value?.upload(source.files, origin, postDicomUpload, signal) ?? null
  }
  if (source.kind === 'path') {
    return postApi('LoadFolderApiV1DicomLoadFolderPost', { folderPath: source.path })
  }
  if (source.kind === 'server-sample') {
    return loadMobileDemoResponse()
  }
  return null
}

async function loadDemoSeries(): Promise<void> {
  if (!canLoadDemo.value || isLoadingAnySource.value) {
    return
  }

  isLoadingDemo.value = true
  try {
    const backendStatus = await viewerRuntime.getBackendStatus()
    if (signal.aborted) return
    setApiBaseURL(`${backendStatus.origin}/api/v1`)
    const response = await loadMobileDemoResponse()
    if (response) await applyMobileLoadResponse(response, 'demo')
  } catch {
    if (signal.aborted) return
    const message = uploadsToServer.value && canLoadLocal.value
      ? (isZh.value ? '示例影像加载失败。请检查连接或上传影像。' : 'Failed to load demo images. Check the connection or upload files.')
      : (isZh.value ? '示例影像加载失败，请检查后端服务。' : 'Failed to load demo images. Check the backend service.')
    viewer.showStatusToast(message, 'error')
    loadNotices.mark('demo')
  } finally {
    isLoadingDemo.value = false
  }
}

// The upload releases its files before closing a source conflict notice.
// Wait for both the dialog and the disabled state to clear.
let keyboardUpload: { button: HTMLButtonElement; sheet: MobileSheetKind } | null = null
watch([isLoadingLocal, () => uploadReview.value?.isOpen], ([busy, reviewing]) => {
  if (!keyboardUpload || busy || reviewing) return
  const { button, sheet } = keyboardUpload
  keyboardUpload = null
  if (!signal.aborted && activeSheetKind.value === sheet &&
      button.isConnected && !button.disabled && !button.closest('[inert]') &&
      document.activeElement === document.body && !document.querySelector('dialog[open]')) {
    button.focus({ preventScroll: true })
  }
}, { flush: 'post' })

async function loadLocalSource(mode: 'folder' | 'files', event: MouseEvent): Promise<void> {
  if (!canLoadLocal.value || isLoadingAnySource.value) {
    return
  }

  // The busy state disables this button before the review dialog can remember it.
  keyboardUpload = event.detail === 0 && event.currentTarget instanceof HTMLButtonElement &&
    event.currentTarget === document.activeElement && event.currentTarget.matches(':focus-visible')
    ? { button: event.currentTarget, sheet: activeSheetKind.value } : null
  isLoadingLocal.value = true
  try {
    const selection = await viewerRuntime.chooseFolder(mode)
    if (!selection || signal.aborted) {
      return
    }
    const backendStatus = await viewerRuntime.getBackendStatus()
    if (signal.aborted) return
    setApiBaseURL(`${backendStatus.origin}/api/v1`)
    for (const source of normalizeMobileLoadSelection(selection)) {
      if (signal.aborted) return
      const response = await loadMobileLocalSource(source, backendStatus.origin)
      if (response) {
        keyboardUpload = null
        await applyMobileLoadResponse(response, 'local')
      }
    }
  } catch (error) {
    keyboardUpload = null
    if (signal.aborted) return
    const message = viewerRuntime.platform === 'web'
      ? webUploadError(error, isZh.value)
      : isZh.value ? '影像加载失败，请确认文件格式和服务器连接。' : 'Failed to load images. Check the files and server connection.'
    viewer.showStatusToast(message, 'error')
    loadNotices.mark('local')
  } finally {
    isLoadingLocal.value = false
  }
}

async function handlePacsSeriesLoaded(response: LoadFolderResponse): Promise<void> {
  try {
    await applyMobileLoadResponse(response, 'pacs')
  } catch {
    if (signal.aborted) return
    viewer.showStatusToast(isZh.value ? 'PACS 序列打开失败。' : 'Failed to open PACS series.', 'error')
    loadNotices.mark('pacs')
  }
}

function dismissSheet(): void {
  seriesActionSeriesId.value = undefined
  activeSheetKind.value = null
  activeSheetPresentation.value = null
  if (isCustomWindowDialogOpen.value) {
    closeCustomWindowPresetDialog()
  }
}

let sheetOpener: HTMLElement | null = null
watch(() => Boolean(activeSheetKind.value), async open => {
  if (open) {
    const from = document.activeElement
    sheetOpener = from instanceof HTMLElement && mobileShellRef.value?.contains(from) ? from : null
    await nextTick()
    if (sheet.value && !sheet.value.contains(document.activeElement)) sheet.value.focus({ preventScroll: true })
  } else {
    const opener = sheetOpener
    sheetOpener = null
    await nextTick()
    if (opener?.isConnected && document.activeElement === document.body) opener.focus({ preventScroll: true })
  }
})

watch(activeSheetKind, () => {
  sheet.value?.querySelector('.mobile-shell__sheet-tab--active')
    ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
}, { flush: 'post' })

// Only follow keyboard focus. A touch or a view change should not pull focus away.
watch(activeInlineToolPanel, async (panel, previous) => {
  const entering = panel === 'volume-orientation'
  if (!entering && (panel !== null || previous !== 'volume-orientation')) return
  const toolbar = mobileShellRef.value?.querySelector('.mobile-shell__toolbar')
  const trigger = '.mobile-shell__tool[aria-expanded]'
  const from = entering ? trigger : '.mobile-shell__inline-tool-panel button'
  if (!toolbar?.querySelector(`${from}:focus-visible`)) return
  await nextTick()
  if (panel === activeInlineToolPanel.value) {
    toolbar.querySelector<HTMLButtonElement>(entering ? '.mobile-shell__submenu-back' : trigger)?.focus({ preventScroll: true })
  }
})

function closeInlineToolPanel(): void {
  activeInlineToolPanel.value = null
}

function openInlineToolPanel(panel: Exclude<MobileInlineToolPanel, null>): void {
  dismissSheet()
  activeInlineToolPanel.value = panel
  if (panel === 'measure') {
    setActiveMeasurementTool('line', { closeSheet: false })
  }
  if (panel === 'segmentation') {
    handleMprSegmentationModeChange(getActiveMobileSegmentationMode() ?? 'segmentation:threshold', activeMprViewportKey.value)
  }
  if (panel === 'fusion-registration' && !isFusionRegistrationEnabled.value) {
    mobileFusionRegistrationMode.value = 'translate'
  }
}

function toggleInlineToolPanel(panel: Exclude<MobileInlineToolPanel, null>): void {
  if (activeInlineToolPanel.value === panel) {
    closeInlineToolPanel()
    return
  }
  openInlineToolPanel(panel)
}

function openFocusedSheet(kind: MobileSheetTabKey): void {
  closeInlineToolPanel()
  activeSheetPresentation.value = 'focused'
  activeSheetKind.value = kind
}

function openMenuSheet(kind: MobileSheetTabKey): void {
  closeInlineToolPanel()
  activeSheetPresentation.value = 'menu'
  activeSheetKind.value = kind
}

function openSheet(kind: MobileSheetTabKey): void {
  openMenuSheet(kind)
}

function openMoreSheet(): void {
  if (activeCompareTab.value) {
    openMenuSheet('compare')
    return
  }
  if (activeFusionTab.value) {
    openMenuSheet('fusion')
    return
  }
  if (activeMprLikeTab.value) {
    openMenuSheet('mpr')
    return
  }
  if (activeVolumeTab.value) {
    openMenuSheet('color')
    return
  }
  openMenuSheet('window')
}

function closeSheet(): void {
  if (activeSheetKind.value === 'compare') {
    compareSourceSeriesId.value = null
  }
  if (activeSheetKind.value === 'fusion') {
    fusionSourceSeriesId.value = null
  }
  dismissSheet()
}

function isSeriesSelected(seriesId: string): boolean {
  return seriesActionSeries.value?.seriesId === seriesId
}

function toggleSeriesActions(seriesId: string): void {
  seriesActionSeriesId.value = isSeriesSelected(seriesId) ? null : seriesId
}

function closeActiveView(): void {
  const tabKey = viewer.activeTabKey.value
  if (!tabKey) {
    openSheet('series')
    return
  }
  stopSlicePlayback()
  viewer.closeTab(tabKey)
  void nextTick(() => {
    openSheet('series')
  })
}

function clampSliceValue(value: number, total: number): number {
  return Math.max(1, Math.min(total, Math.trunc(value)))
}

function cancelScheduledSliceSliderFlush(): void {
  if (sliceSliderFrame != null) {
    window.cancelAnimationFrame(sliceSliderFrame)
    sliceSliderFrame = null
  }
}

function retireSliceSlider(): void {
  sliceSliderRevision.value++
  discardSliceSlider()
}

function handleCanvasWheel(event: { viewportKey: string; deltaY: number; ctrlKey?: boolean }): void {
  const state = sliceSliderState.value
  // Remote frames have no local request generation. A range waiting for
  // its animation frame would otherwise add its delta after this step.
  if (state && !state.numericId && state.viewportKey === event.viewportKey && !event.ctrlKey && event.deltaY) {
    retireSliceSlider()
  }
  viewer.handleViewportWheel(event)
}

function discardSliceSlider(): void {
  cancelScheduledSliceSliderFlush()
  sliceSliderState.value = null
  const drag = stackRangeDrag
  stackRangeDrag = undefined
  drag?.finish(false)
  // With input + pointercancel in one tick the bound value never changed
  // for Vue, but the native range already moved and may still emit change.
  if (sliceSlider.value) sliceSlider.value.value = String(sliceSliderValue.value)
}

function flushSliceSliderDelta(state = sliceSliderState.value): void {
  cancelScheduledSliceSliderFlush()
  if (phaseLocked.value || sliceNavigationBlocked.value || !state || (!state.pendingDeltaY && state.pendingCompareSlice == null)) {
    return
  }
  let deltaY = state.pendingDeltaY
  const compareSlice = state.pendingCompareSlice
  state.pendingDeltaY = 0
  state.pendingCompareSlice = undefined
  if (fusionCtGrid.value) {
    // Clamping the full span reaches either endpoint even if another
    // pane's last step is still in flight.
    if (state.draftSlice === 1) deltaY = 1 - state.total
    else if (state.draftSlice === state.total) deltaY = state.total - 1
  }
  if (state.numericId) {
    if (state.numericId !== activeNumericStackId.value || state.viewportKey !== activeSliceViewportKey.value) return
    const requested = getSliceViewport(state.numericId)?.requestedIndex
    if (requested == null) return
    deltaY = (compareSlice ?? state.draftSlice) - (requested + 1)
    if (!deltaY && compareSlice == null) return
  }
  const dispatch = () => viewer.handleViewportWheel({
    viewportKey: state.viewportKey,
    deltaY,
    exact: true,
    ...(compareSlice != null ? { compareSlice } : {}),
    ...(activeFourDTab.value ? {
      onFourDScrollRejected() {
        // Disconnect, phase change and a newer range can all retire this drag.
        if (sliceSliderState.value !== state) return
        reconcileSliceSlider()
        if (viewer.statusToast.value?.sourceChanged) return
        viewer.showStatusToast(isZh.value ? '翻层未确认，请核对当前显示的层号。'
          : 'Slice change not confirmed. Check the displayed slice number.', 'warning')
      }
    } : {})
  })
  if (stackRangeDrag && state.numericId) stackRangeDrag.move(state.draftSlice - 1, dispatch)
  else dispatch()
}

function scheduleSliceSliderFlush(): void {
  if (sliceSliderFrame != null) {
    return
  }
  const state = sliceSliderState.value
  sliceSliderFrame = window.requestAnimationFrame(() => {
    if (state !== sliceSliderState.value) return
    sliceSliderFrame = null
    flushSliceSliderDelta(state)
  })
}

function getSliceSliderState(slice: NonNullable<ReturnType<typeof parseSliceLabel>>, viewportKey: string): MobileSliceSliderState {
  const currentState = sliceSliderState.value
  if (!currentState || currentState.viewportKey !== viewportKey || currentState.total !== slice.total ||
    currentState.numericId !== activeNumericStackId.value) {
    // The first input may come directly from an accessible range control,
    // followed by change in the same task. Never rewind that native value.
    cancelScheduledSliceSliderFlush()
    const numericId = activeNumericStackId.value
    const numericView = numericId ? getSliceViewport(numericId) : undefined
    const requested = numericView?.requestedIndex
    const nextState = {
      numericId,
      navigationGeneration: numericView?.navigationGeneration,
      draftSlice: fusionDestination.value ?? slice.current,
      isDragging: false,
      lastSentSlice: requested == null ? fusionDestination.value ?? slice.current : requested + 1,
      pendingDeltaY: 0,
      total: slice.total,
      viewportKey
    }
    sliceSliderState.value = nextState
    return sliceSliderState.value
  }
  return currentState
}

function ownsSliceSlider(event: Event): boolean {
  const control = sliceSlider.value
  return !!control && event.target === control && !control.disabled && !sliceNavigationBlocked.value &&
    control.dataset.sliceRevision === String(sliceSliderRevision.value)
}

function syncSliceSliderDraftFromEvent(event: Event): boolean {
  if (phaseLocked.value || !ownsSliceSlider(event)) return false
  const slice = activeSlice.value
  if (!slice) {
    return false
  }

  const target = Number((event.target as HTMLInputElement | null)?.value)
  if (!Number.isFinite(target)) {
    return false
  }

  const viewportKey = activeSliceViewportKey.value
  const sliderState = getSliceSliderState(slice, viewportKey)
  sliderState.isDragging = true
  sliderState.untouched = false
  sliderState.draftSlice = clampSliceValue(target, sliderState.total)
  const deltaY = sliderState.draftSlice - sliderState.lastSentSlice
  // A linked pane may need another attempt even if this one already arrived.
  // The change event following an input/pointerup must not repeat that attempt.
  if (sliderState.numericId && activeCompareTab.value && (deltaY || (event.type === 'input' && activeCompareTab.value.compareSyncScroll !== false))) {
    sliderState.pendingCompareSlice = sliderState.draftSlice
  }
  if (!deltaY && sliderState.pendingCompareSlice == null) {
    return true
  }

  sliderState.pendingDeltaY += deltaY
  sliderState.lastSentSlice = sliderState.draftSlice
  scheduleSliceSliderFlush()
  return true
}

function handleSliceSliderInput(event: Event): void {
  syncSliceSliderDraftFromEvent(event)
}

function handleSliceSliderCommit(event: Event): void {
  if (syncSliceSliderDraftFromEvent(event)) {
    finishSliceSliderInteraction()
  }
}

function beginSliceSliderInteraction(event: Event): void {
  if (!ownsSliceSlider(event)) return
  const slice = activeSlice.value
  if (!slice) {
    return
  }
  const state = getSliceSliderState(slice, activeSliceViewportKey.value)
  state.isDragging = true
  state.untouched = true
  if (activeStackTab.value && state.numericId) stackRangeDrag ??= beginStackRangeDrag(state.numericId)
}

function finishSliceSliderInteraction(event?: Event): void {
  if (event && !ownsSliceSlider(event)) return
  const state = sliceSliderState.value
  if (!state) return
  // A tap on the current thumb need not produce an input or change event.
  if (event?.type === 'pointerup' && state.untouched && state.numericId &&
      activeCompareTab.value && activeCompareTab.value.compareSyncScroll !== false) {
    const requested = getSliceViewport(state.numericId)?.requestedIndex
    if (requested != null) state.pendingCompareSlice = requested + 1
  }
  state.untouched = false
  state.isDragging = false
  flushSliceSliderDelta(state)
  const drag = stackRangeDrag
  stackRangeDrag = undefined
  drag?.finish(true)
}

function formatWindowValue(ww: number, wl: number): string {
  return `${ww}|${wl}`
}

function formatWindowPresetValue(preset: WindowTemplatePreset): string {
  return hasValidWindow(preset) ? formatWindowValue(preset.ww, preset.wl) : ''
}

function formatWindowPresetDetail(preset: WindowTemplatePreset): string {
  if (!hasValidWindow(preset)) return isZh.value ? '窗宽或窗位无效' : 'Invalid width or level'
  return `WW ${formatWindowNumber(preset.ww)} / WL ${formatWindowNumber(preset.wl)}`
}

function applyWindowPreset(preset: WindowTemplatePreset): void {
  if (activeSheetKind.value !== 'window' || !hasValidWindow(preset)) return
  selectedWindowPresetId.value = preset.id
  const value = formatWindowPresetValue(preset)
  const activeTab = viewer.activeTab.value
  if (activeTab) {
    explicitWindows.set(windowTarget(activeTab, activeWorkspaceViewportKey.value), value)
  }
  viewer.triggerViewAction({ action: 'windowPreset', value })
  dismissSheet()
}

function formatWindowInfoValue(info: WindowLevelInfo | null | undefined): string | null {
  if (!info || !Number.isFinite(info.ww) || !Number.isFinite(info.wl)) {
    return null
  }
  return formatWindowValue(info.ww, info.wl)
}

const checkedWindowPreset = computed(() => {
  const tab = viewer.activeTab.value
  if (!tab) return ''
  const value = formatWindowInfoValue(windowTarget(tab, activeWorkspaceViewportKey.value).current)
  if (!value) return ''
  const matches = windowPresets.value.filter(preset => formatWindowPresetValue(preset) === value)
  return matches.find(preset => preset.id === selectedWindowPresetId.value)?.id ?? matches[0]?.id ?? ''
})

function resetMobileWindowValue(): void {
  if (activeSheetKind.value !== 'window') return
  const activeTab = viewer.activeTab.value
  if (!activeTab) return
  const target = windowTarget(activeTab, activeWorkspaceViewportKey.value)
  const linked = resetsLinkedWindows(activeTab, activeWorkspaceViewportKey.value)
  const explicit = linked ? undefined : explicitWindows.get(target)
  const value = explicit ?? formatWindowInfoValue(target.initial)
  if (!value) return
  viewer.triggerViewAction({
    action: 'windowPreset', value,
    ...(linked || (!explicit && activeTab.viewType === 'Stack') ? { restoreSourceWindow: true } : {})
  })
}

function syncSelectedCustomPresetIds(): void {
  const availableIds = new Set(displayCustomWindowPresets.value.map((preset) => preset.id))
  selectedCustomPresetIds.value = selectedCustomPresetIds.value.filter((id) => availableIds.has(id))
}

function toggleCustomPresetSelection(id: string): void {
  if (selectedCustomPresetIdSet.value.has(id)) {
    selectedCustomPresetIds.value = selectedCustomPresetIds.value.filter((item) => item !== id)
    return
  }
  selectedCustomPresetIds.value = [...selectedCustomPresetIds.value, id]
}

function toggleAllCustomPresetSelection(): void {
  if (areAllCustomPresetsSelected.value) {
    selectedCustomPresetIds.value = []
    return
  }
  selectedCustomPresetIds.value = displayCustomWindowPresets.value.map((preset) => preset.id)
}

function handleRemoveSelectedCustomWindowPresets(): void {
  syncSelectedCustomPresetIds()
  if (!selectedCustomPresetIds.value.length) {
    return
  }
  removeCustomWindowPresets(selectedCustomPresetIds.value)
  selectedCustomPresetIds.value = []
}

function resetCustomWindowPresetForm(): void {
  customPresetZhName.value = ''
  customPresetEnName.value = ''
  customPresetWw.value = '400'
  customPresetWl.value = '40'
}

function openCustomWindowPresetDialog(): void {
  if (activeSheetKind.value !== 'window' || !canAddCustomWindowPreset.value) {
    return
  }
  isCustomWindowDialogOpen.value = true
}

watch(isCustomWindowDialogOpen, open => {
  const modal = windowDialog.value
  if (!open || !modal || modal.open) return
  if (modal.showModal) modal.showModal()
  else modal.open = true
}, { flush: 'post' })

function closeCustomWindowPresetDialog(): void {
  windowDialog.value?.close?.()
  isCustomWindowDialogOpen.value = false
  resetCustomWindowPresetForm()
}

function handleAddCustomWindowPreset(): void {
  const values = customWindowValues.value
  if (!isCustomWindowDialogOpen.value || activeSheetKind.value !== 'window' || !canAddCustomWindowPreset.value || !values) {
    return
  }
  const nextId = addCustomWindowPreset({
    zhName: customPresetZhName.value,
    enName: customPresetEnName.value,
    ...values
  })
  if (!nextId) return
  selectedWindowPresetId.value = nextId
  const createdPreset = windowPresets.value.find((preset) => preset.id === nextId)
  if (createdPreset && hasValidWindow(createdPreset)) {
    viewer.triggerViewAction({ action: 'windowPreset', value: formatWindowPresetValue(createdPreset) })
  }
  closeCustomWindowPresetDialog()
}

watch(displayCustomWindowPresets, () => {
  syncSelectedCustomPresetIds()
})

function toggleDisplayOverlay(key: DisplayOverlayKey): void {
  const option = displayOverlayOptions.value.find((item) => item.key === key)
  viewer.triggerViewAction({
    action: 'displayOverlay',
    overlay: key,
    enabled: !(option?.enabled ?? true)
  })
}

function applyPseudocolor(value: string): void {
  const presetKey = normalizePseudocolorPresetKey(value)
  handleToolbarViewAction({ action: 'pseudocolor', value: `pseudocolor:${presetKey}` })
  dismissSheet()
}

function resetPseudocolorToDefault(): void {
  const presetKey = normalizePseudocolorPresetKey(selectedPseudocolorKey.value)
  handleToolbarViewAction({ action: 'pseudocolor', value: `pseudocolor:${presetKey}` })
}

function applyFusionPseudocolor(preset: string): void {
  const target = fusionColorTarget.value
  if (currentConnectionState.value !== 'connected' || !activeFusionTab.value?.fusionViewIds?.[target] || target === FUSION_CT_AXIAL_PANE_KEY) return
  handleToolbarViewAction({ action: 'fusionPanePseudocolor', value: `fusionPanePseudocolor:${target}:${preset}` })
  dismissSheet()
}

function prepareFusionRegistration(): void {
  // Drawing tools otherwise consume pointer-down before registration.
  if (activeTool.value === 'measure' || activeTool.value === 'annotate') {
    setActiveMobileTool('scroll', { closeInlinePanel: false, closeSheet: false })
  }
}

function setFusionRegistrationMode(mode: 'translate' | 'rotate'): void {
  mobileFusionRegistrationMode.value = mode
  if (activeFusionTab.value?.fusionManualRegistration !== true) {
    prepareFusionRegistration()
    viewer.triggerViewAction({ action: 'fusionManualRegistration', enabled: true })
  }
}

function toggleFusionRegistrationInlinePanel(): void {
  if (!activeFusionTab.value) {
    closeInlineToolPanel()
    return
  }
  toggleInlineToolPanel('fusion-registration')
}

function toggleFusionManualRegistration(): void {
  if (!isFusionRegistrationEnabled.value) prepareFusionRegistration()
  viewer.triggerViewAction({
    action: 'fusionManualRegistration',
    enabled: !(activeFusionTab.value?.fusionManualRegistration === true)
  })
}

function resetFusionRegistration(): void {
  viewer.triggerViewAction({ action: 'fusionRegistrationReset' })
}

function saveFusionRegistration(): void {
  viewer.triggerViewAction({ action: 'fusionRegistrationSave' })
}

function stopFusionManualRegistrationIfNeeded(): void {
  if (isFusionRegistrationEnabled.value) {
    viewer.triggerViewAction({ action: 'fusionManualRegistration', enabled: false })
  }
}

function closeFusionRegistrationInlinePanel(): void {
  closeInlineToolPanel()
  mobileFusionRegistrationMode.value = 'translate'
}

function applyVolumeRenderMode(value: string): void {
  if (!activeMobileRenderModes.value.some(option => option.value === value)) return
  handleToolbarViewAction({ action: isPetVolume.value ? 'volumeBlendMode' : 'render3dMode', value })
  dismissSheet()
}

function applyVolumeOrientation(face: VolumeOrientationFace): void {
  if (volumeOffline.value) return
  handleToolbarViewAction({
    action: 'volumeOrientation',
    value: face,
    viewportKey: 'volume'
  })
  closeInlineToolPanel()
}

function applyVolumePreset(value: string): void {
  handleToolbarViewAction({ action: 'volumePreset', value })
  dismissSheet()
}

function applySurfacePreset(value: string): void {
  handleToolbarViewAction({ action: 'surfacePreset', value })
  dismissSheet()
}

function applyMobileLayoutTemplate(template: ViewerLayoutTemplate): void {
  void viewer.openLayoutView(template)
  closeInlineToolPanel()
}

function setMobileVolumeClipMode(mode: 'inside' | 'outside'): void {
  viewer.setActiveOperation(`${STACK_OPERATION_PREFIX}volumeClip:${mode}`)
}

function resetMobileVolumeClip(): void {
  viewer.triggerViewAction({ action: 'volumeClipReset' })
  viewer.setActiveOperation(`${STACK_OPERATION_PREFIX}rotate3d`)
  closeInlineToolPanel()
}

function applyTransform(value: string): void {
  handleToolbarViewAction({ action: 'rotate', value })
  dismissSheet()
}

function handleResetView(options: { keepSheetOpen?: boolean } = {}): void {
  handleToolbarViewAction({ action: 'reset' })
  if (!options.keepSheetOpen) {
    dismissSheet()
  }
}

function applyResetOption(value: string, options: { keepSheetOpen?: boolean } = {}): void {
  if (value === 'reset:annotations') {
    handleToolbarViewAction({ action: 'clearAnnotations' })
  } else if (value === 'reset:mtf') {
    viewer.handleMtfClear()
  } else if (value === 'reset:all') {
    handleToolbarViewAction({ action: 'resetAll' })
  } else if (value === 'reset:measurements') {
    handleToolbarViewAction({ action: 'clearMeasurements' })
  } else if (value === 'transform:reset') {
    handleToolbarViewAction({ action: 'transformReset' })
  } else if (value === 'window:reset') {
    resetMobileWindowValue()
  } else {
    handleToolbarViewAction({ action: 'reset' })
  }
  if (!options.keepSheetOpen) {
    dismissSheet()
  }
}

function applyQaTool(value: string): void {
  viewer.setActiveOperation(`${STACK_OPERATION_PREFIX}${value}`)
  if (isPhantomQaOperation(value)) {
    openFocusedSheet('qa')
    return
  }
  dismissSheet()
}

function exportActiveView(format: ViewerExportFormat, preview?: boolean): void {
  if (phaseLocked.value) return
  if (preview) void handleExportCurrentView(format, activeWorkspaceViewportKey.value, true)
  else void handleExportCurrentView(format, activeWorkspaceViewportKey.value)
  dismissSheet()
}

function getViewportMtfItems(viewportKey: string): ViewerMtfItem[] {
  const draft = viewer.activeTab.value?.mtfState?.items ?? []
  const plane = viewer.activeTab.value?.mtfPlane
  return draft.filter((item) => item.viewportKey === viewportKey && matchesMtfPlane(item, plane))
}

function handleSelectMtf(payload: { mtfId: string | null }): void {
  viewer.handleMtfSelect(payload)
}

function handleOpenMtfCurve(): void {
  if (selectedMtfItem.value && selectedMtfItem.value.status !== 'calculating') {
    dismissSheet()
    isMtfCurveDialogOpen.value = true
  }
}

function handleCloseMtfCurve(): void {
  isMtfCurveDialogOpen.value = false
}

function handleCopySelectedMtf(): void {
  if (selectedMtfId.value) {
    void viewer.handleMtfCopy({ mtfId: selectedMtfId.value })
  }
}

function handleDeleteSelectedMtf(): void {
  if (selectedMtfId.value) {
    viewer.handleMtfClear({ mtfId: selectedMtfId.value })
  }
}

function handleCopySelectedAnnotation(): void {
  copySelectedAnnotation(activeWorkspaceViewportKey.value)
}

function handleDeleteSelectedAnnotation(): void {
  deleteSelectedAnnotation(activeWorkspaceViewportKey.value)
}

const {
  available: canProjectMpr, label: mprProjectionLabel, current: visibleProjection,
  pendingMm: pendingSlab, expired: slabDelayed, present: onProjectionFrame,
  matches: isPresentedSlab, expectThickness
} = useMobileMprProjection(activeMprTab, activeMprViewportKey, activeModality)

function openMprProjection(): void {
  if (!canProjectMpr.value) return
  stopMprPlayback()
  openFocusedSheet('mpr')
}

function setMprSlab(mm: number): void {
  if (!canProjectMpr.value || ![0, ...MPR_SLAB_MM].includes(mm) ||
      ['disconnected', 'reconnecting'].includes(currentConnectionState.value)) return
  stopMprPlayback()
  if (!mm && !activeMprTab.value?.mprMipConfig?.enabled && isPresentedSlab(0) && pendingSlab.value == null) {
    dismissSheet()
    return
  }
  expectThickness(mm)
  viewer.triggerViewAction({ action: 'mprMipConfig', config: uniformMprProjection(mm), actionType: 'end' })
  dismissSheet()
}

function selectMprViewport(viewportKey: MprViewportKey): void {
  activeMprViewportKey.value = viewportKey
  viewer.setActiveViewportKey(viewportKey)
}

function isMprViewportKey(viewportKey: string): viewportKey is MprViewportKey {
  return viewportKey === 'mpr-ax' || viewportKey === 'mpr-cor' || viewportKey === 'mpr-sag'
}

function handleMprActiveViewportChange(viewportKey: string): void {
  if (isMprViewportKey(viewportKey)) {
    selectMprViewport(viewportKey)
  }
}

function handleMprSegmentationConfigChange(config: MprSegmentationConfig, actionType?: MprSegmentationConfigActionType): void {
  if (!segmentationSource.value) return
  viewer.triggerViewAction({
    action: 'mprSegmentation',
    actionType,
    segmentationConfig: config
  })
}

function ownsThresholdInput(input: HTMLInputElement, region: MprThresholdRegion): boolean {
  const owner = input.closest<HTMLElement>('[data-region-id]')
  return segmentationReady.value && !!owner && owner === mobileRegionControl.value &&
    owner.dataset.editGeneration === String(mobileEditGeneration.value) &&
    owner.dataset.tabKey === activeMprTab.value?.key && owner.dataset.regionId === region.id &&
    region.id === selectedMobileThresholdRegion.value?.id
}

function handleMobileNumberInputKeydown(event: KeyboardEvent, allowNegative = false): void {
  if (event.ctrlKey || event.metaKey || event.altKey) {
    return
  }
  if (event.key === 'e' || event.key === 'E' || event.key === '+' || (!allowNegative && event.key === '-')) {
    event.preventDefault()
  }
}

function patchMobileThresholdRegion(region: MprThresholdRegion, patch: Partial<MprThresholdRegion>, actionType: 'local' | 'end'): void {
  if (actionType === 'local') {
    mobileRegionDraft.value = patch
    return
  }
  mobileRegionDraft.value = null
  const currentConfig = activeMprSegmentationConfig.value
  handleMprSegmentationConfigChange({
    ...currentConfig,
    selectedRegionId: region.id,
    selectedVoi: false,
    selectedVoiId: null,
    thresholdRegions: currentConfig.thresholdRegions.map((item) => (
      item.id === region.id
        ? {
            ...item,
            ...patch,
            stats: patch.stats === undefined ? item.stats : patch.stats
          }
        : item
    ))
  }, actionType)
}

const readMobileRegionNumber = createSegmentationNumberReader()

function updateMobileThreshold(region: MprThresholdRegion, event: Event): void {
  const input = event.currentTarget as HTMLInputElement
  const control = mobileThreshold.value
  if (!control || !ownsThresholdInput(input, region)) return
  mobileInputPending = event.type === 'input'
  const raw = readMobileRegionNumber(event, control.value, mobileRegionKey.value, control.upper)
  if (raw == null) return
  const actionType = event.type === 'input' ? 'local' : 'end'
  // PET's range is a suggestion for the slider. Let a numeric entry extend it.
  const min = control.min
  const max = control.mode === 'absolute' ? Number.POSITIVE_INFINITY : control.max
  const limited = Math.max(min, Math.min(max, raw))
  const value = control.upper !== undefined ? raw : limited
  if (actionType === 'end') input.valueAsNumber = value
  patchMobileThresholdRegion(region, { ...thresholdEdit(control.mode, value), stats: null }, actionType)
}

function updateMobileThresholdDepth(region: MprThresholdRegion, event: Event): void {
  const input = event.currentTarget as HTMLInputElement
  if (!ownsThresholdInput(input, region)) return
  mobileInputPending = event.type === 'input'
  const raw = readMobileRegionNumber(event, region.box.depthMm, mobileRegionKey.value)
  if (raw == null) return
  const actionType = event.type === 'input' ? 'local' : 'end'
  const depthMm = Math.min(mobileDepthMaximum.value, Math.max(MPR_SEGMENTATION_DEPTH_LIMITS.min, raw))
  if (actionType === 'end') input.valueAsNumber = depthMm
  patchMobileThresholdRegion(region, { box: { ...region.box, depthMm }, stats: null }, actionType)
}

function ensureMprSegmentationEnabled(): void {
  if (!activeMprTab.value) {
    return
  }
  const currentConfig = activeMprSegmentationConfig.value
  if (currentConfig.enabled) {
    return
  }
  viewer.triggerViewAction({
    action: 'mprSegmentation',
    actionType: emptySegmentation.value ? 'local' : 'end',
    segmentationConfig: {
      ...currentConfig,
      enabled: true
    }
  })
}

function handleMprSegmentationModeChange(mode: 'segmentation:threshold' | 'segmentation:voi', viewportKey?: string | null): void {
  if (!segmentationReady.value) return
  ensureMprSegmentationEnabled()
  viewer.setActiveOperation(`${STACK_OPERATION_PREFIX}${mode}`)
  if (viewportKey && isMprViewportKey(viewportKey)) {
    selectMprViewport(viewportKey)
  }
  activeTool.value = 'segmentation'
}

function handleCompareActiveViewportChange(viewportKey: CompareStackPaneKey): void {
  activeCompareViewportKey.value = viewportKey
  viewer.setActiveViewportKey(viewportKey)
}

function handleFusionActiveViewportChange(viewportKey: string): void {
  if (viewportKey === FUSION_CT_AXIAL_PANE_KEY || viewportKey === FUSION_PET_AXIAL_PANE_KEY || viewportKey === FUSION_OVERLAY_AXIAL_PANE_KEY || viewportKey === FUSION_PET_CORONAL_MIP_PANE_KEY) {
    activeFusionViewportKey.value = viewportKey
    viewer.setActiveViewportKey(viewportKey)
  }
}

function toggleCompareSync(key: CompareSyncSettingKey): void {
  const tab = activeCompareTab.value
  if (!tab) {
    return
  }
  viewer.handleCompareSyncChange({
    tabKey: tab.key,
    key,
    value: !getViewSyncEnabled(tab, key)
  })
}

function toggleStackStarForCurrentSlice(): void {
  const source = currentStarSource()
  if (source) void toggleVerifiedStar(source)
}

function getFavoriteSliceTitle(item: MobileFavoriteSliceItem): string {
  return mobileSeriesTitles.value.get(item.seriesId) ?? unavailableSeries.value
}

function getFavoriteSliceMeta(item: MobileFavoriteSliceItem): string {
  return [
    item.series.modality,
    `${isZh.value ? '第' : 'Slice'} ${item.displaySlice} / ${item.total}`
  ].filter(Boolean).join(' · ')
}

function verifiedFavorite(item: MobileFavoriteSliceItem) {
  const series = getSeriesForHistory(item.seriesId)
  return series && keySliceSourceKey(series) === item.sourceKey && series.instanceCount === item.total &&
    isSliceStarred(series, item.sliceIndex) ? series : null
}

function canOpenFavoriteSlice(item: MobileFavoriteSliceItem): boolean {
  return isSeriesActionSupported(item.series, resolveInitialSeriesViewType(item.series))
}

async function openFavoriteSlice(item: MobileFavoriteSliceItem): Promise<void> {
  if (!verifiedFavorite(item) || !canOpenFavoriteSlice(item)) return
  stopSlicePlayback()
  await viewer.openKeySlice(item.seriesId, item.sliceIndex, item.dataVersion, async () => {
    const current = verifiedFavorite(item)
    if (signal.aborted || !current) return false
    return openSeriesView(item.seriesId, resolveInitialSeriesViewType(current))
  })
}

function removeFavoriteSlice(item: MobileFavoriteSliceItem): void {
  const current = verifiedFavorite(item)
  if (current) toggleSliceStar(current, item.sliceIndex)
}

function getCurrentStackSliceInfo(): { current: number; total: number } | null {
  const slice = activeStackSlice.value
  return slice && slice.total > 1 ? { current: slice.current, total: slice.total } : null
}

function getCurrentMprSliceInfo(): { current: number; total: number; viewportKey: MprViewportKey } | null {
  const slice = activeMprSlice.value
  return slice && slice.total > 1 ? { current: slice.current, total: slice.total, viewportKey: activeMprViewportKey.value } : null
}

function getSlicePlaybackIntervalMs(fps = activePlaybackFps.value): number {
  return Math.max(34, Math.round(1000 / fps))
}

function startSlicePlaybackTimer(tick: () => void, fps = activePlaybackFps.value): void {
  clearSlicePlaybackTimer()
  playbackTimer = window.setInterval(tick, getSlicePlaybackIntervalMs(fps))
}

function resetSlicePlaybackTarget(sliceInfo: { current: number; total: number; viewportKey: string }): SlicePlaybackTarget {
  return {
    current: sliceInfo.current,
    total: sliceInfo.total,
    viewportKey: sliceInfo.viewportKey
  }
}

// Play at the final slice is an explicit request for one more pass.
function tickStackPlayback(replay = false): void {
  const id = numericStackId(activeStackLikeTab.value)
  if (activeSlicePlaybackTarget && (id || activeSlicePlaybackTarget.step)) {
    const playing = tickNumericPlayback(id, activeSlicePlaybackTarget, replay ? 'loop' : 'stop', deltaY =>
      viewer.handleViewportWheel({ viewportKey: 'single', deltaY, exact: true }))
    if (!playing) stopStackPlayback()
    return
  }
  if (!activeSlicePlaybackTarget || (!replay && activeSlicePlaybackTarget.current >= activeSlicePlaybackTarget.total)) {
    stopStackPlayback()
    return
  }

  const deltaY = replay ? 1 - activeSlicePlaybackTarget.current : 1
  activeSlicePlaybackTarget.current += deltaY
  viewer.handleViewportWheel({ viewportKey: activeSlicePlaybackTarget.viewportKey, deltaY, exact: true })
}

function startStackPlayback(): void {
  if (!canPlayStack.value) {
    return
  }
  const sliceInfo = getCurrentStackSliceInfo()
  if (!sliceInfo) {
    return
  }
  stopSlicePlayback()
  // The requested frame can arrive between the last input and change.
  // The disabled range now follows playback, never a leftover drag.
  discardSliceSlider()
  activeSlicePlaybackTarget = resetSlicePlaybackTarget({ ...sliceInfo, viewportKey: 'single' })
  isPlayingStack.value = true
  startSlicePlaybackTimer(tickStackPlayback, playbackFps.value)
  if (sliceInfo.current === sliceInfo.total) tickStackPlayback(true)
}

function clearSlicePlaybackTimer(): void {
  if (playbackTimer != null) {
    window.clearInterval(playbackTimer)
    playbackTimer = null
  }
}

function stopStackPlayback(): void {
  clearSlicePlaybackTimer()
  cancelPlaybackStep(activeSlicePlaybackTarget)
  activeSlicePlaybackTarget = null
  isPlayingStack.value = false
}

function tickMprPlayback(): void {
  if (!activeSlicePlaybackTarget || activeSlicePlaybackTarget.current >= activeSlicePlaybackTarget.total) {
    stopMprPlayback()
    return
  }

  activeSlicePlaybackTarget.current += 1
  viewer.handleViewportWheel({ viewportKey: activeSlicePlaybackTarget.viewportKey, deltaY: 1, exact: true })
}

function startMprPlayback(): void {
  if (!canPlayMpr.value || isPlayingFourD.value || fourDPlaybackStarting.value) {
    return
  }
  const sliceInfo = getCurrentMprSliceInfo()
  if (!sliceInfo) {
    return
  }
  stopSlicePlayback()
  discardSliceSlider()
  activeSlicePlaybackTarget = resetSlicePlaybackTarget(sliceInfo)
  isPlayingMpr.value = true
  startSlicePlaybackTimer(tickMprPlayback)
  if (sliceInfo.current === sliceInfo.total) {
    activeSlicePlaybackTarget.current = 1
    viewer.handleViewportWheel({ viewportKey: sliceInfo.viewportKey, deltaY: 1 - sliceInfo.current, exact: true })
  }
}

function stopMprPlayback(): void {
  clearSlicePlaybackTimer()
  activeSlicePlaybackTarget = null
  isPlayingMpr.value = false
}

function stopSlicePlayback(): void {
  stopStackPlayback()
  isPlayingMpr.value = false
}

function restartActiveSlicePlaybackTimer(fps = activePlaybackFps.value): void {
  if (isPlayingStack.value) {
    startSlicePlaybackTimer(tickStackPlayback, fps)
    return
  }
  if (isPlayingMpr.value) {
    startSlicePlaybackTimer(tickMprPlayback, fps)
  }
}

function clearFourDPlaybackStarting(): void {
  if (fourDPlaybackStartingTimer != null) {
    window.clearTimeout(fourDPlaybackStartingTimer)
    fourDPlaybackStartingTimer = null
  }
  fourDPlaybackStarting.value = false
}

function markFourDPlaybackStarting(): void {
  clearFourDPlaybackStarting()
  fourDPlaybackStarting.value = true
  fourDPlaybackStartingTimer = window.setTimeout(() => {
    fourDPlaybackStartingTimer = null
    fourDPlaybackStarting.value = false
  }, 12000)
}

function toggleStackPlayback(): void {
  if (isPlayingStack.value) {
    stopStackPlayback()
    return
  }
  startStackPlayback()
}

function toggleMprPlayback(): void {
  if (isPlayingMpr.value) {
    stopMprPlayback()
    return
  }
  startMprPlayback()
}

async function toggleFourDPlayback(): Promise<void> {
  const tab = activeFourDTab.value
  if (!tab || !canPlayFourD.value || fourDPlaybackStarting.value || isPlayingActiveSlicePlayback.value) {
    return
  }
  if (!tab.fourDIsPlaying) {
    markFourDPlaybackStarting()
  } else {
    clearFourDPlaybackStarting()
  }
  const pending = fourDPlaybackStartingTimer
  const requested = await viewer.handleFourDPlaybackChange({
    tabKey: tab.key,
    isPlaying: !tab.fourDIsPlaying
  })
  // A failed preload has no playback event. Release only its own controls.
  if (requested === false && pending != null && pending === fourDPlaybackStartingTimer) {
    clearFourDPlaybackStarting()
  }
}

function toggleFourDPhasePlayback(): void {
  if (!activeFourDTab.value) {
    return
  }
  dismissSheet()
  activeTool.value = 'play'
  activeInlineToolPanel.value = 'playback'
  void toggleFourDPlayback()
}

function toggleActivePlayback(): void {
  if (activeFourDTab.value) {
    void toggleFourDPlayback()
    return
  }
  if (activeMprTab.value) {
    toggleMprPlayback()
    return
  }
  toggleStackPlayback()
}

function toggleSlicePlayback(): void {
  if (activeMprLikeTab.value) {
    toggleMprPlayback()
    return
  }
  toggleStackPlayback()
}

function setPlaybackFps(value: MobileStackPlaybackFps): void {
  if (activeFourDTab.value) {
    viewer.handleFourDFpsChange({
      tabKey: activeFourDTab.value.key,
      fps: value
    })
    restartActiveSlicePlaybackTimer(value)
    return
  }
  playbackFps.value = value
  restartActiveSlicePlaybackTimer(value)
}

function handlePlaybackFpsSliderInput(event: Event): void {
  const rawIndex = Number((event.target as HTMLInputElement | null)?.value)
  const clampedIndex = Math.max(
    0,
    Math.min(MOBILE_STACK_PLAYBACK_FPS_OPTIONS.length - 1, Number.isFinite(rawIndex) ? Math.trunc(rawIndex) : activePlaybackFpsIndex.value)
  )
  setPlaybackFps(MOBILE_STACK_PLAYBACK_FPS_OPTIONS[clampedIndex])
}

function handleFourDPhaseSliderInput(event: Event): void {
  const tab = activeFourDTab.value
  if (!tab || mprOffline.value || tab.fourDIsPlaying || fourDPlaybackStarting.value || isPlayingActiveSlicePlayback.value) {
    return
  }
  const value = Number((event.target as HTMLInputElement | null)?.value)
  if (!Number.isFinite(value)) {
    return
  }
  const nextIndex = Math.max(0, Math.min(fourDPhaseCount.value - 1, Math.trunc(value) - 1))
  viewer.handleFourDPhaseChange({
    tabKey: tab.key,
    phaseIndex: nextIndex
  })
}

function openActiveSeriesTag(): void {
  const seriesId = activeTagSourceId.value
  if (seriesId) {
    void openSeriesTag(seriesId)
  }
}

function matchesTagSearch(item: DicomTagItem, query: string): boolean {
  return [item.tag, item.keyword, item.name, item.vr, item.value]
    .some((value) => String(value ?? '').toLocaleLowerCase().includes(query))
}

function moveTagIndex(delta: number): void {
  const tab = activeTagTab.value
  if (!tab || !canFlipTagPage.value) {
    return
  }
  const total = Math.max(1, tab.tagTotal ?? 1)
  const current = Math.max(0, tab.tagIndex ?? 0)
  const nextIndex = Math.max(0, Math.min(total - 1, current + delta))
  if (nextIndex !== current) {
    void viewer.handleTagIndexChange({ tabKey: tab.key, index: nextIndex })
  }
}

function closeActiveTagView(): void {
  const tab = activeTagTab.value
  if (!tab) {
    return
  }
  tagSearchQuery.value = ''
  viewer.closeTab(tab.key)
}

function isSeriesViewActive(seriesId: string, viewType: ViewType): boolean {
  const tab = viewer.activeTab.value
  return tab?.seriesId === seriesId && tab.viewType === viewType
}

function isSeriesCompareActive(seriesId: string): boolean {
  const tab = activeCompareTab.value
  return Boolean(tab?.compareSeriesIds && Object.values(tab.compareSeriesIds).includes(seriesId))
}

function isToolbarItemActive(tool: MobileToolbarItem): boolean {
  if (tool.key === 'more') {
    return activeSheetPresentation.value === 'menu' && Boolean(activeSheetKind.value)
  }
  if (isFusionRegistrationEnabled.value && activeFusionViewportKey.value === FUSION_OVERLAY_AXIAL_PANE_KEY) {
    return tool.key === 'fusion'
  }
  if (activeInlineToolPanel.value === 'fusion-registration' && activeTool.value === 'window') {
    return tool.key === 'window'
  }
  const inlineParentKey = getInlinePanelParentToolKey(activeInlineToolPanel.value)
  if (inlineParentKey) {
    return tool.key === inlineParentKey
  }
  if (tool.key === 'measure') {
    return (activeSheetPresentation.value === 'focused' && activeSheetKind.value === 'measure') ||
      viewer.activeOperation.value.startsWith('measure:')
  }
  if (tool.key === 'annotate') {
    return viewer.activeOperation.value.startsWith(`${STACK_OPERATION_PREFIX}annotate`)
  }
  if (tool.key === 'qa') {
    return (activeSheetPresentation.value === 'focused' && activeSheetKind.value === 'qa') ||
      viewer.activeOperation.value.includes('qa:')
  }
  if (tool.key === 'reset') {
    return false
  }
  if (tool.key === 'color') {
    return false
  }
  if (tool.key === 'transform') {
    return activeSheetPresentation.value === 'focused' && activeSheetKind.value === 'transform'
  }
  if (tool.key === 'layout') {
    return activeInlineToolPanel.value === 'layout'
  }
  if (tool.key === 'export') {
    return activeSheetPresentation.value === 'focused' && activeSheetKind.value === 'export'
  }
  if (tool.key === 'volumeParams') {
    return activeSheetPresentation.value === 'focused' && activeSheetKind.value === 'volumeParams'
  }
  if (tool.key === 'volumeRemoveBed') {
    return false
  }
  if (tool.key === 'volumeClip') {
    return getNormalizedMobileOperation(viewer.activeOperation.value).startsWith('volumeClip:')
  }
  if (tool.key === 'fusion') {
    return (activeSheetPresentation.value === 'focused' && activeSheetKind.value === 'fusion') ||
      activeFusionTab.value?.fusionManualRegistration === true
  }
  if (tool.key === 'segmentation') {
    return (activeSheetPresentation.value === 'focused' && activeSheetKind.value === 'segmentation') ||
      getActiveMobileSegmentationMode() != null
  }
  if (tool.key === 'play') {
    return activeFourDTab.value ? (isPlayingFourD.value || fourDPlaybackStarting.value) : isPlayingActiveSlicePlayback.value
  }
  return activeTool.value === tool.key
}

function isToolbarItemPanelOpen(tool: MobileToolbarItem): boolean {
  return tool.key === 'color' && activeSheetPresentation.value === 'focused' && activeSheetKind.value === 'color'
}

function isToolbarItemStateOn(tool: MobileToolbarItem): boolean {
  return tool.key === 'volumeRemoveBed' && activeVolumeTab.value?.volumeRenderOptions?.removeBed === true
}

function isToolbarItemDisabled(tool: MobileToolbarItem): boolean {
  if (volumeOffline.value && tool.key !== 'more') return true
  if (fusionReconnecting.value && tool.key.startsWith('fusion')) return true
  if ((phaseLocked.value || isAnyPlaybackActive.value) && tool.key !== 'play') {
    return true
  }
  if (tool.key === 'play') {
    return !canPlayActive.value || fourDPlaybackStarting.value
  }
  if (tool.key === 'measure') {
    return !activeImageTab.value || Boolean(activeVolumeTab.value)
  }
  if (tool.key === 'annotate') {
    return !activeImageTab.value || Boolean(activeVolumeTab.value)
  }
  if (tool.key === 'qa') {
    return !activeStackTab.value
  }
  if (tool.key === 'color') {
    return !activeImageTab.value
  }
  if (tool.key === 'transform') {
    return !activeImageTab.value || Boolean(activeVolumeTab.value)
  }
  if (tool.key === 'volumeParams') {
    return !activeVolumeTab.value
  }
  if (tool.key === 'volumeRemoveBed' || tool.key === 'volumeClip') {
    return !activeVolumeTab.value
  }
  if (tool.key === 'fusion') {
    return !activeFusionTab.value
  }
  if (tool.key === 'segmentation') {
    return !segmentationReady.value
  }
  if (tool.key === 'export') {
    return !activeImageTab.value
  }
  return !activeImageTab.value
}

function isFusionRegistrationExitToolKey(key: MobileToolbarKey): key is FusionRegistrationExitToolKey {
  return key === 'pan' || key === 'zoom' || key === 'scroll' || key === 'crosshair' || key === 'rotate3d'
}

function handleFusionRegistrationPrimaryTool(tool: MobileToolbarItem): boolean {
  if (activeInlineToolPanel.value !== 'fusion-registration') {
    return false
  }

  if (tool.key === 'fusion') {
    return false
  }

  if (tool.key === 'window') {
    stopFusionManualRegistrationIfNeeded()
    setActiveMobileTool('window', { closeInlinePanel: false })
    return true
  }

  if (isFusionRegistrationExitToolKey(tool.key)) {
    closeFusionRegistrationInlinePanel()
    stopFusionManualRegistrationIfNeeded()
    setActiveMobileTool(tool.key)
    return true
  }

  if (tool.key === 'measure') {
    closeFusionRegistrationInlinePanel()
    stopFusionManualRegistrationIfNeeded()
    openInlineToolPanel('measure')
    return true
  }

  if (tool.key === 'annotate') {
    closeFusionRegistrationInlinePanel()
    stopFusionManualRegistrationIfNeeded()
    setActiveMobileTool('annotate')
    return true
  }

  if (tool.key === 'reset') {
    closeFusionRegistrationInlinePanel()
    stopFusionManualRegistrationIfNeeded()
    handleResetView()
    return true
  }

  return false
}

function handleToolbarItem(tool: MobileToolbarItem): void {
  if (volumeOffline.value && tool.key !== 'more') return
  if (handleFusionRegistrationPrimaryTool(tool)) {
    return
  }

  if (tool.key === 'more') {
    openMoreSheet()
    return
  }
  if (tool.key === 'measure') {
    if (activeFusionTab.value) {
      stopFusionManualRegistrationIfNeeded()
    }
    toggleInlineToolPanel('measure')
    return
  }
  if (tool.key === 'annotate') {
    if (activeFusionTab.value) {
      stopFusionManualRegistrationIfNeeded()
    }
    setActiveMobileTool('annotate')
    return
  }
  if (tool.key === 'qa') {
    toggleInlineToolPanel('qa')
    return
  }
  if (tool.key === 'reset') {
    handleResetView()
    return
  }
  if (tool.key === 'color') {
    openFocusedSheet('color')
    return
  }
  if (tool.key === 'transform') {
    toggleInlineToolPanel('transform')
    return
  }
  if (tool.key === 'volumeOrientation') {
    toggleInlineToolPanel('volume-orientation')
    return
  }
  if (tool.key === 'layout') {
    toggleInlineToolPanel('layout')
    return
  }
  if (tool.key === 'play') {
    toggleInlineToolPanel('playback')
    return
  }
  if (tool.key === 'volumeParams') {
    openFocusedSheet('volumeParams')
    return
  }
  if (tool.key === 'volumeRemoveBed') {
    if (!canRemoveVolumeBed.value) return
    viewer.triggerViewAction({
      action: 'volumeRenderOptions',
      enabled: !(activeVolumeTab.value?.volumeRenderOptions?.removeBed === true)
    })
    return
  }
  if (tool.key === 'volumeClip') {
    setMobileVolumeClipMode('inside')
    toggleInlineToolPanel('volume-clip')
    return
  }
  if (tool.key === 'fusion') {
    toggleFusionRegistrationInlinePanel()
    return
  }
  if (tool.key === 'fusionRegistrationToggle') {
    toggleFusionManualRegistration()
    return
  }
  if (tool.key === 'fusionRegistrationTranslate') {
    setFusionRegistrationMode('translate')
    return
  }
  if (tool.key === 'fusionRegistrationRotate') {
    setFusionRegistrationMode('rotate')
    return
  }
  if (tool.key === 'fusionRegistrationReset') {
    resetFusionRegistration()
    return
  }
  if (tool.key === 'fusionRegistrationSave') {
    saveFusionRegistration()
    return
  }
  if (tool.key === 'segmentation') {
    toggleInlineToolPanel('segmentation')
    return
  }
  if (tool.key === 'export') {
    openFocusedSheet('export')
    return
  }
  if (tool.key === 'tag') {
    openActiveSeriesTag()
    return
  }
  if (tool.key === 'compare') {
    openComparePicker()
    return
  }
  if (tool.key === 'window' || isFusionRegistrationExitToolKey(tool.key)) {
    // Explicit selection still wins after the registration submenu was closed.
    stopFusionManualRegistrationIfNeeded()
  }
  setActiveMobileTool(tool.key)
}

function getScreenOrientation(): LockableScreenOrientation | null {
  if (typeof window === 'undefined') {
    return null
  }
  return (window.screen.orientation as LockableScreenOrientation | undefined) ?? null
}

function getOrientationLockType(lock: MobileOrientationLock): MobileScreenOrientationLockType | null {
  if (lock === 'portrait') {
    return 'portrait-primary'
  }
  if (lock === 'landscape') {
    return 'landscape-primary'
  }
  return null
}

async function applyOrientationLock(lock: MobileOrientationLock): Promise<void> {
  const screenOrientation = getScreenOrientation()
  if (lock === 'unlocked') {
    orientationLockNoticeShown.value = false
    screenOrientation?.unlock?.()
    return
  }

  const lockType = getOrientationLockType(lock)
  if (!screenOrientation?.lock || !lockType) {
    showOrientationLockFallbackNotice()
    return
  }

  try {
    await screenOrientation.lock(lockType)
  } catch {
    showOrientationLockFallbackNotice()
  }
}

function showOrientationLockFallbackNotice(): void {
  if (orientationLockNoticeShown.value) {
    return
  }
  orientationLockNoticeShown.value = true
  viewer.showStatusToast(
    isZh.value
      ? '\u5f53\u524d\u6d4f\u89c8\u5668\u6216\u7cfb\u7edf\u672a\u5141\u8bb8\u9501\u5b9a\u5c4f\u5e55\u65b9\u5411\uff0c\u5df2\u4fdd\u6301\u79fb\u52a8\u7aef\u5e03\u5c40\u9002\u914d\u3002'
      : 'This browser or OS did not allow screen orientation lock. Mobile layout adaptation remains active.',
    'info'
  )
}

// selectSeries can synchronously switch to a cached tab before open begins.
// Count the switch at the moment it happens, including A → B → A.
watch(() => viewer.activeTab.value?.key, () => { tabActivation++ }, { flush: 'sync' })

watch(
  [() => viewer.activeTab.value?.viewType, () => viewer.activeTab.value?.key],
  ([viewType]) => {
    closeSheet()
    closeInlineToolPanel()
    stopSlicePlayback()
    if (viewType === 'MPR' || viewType === '4D') {
      activeMprViewportKey.value = mprDefaultViewport.value
      viewer.setActiveViewportKey(activeMprViewportKey.value)
      applyMobileViewDefaults(viewType)
      return
    }
    if (viewType === '3D') {
      viewer.setActiveViewportKey('volume')
      applyMobileViewDefaults('3D')
      return
    }
    if (viewType === 'CompareStack') {
      activeCompareViewportKey.value = COMPARE_STACK_SOURCE_PANE_KEY
      viewer.setActiveViewportKey(COMPARE_STACK_SOURCE_PANE_KEY)
      applyMobileViewDefaults('CompareStack')
      return
    }
    if (viewType === 'PETCTFusion') {
      activeFusionViewportKey.value = FUSION_OVERLAY_AXIAL_PANE_KEY
      viewer.setActiveViewportKey(FUSION_OVERLAY_AXIAL_PANE_KEY)
      applyMobileViewDefaults('PETCTFusion')
      return
    }
    if (viewType === 'Stack' || viewType === 'PET') {
      applyMobileViewDefaults(viewType)
    }
  },
  { immediate: true }
)

watch(
  activeTool,
  (tool, previous) => {
    // Exiting a probe restores the exact subtool (e.g. a rectangle).
    if (tool !== 'play' && previous !== 'probe') {
      viewer.setActiveOperation(normalizeToolOperation(tool))
    }
  },
  { immediate: true }
)

watch([sliceSliderOwner, sliceNavigationBlocked], () => {
  // Vue may not have replaced the old range yet. Invalidate it immediately,
  // including when selection changes A → B → A before the next render.
  retireSliceSlider()
  // The timer's wheel target also belongs to this pane, even within one tab.
  if (activeSlicePlaybackTarget) stopSlicePlayback()
  if (mprOffline.value) clearFourDPlaybackStarting()
}, { flush: 'sync' })

watch([sliceSliderOwner, phaseLocked], () => {
  if (activeSheetKind.value === 'window') closeSheet()
}, { flush: 'sync' })

watch(
  () => viewer.activeTabKey.value,
  () => {
    closeInlineToolPanel()
    stopSlicePlayback()
    clearFourDPlaybackStarting()
    tagSearchQuery.value = ''
    isMtfCurveDialogOpen.value = false
  }
)

watch(
  selectedMtfItem,
  (item) => {
    if (!item) {
      isMtfCurveDialogOpen.value = false
    }
  }
)

// PET and CT may have different slice counts. Once this pane has painted
// the acknowledged CT step, use its own layer even when it has not changed.
watch(() => fusionReadings?.pending(activeSliceViewId.value), (pending, before) => {
  if (activeFusionTab.value && before && !pending && !sliceSliderState.value?.isDragging) discardSliceSlider()
})

// A rejected step produces no new label. Keep the thumb under the same
// pointer and base the next movement on the layer that was actually painted.
function reconcileSliceSlider(): void {
  const state = sliceSliderState.value
  const shown = activeSlice.value
  if (!state || !shown) return
  if (state.pendingDeltaY) state.pendingDeltaY = state.draftSlice - shown.current
  else if (!state.isDragging) discardSliceSlider()
  else if (state.lastSentSlice !== shown.current) {
    state.draftSlice = shown.current
    state.lastSentSlice = shown.current
    if (sliceSlider.value) sliceSlider.value.value = String(shown.current)
  }
}

watch(() => mprReadings?.pending(activeSliceViewId.value), (pending, before) => {
  if (activeMprTab.value && before === 'scroll' && pending == null) reconcileSliceSlider()
})

watch(
  [activeSlice, activeSliceViewportKey, activeNumericStackId],
  ([slice, viewportKey, numericId]) => {
    const sliderState = sliceSliderState.value
    if (!slice || !sliderState || sliderState.viewportKey !== viewportKey || sliderState.numericId !== numericId ||
        sliderState.total !== slice.total) {
      discardSliceSlider()
      return
    }
    if (!sliderState.isDragging && !sliderState.pendingDeltaY && sliderState.lastSentSlice === slice.current) {
      discardSliceSlider()
    }
  }
)

watch(
  stackDefaultTool,
  () => {
    if (activeStackLikeTab.value || activeCompareTab.value || activeFusionTab.value) {
      applyDefaultToolForView(activeCompareTab.value ? 'CompareStack' : activeFusionTab.value ? 'PETCTFusion' : activePetTab.value ? 'PET' : 'Stack')
    }
  }
)

watch(
  mprDefaultTool,
  () => {
    if (activeMprLikeTab.value) {
      applyDefaultToolForView(activeFourDTab.value ? '4D' : 'MPR')
    }
  }
)

watch(
  volumeDefaultTool,
  () => {
    if (activeVolumeTab.value) {
      applyDefaultToolForView('3D')
    }
  }
)

watch(
  stackPlaybackFps,
  (value) => {
    playbackFps.value = value
    restartActiveSlicePlaybackTimer(value)
  }
)

watch([phaseLocked, () => fourDSelection.value?.displayedIndex], ([locked]) => {
  if (locked || activeFourDTab.value) {
    discardSliceSlider()
  }
}, { flush: 'sync' })

watch(
  [isPlayingFourD, activeFourDTab],
  ([isPlaying, tab]) => {
    if (isPlaying) {
      stopSlicePlayback()
    }
    if (isPlaying || !tab) {
      clearFourDPlaybackStarting()
    }
  }
)

watch(
  [defaultShowCornerInfo, defaultShowPseudocolorBar, defaultShowScaleBar],
  () => {
    applyDisplayOverlayDefaults()
  }
)

watch(
  orientationLock,
  (lock) => {
    void applyOrientationLock(lock)
  },
  { immediate: true }
)

// The panel covers the page header in landscape. Keep the one live notice
// inside the active surface, never behind a backdrop or over its controls.
const noticeInReader = computed(() => !isSettingsOpen.value && !isPacsBrowserOpen.value &&
  !isLocalAiOpen.value && !isCustomWindowDialogOpen.value && !isMtfCurveDialogOpen.value &&
  !isExportNameDialogOpen.value && !pngPreview.value && Boolean(activeImageTab.value || activeSheetKind.value))

const supportsProbe = computed(() => Boolean(activeStackLikeTab.value || activeCompareTab.value || activeMprLikeTab.value))
const probeActive = computed(() => supportsProbe.value && activeTool.value === 'probe')
const probeReady = computed(() => !phaseLocked.value && !isAnyPlaybackActive.value &&
  currentConnectionState.value === 'connected')
function canStartProbe() {
  const id = activeSliceViewId.value
  return supportsProbe.value && probeReady.value && !!id && !!getPresentedProbeFrame(id, activeSliceViewportKey.value)
}
const probeAvailable = computed(() => showSheetTabBar.value && canStartProbe())
const probe = useMobileTouchProbe({
  enabled: computed(() => probeActive.value && probeReady.value && noticeInReader.value &&
    !activeSheetKind.value && viewer.activeOperation.value === normalizeToolOperation('probe')),
  viewId: activeSliceViewId,
  viewport: activeSliceViewportKey,
  read: viewer.handleHoverViewportChange
})
watch([sliceSliderOwner, activeSliceLabelSource, activeInlineToolPanel, () => sliceSliderState.value?.draftSlice,
  () => fourDSelection.value?.displayedIndex, () => viewer.statusToast.value?.id,
  () => activeStackLikeTab.value?.imageSrc ?? activeCompareTab.value?.compareImages?.[activeCompareViewportKey.value]
    ?? activeMprLikeTab.value?.viewportImages?.[activeMprViewportKey.value]
], probe.invalidate, { flush: 'sync' })
const probeText = computed(() => {
  if (!probeReady.value) return isZh.value ? '等待图像' : 'Waiting for image'
  const value = probe.reading.value
  if (value === null) return isZh.value ? '点按或滑动取值' : 'Tap or drag to probe'
  if (!value) return isZh.value ? '无可用读数' : 'No reading available'
  if (activeCompareTab.value) return `${activeCompareViewportKey.value === COMPARE_STACK_TARGET_PANE_KEY ? 'B' : 'A'} · ${value}`
  if (activeMprLikeTab.value) return `${MPR_VIEWPORT_OPTIONS.find(v => v.key === activeMprViewportKey.value)?.label} · ${value}`
  return value
})
let previousTool: { key: string; tool: MobileToolKey; operation: string } | null = null
function toggleProbe() {
  const key = viewer.activeTabKey.value
  if (probeActive.value) {
    if (previousTool?.key === key && previousTool.tool !== 'play') {
      activeTool.value = previousTool.tool
      viewer.setActiveOperation(previousTool.operation)
    } else if (activeImageTab.value) applyDefaultToolForView(activeImageTab.value.viewType)
    previousTool = null
    dismissSheet()
  } else if (canStartProbe()) {
    previousTool = { key, tool: activeTool.value, operation: viewer.activeOperation.value }
    const viewports = activeMprLikeTab.value ? MPR_VIEWPORT_OPTIONS.map(v => v.key)
      : activeCompareTab.value ? [COMPARE_STACK_SOURCE_PANE_KEY, COMPARE_STACK_TARGET_PANE_KEY] : ['single']
    for (const viewportKey of viewports) {
      viewer.handleHoverViewportChange({ viewportKey, x: null, y: null, probe: null })
    }
    setActiveMobileTool('probe')
  }
}

// Shared tools report imports, validation failures and saves through this
// event. A phone only shows the message, never the desktop path or details.
function handleStatusToastEvent(event: Event): void {
  const payload = (event as CustomEvent).detail
  if (!payload || typeof payload.message !== 'string' || !payload.message.trim()) return
  const { message, tone, durationMs } = payload
  viewer.showStatusToast(message.trim(),
    tone === 'success' || tone === 'error' || tone === 'warning' ? tone : 'info', {
      durationMs: Number.isFinite(durationMs) ? durationMs : undefined
    })
}

function retireShell() {
  if (signal.aborted) return
  lifetime.abort()
  openRequest++
  cleanupExportUi()
}

watch(viewer.workspaceEpoch, retireShell, { flush: 'sync' })
function interruptRangeDrag(): void {
  if (sliceSliderState.value?.isDragging) retireSliceSlider()
}
function handleVisibilityChange(): void {
  if (document.hidden) interruptRangeDrag()
}
onMounted(() => {
  window.addEventListener('dicomvision:status-toast', handleStatusToastEvent)
  window.addEventListener('pagehide', interruptRangeDrag)
  document.addEventListener('visibilitychange', handleVisibilityChange)
})
onBeforeUnmount(() => {
  retireShell()
  window.removeEventListener('dicomvision:status-toast', handleStatusToastEvent)
  window.removeEventListener('pagehide', interruptRangeDrag)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  stopSlicePlayback()
  clearFourDPlaybackStarting()
  discardSliceSlider()
  void applyOrientationLock('unlocked')
})
</script>

<template>
  <div
    ref="mobileShellRef"
    class="mobile-shell"
    :class="mobileShellClasses"
    @pointerdown.capture="noteReaderInteraction"
    @click.capture="noteReaderInteraction"
  >
    <header class="mobile-shell__header" :inert="activeSheetKind ? true : undefined">
      <div v-if="!hasLoadedSeries" class="mobile-shell__brand-title" data-testid="mobile-brand-title">
        <div class="mobile-shell__brand-mark" aria-hidden="true">
          <span class="mobile-shell__brand-mark-frame"></span>
          <span class="mobile-shell__brand-mark-slice mobile-shell__brand-mark-slice--top"></span>
          <span class="mobile-shell__brand-mark-slice mobile-shell__brand-mark-slice--bottom"></span>
          <span class="mobile-shell__brand-mark-letters">DV</span>
        </div>
        <div class="mobile-shell__brand-copy">DicomVision</div>
      </div>
      <button v-else type="button" class="mobile-shell__title-group" data-testid="mobile-title-series-button" @click="openSheet('series')">
        <div class="mobile-shell__title">{{ activeTitle }}</div>
        <span class="mobile-shell__title-action" aria-hidden="true">
          <AppIcon name="chevron-down" :size="15" />
        </span>
      </button>
      <div class="mobile-shell__header-actions">
        <span v-if="activeStackLikeTab" ref="stackNoticeHost" class="text-xs font-bold text-[var(--theme-accent)] empty:hidden" />
        <span
          role="img"
          class="mobile-shell__icon-button"
          :class="connectionToneClass"
          data-testid="mobile-connection-status"
          :aria-label="currentConnectionState"
        >
          <AppIcon :name="connectionIcon" :size="18" />
        </span>
        <button
          v-if="hasActiveView"
          type="button"
          class="mobile-shell__icon-button"
          data-testid="mobile-close-view-button"
          :aria-label="isZh ? '关闭当前视图' : 'Close current view'"
          @click="closeActiveView"
        >
          <AppIcon name="close" :size="18" />
        </button>
        <button
          type="button"
          class="mobile-shell__icon-button"
          data-testid="mobile-settings-button"
          @click="isSettingsOpen = true"
        >
          <AppIcon name="settings" :size="18" />
        </button>
      </div>
      <MobileReadingStatus
        v-if="activeImageTab"
        :key="viewer.activeTabKey.value"
        class="mobile-shell__reading-status"
        :zh="isZh"
        :notice="noticeInReader && !activeSheetKind ? viewer.statusToast.value : null"
        :modality="activeModality"
        :tool="readingToolLabel"
        :phase-message="volumeOffline ? volumeOfflineMessage : fourDPhaseMessage"
        @dismiss="viewer.dismissStatusToast"
      >
        <template v-if="probeActive" #probe>
          <div class="mobile-shell__probe">
            <output data-testid="mobile-probe-value" aria-live="polite">{{ probeText }}</output>
            <button type="button" data-testid="mobile-probe-exit" @click="toggleProbe">
              {{ isZh ? '退出取值' : 'End probe' }}
            </button>
          </div>
        </template>
      </MobileReadingStatus>
    </header>

    <main class="mobile-shell__viewer" :inert="activeSheetKind ? true : undefined"
      @pointerdown="probe.down" @pointermove="probe.move" @pointerup="probe.up" @pointercancel="probe.invalidate">
      <MobileStackViewport
        v-if="activeStackLikeTab"
        :notice-host="stackNoticeHost"
        :active-operation="viewer.activeOperation.value"
        :active-tab="viewer.activeTab.value"
        :annotation-pointer-cancel="handleAnnotationPointerCancel"
        :annotation-pointer-down="handleAnnotationPointerDown"
        :annotation-pointer-leave="handleAnnotationPointerLeave"
        :annotation-pointer-move="handleAnnotationPointerMove"
        :annotation-pointer-up="handleAnnotationPointerUp"
        :annotations="getAnnotations('single')"
        :draft-annotation="getDraftAnnotation('single')"
        :is-view-loading="viewer.isViewLoading.value"
        :mtf-items="getViewportMtfItems('single')"
        :qa-water-analysis="qaWaterAnalysis"
        :scroll-threshold="scrollDragThreshold"
        :selected-mtf-id="selectedMtfId"
        @active-viewport-change="viewer.setActiveViewportKey"
        @copy-annotation="handleAnnotationCopy"
        @copy-selected-mtf="handleCopySelectedMtf"
        @delete-annotation="handleAnnotationDelete"
        @clear-mtf="handleDeleteSelectedMtf"
        @hover-viewport-change="viewer.handleHoverViewportChange"
        @measurement-create="viewer.handleMeasurementCreate"
        @measurement-delete="viewer.handleMeasurementDelete"
        @mtf-commit="viewer.handleMtfCommit"
        @open-mtf-curve="handleOpenMtfCurve"
        @select-mtf="handleSelectMtf"
        @update-annotation-color="handleAnnotationColorUpdate"
        @update-annotation-size="handleAnnotationSizeUpdate"
        @update-annotation-text="handleAnnotationTextUpdate"
        @viewport-drag="viewer.handleViewportDrag"
        @viewport-wheel="handleCanvasWheel"
        @workspace-ready="viewer.setViewerStage"
      />

      <MobileCompareStackViewport
        v-else-if="activeCompareTab"
        :pane-titles="comparisonTitles"
        :active-compare-viewport-key="activeCompareViewportKey"
        :active-operation="viewer.activeOperation.value"
        :active-tab="viewer.activeTab.value"
        :annotation-pointer-cancel="handleAnnotationPointerCancel"
        :annotation-pointer-down="handleAnnotationPointerDown"
        :annotation-pointer-leave="handleAnnotationPointerLeave"
        :annotation-pointer-move="handleAnnotationPointerMove"
        :annotation-pointer-up="handleAnnotationPointerUp"
        :get-annotations="getAnnotations"
        :get-draft-annotation="getDraftAnnotation"
        :is-view-loading="viewer.isViewLoading.value"
        :scroll-threshold="scrollDragThreshold"
        @active-viewport-change="handleCompareActiveViewportChange"
        @copy-annotation="handleAnnotationCopy"
        @delete-annotation="handleAnnotationDelete"
        @hover-viewport-change="viewer.handleHoverViewportChange"
        @measurement-create="viewer.handleMeasurementCreate"
        @update-annotation-color="handleAnnotationColorUpdate"
        @update-annotation-size="handleAnnotationSizeUpdate"
        @update-annotation-text="handleAnnotationTextUpdate"
        @viewport-drag="viewer.handleViewportDrag"
        @viewport-wheel="handleCanvasWheel"
        @workspace-ready="viewer.setViewerStage"
      />

      <MobilePetCtFusionViewport
        v-else-if="activeFusionTab"
        :active-operation="viewer.activeOperation.value"
        :active-tab="viewer.activeTab.value"
        :active-viewport-key="activeFusionViewportKey"
        :annotation-pointer-cancel="handleAnnotationPointerCancel"
        :annotation-pointer-down="handleAnnotationPointerDown"
        :annotation-pointer-leave="handleAnnotationPointerLeave"
        :annotation-pointer-move="handleAnnotationPointerMove"
        :annotation-pointer-up="handleAnnotationPointerUp"
        :get-annotations="getAnnotations"
        :get-draft-annotation="getDraftAnnotation"
        :get-measurements="getCommittedMeasurements"
        :is-view-loading="viewer.isViewLoading.value"
        :registration-mode="!fusionReconnecting && activeFusionTab.fusionManualRegistration ? mobileFusionRegistrationMode : 'none'"
        :scroll-threshold="scrollDragThreshold"
        @active-viewport-change="handleFusionActiveViewportChange"
        @copy-annotation="handleAnnotationCopy"
        @delete-annotation="handleAnnotationDelete"
        @fusion-registration-drag="viewer.handleFusionRegistrationDrag"
        @hover-viewport-change="viewer.handleHoverViewportChange"
        @measurement-create="viewer.handleMeasurementCreate"
        @update-annotation-color="handleAnnotationColorUpdate"
        @update-annotation-size="handleAnnotationSizeUpdate"
        @update-annotation-text="handleAnnotationTextUpdate"
        @viewport-drag="viewer.handleViewportDrag"
        @viewport-wheel="handleCanvasWheel"
        @workspace-ready="viewer.setViewerStage"
      />

      <MobileVolumeViewport
        v-else-if="activeVolumeTab"
        :active-operation="viewer.activeOperation.value"
        :active-tab="viewer.activeTab.value"
        :can-start-gesture="canStartVolumeGesture"
        :inert="volumeOffline"
        @active-viewport-change="viewer.setActiveViewportKey"
        @volume-clip="viewer.handleVolumeClip"
        @volume-orientation-select="applyVolumeOrientation"
        @viewport-drag="viewer.handleViewportDrag"
        @workspace-ready="viewer.setViewerStage"
      />

      <MobileMprViewport
        v-else-if="activeMprLikeTab"
        @projection-frame="onProjectionFrame"
        :active-mpr-viewport-key="activeMprViewportKey"
        :active-operation="viewer.activeOperation.value"
        :active-tab="viewer.activeTab.value"
        :annotation-pointer-cancel="handleAnnotationPointerCancel"
        :annotation-pointer-down="handleAnnotationPointerDown"
        :annotation-pointer-leave="handleAnnotationPointerLeave"
        :annotation-pointer-move="handleAnnotationPointerMove"
        :annotation-pointer-up="handleAnnotationPointerUp"
        :get-annotations="getAnnotations"
        :get-draft-annotation="getDraftAnnotation"
        :get-mtf-items="getViewportMtfItems"
        :is-view-loading="viewer.isViewLoading.value"
        :mpr-segmentation-config="activeMprTab ? activeMprSegmentationConfig : null"
        :mpr-segmentation-default-threshold-color="mprSegmentationDefaultThresholdColor"
        :mpr-segmentation-default-voi-color="mprSegmentationDefaultVoiColor"
        :scroll-threshold="scrollDragThreshold"
        :selected-mtf-id="selectedMtfId"
        :show-reference-thumbnails="mprShowReferenceThumbnails"
        @active-viewport-change="handleMprActiveViewportChange"
        @copy-annotation="handleAnnotationCopy"
        @copy-selected-mtf="handleCopySelectedMtf"
        @delete-annotation="handleAnnotationDelete"
        @clear-mtf="handleDeleteSelectedMtf"
        @hover-viewport-change="viewer.handleHoverViewportChange"
        @measurement-create="viewer.handleMeasurementCreate"
        @measurement-delete="viewer.handleMeasurementDelete"
        @mtf-commit="viewer.handleMtfCommit"
        @mpr-segmentation-config-change="handleMprSegmentationConfigChange"
        @mpr-segmentation-mode-change="handleMprSegmentationModeChange"
        @mpr-crosshair="viewer.handleMprCrosshair"
        @open-mtf-curve="handleOpenMtfCurve"
        @select-mtf="handleSelectMtf"
        @update-annotation-color="handleAnnotationColorUpdate"
        @update-annotation-size="handleAnnotationSizeUpdate"
        @update-annotation-text="handleAnnotationTextUpdate"
        @viewport-drag="viewer.handleViewportDrag"
        @viewport-wheel="handleCanvasWheel"
        @workspace-ready="viewer.setViewerStage"
      />

      <section v-else-if="activeTagTab" class="mobile-shell__tag-view" data-testid="mobile-tag-view">
        <div class="mobile-shell__tag-header">
          <div>
            <strong>DICOM Tag</strong>
            <small v-if="canReadTagPage && activeTagTab.tagPhaseIndex != null" data-testid="mobile-tag-phase">
              {{ isZh ? '时相' : 'Phase' }} {{ activeTagTab.tagPhaseIndex + 1 }}
            </small>
            <span v-if="canReadTagPage" aria-live="polite">{{ isZh ? '序列内实例' : 'Series item' }} {{ (activeTagTab.tagIndex ?? 0) + 1 }} / {{ Math.max(1, activeTagTab.tagTotal ?? 1) }}</span>
            <small v-if="tagReadState === 'read-only'" role="status" data-testid="mobile-tag-source-notice">
              {{ isZh ? '旧服务未核实影像版本，仅可查看此实例。' : 'Source version unverified. Older server. This item only.' }}
            </small>
          </div>
          <div class="mobile-shell__tag-pager">
            <button type="button" :aria-label="isZh ? '上一实例' : 'Previous series item'"
              :disabled="!canFlipTagPage || (activeTagTab.tagIndex ?? 0) <= 0" @click="moveTagIndex(-1)">
              <AppIcon name="chevron-left" :size="17" />
            </button>
            <button type="button" :aria-label="isZh ? '下一实例' : 'Next series item'"
              :disabled="!canFlipTagPage || (activeTagTab.tagIndex ?? 0) >= Math.max(1, activeTagTab.tagTotal ?? 1) - 1" @click="moveTagIndex(1)">
              <AppIcon name="chevron-right" :size="17" />
            </button>
            <button type="button" data-testid="mobile-close-tag" :aria-label="isZh ? '关闭标签' : 'Close tags'" @click="closeActiveTagView">
              <AppIcon name="close" :size="17" />
            </button>
          </div>
        </div>
        <div v-if="canReadTagPage" class="mobile-shell__tag-search">
          <AppIcon name="search" :size="16" />
          <input
            v-model="tagSearchQuery"
            data-testid="mobile-tag-search"
            :aria-label="isZh ? '搜索 DICOM 标签' : 'Search DICOM tags'"
            type="search"
            :placeholder="isZh ? '搜索 Tag、名称、VR 或值' : 'Search tag, name, VR, or value'"
          />
          <button v-if="tagSearchQuery" type="button" data-testid="mobile-tag-search-clear"
            :aria-label="isZh ? '清空搜索' : 'Clear search'" @click="tagSearchQuery = ''">
            <AppIcon name="close" :size="14" />
          </button>
        </div>
        <div v-if="tagReadState === 'loading'" class="mobile-shell__tag-empty mobile-shell__tag-status" role="status">{{ isZh ? '正在加载标签...' : 'Loading tags...' }}</div>
        <div v-else-if="!canReadTagPage" class="mobile-shell__tag-empty mobile-shell__tag-status" role="alert">
          {{ activeTagTab.tagLoadError || (isZh ? '无法核实影像版本。请关闭标签并重新打开序列。' : 'Cannot verify the source. Close tags and reopen the series.') }}
        </div>
        <div v-else-if="!filteredTagItems.length" class="mobile-shell__tag-empty">
          {{ tagSearchQuery ? (isZh ? '没有匹配的 Tag' : 'No matching tags') : (isZh ? '暂无 Tag' : 'No tags') }}
        </div>
        <div v-else class="mobile-shell__tag-list">
          <div v-for="item in filteredTagItems" :key="`${item.tag}-${item.keyword}-${item.name}`" class="mobile-shell__tag-row">
            <span>{{ item.tag }}</span>
            <strong>{{ item.keyword || item.name || '--' }}</strong>
            <small>{{ item.vr || '--' }}</small>
            <p>{{ item.value || '--' }}</p>
          </div>
        </div>
      </section>

      <div v-if="!activeImageTab && !activeTagTab" class="mobile-shell__empty">
        <div class="mobile-shell__empty-panel">
          <div class="mobile-shell__home-heading">
            <h1 class="mobile-shell__empty-title">{{ isZh ? '打开影像' : 'Open images' }}</h1>
            <button
              type="button"
              class="mobile-shell__home-locale"
              data-testid="mobile-home-locale"
              :lang="isZh ? 'en-US' : 'zh-CN'"
              @click="setLocale(isZh ? 'en-US' : 'zh-CN', { markInitialSelection: true })"
            >
              <AppIcon name="language" :size="17" />
              {{ isZh ? 'English' : '中文' }}
            </button>
          </div>
          <div class="mobile-shell__source-actions" :class="{ 'mobile-shell__source-actions--web': uploadsToServer }">
            <button
              v-for="(source, index) in homeSources"
              :key="source.id"
              type="button"
              class="mobile-shell__source-action"
              :class="{ 'mobile-shell__source-action--primary': index === 0 }"
              :data-testid="source.id"
              :disabled="!source.enabled || isLoadingAnySource"
              @click="source.open($event)"
            >
              <AppIcon :name="source.icon" :size="18" :class="{ 'mobile-shell__loading-icon': source.icon === 'loading' }" />
              <span>{{ source.title }}</span>
            </button>
          </div>
        </div>
      </div>

      <span v-if="probe.marker.value" class="mobile-shell__probe-point" data-testid="mobile-probe-point"
        aria-hidden="true" :style="probe.marker.value" />
      <div v-if="fourDPlaybackStarting" class="mobile-shell__playback-loading" role="status" data-testid="mobile-four-d-loading">
        <AppIcon name="loading" :size="18" class="mobile-shell__loading-icon" />
        <span>{{ isZh ? '正在准备 4D 播放...' : 'Preparing 4D playback...' }}</span>
      </div>
    </main>

    <section
      v-if="showSlicePanel"
      :inert="activeSheetKind ? true : undefined"
      class="mobile-shell__slice-panel"
      :class="{
        'mobile-shell__slice-panel--mpr': activeMprLikeTab,
        'mobile-shell__slice-panel--stack': activeStackLikeTab
      }"
      aria-label="Slice navigation"
    >
      <div v-if="activeMprTab" class="mobile-shell__plane-tabs"
        :class="{ 'mobile-shell__plane-tabs--projection': canProjectMpr }" data-testid="mobile-mpr-plane-tabs">
        <button
          v-for="viewport in MPR_VIEWPORT_OPTIONS"
          :key="viewport.key"
          type="button"
          :class="{ active: activeMprViewportKey === viewport.key }"
          :data-testid="`mobile-mpr-plane-${viewport.key}`"
          @click="selectMprViewport(viewport.key)"
        >
          {{ viewport.label }}
        </button>
        <button
          v-if="canProjectMpr"
          type="button"
          data-testid="mobile-mpr-projection"
          aria-haspopup="dialog"
          :class="{ active: visibleProjection && visibleProjection.algorithm !== 'slice' }"
          :aria-busy="pendingSlab != null && !slabDelayed"
          :aria-label="(isZh ? '厚层投影' : 'Slab projection') + ' · ' + mprProjectionLabel"
          @click="openMprProjection"
        >
          {{ mprProjectionLabel }}<span v-if="pendingSlab != null" aria-hidden="true">{{ slabDelayed ? ' !' : '…' }}</span>
        </button>
      </div>
      <div v-if="activeFourDTab" class="mobile-shell__slice-control-row mobile-shell__four-d-phase" data-testid="mobile-four-d-phase-panel">
        <div class="mobile-shell__four-d-copy">
          <span>{{ isZh ? '时相' : 'Phase' }}</span>
          <strong :data-range-size="fourDPhaseCount">{{ fourDPhaseLabel }}</strong>
        </div>
        <input
          class="mobile-shell__phase-range"
          data-testid="mobile-four-d-phase-range"
          type="range"
          min="1"
          :max="fourDPhaseCount"
          step="1"
          :value="fourDPhaseSliderValue"
          :aria-label="isZh ? '时相' : 'Phase'"
          :aria-valuetext="fourDPhaseMessage || fourDPhaseLabel"
          :disabled="mprOffline || fourDPhaseCount <= 1 || isPlayingFourD || fourDPlaybackStarting || isPlayingActiveSlicePlayback"
          @change="handleFourDPhaseSliderInput"
          @input="handleFourDPhaseSliderInput"
        />
        <button
          type="button"
          class="mobile-shell__slice-icon-button mobile-shell__phase-play"
          :class="{ 'mobile-shell__slice-play--active': isPlayingFourD || fourDPlaybackStarting }"
          data-testid="mobile-four-d-phase-play"
          :aria-label="activePlayLabel"
          :disabled="!canPlayActive || fourDPlaybackStarting"
          @click="toggleFourDPhasePlayback"
        >
          <AppIcon :name="activePlayIcon" :size="20" />
        </button>
      </div>
      <div class="mobile-shell__slice-control-row">
        <div class="mobile-shell__slice-copy">
          <span>{{ fusionCtGrid ? 'CT' : sliceControlLabel }}</span>
          <strong :data-range-size="activeSlice?.total">{{ activeSliceLabel }}</strong>
        </div>
        <input
          :key="'slice-range-' + sliceSliderRevision"
          :data-slice-revision="sliceSliderRevision"
          ref="sliceSlider"
          class="mobile-shell__slice-range"
          data-testid="mobile-slice-range"
          type="range"
          min="1"
          :max="activeSlice?.total ?? 1"
          step="1"
          :value="sliceSliderValue"
          :aria-label="sliceControlLabel"
          :aria-valuetext="sliceSliderText"
          :disabled="phaseLocked || sliceNavigationBlocked || !activeSlice || isPlayingFourD || fourDPlaybackStarting || isPlayingActiveSlicePlayback"
          @change="handleSliceSliderCommit"
          @input="handleSliceSliderInput"
          @pointercancel="ownsSliceSlider($event) && discardSliceSlider()"
          @pointerdown="beginSliceSliderInteraction"
          @pointermove="stackRangeDrag?.motion()"
          @pointerup="finishSliceSliderInteraction"
        />
        <span v-if="showSlicePlayButton || activeStackLikeTab" class="mobile-shell__slice-actions">
          <button
            v-if="activeStackLikeTab"
            type="button"
            class="mobile-shell__slice-icon-button mobile-shell__slice-star"
            :class="{ 'mobile-shell__slice-star--active': isCurrentStackSliceStarred }"
            :key="activeStarKey"
            data-testid="mobile-toggle-star"
            :aria-label="checkingStar ? (isZh ? '取消核对关键切片' : 'Cancel bookmark check')
              : isCurrentStackSliceStarred ? (isZh ? '移除当前关键切片' : 'Remove current key slice')
                : (isZh ? '标记当前关键切片' : 'Mark current key slice')"
            :aria-busy="checkingStar"
            :aria-pressed="isCurrentStackSliceStarred"
            :disabled="!activeStarSource"
            @click="toggleStackStarForCurrentSlice"
          >
            <AppIcon v-if="checkingStar" name="loading" :size="20" class="mobile-shell__loading-icon" aria-hidden="true" />
            <AppIcon v-else :name="isCurrentStackSliceStarred ? 'star' : 'star-outline'" :size="20" />
          </button>
          <button
            v-if="showSlicePlayButton"
            type="button"
            class="mobile-shell__slice-icon-button mobile-shell__slice-play"
            :class="{ 'mobile-shell__slice-play--active': isPlayingActiveSlicePlayback }"
            data-testid="mobile-slice-play"
            :aria-label="activeSlicePlayLabel"
            :disabled="!canPlaySlicePlayback && !isPlayingActiveSlicePlayback"
            @click="toggleSlicePlayback"
          >
            <AppIcon :name="activeSlicePlayIcon" :size="20" />
          </button>
        </span>
      </div>
    </section>

    <nav
      v-if="activeImageTab"
      :inert="activeSheetKind ? true : undefined"
      class="mobile-shell__toolbar"
      :class="{
        'mobile-shell__toolbar--inline': activeInlineToolPanel,
        'mobile-shell__toolbar--threshold': showMobileSegmentationInlineControl,
        'mobile-shell__toolbar--orientation': activeInlineToolPanel === 'volume-orientation'
      }"
      :aria-label="isZh ? '阅片工具' : 'Viewer tools'"
    >
      <div
        v-if="showMobileSegmentationInlineControl"
        ref="mobileRegionControl"
        :key="mobileEditGeneration"
        :data-edit-generation="mobileEditGeneration"
        :aria-busy="!segmentationReady"
        :data-tab-key="activeMprTab?.key"
        :data-region-id="selectedMobileThresholdRegion?.id"
        class="mobile-shell__segmentation-control"
        :class="{ 'mobile-shell__segmentation-control--hu': mobileThreshold?.mode === 'hu' }"
        data-testid="mobile-segmentation-threshold-control"
      >
        <template v-if="selectedMobileThresholdRegion">
          <div
            v-if="mobileThreshold"
            class="mobile-shell__segmentation-field"
            :class="{ 'mobile-shell__segmentation-field--signed': mobileThreshold.mode === 'hu' }"
          >
            <span v-if="mobileThreshold.mode !== 'hu'" :title="mobileThreshold.accessible">{{ mobileThreshold.label }}</span>
            <input
              class="mobile-shell__segmentation-slider"
              data-testid="mobile-segmentation-threshold-slider"
              :disabled="!segmentationReady"
              type="range"
              :aria-label="mobileThreshold.accessible"
              :min="mobileThreshold.min"
              :max="mobileThreshold.max"
              :step="mobileThreshold.step"
              :value="mobileThreshold.value"
              @input.stop="updateMobileThreshold(selectedMobileThresholdRegion, $event)"
              @change.stop="updateMobileThreshold(selectedMobileThresholdRegion, $event)"
              @blur.stop="updateMobileThreshold(selectedMobileThresholdRegion, $event)"
              @pointerup.stop="updateMobileThreshold(selectedMobileThresholdRegion, $event)"
              @pointercancel.stop="updateMobileThreshold(selectedMobileThresholdRegion, $event)"
            />
            <ThresholdNumber v-slot="{ value }" inline
              :disabled="!segmentationReady"
              :current="mobileThreshold.value" :upper="mobileThreshold.upper"
              :zh="isZh" :signed="mobileThreshold.mode === 'hu'">
              <input
                class="mobile-shell__segmentation-value"
                data-testid="mobile-segmentation-threshold-input"
                :disabled="!segmentationReady"
                type="number"
                inputmode="decimal"
                autocomplete="off"
                :aria-label="mobileThreshold.accessible"
                :min="mobileThreshold.min"
                :max="selectedMobileThresholdRegion.upperThreshold ?? mobileThreshold.max"
                :step="mobileThreshold.upper !== undefined || (mobileThreshold.mode === 'hu' && !Number.isInteger(Number(value))) ? 'any' : mobileThreshold.step"
                :value="value"
                @keydown="handleMobileNumberInputKeydown($event, mobileThreshold.min < 0)"
                @input.stop="updateMobileThreshold(selectedMobileThresholdRegion, $event)"
                @change.stop="updateMobileThreshold(selectedMobileThresholdRegion, $event)"
                @blur.stop="updateMobileThreshold(selectedMobileThresholdRegion, $event)"
              />
            </ThresholdNumber>
          </div>
          <label class="mobile-shell__segmentation-field">
            <span>mm</span>
            <input
              class="mobile-shell__segmentation-slider"
              data-testid="mobile-segmentation-depth-slider"
              :disabled="!segmentationReady"
              type="range"
              :min="MPR_SEGMENTATION_DEPTH_LIMITS.min"
              :max="mobileDepthMaximum"
              :aria-label="isZh ? '分割深度 (mm)' : 'Region depth (mm)'"
              step="0.1"
              :value="selectedMobileThresholdRegion.box.depthMm"
              @input.stop="updateMobileThresholdDepth(selectedMobileThresholdRegion, $event)"
              @change.stop="updateMobileThresholdDepth(selectedMobileThresholdRegion, $event)"
              @blur.stop="updateMobileThresholdDepth(selectedMobileThresholdRegion, $event)"
              @pointerup.stop="updateMobileThresholdDepth(selectedMobileThresholdRegion, $event)"
              @pointercancel.stop="updateMobileThresholdDepth(selectedMobileThresholdRegion, $event)"
            />
            <input
              class="mobile-shell__segmentation-value"
              data-testid="mobile-segmentation-depth-input"
              :disabled="!segmentationReady"
              type="number"
              inputmode="decimal"
              autocomplete="off"
              :min="MPR_SEGMENTATION_DEPTH_LIMITS.min"
              :max="mobileDepthMaximum"
              :aria-label="isZh ? '分割深度 (mm)' : 'Region depth (mm)'"
              step="0.1"
              :value="selectedMobileThresholdRegion.box.depthMm"
              @keydown="handleMobileNumberInputKeydown($event)"
              @input.stop="updateMobileThresholdDepth(selectedMobileThresholdRegion, $event)"
              @change.stop="updateMobileThresholdDepth(selectedMobileThresholdRegion, $event)"
              @blur.stop="updateMobileThresholdDepth(selectedMobileThresholdRegion, $event)"
            />
          </label>
        </template>
        <div v-else class="mobile-shell__segmentation-empty" data-testid="mobile-segmentation-threshold-empty">
          {{ isZh ? '绘制矩形区域后可调整阈值和深度' : 'Draw a region to adjust threshold and depth.' }}
        </div>
      </div>
      <div v-else class="mobile-shell__toolbar-row">
        <button
          v-for="tool in primaryMobileTools"
          :key="`primary-${tool.key}`"
          type="button"
          class="mobile-shell__tool"
          :class="{
            'mobile-shell__tool--active': isToolbarItemActive(tool),
            'mobile-shell__tool--panel-open': isToolbarItemPanelOpen(tool),
            'mobile-shell__tool--state-on': isToolbarItemStateOn(tool)
          }"
          :aria-expanded="tool.key === 'volumeOrientation' ? activeInlineToolPanel === 'volume-orientation' : undefined"
          :aria-pressed="tool.key === 'volumeRemoveBed' ? isToolbarItemStateOn(tool) : undefined"
          :disabled="isToolbarItemDisabled(tool)"
          :data-testid="`mobile-tool-${tool.key}`"
          @click="handleToolbarItem(tool)"
        >
          <AppIcon :name="tool.icon" :size="22" />
          <span>{{ tool.label }}</span>
        </button>
      </div>
      <div
        v-if="activeInlineToolPanel"
        class="mobile-shell__inline-tool-panel"
        :class="{ 'mobile-shell__inline-tool-panel--icon-only': isIconOnlyInlineToolPanel }"
        data-testid="mobile-inline-tool-panel"
        :inert="phaseLocked && activeInlineToolPanel !== 'playback'"
        @keydown.esc.stop.prevent="closeInlineToolPanel"
      >
        <button
          type="button"
          class="mobile-shell__submenu-back"
          :aria-label="isZh ? '返回一级菜单' : 'Back to tools'"
          data-testid="mobile-inline-tool-back"
          @click="closeInlineToolPanel"
        >
          <AppIcon name="chevron-left" :size="22" />
        </button>
        <div class="mobile-shell__inline-tool-header" aria-hidden="true">
          <strong>{{ isZh ? '配准' : 'REG' }}</strong>
          <span>{{ isZh ? 'PET 层' : 'PET layer' }}</span>
        </div>
        <div v-if="activeInlineToolPanel === 'playback'" class="mobile-shell__inline-playback" data-testid="mobile-inline-playback-panel">
          <button
            type="button"
            class="mobile-shell__inline-playback-toggle"
            data-testid="mobile-inline-playback-toggle"
            :disabled="!canPlayActive || fourDPlaybackStarting"
            :aria-label="activePlayLabel"
            @click="toggleActivePlayback"
          >
            <AppIcon :name="activePlayIcon" :size="16" />
            <span>{{ activePlayLabel }}</span>
          </button>
          <div class="mobile-shell__inline-fps-control" data-testid="mobile-inline-playback-fps-control">
            <div class="mobile-shell__inline-fps-label">
              <span>FPS</span>
              <strong>{{ activePlaybackFps }}</strong>
            </div>
            <input
              class="mobile-shell__inline-fps-slider"
              data-testid="mobile-inline-playback-fps-slider"
              type="range"
              min="0"
              :max="MOBILE_STACK_PLAYBACK_FPS_OPTIONS.length - 1"
              step="1"
              :value="activePlaybackFpsIndex"
              :disabled="!canPlayActive"
              @change="handlePlaybackFpsSliderInput"
              @input="handlePlaybackFpsSliderInput"
            />
          </div>
        </div>
        <div v-else class="mobile-shell__inline-tool-track">
          <button
            v-for="tool in activeInlineTools"
            :key="`inline-${tool.key}`"
            type="button"
            class="mobile-shell__inline-tool"
            :class="{
              'mobile-shell__inline-tool--active': tool.active,
              'mobile-shell__inline-tool--danger': tool.tone === 'danger',
              'mobile-shell__inline-tool--warm': tool.tone === 'warm',
              'mobile-shell__inline-tool--text-only': !tool.icon,
              'mobile-shell__inline-tool--icon-action': tool.iconOnly
            }"
            :disabled="volumeOffline || tool.disabled"
            :aria-label="tool.label"
            :aria-pressed="tool.orientationLabel ? tool.active : undefined"
            :title="tool.label"
            :data-testid="`mobile-tool-${tool.key}`"
            @click="tool.onClick"
          >
            <span v-if="tool.icon" class="mobile-shell__inline-tool-icon" aria-hidden="true">
              <AppIcon :name="tool.icon" :size="22" />
            </span>
            <span v-if="!tool.iconOnly" class="mobile-shell__inline-tool-label">
              <span v-if="tool.orientationLabel" class="mobile-shell__orientation-option-label">
                <span class="mobile-shell__orientation-option-initial">{{ tool.orientationLabel.initial }}</span>
                <span class="mobile-shell__orientation-option-suffix">{{ tool.orientationLabel.suffix }}</span>
                <span v-if="tool.orientationSecondaryLabel" class="mobile-shell__orientation-option-secondary">{{ tool.orientationSecondaryLabel }}</span>
              </span>
              <template v-else>{{ tool.label }}</template>
            </span>
          </button>
        </div>
        <div v-if="activeInlineToolPanel === 'volume-clip'" class="mobile-shell__inline-tool-footer" data-testid="mobile-volume-clip-footer">
          <button
            type="button"
            class="mobile-shell__inline-footer-action"
            data-testid="mobile-tool-volume-clip-reset"
            :disabled="volumeOffline"
            @click="resetMobileVolumeClip"
          >
            <AppIcon name="reset" :size="15" />
            <span>{{ isZh ? '重置裁剪' : 'Reset Clip' }}</span>
          </button>
        </div>
        <div v-if="activeInlineToolPanel === 'volume-orientation'" class="mobile-shell__inline-tool-footer" data-testid="mobile-volume-orientation-footer">
          <button
            type="button"
            class="mobile-shell__inline-footer-action"
            data-testid="mobile-tool-volume-orientation-reset"
            :disabled="volumeOffline"
            @click="applyVolumeOrientation(DEFAULT_VOLUME_ORIENTATION_FACE)"
          >
            <AppIcon name="reset" :size="15" />
            <span>{{ isZh ? '重置朝向' : 'Reset Orientation' }}</span>
          </button>
        </div>
      </div>
      <div v-else class="mobile-shell__toolbar-row">
        <button
          v-for="tool in visibleSecondaryMobileTools"
          :key="`secondary-${tool.key}`"
          type="button"
          class="mobile-shell__tool"
          :class="{
            'mobile-shell__tool--active': isToolbarItemActive(tool),
            'mobile-shell__tool--panel-open': isToolbarItemPanelOpen(tool),
            'mobile-shell__tool--state-on': isToolbarItemStateOn(tool)
          }"
          :aria-pressed="tool.key === 'volumeRemoveBed' ? isToolbarItemStateOn(tool) : undefined"
          :disabled="isToolbarItemDisabled(tool)"
          :data-testid="tool.key === 'more' ? 'mobile-more-button' : `mobile-tool-${tool.key}`"
          @click="handleToolbarItem(tool)"
        >
          <AppIcon :name="tool.icon" :size="22" />
          <span>{{ tool.label }}</span>
        </button>
      </div>
    </nav>
    <footer v-if="siteLabel && isWebPlatform && !hasLoadedSeries && !viewer.activeTab.value" class="mobile-shell__icp-footer" :inert="activeSheetKind ? true : undefined">
      <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">{{ siteLabel }}</a>
    </footer>

    <div v-if="activeSheetKind" class="mobile-shell__sheet-backdrop" @click.self="closeSheet">
      <section
        ref="sheet"
        role="dialog"
        aria-modal="true"
        tabindex="-1"
        @keydown.esc.stop.prevent="closeSheet"
        class="mobile-shell__sheet"
        :class="[
          `mobile-shell__sheet--${activeSheetKind}`,
          activeSheetPresentation ? `mobile-shell__sheet--presentation-${activeSheetPresentation}` : ''
        ]"
        :aria-label="sheetTitle"
      >
        <div class="mobile-shell__sheet-handle" aria-hidden="true"></div>
        <div class="mobile-shell__sheet-header">
          <div>
            <div class="mobile-shell__sheet-title">
              <AppIcon
                v-if="sheetTitleIcon"
                :name="sheetTitleIcon"
                :size="18"
                data-testid="mobile-sheet-title-icon"
              />
              <span>{{ sheetTitle }}</span>
            </div>
          </div>
          <MobileReadingStatus
            v-if="noticeInReader"
            :key="activeSheetKind"
            class="mobile-shell__sheet-status"
            :zh="isZh"
            :notice="viewer.statusToast.value"
            in-sheet
            @dismiss="viewer.dismissStatusToast"
          />
          <button v-if="showSheetTabBar && supportsProbe" type="button" class="mobile-shell__sheet-tab mobile-shell__probe-toggle"
            data-testid="mobile-tool-probe" :aria-pressed="probeActive" :disabled="!probeActive && !probeAvailable"
            @click="toggleProbe">
            <AppIcon name="crosshair" :size="15" />
            <span>{{ probeActive ? (isZh ? '退出取值' : 'End probe') : (isZh ? '取值' : 'Probe') }}</span>
          </button>
          <button type="button" class="mobile-shell__sheet-close" :aria-label="isZh ? '关闭' : 'Close'" @click="closeSheet">
            <AppIcon name="close" :size="18" />
          </button>
        </div>
        <div v-if="showSheetTabBar" class="mobile-shell__sheet-tabs" role="group" :aria-label="isZh ? '快捷工具' : 'Quick tools'">
          <button
            v-for="tab in mobileSheetTabs"
            :key="tab.key"
            type="button"
            class="mobile-shell__sheet-tab"
            :class="{ 'mobile-shell__sheet-tab--active': activeSheetKind === tab.key }"
            :aria-pressed="activeSheetKind === tab.key"
            :data-testid="`mobile-sheet-tab-${tab.key}`"
            @click="openMenuSheet(tab.key)"
          >
            <AppIcon :name="tab.icon" :size="15" />
            <span>{{ tab.label }}</span>
          </button>
        </div>
        <div
          class="mobile-shell__sheet-content"
          :class="{
            'mobile-shell__sheet-content--panel':
              activeSheetKind === 'window' ||
              activeSheetKind === 'color' ||
              activeSheetKind === 'transform' ||
              activeSheetKind === 'measure' ||
              activeSheetKind === 'annotate' ||
              activeSheetKind === 'segmentation' ||
              activeSheetKind === 'mpr'
          }"
        >
          <div v-if="volumeOffline && ['color', 'volumeParams', 'reset'].includes(activeSheetKind ?? '')"
            class="mobile-shell__empty-inline" role="status">{{ volumeOfflineMessage }}</div>
          <div v-else-if="activeSheetKind === 'history'" class="mobile-shell__history-panel">
            <div class="mobile-shell__favorite-summary" data-testid="mobile-history-summary">
              <span>{{ isZh ? '最近打开' : 'Recently Opened' }}</span>
              <strong>{{ mobileViewHistoryCount }}</strong>
            </div>
            <div v-if="!mobileViewHistoryItems.length" class="mobile-shell__empty-inline" data-testid="mobile-history-empty">
              {{ isZh ? '还没有打开过的视图' : 'No recently opened views yet' }}
            </div>
            <div v-else class="mobile-shell__action-list">
              <div
                v-for="item in mobileViewHistoryItems"
                :key="item.id"
                class="mobile-shell__history-row"
                data-testid="mobile-history-record"
              >
                <button
                  type="button"
                  class="mobile-shell__history-open"
                  :disabled="!item.openable"
                  data-testid="mobile-open-history-record"
                  @click="openMobileViewHistoryRecord(item)"
                >
                  <span class="mobile-shell__history-view">{{ item.viewLabel }}</span>
                  <span>
                    <strong>{{ item.title }}</strong>
                    <small>{{ item.detail }}</small>
                  </span>
                </button>
                <button
                  type="button"
                  class="mobile-shell__history-remove"
                  :aria-label="isZh ? '删除记录' : 'Remove history record'"
                  data-testid="mobile-remove-history-record"
                  @click="removeMobileViewHistoryRecord(item.id)"
                >
                  <AppIcon name="trash" :size="16" />
                </button>
              </div>
            </div>
          </div>

          <div v-else-if="activeSheetKind === 'series'" class="mobile-shell__series-list">
            <div
              v-for="series in mobileSeriesList"
              :key="series.seriesId"
              class="mobile-shell__series-row"
              :class="{ 'mobile-shell__series-row--active': isSeriesSelected(series.seriesId) }"
            >
              <button
                type="button"
                class="mobile-shell__series-selector"
                data-testid="mobile-series-selector"
                :aria-expanded="isSeriesSelected(series.seriesId)"
                @click="toggleSeriesActions(series.seriesId)"
              >
                <span class="mobile-shell__series-modality">{{ series.modality || 'DICOM' }}</span>
                <span class="mobile-shell__series-body">
                  <span class="mobile-shell__series-title">{{ mobileSeriesTitles.get(series.seriesId) }}</span>
                  <span class="mobile-shell__series-meta">{{ formatSeriesMeta(series) }}</span>
                </span>
                <AppIcon class="mobile-shell__series-chevron" name="chevron-down" :size="18" aria-hidden="true" />
              </button>
              <span v-if="isSeriesSelected(series.seriesId)" class="mobile-shell__series-actions">
                <button
                  v-if="canOpenTag && resolveInitialSeriesViewType(series) === 'Tag'"
                  type="button"
                  class="mobile-shell__series-view-button"
                  data-testid="mobile-series-open-tag"
                  @click="openSeriesTag(series.seriesId)"
                >DICOM Tag</button>
                <button
                  v-if="!isPetSeries(series) && isSeriesActionSupported(series, 'Stack')"
                  type="button"
                  class="mobile-shell__series-view-button"
                  :class="{ 'mobile-shell__series-view-button--active': isSeriesViewActive(series.seriesId, 'Stack') }"
                  data-testid="mobile-open-stack"
                  :data-active="isSeriesViewActive(series.seriesId, 'Stack')"
                  @click="openSeriesStack(series.seriesId)"
                >
                  2D
                </button>
                <button
                  v-if="isSeriesActionSupported(series, 'PET')"
                  type="button"
                  class="mobile-shell__series-view-button"
                  :class="{ 'mobile-shell__series-view-button--active': isSeriesViewActive(series.seriesId, 'PET') }"
                  data-testid="mobile-open-pet"
                  :data-active="isSeriesViewActive(series.seriesId, 'PET')"
                  @click="openSeriesPet(series.seriesId)"
                >
                  2D
                </button>
                <button
                  v-if="canStartCompareFromSeries(series)"
                  type="button"
                  class="mobile-shell__series-view-button"
                  :class="{ 'mobile-shell__series-view-button--active': isSeriesCompareActive(series.seriesId) }"
                  data-testid="mobile-open-compare"
                  :data-active="isSeriesCompareActive(series.seriesId)"
                  @click="openComparePicker(series.seriesId)"
                >
                  {{ isZh ? '对比' : 'Compare' }}
                </button>
                <button
                  v-if="canOpenFusionFromSeries(series)"
                  type="button"
                  class="mobile-shell__series-view-button"
                  :class="{ 'mobile-shell__series-view-button--active': isFusionSeriesActive(series.seriesId) }"
                  data-testid="mobile-open-petct-fusion"
                  :data-active="isFusionSeriesActive(series.seriesId)"
                  @click="openFusionForSeries(series.seriesId)"
                >
                  PET/CT
                </button>
                <button
                  v-if="isSeriesActionSupported(series, 'MPR')"
                  type="button"
                  class="mobile-shell__series-view-button"
                  :class="{ 'mobile-shell__series-view-button--active': isSeriesViewActive(series.seriesId, 'MPR') }"
                  data-testid="mobile-open-mpr"
                  :data-active="isSeriesViewActive(series.seriesId, 'MPR')"
                  @click="openSeriesMpr(series.seriesId)"
                >
                  MPR
                </button>
                <button
                  v-if="isSeriesActionSupported(series, '3D')"
                  type="button"
                  class="mobile-shell__series-view-button"
                  :class="{ 'mobile-shell__series-view-button--active': isSeriesViewActive(series.seriesId, '3D') }"
                  data-testid="mobile-open-3d"
                  :data-active="isSeriesViewActive(series.seriesId, '3D')"
                  @click="openSeriesVolume(series.seriesId)"
                >
                  3D
                </button>
                <button
                  v-if="isSeriesActionSupported(series, '4D')"
                  type="button"
                  class="mobile-shell__series-view-button"
                  :class="{ 'mobile-shell__series-view-button--active': isSeriesViewActive(series.seriesId, '4D') }"
                  data-testid="mobile-open-4d"
                  :data-active="isSeriesViewActive(series.seriesId, '4D')"
                  @click="openSeriesFourD(series.seriesId)"
                >
                  4D
                </button>
                <span v-if="phaseSourceWarning" class="mobile-shell__phase-warning" data-testid="mobile-4d-conflict">
                  {{ phaseSourceWarning }}
                </span>
              </span>
            </div>
          </div>

          <div v-else-if="activeSheetKind === 'favorites'" class="mobile-shell__favorite-panel">
            <div class="mobile-shell__favorite-summary" data-testid="mobile-favorites-summary">
              <span>{{ isZh ? '关键切片' : 'Key Slices' }}</span>
              <strong>{{ favoriteSliceCount }}</strong>
            </div>
            <div v-if="hasLegacyFavorites" class="mobile-shell__empty-inline" data-testid="mobile-favorites-legacy" role="status">
              {{ isZh ? '旧标记缺少原片版本，已保留但不能定位。请核对原片后重新标记。' : 'Older bookmarks have no source version. They are kept but cannot be opened. Check the original images before marking them again.' }}
            </div>
            <div v-if="!favoriteSliceItems.length && !hasLegacyFavorites" class="mobile-shell__empty-inline" data-testid="mobile-favorites-empty">
              {{ isZh ? '还没有关键切片' : 'No key slices yet' }}
            </div>
            <div v-if="favoriteSliceItems.length" class="mobile-shell__action-list">
              <div
                v-for="item in favoriteSliceItems"
                :key="`${item.sourceKey}-${item.sliceIndex}`"
                class="mobile-shell__favorite-row"
                data-testid="mobile-favorite-slice"
              >
                <button
                  type="button"
                  class="mobile-shell__favorite-open"
                  :disabled="!canOpenFavoriteSlice(item)"
                  data-testid="mobile-open-favorite-slice"
                  @click="openFavoriteSlice(item)"
                >
                  <AppIcon name="star" :size="18" />
                  <span>
                    <strong>{{ getFavoriteSliceTitle(item) }}</strong>
                    <small>{{ getFavoriteSliceMeta(item) }}</small>
                    <small v-if="item.label" class="mobile-shell__favorite-label">{{ item.label }}</small>
                  </span>
                </button>
                <button
                  type="button"
                  class="mobile-shell__favorite-remove"
                  :aria-label="isZh ? '移除关键切片' : 'Remove key slice'"
                  data-testid="mobile-remove-favorite-slice"
                  @click="removeFavoriteSlice(item)"
                >
                  <AppIcon name="trash" :size="16" />
                </button>
              </div>
            </div>
          </div>

          <div v-else-if="activeSheetKind === 'window' && standalonePet" class="mobile-shell__sheet-panel mobile-shell__window-panel">
            <div class="mobile-shell__sheet-scroll">
              <PetIntensityRange
                v-if="standalonePet.petInfo?.supportsPetWindowCheck"
                :owner="JSON.stringify([standalonePet.key, standalonePet.seriesId, standalonePet.viewId, standalonePet.viewportViewIds, standalonePet.petFrameVersion])"
                :info="standalonePet.petInfo"
                :busy="!!standalonePet.pendingMprPetUnit"
                :presentation="petRangeState"
                :zh="isZh"
                mobile
                @select="selectPetRange"
              />
              <p v-else role="status">{{ isZh
                ? '当前服务未提供 PET 范围校验。请使用调窗手势调节上限。'
                : 'PET range checks are unavailable. Use the window gesture to adjust the upper limit.' }}</p>
            </div>
          </div>
          <div v-else-if="activeSheetKind === 'window'" class="mobile-shell__sheet-panel mobile-shell__window-panel">
            <div class="mobile-shell__sheet-scroll">
              <section v-if="!isActiveMr" class="mobile-shell__window-section">
              <div class="mobile-shell__window-subhead">{{ isZh ? '系统预设' : 'System Presets' }}</div>
              <div class="mobile-shell__action-list mobile-shell__window-system-list" role="radiogroup" :aria-label="isZh ? '系统预设' : 'System Presets'">
                <button
                  v-for="preset in systemWindowPresets"
                  :key="preset.id"
                  type="button"
                  class="mobile-shell__action-row"
                  :class="{ 'mobile-shell__action-row--active': checkedWindowPreset === preset.id }"
                  role="radio"
                  :aria-checked="checkedWindowPreset === preset.id"
                  data-testid="mobile-window-preset"
                  @click="applyWindowPreset(preset)"
                >
                  <span class="mobile-shell__swatch" :style="{ background: preset.accent }" aria-hidden="true"></span>
                  <span>
                    <strong>{{ getWindowPresetLabel(preset) }}</strong>
                    <small><span>WW {{ formatWindowNumber(preset.ww) }}</span> / <span>WL {{ formatWindowNumber(preset.wl) }}</span></small>
                  </span>
                  <AppIcon v-if="checkedWindowPreset === preset.id" name="check" :size="16" class="mobile-shell__choice-check" />
                </button>
              </div>
              </section>

              <section class="mobile-shell__window-section">
              <div class="mobile-shell__window-subhead-row">
                <span class="mobile-shell__window-subhead">{{ isZh ? '我的预设' : 'My Presets' }}</span>
                <span class="mobile-shell__window-limit">{{ customPresetLimitLabel }}</span>
              </div>
              <div class="mobile-shell__window-actions">
                <button
                  type="button"
                  class="mobile-shell__window-action"
                  :disabled="!displayCustomWindowPresets.length"
                  data-testid="mobile-window-select-all"
                  @click="toggleAllCustomPresetSelection"
                >
                  {{ areAllCustomPresetsSelected ? (isZh ? '取消全选' : 'Clear') : (isZh ? '全选' : 'Select All') }}
                </button>
                <button
                  type="button"
                  class="mobile-shell__window-action"
                  :disabled="!hasSelectedCustomPresets"
                  data-testid="mobile-window-remove-selected"
                  @click="handleRemoveSelectedCustomWindowPresets"
                >
                  {{ isZh ? '删除选中' : 'Remove Selected' }}
                </button>
              </div>
              <div v-if="displayCustomWindowPresets.length" class="mobile-shell__action-list">
                <div
                  v-for="preset in displayCustomWindowPresets"
                  :key="preset.id"
                  class="mobile-shell__custom-preset-row"
                  :class="{
                    'mobile-shell__custom-preset-row--active': checkedWindowPreset === preset.id,
                    'mobile-shell__custom-preset-row--selected': selectedCustomPresetIdSet.has(preset.id)
                  }"
                >
                  <button
                    type="button"
                    class="mobile-shell__custom-preset-check"
                    role="checkbox"
                    :aria-label="getWindowPresetLabel(preset)"
                    :aria-checked="selectedCustomPresetIdSet.has(preset.id)"
                    data-testid="mobile-window-custom-select"
                    @click.stop="toggleCustomPresetSelection(preset.id)"
                  >
                    <AppIcon v-if="selectedCustomPresetIdSet.has(preset.id)" name="check" :size="14" />
                  </button>
                  <button
                    type="button"
                    class="mobile-shell__custom-preset-main"
                    :disabled="!hasValidWindow(preset)"
                    :aria-pressed="checkedWindowPreset === preset.id"
                    data-testid="mobile-window-custom-preset"
                    @click="applyWindowPreset(preset)"
                  >
                    <span class="mobile-shell__swatch" :style="{ background: preset.accent }" aria-hidden="true"></span>
                    <span>
                      <strong>{{ getWindowPresetLabel(preset) }}</strong>
                      <small>{{ formatWindowPresetDetail(preset) }}</small>
                    </span>
                  </button>
                </div>
              </div>
              <div v-else class="mobile-shell__empty-inline" data-testid="mobile-window-custom-empty">
                {{ isZh ? '还没有自定义窗模版' : 'No custom window templates yet' }}
              </div>
              </section>
            </div>
            <div class="mobile-shell__sheet-footer-actions" data-testid="mobile-sheet-footer-actions">
              <button
                type="button"
                class="mobile-shell__footer-action mobile-shell__footer-action--primary"
                :disabled="!canAddCustomWindowPreset"
                data-testid="mobile-window-add-custom"
                @click="openCustomWindowPresetDialog"
              >
                <AppIcon name="plus" :size="20" />
                <span>
                  <strong>{{ isZh ? '添加窗模板' : 'Add Template' }}</strong>
                  <small>{{ customPresetLimitLabel }}</small>
                </span>
              </button>
              <button
                type="button"
                class="mobile-shell__footer-action"
                data-testid="mobile-window-reset"
                @click="applyResetOption('window:reset', { keepSheetOpen: true })"
              >
                <AppIcon name="reset" :size="20" />
                <span>
                  <strong>{{ isZh ? '\u91cd\u7f6e\u7a97\u503c' : 'Reset Window' }}</strong>
                </span>
              </button>
            </div>
          </div>

          <div v-else-if="activeSheetKind === 'display'" class="mobile-shell__action-list">
            <button v-if="standalonePet?.petInfo?.supportsPetWindowCheck" type="button"
              class="mobile-shell__action-row" data-testid="mobile-display-pet-range" @click="openSheet('window')">
              <AppIcon name="window" :size="20" />
              <span>
                <strong>{{ isZh ? 'PET 强度范围' : 'PET range' }}</strong>
                <small>{{ standalonePet.petInfo.petUnitLabel || standalonePet.petInfo.petUnit }}</small>
              </span>
              <AppIcon name="chevron-right" :size="16" />
            </button>
            <button
              v-for="option in displayOverlayOptions"
              :key="option.key"
              type="button"
              role="switch"
              :aria-checked="option.enabled"
              class="mobile-shell__display-row"
              :data-testid="`mobile-display-${option.key}`"
              @click="toggleDisplayOverlay(option.key)"
            >
              <span class="mobile-shell__display-leading">
                <AppIcon :name="option.icon" :size="20" />
                <span>{{ option.label }}</span>
              </span>
              <span class="mobile-shell__switch" :class="{ 'mobile-shell__switch--on': option.enabled }" aria-hidden="true">
                <span></span>
              </span>
            </button>
          </div>

          <template v-else-if="activeSheetKind === 'fusionPet' && activeFusionTab">
            <MobileFusionPetDisplay
              v-if="currentConnectionState === 'connected'"
              :key="historyBinding(activeFusionTab.seriesId, activeFusionTab.fusionSeriesIds?.petSeriesId)"
              :tab="activeFusionTab"
              :is-zh="isZh"
              @action="handleToolbarViewAction"
            />
            <p v-else data-testid="mobile-pet-offline" role="status">
              {{ isZh ? '请在重新连接后核对 PET 显示设置。' : 'Check PET display settings after reconnecting.' }}
            </p>
          </template>
          <div v-else-if="activeSheetKind === 'color'" class="mobile-shell__sheet-panel">
            <div
              v-if="activeFusionTab"
              class="mobile-shell__plane-grid mobile-shell__fusion-color-targets"
              role="group"
              :aria-label="isZh ? '伪彩应用窗格' : 'Color target'"
            >
              <button
                v-for="target in fusionColorTargets"
                :key="target.key"
                type="button"
                :class="{ active: fusionColorTarget === target.key }"
                :aria-pressed="fusionColorTarget === target.key"
                :disabled="!activeFusionTab.fusionViewIds?.[target.key]"
                :data-testid="`mobile-fusion-color-${target.key}`"
                @click="fusionColorTarget = target.key"
              >{{ target.label }}</button>
            </div>
            <div class="mobile-shell__sheet-scroll mobile-shell__action-list">
              <template v-if="activeFusionTab">
                <button
                  v-for="preset in PSEUDOCOLOR_PRESET_OPTIONS"
                  :key="`${fusionColorTarget}:${preset.key}`"
                  type="button"
                  :disabled="currentConnectionState !== 'connected' || !activeFusionTab.fusionViewIds?.[fusionColorTarget]"
                  class="mobile-shell__action-row mobile-shell__action-row--pseudocolor"
                  :class="{ 'mobile-shell__action-row--active': activeFusionPseudocolorKey === preset.key }"
                  role="radio"
                  :aria-checked="activeFusionPseudocolorKey === preset.key"
                  data-testid="mobile-fusion-pseudocolor"
                  @click="applyFusionPseudocolor(preset.key)"
                >
                  <span
                    class="mobile-shell__swatch"
                    :style="{ '--mobile-pseudocolor-gradient': getPseudocolorGradient(preset.key) }"
                    aria-hidden="true"
                  ></span>
                  <span><strong>{{ preset.label }}</strong></span>
                  <AppIcon v-if="activeFusionPseudocolorKey === preset.key" name="check" :size="16" class="mobile-shell__choice-check" />
                </button>
                <button
                  type="button"
                  class="mobile-shell__action-row"
                  data-testid="mobile-fusion-open-pet-display"
                  @click="openMenuSheet('fusionPet')"
                >
                  <AppIcon name="window" :size="20" />
                  <span>
                    <strong>{{ isZh ? 'PET 显示' : 'PET display' }}</strong>
                    <small>{{ isZh ? '选择单位、调整显示上限或重置 PET 显示' : 'Set units, adjust the upper limit or reset the PET display' }}</small>
                  </span>
                </button>
              </template>
              <template v-else-if="activeVolumeTab">
                <div v-if="isActiveMr" class="mobile-shell__action-group-label" role="status" data-testid="mobile-volume-projection">
                  {{ mrProjectionLabel }}
                </div>
                <button
                  v-for="option in activeMobileRenderModes"
                  :key="option.value"
                  type="button"
                  class="mobile-shell__action-row"
                  :class="{ 'mobile-shell__action-row--active': activeVolumeRenderModeValue === option.value }"
                  role="radio"
                  :aria-checked="activeVolumeRenderModeValue === option.value"
                  data-testid="mobile-volume-render-mode"
                  @click="applyVolumeRenderMode(option.value)"
                >
                  <AppIcon :name="option.icon" :size="20" />
                  <span>
                    <strong>{{ option.label }}</strong>
                    <small>{{ option.detail }}</small>
                  </span>
                  <AppIcon v-if="activeVolumeRenderModeValue === option.value" name="check" :size="16" class="mobile-shell__choice-check" />
                </button>
                <template
                  v-for="(option, optionIndex) in activeMobileVolumePresetOptions"
                  :key="option.value"
                >
                  <div
                    v-if="shouldShowMobileVolumePresetGroupLabel(option, optionIndex)"
                    class="mobile-shell__action-group-label"
                    data-testid="mobile-volume-preset-group"
                  >
                    {{ option.group }}
                  </div>
                  <button
                    type="button"
                    class="mobile-shell__action-row"
                    :class="{ 'mobile-shell__action-row--active': (option.value.startsWith('surfacePreset:') ? activeSurfacePresetValue : activeVolumePresetValue) === option.value }"
                    role="radio"
                    :aria-checked="(option.value.startsWith('surfacePreset:') ? activeSurfacePresetValue : activeVolumePresetValue) === option.value"
                    data-testid="mobile-volume-preset"
                    @click="option.value.startsWith('surfacePreset:') ? applySurfacePreset(option.value) : applyVolumePreset(option.value)"
                  >
                    <AppIcon :name="option.icon" :size="20" />
                    <span><strong>{{ option.label }}</strong></span>
                    <AppIcon
                      v-if="(option.value.startsWith('surfacePreset:') ? activeSurfacePresetValue : activeVolumePresetValue) === option.value"
                      name="check"
                      :size="16"
                      class="mobile-shell__choice-check"
                    />
                  </button>
                </template>
              </template>
              <template v-else>
                <button
                  v-for="preset in PSEUDOCOLOR_PRESET_OPTIONS"
                  :key="preset.key"
                  type="button"
                  class="mobile-shell__action-row mobile-shell__action-row--pseudocolor"
                  :class="{ 'mobile-shell__action-row--active': activeMobilePseudocolorKey === preset.key }"
                  role="radio"
                  :aria-checked="activeMobilePseudocolorKey === preset.key"
                  data-testid="mobile-pseudocolor"
                  @click="applyPseudocolor(`pseudocolor:${preset.key}`)"
                >
                  <span
                    class="mobile-shell__swatch"
                    :style="{ '--mobile-pseudocolor-gradient': getPseudocolorGradient(preset.key) }"
                    aria-hidden="true"
                  ></span>
                  <span><strong>{{ preset.label }}</strong></span>
                  <AppIcon v-if="activeMobilePseudocolorKey === preset.key" name="check" :size="16" class="mobile-shell__choice-check" />
                </button>
              </template>
            </div>
            <div v-if="!activeVolumeTab && !activeFusionTab" class="mobile-shell__sheet-footer-actions" data-testid="mobile-sheet-footer-actions">
              <button
                type="button"
                class="mobile-shell__footer-action"
                data-testid="mobile-pseudocolor-reset"
                @click="resetPseudocolorToDefault"
              >
                <AppIcon name="reset" :size="20" />
                <span>
                  <strong>{{ isZh ? '\u91cd\u7f6e\u4f2a\u5f69' : 'Reset Pseudocolor' }}</strong>
                  <small>{{ isZh ? '\u6062\u590d\u5230\u8bbe\u7f6e\u4e2d\u7684\u9ed8\u8ba4\u4f2a\u5f69' : 'Restore the default pseudocolor from settings.' }}</small>
                </span>
              </button>
            </div>
          </div>

          <div v-else-if="activeSheetKind === 'transform'" class="mobile-shell__sheet-panel">
            <div class="mobile-shell__sheet-scroll mobile-shell__action-list">
              <button
                v-for="option in TRANSFORM_OPTIONS"
                :key="option.value"
                type="button"
                class="mobile-shell__action-row"
                data-testid="mobile-transform"
                @click="applyTransform(option.value)"
              >
                <AppIcon :name="option.icon" :size="20" />
                <span><strong>{{ isZh ? option.zh : option.en }}</strong></span>
              </button>
            </div>
            <div class="mobile-shell__sheet-footer-actions" data-testid="mobile-sheet-footer-actions">
              <button
                type="button"
                class="mobile-shell__footer-action"
                data-testid="mobile-transform-reset"
                @click="applyResetOption('transform:reset', { keepSheetOpen: true })"
              >
                <AppIcon name="reset" :size="20" />
                <span>
                  <strong>{{ isZh ? '\u91cd\u7f6e\u53d8\u6362' : 'Reset Transform' }}</strong>
                  <small>{{ isZh ? '\u6062\u590d\u5f53\u524d\u89c6\u56fe\u5e73\u79fb\u3001\u7f29\u653e\u3001\u65cb\u8f6c\u548c\u955c\u50cf' : 'Restore pan, zoom, rotation, and flips.' }}</small>
                </span>
              </button>
            </div>
          </div>

          <div v-else-if="activeSheetKind === 'playback'" class="mobile-shell__action-list">
            <button type="button" class="mobile-shell__action-row" data-testid="mobile-playback-toggle" :disabled="!canPlayActive" @click="toggleActivePlayback">
              <AppIcon :name="activeFourDTab ? (isPlayingFourD ? 'pause' : 'play') : (isPlayingActiveSlicePlayback ? 'pause' : 'play')" :size="20" />
              <span><strong>{{ isPlayingActiveSlicePlayback || isPlayingFourD ? (isZh ? '暂停播放' : 'Pause') : (isZh ? '开始播放' : 'Play') }}</strong></span>
            </button>
            <div class="mobile-shell__fps-control" data-testid="mobile-playback-fps-control">
              <div class="mobile-shell__fps-copy">
                <span>{{ isZh ? '播放速度' : 'Speed' }}</span>
                <strong>{{ activePlaybackFpsLabel }}</strong>
              </div>
              <input
                class="mobile-shell__fps-range"
                data-testid="mobile-playback-fps-slider"
                type="range"
                min="0"
                :max="MOBILE_STACK_PLAYBACK_FPS_OPTIONS.length - 1"
                step="1"
                :value="activePlaybackFpsIndex"
                :disabled="!canPlayActive"
                @change="handlePlaybackFpsSliderInput"
                @input="handlePlaybackFpsSliderInput"
              />
              <div class="mobile-shell__fps-ticks" aria-hidden="true">
                <span v-for="fps in MOBILE_STACK_PLAYBACK_FPS_OPTIONS" :key="fps">{{ fps }}</span>
              </div>
            </div>
          </div>

          <div v-else-if="activeSheetKind === 'compare'" class="mobile-shell__action-list">
            <template v-if="activeCompareTab">
              <button
                v-for="option in compareSyncOptions"
                :key="option.key"
                type="button"
                class="mobile-shell__display-row"
                data-testid="mobile-compare-sync"
                role="switch"
                :aria-checked="option.enabled"
                @click="toggleCompareSync(option.key)"
              >
                <span class="mobile-shell__display-leading">
                  <AppIcon :name="option.icon" :size="20" />
                  <span>
                    <strong>{{ option.label }}</strong>
                    <small>{{ option.description }}</small>
                  </span>
                </span>
                <span class="mobile-shell__switch" :class="{ 'mobile-shell__switch--on': option.enabled }" aria-hidden="true">
                  <span></span>
                </span>
              </button>
            </template>
            <template v-else>
              <div v-if="compareSourceSeries" class="mobile-shell__compare-source">
                <span>{{ isZh ? '源序列' : 'Source' }}</span>
                <strong>{{ mobileSeriesTitles.get(compareSourceSeries.seriesId) }}</strong>
              </div>
              <button
                v-for="series in compareCandidateSeries"
                :key="series.seriesId"
                type="button"
                class="mobile-shell__action-row"
                data-testid="mobile-compare-target"
                @click="openSeriesCompareTo(series.seriesId)"
              >
                <span class="mobile-shell__series-modality">{{ series.modality || 'DICOM' }}</span>
                <span>
                  <strong>{{ mobileSeriesTitles.get(series.seriesId) }}</strong>
                  <small>{{ formatSeriesMeta(series) }}</small>
                </span>
              </button>
              <div v-if="!compareCandidateSeries.length" class="mobile-shell__empty-inline" data-testid="mobile-compare-empty">
                {{ isZh ? '没有可用于对比的其它影像序列' : 'No other image series can be compared.' }}
              </div>
            </template>
          </div>

          <div v-else-if="activeSheetKind === 'fusion'" class="mobile-shell__action-list">
            <template v-if="fusionSourceSeries">
              <div class="mobile-shell__compare-source">
                <span>{{ isZh ? '融合源序列' : 'Fusion source' }}</span>
                <strong>{{ mobileSeriesTitles.get(fusionSourceSeries.seriesId) }}</strong>
              </div>
              <button
                v-for="series in fusionCandidateSeries"
                :key="series.seriesId"
                type="button"
                class="mobile-shell__action-row"
                data-testid="mobile-fusion-target"
                @click="openMobilePetCtFusion(fusionSourceSeries.seriesId, series.seriesId)"
              >
                <span class="mobile-shell__series-modality">{{ series.modality || 'DICOM' }}</span>
                <span>
                  <strong>{{ mobileSeriesTitles.get(series.seriesId) }}</strong>
                  <small>{{ formatSeriesMeta(series) }}</small>
                </span>
              </button>
              <div v-if="!fusionCandidateSeries.length" class="mobile-shell__empty-inline" data-testid="mobile-fusion-empty">
                {{ isZh ? '没有可融合的 CT/PET 配对序列' : 'No CT/PET fusion pair is available.' }}
              </div>
            </template>
            <template v-else>
              <button
                type="button"
                class="mobile-shell__display-row"
                data-testid="mobile-fusion-registration-toggle"
                :disabled="!activeFusionTab || fusionReconnecting"
                @click="toggleFusionManualRegistration"
              >
                <span class="mobile-shell__display-leading">
                  <AppIcon name="crosshair" :size="20" />
                  <span>
                    <strong>{{ isZh ? '手动配准' : 'Manual registration' }}</strong>
                    <small>{{ isZh ? '开启后在融合窗格中拖动 PET 层' : 'Drag the PET layer in the fusion pane' }}</small>
                  </span>
                </span>
                <span class="mobile-shell__switch" :class="{ 'mobile-shell__switch--on': activeFusionTab?.fusionManualRegistration === true }" aria-hidden="true">
                  <span></span>
                </span>
              </button>
              <div class="mobile-shell__plane-grid">
                <button
                  type="button"
                  :class="{ active: mobileFusionRegistrationMode === 'translate' }"
                  data-testid="mobile-fusion-registration-translate"
                  :disabled="!activeFusionTab || fusionReconnecting"
                  @click="setFusionRegistrationMode('translate')"
                >
                  <strong>{{ isZh ? '平移 PET' : 'Translate PET' }}</strong>
                  <small>{{ isZh ? '单指拖动' : 'One-finger drag' }}</small>
                </button>
                <button
                  type="button"
                  :class="{ active: mobileFusionRegistrationMode === 'rotate' }"
                  data-testid="mobile-fusion-registration-rotate"
                  :disabled="!activeFusionTab || fusionReconnecting"
                  @click="setFusionRegistrationMode('rotate')"
                >
                  <strong>{{ isZh ? '旋转 PET' : 'Rotate PET' }}</strong>
                  <small>{{ isZh ? '围绕窗格中心旋转' : 'Rotate around pane center' }}</small>
                </button>
              </div>
              <button type="button" class="mobile-shell__action-row" data-testid="mobile-fusion-registration-reset" :disabled="!activeFusionTab || fusionReconnecting" @click="resetFusionRegistration">
                <AppIcon name="reset" :size="20" />
                <span><strong>{{ isZh ? '\u91cd\u7f6e\u914d\u51c6' : 'Reset registration' }}</strong></span>
              </button>
              <button type="button" class="mobile-shell__action-row" data-testid="mobile-fusion-registration-save" :disabled="!activeFusionTab || fusionReconnecting" @click="saveFusionRegistration">
                <AppIcon name="save" :size="20" />
                <span><strong>{{ isZh ? '保存到当前会话' : 'Save in session' }}</strong></span>
              </button>
            </template>
          </div>

          <div v-else-if="activeSheetKind === 'mpr'" class="mobile-shell__sheet-panel">
            <div class="mobile-shell__sheet-scroll mobile-shell__action-list">
              <div v-if="activeSheetPresentation !== 'focused'" class="mobile-shell__plane-grid">
                <button
                  v-for="viewport in MPR_VIEWPORT_OPTIONS"
                  :key="viewport.key"
                  type="button"
                  :class="{ active: activeMprViewportKey === viewport.key }"
                  data-testid="mobile-mpr-sheet-plane"
                  @click="selectMprViewport(viewport.key)"
                >
                  <strong>{{ viewport.label }}</strong>
                  <small>{{ viewport.desc }}</small>
                </button>
              </div>
              <section v-if="canProjectMpr && activeMprTab" class="mobile-shell__projection" data-testid="mobile-mpr-projection-settings">
                <h3>{{ isZh ? '最大强度投影' : 'Maximum intensity projection' }}</h3>
                <div class="mobile-shell__slab-options" role="group" :aria-label="isZh ? '三平面厚度' : 'Slab thickness for all planes'">
                  <button
                    v-for="mm in [0, ...MPR_SLAB_MM]"
                    :key="mm"
                    type="button"
                    :data-testid="`mobile-mpr-slab-${mm}`"
                    :aria-pressed="isPresentedSlab(mm)"
                    :disabled="['disconnected', 'reconnecting'].includes(currentConnectionState)"
                    @click="setMprSlab(mm)"
                  >{{ mm ? `${mm} mm` : isZh ? '单层' : 'Slice' }}</button>
                </div>
                <p>{{ isZh ? '三个平面一起切换。厚层显示范围内的最大值，定位时可切回单层。' :
                  'Applies to all three planes. MIP shows the highest value through the slab. Switch to Slice to check its location.' }}</p>
                <p v-if="pendingSlab != null" role="status">{{ slabDelayed
                  ? isZh ? '画面尚未确认，请重试。' : 'The new image has not arrived. Try again.'
                  : isZh ? '等待新画面…' : 'Waiting for the new image…' }}</p>
              </section>
            </div>
            <div v-if="activeSheetPresentation !== 'focused'" class="mobile-shell__sheet-footer-actions" data-testid="mobile-sheet-footer-actions">
              <button
                type="button"
                class="mobile-shell__footer-action"
                data-testid="mobile-mpr-reset"
                @click="handleResetView({ keepSheetOpen: true })"
              >
                <AppIcon name="reset" :size="20" />
                <span><strong>{{ isZh ? '\u91cd\u7f6e\u5f53\u524d\u5e73\u9762' : 'Reset Plane' }}</strong></span>
              </button>
            </div>
          </div>

          <div v-else-if="activeSheetKind === 'segmentation'" class="mobile-shell__segmentation-panel">
            <MprSegmentationPanel
              v-if="activeMprTab && segmentationSource"
              :key="activeMprTab.key"
              embedded
              mobile
              :config="activeMprSegmentationConfig"
              :delivery="activeMprTab.mprSegmentationDelivery"
              :previewing="activeMprTab.mprSegmentationPreviewRevision === activeMprSegmentationConfig.clientRevision"
              :viewport-planes="activeMprTab.viewportPlanes"
              :is-processing="isMprSegmentationProcessing"
              :series-id="activeMprTab.seriesId"
              :tab-key="activeMprTab.key"
              :viewport-view-ids="activeMprTab.viewportViewIds"
              :series-label="activeMprTab.title"
              :pet-info="activeMprTab.petInfo ?? null"
              @close="closeSheet"
              @config-change="handleMprSegmentationConfigChange"
              @mode-change="handleMprSegmentationModeChange"
              @automatic="openLocalAi()"
            />
            <div v-else class="mobile-shell__empty-inline">
              {{ isZh ? '请先打开 MPR 视图。' : 'Open an MPR view first.' }}
            </div>
            <template v-if="segmentationSource === 'CT'">
              <button type="button" data-testid="mobile-batch" :disabled="!ctAiEnabled" @click="openLocalAi(true)">
                <AppIcon name="segmentation" :size="18" />{{ isZh ? '病灶批量分析' : 'Batch lesion analysis' }}
              </button>
              <button v-if="localAiDialog?.reportAvailable" type="button" data-testid="mobile-renal-report" @click="closeSheet(); localAiDialog.openReport()">
                {{ isZh ? '肾囊肿报告' : 'Renal cyst report' }}
              </button>
              <OrganMaskPanel />
              <button v-if="renalFiles?.available" type="button" data-testid="mobile-renal-files" @click="closeSheet(); renalFiles.show()">
                <AppIcon name="import" :size="18"/>{{ isZh ? '肾囊肿复核文件' : 'Renal review files' }}
              </button>
            </template>
          </div>

          <div v-else-if="activeSheetKind === 'measure'" class="mobile-shell__sheet-panel">
            <div class="mobile-shell__sheet-scroll mobile-shell__action-list">
              <button
                v-for="tool in activeMobileMeasurementTools"
                :key="tool.toolType"
                type="button"
                class="mobile-shell__action-row"
                :class="{ 'mobile-shell__action-row--active': viewer.activeOperation.value === `measure:${tool.toolType}` }"
                :data-testid="`mobile-measure-${tool.toolType}`"
                @click="setActiveMeasurementTool(tool.toolType)"
              >
                <AppIcon :name="tool.icon" :size="20" />
                <span>
                  <strong>{{ isZh ? tool.zh : tool.en }}</strong>
                  <small>{{ isZh ? tool.hintZh : tool.hintEn }}</small>
                </span>
              </button>
            </div>
            <div class="mobile-shell__sheet-footer-actions" data-testid="mobile-sheet-footer-actions">
              <button
                type="button"
                class="mobile-shell__footer-action mobile-shell__footer-action--danger"
                data-testid="mobile-measure-clear"
                @click="applyResetOption('reset:measurements', { keepSheetOpen: true })"
              >
                <AppIcon name="reset" :size="20" />
                <span>
                  <strong>{{ isZh ? '\u6e05\u9664\u6d4b\u91cf' : 'Clear Measurements' }}</strong>
                  <small>{{ isZh ? '\u79fb\u9664\u5f53\u524d\u89c6\u56fe\u4e2d\u7684\u5168\u90e8\u6d4b\u91cf' : 'Remove all measurements in the current view.' }}</small>
                </span>
              </button>
            </div>
          </div>

          <div v-else-if="activeSheetKind === 'annotate'" class="mobile-shell__sheet-panel">
            <div class="mobile-shell__sheet-scroll mobile-shell__action-list">
            <button
              type="button"
              class="mobile-shell__action-row"
              :class="{ 'mobile-shell__action-row--active': viewer.activeOperation.value === `${STACK_OPERATION_PREFIX}annotate:arrow` }"
              data-testid="mobile-annotate-arrow"
              @click="setActiveMobileTool('annotate')"
            >
              <AppIcon name="annotate" :size="20" />
              <span>
                <strong>{{ isZh ? '箭头标注' : 'Arrow Annotation' }}</strong>
                <small>{{ isZh ? '在当前视图中添加文字标注' : 'Add an annotation in the current viewport' }}</small>
              </span>
            </button>
            </div>
            <div class="mobile-shell__sheet-footer-actions" data-testid="mobile-sheet-footer-actions">
              <button
              type="button"
              class="mobile-shell__footer-action mobile-shell__footer-action--danger"
              data-testid="mobile-annotate-clear"
              @click="applyResetOption('reset:annotations', { keepSheetOpen: true })"
            >
              <AppIcon name="reset" :size="20" />
              <span>
                <strong>{{ isZh ? '清除标注' : 'Clear Annotations' }}</strong>
                <small>{{ isZh ? '移除当前视图中的全部标注' : 'Remove all annotations in the current view' }}</small>
              </span>
              </button>
            </div>
          </div>

          <div v-else-if="activeSheetKind === 'qa'" class="mobile-shell__action-list">
            <button
              v-for="tool in MOBILE_QA_TOOLS"
              :key="tool.value"
              type="button"
              class="mobile-shell__action-row"
              :class="{ 'mobile-shell__action-row--active': viewer.activeOperation.value === `${STACK_OPERATION_PREFIX}${tool.value}` }"
              data-testid="mobile-qa-tool"
              :disabled="!activeStackTab"
              @click="applyQaTool(tool.value)"
            >
              <AppIcon :name="tool.icon" :size="20" />
              <span>
                <strong>{{ isZh ? tool.zh : tool.en }}</strong>
                <small>{{ isZh ? tool.detailZh : tool.detailEn }}</small>
              </span>
            </button>
            <QaWaterResultPanelContent v-if="qaWaterAnalysis" :analysis="qaWaterAnalysis" :geometry="waterGeometry" />
            <RampQaPanel v-if="activeStackTab && viewer.activeOperation.value.endsWith(RAMP_OPERATION)" />
            <button v-if="selectedMtfItem && selectedMtfItem.status !== 'calculating' && getViewportMtfItems('single').some(item => item.mtfId === selectedMtfId)"
              type="button" class="mobile-shell__action-row" @click="handleOpenMtfCurve">
              <AppIcon name="mtf" :size="20" />
              {{ isZh ? '查看 MTF 曲线' : 'View MTF curve' }}
            </button>
          </div>

          <div v-else-if="activeSheetKind === 'export'" class="mobile-shell__action-list">
            <button
              v-for="option in mobileExportOptions"
              :key="option.preview ? 'preview:png' : option.value"
              type="button"
              class="mobile-shell__action-row"
              :class="{ 'mobile-shell__action-row--no-leading': shouldHideMobileExportRowIcons }"
              :data-testid="option.preview ? 'mobile-export-preview-png' : 'mobile-export-format'"
              :disabled="phaseLocked"
              @click="exportActiveView(option.value, option.preview)"
            >
              <AppIcon
                v-if="!shouldHideMobileExportRowIcons"
                :name="option.icon"
                :size="18"
                data-testid="mobile-export-row-icon"
              />
              <span>
                <strong>{{ isZh ? option.zh : option.en }}</strong>
                <small>{{ isZh ? option.detailZh : option.detailEn }}</small>
              </span>
            </button>
          </div>

          <div v-else-if="activeSheetKind === 'volumeParams'" class="mobile-shell__volume-params" data-testid="mobile-volume-params">
            <VolumeRenderConfigPanel
              v-if="activeVolumeRenderConfig"
              :key="`volume:${activeVolumeTab?.viewId}`"
              :config="activeVolumeRenderConfig"
              :volume-value-unit="activeVolumeTab?.volumeValueUnit"
              :source-view-id="activeVolumeTab?.viewId"
              @close="closeSheet"
              @config-change="viewer.handleVolumeConfigChange"
            />
            <SurfaceRenderConfigPanel
              v-else-if="activeSurfaceRenderConfig"
              :key="`surface:${activeVolumeTab?.viewId}`"
              :config="activeSurfaceRenderConfig"
              :volume-value-unit="activeVolumeTab?.volumeValueUnit"
              :source-view-id="activeVolumeTab?.viewId"
              @close="closeSheet"
              @config-change="viewer.handleSurfaceConfigChange"
            />
            <p v-else-if="isActiveMr" role="status" class="mobile-shell__action-group-label">
              {{ isZh ? '当前 MR 图像的参数尚不可用' : 'Parameters for the current MR image are not yet available' }}
            </p>
          </div>

          <div v-else-if="activeSheetKind === 'reset'" class="mobile-shell__action-list">
            <button
              v-for="option in mobileResetOptions"
              :key="option.value"
              type="button"
              class="mobile-shell__action-row"
              data-testid="mobile-reset-option"
              @click="applyResetOption(option.value)"
            >
              <AppIcon :name="option.icon" :size="20" />
              <span><strong>{{ isZh ? option.zh : option.en }}</strong></span>
            </button>
          </div>

          <div v-else-if="activeSheetKind === 'tag'" class="mobile-shell__action-list">
            <button type="button" class="mobile-shell__action-row" data-testid="mobile-open-tag" :disabled="!canOpenTag || !activeTagSeries" @click="openActiveSeriesTag">
              <AppIcon name="tag" :size="20" />
              <span>
                <strong>{{ isZh ? '查看 DICOM Tag' : 'View DICOM Tags' }}</strong>
                <small>{{ isZh ? '只读查看当前序列实例标签' : 'Read-only tags for the active series' }}</small>
              </span>
            </button>
          </div>
        </div>
        <div v-if="activeSheetKind === 'series'" class="mobile-shell__series-footer" :class="{ 'mobile-shell__series-footer--web': uploadsToServer }">
          <button
            v-if="uploadsToServer"
            type="button"
            class="mobile-shell__series-load-button"
            data-testid="mobile-series-load-files"
            :disabled="!canLoadLocal || isLoadingAnySource"
            @click="loadLocalSource('files', $event)"
          >
            <AppIcon name="file-upload" :size="17" />
            <span>{{ isZh ? '上传文件' : 'Files' }}</span>
          </button>
          <button
            type="button"
            class="mobile-shell__series-load-button"
            data-testid="mobile-series-load-local"
            :disabled="!canLoadLocal || isLoadingAnySource"
            @click="loadLocalSource('folder', $event)"
          >
            <AppIcon name="folder-upload" :size="17" />
            <span>{{ uploadsToServer && !isZh ? 'Folder' : folderLabel }}</span>
          </button>
          <button
            v-if="pacsAvailable"
            type="button"
            class="mobile-shell__series-load-button"
            data-testid="mobile-series-open-pacs"
            :disabled="!canOpenPacs || isLoadingAnySource"
            @click="isPacsBrowserOpen = true"
          >
            <AppIcon name="pacs" :size="17" />
            <span>PACS</span>
          </button>
        </div>
      </section>
    </div>

    <ViewerDialogWait v-if="pendingDialog" mobile :title="dialogName" :state="pendingDialog.state.value"
      @back="cancelDialogLoad" @retry="pendingDialog.load()" />

    <dialog
      v-if="isCustomWindowDialogOpen"
      ref="windowDialog"
      class="mobile-shell__dialog-backdrop"
      :aria-label="isZh ? '添加窗模板' : 'Add Window Template'"
      data-testid="mobile-window-custom-dialog"
      @cancel.prevent="closeCustomWindowPresetDialog"
      @click.self="closeCustomWindowPresetDialog"
    >
      <section class="mobile-shell__dialog">
        <div class="mobile-shell__dialog-header">
          <div>
            <strong>{{ isZh ? '添加窗模板' : 'Add Window Template' }}</strong>
            <small>{{ customPresetLimitLabel }}</small>
          </div>
          <button type="button" class="mobile-shell__dialog-close" :aria-label="isZh ? '取消' : 'Cancel'" @click="closeCustomWindowPresetDialog">
            <AppIcon name="close" :size="18" />
          </button>
        </div>
        <div class="mobile-shell__window-form mobile-shell__dialog-form">
          <label class="mobile-shell__window-field">
            <span>{{ isZh ? '中文名称' : 'Chinese Name' }}</span>
            <input v-model="customPresetZhName" type="text" data-testid="mobile-window-custom-zh" />
          </label>
          <label class="mobile-shell__window-field">
            <span>{{ isZh ? '英文名称' : 'English Name' }}</span>
            <input v-model="customPresetEnName" type="text" data-testid="mobile-window-custom-en" />
          </label>
          <label class="mobile-shell__window-field">
            <span>{{ isZh ? '窗宽 WW' : 'Window Width' }}</span>
            <input v-model="customPresetWw" type="number" required step="any" data-testid="mobile-window-custom-ww" />
          </label>
          <label class="mobile-shell__window-field">
            <span>{{ isZh ? '窗位 WL' : 'Window Level' }}</span>
            <input v-model="customPresetWl" type="number" required step="any" data-testid="mobile-window-custom-wl" />
          </label>
        </div>
        <p v-if="!canAddCustomWindowPreset" class="mobile-shell__window-hint">
          {{ isZh ? `最多只能保留 ${MAX_CUSTOM_WINDOW_PRESETS} 个自定义模板。` : `Up to ${MAX_CUSTOM_WINDOW_PRESETS} custom templates can be saved.` }}
        </p>
        <p v-else-if="!customWindowValues" class="mobile-shell__window-hint" role="status">
          {{ isZh ? '请填写大于 0 的窗宽和有效的窗位。' : 'Enter a width greater than zero and a numeric level.' }}
        </p>
        <div class="mobile-shell__dialog-actions">
          <button type="button" class="mobile-shell__dialog-button" data-testid="mobile-window-custom-cancel" @click="closeCustomWindowPresetDialog">
            {{ isZh ? '取消' : 'Cancel' }}
          </button>
          <button
            type="button"
            class="mobile-shell__dialog-button mobile-shell__dialog-button--primary"
            :disabled="!canAddCustomWindowPreset || !customWindowValues"
            data-testid="mobile-window-custom-confirm"
            @click="handleAddCustomWindowPreset"
          >
            {{ isZh ? '完成' : 'Done' }}
          </button>
        </div>
      </section>
    </dialog>

    <div class="mobile-shell__notices">
      <div
        v-if="!noticeInReader && viewer.statusToast.value"
        class="mobile-shell__toast"
        :data-tone="viewer.statusToast.value.tone"
        role="status"
        aria-live="polite"
      >
        <span class="mobile-shell__toast-message">{{ viewer.statusToast.value.message }}</span>
        <button
          type="button"
          class="mobile-shell__toast-close"
          :aria-label="isZh ? '关闭提示' : 'Dismiss message'"
          @click="viewer.dismissStatusToast"
        >
          <AppIcon name="close" :size="14" />
        </button>
      </div>
      <WorkspaceExportNotice
        v-if="exportNotice"
        class="mobile-shell__export-notice"
        :copy="workspaceExportCopy"
        :notice="exportNotice"
        @close="exportNotice = null"
        @open-location="handleOpenExportLocation"
      />
    </div>

    <component
      :is="MtfCurveDialog"
      v-if="MtfCurveDialog"
      :is-open="isMtfCurveDialogOpen"
      :mtf-item="selectedMtfItem"
      @reanalyze="viewer.handleMtfCommit"
      @close="handleCloseMtfCurve"
    />

    <WorkspacePngPreviewDialog v-if="pngPreview" :blob="pngPreview" :zh="isZh"
      @cancel="cancelPngPreview" @confirm="confirmPngPreview" />

    <WorkspaceExportNameDialog
      v-if="isExportNameDialogOpen"
      v-model="exportNameInput"
      v-model:input-ref="exportNameInputRef"
      :copy="workspaceExportCopy"
      :error="exportNameError"
      :extension="exportNameExtension"
      :format="exportNameDialogFormat"
      @cancel="cancelExportNameDialog"
      @confirm="confirmExportNameDialog"
    />

    <ViewUnavailableDialog
      v-if="phaseConflictNotice"
      :web="isWebPlatform"
      :notice="phaseConflictNotice"
      @close="viewer.dismissViewUnavailableNotice"
    />

    <RenalReviewFileDialog v-if="viewer.activeTab.value" ref="renalFiles" :runs="localAiDialog?.exportableRenalRuns"
      :selected-id="localAiDialog?.selectedReportId" :editing="isLocalAiEditing"/>
    <component
      :is="MobileLocalAiDialog"
      ref="localAiDialog"
      v-if="MobileLocalAiDialog && localAiPrepared && viewer.activeTab.value"
      :is-open="isLocalAiOpen"
      :batch-mode="batchMode"
      @files="renalFiles?.show()" @single="openLocalAi()" @nodules="isLocalAiOpen = false; openFocusedSheet('segmentation')"
      :editing="isLocalAiEditing"
      @close="isLocalAiOpen = false"
    />

    <WebUploadReview :key="viewer.workspaceEpoch?.value" ref="uploadReview" :is-zh="isZh"
      :series-list="mobileSeriesList" :get-upload-view-groups="viewer.getUploadViewGroups" />
    <component
      :is="MobileSettingsOverlay"
      v-if="MobileSettingsOverlay"
      :is-open="isSettingsOpen"
      @close="isSettingsOpen = false"
      @orientation-lock-request="applyOrientationLock"
    />
    <component
      :is="PacsBrowserDialog"
      v-if="PacsBrowserDialog"
      :is-open="isPacsBrowserOpen"
      :loaded-series-list="viewer.seriesList.value"
      @close="isPacsBrowserOpen = false"
      @series-loaded="handlePacsSeriesLoaded"
    />
  </div>
</template>

<style scoped>
.mobile-shell {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto auto auto;
  width: 100%;
  max-width: 100vw;
  min-width: 0;
  height: 100dvh;
  overflow: hidden;
  background: var(--theme-app-background);
  color: var(--theme-text-primary);
  touch-action: none;
  box-sizing: border-box;
}

.mobile-shell--orientation-landscape {
  --mobile-orientation-lock: landscape;
}

.mobile-shell--orientation-portrait {
  --mobile-orientation-lock: portrait;
}

.mobile-shell__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 62px;
  padding: calc(env(safe-area-inset-top, 0px) + 10px) 14px 10px;
  border-bottom: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 90%, transparent);
  backdrop-filter: blur(18px);
}

.mobile-shell__brand-title {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1 1 auto;
  min-height: 46px;
  color: var(--theme-text-primary);
}

.mobile-shell__brand-mark {
  position: relative;
  display: grid;
  overflow: hidden;
  width: 42px;
  height: 42px;
  place-items: center;
  flex: 0 0 auto;
  border: 1px solid color-mix(in srgb, var(--theme-accent) 34%, var(--theme-border-soft));
  border-radius: 13px 8px 13px 8px;
  background:
    linear-gradient(
      145deg,
      color-mix(in srgb, var(--theme-accent) 15%, var(--theme-surface-panel-strong-solid)),
      color-mix(in srgb, var(--theme-accent-strong) 8%, var(--theme-surface-card-soft))
    );
  color: color-mix(in srgb, var(--theme-accent) 86%, var(--theme-text-primary));
  box-shadow:
    inset 0 1px 0 color-mix(in srgb, var(--theme-text-primary) 12%, transparent),
    inset 0 -8px 14px color-mix(in srgb, black 14%, transparent);
}

.mobile-shell__brand-mark::before,
.mobile-shell__brand-mark::after {
  position: absolute;
  content: '';
  pointer-events: none;
}

.mobile-shell__brand-mark::before {
  inset: 7px;
  border: 1px solid color-mix(in srgb, var(--theme-accent) 26%, transparent);
  border-radius: 8px 5px 8px 5px;
  opacity: 0.7;
}

.mobile-shell__brand-mark::after {
  width: 24px;
  height: 24px;
  border: 1px solid color-mix(in srgb, var(--theme-accent) 18%, transparent);
  border-radius: 50%;
  opacity: 0.22;
}

.mobile-shell__brand-mark-frame {
  position: absolute;
  inset: 4px;
  border-radius: 10px 6px 10px 6px;
  background:
    linear-gradient(currentColor, currentColor) left 7px top 7px / 9px 1.5px no-repeat,
    linear-gradient(currentColor, currentColor) left 7px top 7px / 1.5px 9px no-repeat,
    linear-gradient(currentColor, currentColor) right 7px top 7px / 9px 1.5px no-repeat,
    linear-gradient(currentColor, currentColor) right 7px top 7px / 1.5px 9px no-repeat,
    linear-gradient(currentColor, currentColor) left 7px bottom 7px / 9px 1.5px no-repeat,
    linear-gradient(currentColor, currentColor) left 7px bottom 7px / 1.5px 9px no-repeat,
    linear-gradient(currentColor, currentColor) right 7px bottom 7px / 9px 1.5px no-repeat,
    linear-gradient(currentColor, currentColor) right 7px bottom 7px / 1.5px 9px no-repeat;
  opacity: 0.54;
}

.mobile-shell__brand-mark-slice {
  position: absolute;
  left: 10px;
  right: 10px;
  height: 1px;
  background: color-mix(in srgb, var(--theme-text-primary) 26%, transparent);
}

.mobile-shell__brand-mark-slice--top {
  top: 16px;
}

.mobile-shell__brand-mark-slice--bottom {
  bottom: 16px;
}

.mobile-shell__brand-mark-letters {
  position: relative;
  z-index: 1;
  display: grid;
  width: 25px;
  height: 19px;
  place-items: center;
  border-radius: 6px 3px 6px 3px;
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 58%, transparent);
  font-size: 13px;
  font-weight: 900;
  line-height: 1;
  text-shadow: 0 1px 8px color-mix(in srgb, black 24%, transparent);
}

.mobile-shell__brand-copy {
  min-width: 0;
  overflow: hidden;
  color: var(--theme-text-primary);
  font-size: 20px;
  font-weight: 900;
  letter-spacing: 0;
  line-height: 1.05;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:global(:root[data-theme="clinical-light"]) .mobile-shell__brand-mark {
  background:
    linear-gradient(
      145deg,
      color-mix(in srgb, var(--theme-accent) 18%, white),
      color-mix(in srgb, var(--theme-accent-strong) 8%, var(--theme-surface-card-soft))
    );
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.82),
    0 8px 16px color-mix(in srgb, var(--theme-accent-strong) 10%, transparent);
}

:global(:root[data-theme="clinical-light"]) .mobile-shell__brand-mark-letters {
  background: color-mix(in srgb, white 62%, transparent);
}

.mobile-shell__title-group {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
  min-height: 36px;
  padding: 4px 6px 4px 8px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 64%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 58%, transparent);
  color: inherit;
  text-align: left;
}

.mobile-shell__title {
  grid-column: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--theme-text-primary);
  display: block;
  font-size: 16px;
  font-weight: 900;
  letter-spacing: 0;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-shell__title-action {
  grid-column: 2;
  grid-row: 1;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 7px;
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 72%, transparent);
  color: var(--theme-text-secondary);
}

.mobile-shell__header-actions {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.mobile-shell__icon-button,
.mobile-shell__sheet-close,
.mobile-shell__toast-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 42px;
  height: 40px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 80%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 86%, transparent);
  color: var(--theme-text-primary);
}

.mobile-shell__icon-button:disabled,
.mobile-shell__tool:disabled,
.mobile-shell__primary-action:disabled,
.mobile-shell__source-action:disabled,
.mobile-shell__action-row:disabled {
  opacity: 0.48;
}

.mobile-shell__icon-button--active {
  border-color: color-mix(in srgb, var(--theme-accent) 62%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent) 20%, var(--theme-surface-card));
  color: var(--theme-accent);
}

.mobile-shell__connection--connected {
  border-color: color-mix(in srgb, #36d982 62%, var(--theme-border-strong));
  color: #36d982;
}

.mobile-shell__connection--connecting {
  border-color: color-mix(in srgb, #f4b84a 62%, var(--theme-border-strong));
  color: #f4b84a;
}

.mobile-shell__connection--disconnected {
  border-color: color-mix(in srgb, #f87171 62%, var(--theme-border-strong));
  color: #f87171;
}

.mobile-shell__viewer {
  position: relative;
  width: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.mobile-shell__probe-point {
  position: absolute;
  z-index: 12;
  width: 16px;
  height: 16px;
  transform: translate(-50%, -50%);
  pointer-events: none;
  border: 2px solid color-mix(in srgb, var(--theme-accent) 55%, white);
  border-radius: 50%;
  box-shadow: 0 0 0 1px #000b, inset 0 0 0 1px #000b;
}

.mobile-shell__empty {
  position: absolute;
  inset: 0;
  display: flex;
  overflow-y: auto;
  overscroll-behavior: contain;
  touch-action: pan-y;
  padding: 16px max(16px, env(safe-area-inset-right)) 16px max(16px, env(safe-area-inset-left));
}

.mobile-shell__empty-panel {
  flex: none;
  margin: auto;
  width: min(100%, 320px);
  border: 1px solid color-mix(in srgb, var(--theme-border-strong) 78%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 94%, transparent);
  box-shadow: 0 20px 44px rgba(0, 0, 0, 0.34);
  padding: 20px;
  text-align: center;
  pointer-events: auto;
}

.mobile-shell__home-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.mobile-shell__empty-title {
  margin: 0;
  font-size: 19px;
  font-weight: 800;
}

.mobile-shell__home-locale {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 4px;
  min-height: 44px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--theme-accent);
  font-size: 14px;
  font-weight: 600;
}

.mobile-shell__home-locale:focus-visible {
  outline: 2px solid var(--theme-accent);
}

.mobile-shell__playback-loading {
  position: absolute;
  left: 50%;
  bottom: 18px;
  z-index: 5;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  transform: translateX(-50%);
  border: 1px solid color-mix(in srgb, var(--theme-accent) 50%, var(--theme-border-strong));
  border-radius: 999px;
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 92%, transparent);
  box-shadow: 0 14px 30px rgba(0, 0, 0, 0.32);
  color: var(--theme-text-primary);
  padding: 8px 12px;
  font-size: 12px;
  font-weight: 900;
  pointer-events: none;
}

.mobile-shell__segmentation-control {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: center;
  gap: 8px;
  min-width: 0;
  min-height: 40px;
}

.mobile-shell__segmentation-control[aria-busy=true] {
  cursor: progress;
}

.mobile-shell__segmentation-value:disabled {
  border-style: dashed;
}

.mobile-shell__segmentation-field {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) 60px;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.mobile-shell__segmentation-field span {
  color: var(--theme-text-secondary);
  font-size: 11px;
  font-weight: 900;
  white-space: nowrap;
}

.mobile-shell__segmentation-slider {
  width: 100%;
  height: 36px;
  margin: 0;
  min-width: 0;
  accent-color: var(--theme-accent);
}

.mobile-shell__segmentation-value {
  width: 100%;
  min-width: 0;
  height: 36px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 72%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 88%, transparent);
  color: var(--theme-text-primary);
  padding: 0 4px;
  appearance: textfield;
  text-align: right;
  font-size: 16px;
  font-weight: 850;
}

.mobile-shell__segmentation-value::-webkit-outer-spin-button,
.mobile-shell__segmentation-value::-webkit-inner-spin-button {
  margin: 0;
  appearance: none;
}

.mobile-shell__segmentation-empty {
  grid-column: 1 / -1;
  overflow: hidden;
  color: var(--theme-text-muted);
  font-size: 12px;
  font-weight: 850;
  text-align: center;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-shell__primary-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  min-height: 44px;
  margin-top: 18px;
  border: 1px solid color-mix(in srgb, var(--theme-accent) 54%, var(--theme-border-strong));
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-accent) 78%, #101620);
  color: var(--theme-accent-contrast);
  font-weight: 900;
}

.mobile-shell__source-actions {
  display: grid;
  gap: 8px;
  margin-top: 10px;
}

.mobile-shell__source-actions--web {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.mobile-shell__source-actions--web > :first-child,
.mobile-shell__source-actions--web > :last-child {
  grid-column: 1 / -1;
}

.mobile-shell__source-actions--web > :not(:first-child, :last-child) {
  display: flex;
  justify-content: center;
  gap: 5px;
  padding-inline: 4px;
  font-size: 13px;
}

.mobile-shell__source-actions--web > :not(:first-child, :last-child) span {
  white-space: normal;
  text-align: center;
  overflow-wrap: anywhere;
}

.mobile-shell__source-action {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 46px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 76%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 82%, transparent);
  color: var(--theme-text-primary);
  padding: 6px 12px 6px 8px;
  text-align: left;
  font-weight: 900;
}

.mobile-shell__source-action > .app-icon,
.mobile-shell__source-action > :first-child {
  justify-self: center;
}

.mobile-shell__source-action span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-shell__source-action--primary {
  border-color: color-mix(in srgb, var(--theme-accent) 54%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent) 20%, var(--theme-surface-card));
  color: var(--theme-text-primary);
}

.mobile-shell__loading-icon {
  animation: mobile-shell-spin 840ms linear infinite;
  transform-origin: center;
}

@media (prefers-reduced-motion: reduce) {
  .mobile-shell__loading-icon { animation: none; }
}

@keyframes mobile-shell-spin {
  to {
    transform: rotate(360deg);
  }
}

.mobile-shell__slice-panel {
  display: grid;
  grid-template-columns: max-content minmax(52px, 1fr) max-content;
  align-items: center;
  column-gap: 10px;
  row-gap: 8px;
  padding: 8px 12px;
  padding-right: calc(12px + env(safe-area-inset-right, 0px));
  border-top: 1px solid color-mix(in srgb, var(--theme-border-soft) 64%, transparent);
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 90%, transparent);
  backdrop-filter: blur(18px);
}

.mobile-shell__slice-panel--stack {
  grid-template-columns: max-content minmax(52px, 1fr) max-content;
}

.mobile-shell__slice-control-row {
  grid-column: 1 / -1;
  display: contents;
}

.mobile-shell__plane-tabs {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.mobile-shell__plane-tabs--projection {
  grid-template-columns: repeat(3, minmax(0, 1fr)) minmax(92px, 1.55fr);
}

.mobile-shell__sheet--presentation-focused.mobile-shell__sheet--mpr {
  height: min(84dvh, calc(244px + env(safe-area-inset-bottom, 0px)));
  max-height: 84dvh;
}

.mobile-shell__projection {
  display: grid;
  gap: 10px;
  padding: 10px 0;
}

.mobile-shell__projection h3,
.mobile-shell__projection p {
  margin: 0;
}

.mobile-shell__projection h3 {
  font-size: 14px;
}

.mobile-shell__projection p {
  font-size: 13px;
  line-height: 1.5;
  color: var(--theme-text-secondary);
}

.mobile-shell__slab-options {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 4px;
}

.mobile-shell__slab-options button {
  min-height: 44px;
  border: 1px solid var(--theme-border-soft);
  border-radius: 8px;
  padding: 0;
  background: var(--theme-surface-card);
  color: var(--theme-text-secondary);
  font-size: 12px;
  font-weight: 700;
}

.mobile-shell__slab-options button[aria-pressed="true"] {
  border-color: var(--theme-accent);
  background: color-mix(in srgb, var(--theme-accent) 18%, var(--theme-surface-card));
  color: var(--theme-text-primary);
}

.mobile-shell__four-d-phase {
  grid-column: 1 / -1;
  display: contents;
}

.mobile-shell__four-d-copy {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  min-width: max-content;
  color: var(--theme-text-muted);
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0;
  white-space: nowrap;
}

.mobile-shell__phase-range {
  width: 100%;
  min-width: 0;
  accent-color: var(--theme-accent);
  touch-action: pan-x;
}

.mobile-shell__plane-tabs button,
.mobile-shell__plane-grid button {
  min-height: 34px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 72%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 80%, transparent);
  color: var(--theme-text-secondary);
  font-size: 12px;
  font-weight: 900;
}

.mobile-shell__plane-tabs button.active,
.mobile-shell__plane-grid button.active {
  border-color: color-mix(in srgb, var(--theme-accent) 64%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent) 18%, var(--theme-surface-card));
  color: var(--theme-text-primary);
}

.mobile-shell__slice-copy {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  min-width: max-content;
  color: var(--theme-text-muted);
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0;
  white-space: nowrap;
}

.mobile-shell__four-d-copy strong,
.mobile-shell__slice-copy strong {
  color: var(--theme-text-primary);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

/* Reserve room for the widest index without changing the reported layer. */
.mobile-shell__four-d-copy strong[data-range-size]::after,
.mobile-shell__slice-copy strong[data-range-size]::after {
  content: attr(data-range-size) ' / ' attr(data-range-size);
  display: block;
  height: 0;
  visibility: hidden;
}

.mobile-shell__slice-range {
  width: 100%;
  min-width: 0;
  accent-color: var(--theme-accent);
  touch-action: pan-x;
}

.mobile-shell__slice-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: max-content;
}

.mobile-shell__slice-icon-button {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 76%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 82%, transparent);
  color: var(--theme-text-muted);
}

.mobile-shell__slice-star--active {
  border-color: color-mix(in srgb, var(--theme-accent-warm) 64%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent-warm) 18%, var(--theme-surface-card));
  color: var(--theme-accent-warm);
}

.mobile-shell__slice-play--active {
  border-color: color-mix(in srgb, var(--theme-accent) 64%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent) 18%, var(--theme-surface-card));
  color: var(--theme-accent);
}

.mobile-shell__slice-icon-button:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.mobile-shell__toolbar {
  --mobile-toolbar-row-height: var(--viewer-tool-button-size);
  --mobile-inline-tool-height: calc(var(--mobile-toolbar-row-height) - 12px);
  display: grid;
  grid-auto-rows: var(--mobile-toolbar-row-height);
  gap: 7px;
  padding: 8px 10px calc(env(safe-area-inset-bottom, 0px) + 10px);
  border-top: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 92%, transparent);
  backdrop-filter: blur(18px);
}

.mobile-shell__toolbar-row {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(max-content, 1fr);
  overflow-x: auto;
  scrollbar-width: none;
  gap: 6px;
  min-height: var(--mobile-toolbar-row-height);
}

.mobile-shell__tool {
  position: relative;
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 0;
  height: 100%;
  min-height: 0;
  padding: 2px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 76%, transparent);
  border-radius: var(--viewer-tool-radius);
  background: color-mix(in srgb, var(--theme-surface-card) 82%, transparent);
  color: var(--theme-text-secondary);
  font-size: 11px;
  font-weight: 800;
}

.mobile-shell__tool--active {
  border-color: color-mix(in srgb, var(--theme-accent) 62%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent) 20%, var(--theme-surface-card));
  color: var(--theme-text-primary);
}

.mobile-shell__tool--panel-open:not(.mobile-shell__tool--active) {
  border-color: color-mix(in srgb, var(--theme-border-strong) 72%, var(--theme-border-soft));
  background: var(--theme-surface-card-elevated-soft);
  color: color-mix(in srgb, var(--theme-accent) 58%, var(--theme-text-primary));
  box-shadow:
    inset 0 1px 0 color-mix(in srgb, white 7%, transparent),
    0 4px 10px rgba(0, 0, 0, 0.12);
}

.mobile-shell__tool--panel-open:not(.mobile-shell__tool--active)::after {
  position: absolute;
  right: 50%;
  bottom: 3px;
  width: 14px;
  height: 2px;
  border-radius: 2px;
  background: color-mix(in srgb, var(--theme-accent) 78%, white 4%);
  content: '';
  transform: translateX(50%);
  pointer-events: none;
}

.mobile-shell__tool--state-on:not(.mobile-shell__tool--active) {
  border-color: color-mix(in srgb, var(--theme-status-success) 68%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-status-success) 18%, var(--theme-surface-card));
  color: var(--theme-status-success-text);
  box-shadow:
    inset 0 0 0 1px color-mix(in srgb, var(--theme-status-success) 34%, transparent),
    inset 0 1px 0 rgba(255, 255, 255, 0.07),
    0 0 0 1px color-mix(in srgb, var(--theme-status-success) 18%, transparent),
    0 8px 18px color-mix(in srgb, var(--theme-status-success) 10%, transparent);
}

.mobile-shell__inline-tool-panel {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr);
  align-items: center;
  gap: 6px;
  min-width: 0;
  min-height: var(--mobile-toolbar-row-height);
  height: var(--mobile-toolbar-row-height);
  box-sizing: border-box;
  padding: 4px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 58%, transparent);
  border-radius: var(--viewer-tool-radius);
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 82%, transparent);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.035);
}

.mobile-shell__submenu-back {
  display: inline-grid;
  min-width: 0;
  width: 100%;
  height: var(--mobile-inline-tool-height);
  min-height: 0;
  place-items: center;
  border: 1px solid color-mix(in srgb, var(--theme-border-strong) 52%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 72%, transparent);
  color: var(--theme-text-primary);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04);
  appearance: none;
}

.mobile-shell__inline-tool-panel:has(.mobile-shell__inline-tool-footer) {
  grid-template-columns: 34px minmax(0, 1fr) minmax(90px, auto);
}

.mobile-shell__inline-tool-header {
  display: none;
}

.mobile-shell__inline-tool-header strong {
  color: var(--theme-text-primary);
  font-size: 10px;
  font-weight: 900;
}

.mobile-shell__inline-tool-header span {
  margin-top: 3px;
  color: var(--theme-text-muted);
  font-size: 8px;
  font-weight: 800;
  white-space: nowrap;
}

.mobile-shell__inline-tool-track {
  display: flex;
  align-items: center;
  min-width: 0;
  height: 100%;
  gap: 5px;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  padding: 0;
  border: 0;
  background: transparent;
  box-shadow: none;
  scrollbar-width: none;
}

.mobile-shell__inline-tool-track::-webkit-scrollbar {
  display: none;
}

.mobile-shell__inline-playback {
  display: grid;
  grid-template-columns: minmax(86px, auto) minmax(0, 1fr);
  align-items: center;
  min-width: 0;
  height: 100%;
  gap: 8px;
}

.mobile-shell__inline-playback-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: var(--mobile-inline-tool-height);
  min-width: 0;
  padding: 4px 8px;
  border: 1px solid color-mix(in srgb, var(--theme-accent) 58%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-accent) 18%, var(--theme-surface-card));
  color: var(--theme-text-primary);
  font-size: 10px;
  font-weight: 900;
}

.mobile-shell__inline-playback-toggle:disabled,
.mobile-shell__inline-fps-tick:disabled {
  cursor: not-allowed;
  opacity: 0.52;
}

.mobile-shell__inline-fps-control {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  min-width: 0;
  gap: 6px;
}

.mobile-shell__inline-fps-label {
  display: grid;
  gap: 0;
  color: var(--theme-text-muted);
  font-size: 8px;
  font-weight: 900;
  line-height: 1;
}

.mobile-shell__inline-fps-label strong {
  color: var(--theme-text-primary);
  font-size: 12px;
}

.mobile-shell__inline-fps-slider {
  width: 100%;
  min-width: 0;
  accent-color: var(--theme-accent);
}

.mobile-shell__inline-fps-ticks {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.mobile-shell__inline-fps-tick {
  min-width: 24px;
  height: 26px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 44%, transparent);
  border-radius: 7px;
  background: color-mix(in srgb, var(--theme-surface-card) 50%, transparent);
  color: var(--theme-text-secondary);
  font-size: 9px;
  font-weight: 900;
}

.mobile-shell__inline-fps-tick--active {
  border-color: color-mix(in srgb, var(--theme-accent) 64%, transparent);
  background: color-mix(in srgb, var(--theme-accent) 20%, var(--theme-surface-card));
  color: var(--theme-text-primary);
}

.mobile-shell__inline-tool {
  display: inline-grid;
  flex: 0 0 auto;
  min-width: var(--viewer-tool-button-compact-size);
  height: var(--mobile-inline-tool-height);
  min-height: 0;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  justify-content: start;
  gap: 4px;
  padding: 4px 7px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 42%, transparent);
  border-radius: var(--viewer-tool-radius);
  background: color-mix(in srgb, var(--theme-surface-card) 46%, transparent);
  color: var(--theme-text-secondary);
  appearance: none;
}

.mobile-shell__inline-tool--text-only {
  min-width: 86px;
  grid-template-columns: minmax(0, 1fr);
  justify-content: center;
}

.mobile-shell__inline-tool--text-only .mobile-shell__inline-tool-label {
  text-align: center;
}

.mobile-shell__inline-tool--icon-action {
  width: var(--mobile-inline-tool-height);
  min-width: var(--mobile-inline-tool-height);
  grid-template-columns: minmax(0, 1fr);
  justify-content: center;
  margin-left: auto;
  padding: 4px;
}

.mobile-shell__inline-tool--icon-action .mobile-shell__inline-tool-icon {
  justify-self: center;
}

.mobile-shell__inline-tool-panel--icon-only .mobile-shell__inline-tool {
  flex: 1 1 0;
  width: auto;
  min-width: var(--mobile-inline-tool-height);
  grid-template-columns: minmax(0, 1fr);
  justify-content: center;
  padding: 4px;
}

.mobile-shell__inline-tool-icon {
  display: grid;
  width: var(--viewer-tool-icon-size);
  height: var(--viewer-tool-icon-size);
  place-items: center;
  justify-self: start;
}

.mobile-shell__inline-tool-panel--icon-only .mobile-shell__inline-tool-icon {
  justify-self: center;
  width: var(--viewer-tool-icon-size);
  height: var(--viewer-tool-icon-size);
}

.mobile-shell__inline-tool-label {
  min-width: 0;
  overflow: hidden;
  font-size: 10px;
  font-weight: 850;
  line-height: 1.1;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-shell__orientation-option-label {
  display: inline-flex;
  min-width: 0;
  align-items: baseline;
  letter-spacing: 0;
}

.mobile-shell__orientation-option-initial {
  color: var(--theme-text-primary);
  font-weight: 900;
}

.mobile-shell__orientation-option-suffix {
  color: var(--theme-text-muted);
  font-weight: 750;
  text-transform: lowercase;
}

.mobile-shell__orientation-option-secondary {
  margin-left: 0.45rem;
  color: var(--theme-text-secondary);
  font-size: 0.82rem;
  font-weight: 750;
}

.mobile-shell__inline-tool-panel--icon-only .mobile-shell__inline-tool-label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.mobile-shell__inline-tool--active {
  border-color: color-mix(in srgb, var(--theme-accent) 70%, transparent);
  background: color-mix(in srgb, var(--theme-accent) 16%, var(--theme-surface-card));
  color: var(--theme-text-primary);
  box-shadow:
    inset 0 0 0 1px color-mix(in srgb, var(--theme-accent) 18%, transparent),
    0 0 0 1px color-mix(in srgb, var(--theme-accent) 18%, transparent);
}

.mobile-shell__inline-tool--active .mobile-shell__inline-tool-icon {
  color: color-mix(in srgb, var(--theme-accent) 84%, #ffffff);
}

.mobile-shell__inline-tool--danger .mobile-shell__inline-tool-icon {
  border-color: color-mix(in srgb, var(--theme-accent-warm) 58%, transparent);
  color: var(--theme-accent-warm);
}

.mobile-shell__inline-tool--warm {
  color: var(--theme-accent-warm);
}

.mobile-shell__inline-tool:disabled {
  cursor: not-allowed;
  border-color: color-mix(in srgb, var(--theme-border-soft) 28%, transparent);
  background: color-mix(in srgb, var(--theme-surface-card) 34%, transparent);
  color: color-mix(in srgb, var(--theme-text-muted) 72%, transparent);
  opacity: 1;
  box-shadow: none;
}

.mobile-shell__inline-tool:disabled .mobile-shell__inline-tool-icon {
  color: color-mix(in srgb, var(--theme-text-muted) 68%, transparent);
}

.mobile-shell__inline-tool-footer {
  display: inline-flex;
  min-width: 0;
  height: var(--mobile-inline-tool-height);
}

.mobile-shell__inline-footer-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 0;
  height: 100%;
  padding: 4px 8px;
  border: 1px solid color-mix(in srgb, var(--theme-accent-warm) 48%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-accent-warm) 14%, var(--theme-surface-card));
  color: var(--theme-text-primary);
  font-size: 10px;
  font-weight: 900;
  white-space: nowrap;
  appearance: none;
}

/* Keep the image and toolbar still when reading feedback arrives. */
.mobile-shell--active-view .mobile-shell__header {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 1px 6px;
  padding: calc(env(safe-area-inset-top, 0px) + 3px) 8px 2px;
}

.mobile-shell__reading-status {
  grid-column: 1 / -1;
  grid-row: 2;
}

.mobile-shell__probe {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  height: 100%;
  color: var(--theme-text-primary);
  font-variant-numeric: tabular-nums;
  line-height: 14px;
  overflow-wrap: anywhere;
}

.mobile-shell__probe button {
  flex: none;
  height: 100%;
  padding-inline: 8px;
  color: var(--theme-accent);
}

.mobile-shell__probe-toggle {
  margin-inline-start: auto;
}

.mobile-shell--active-view .mobile-shell__title {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-height: 1.12;
  font-size: 14px;
  white-space: normal;
  overflow-wrap: anywhere;
}

.mobile-shell--active-view .mobile-shell__title-group {
  min-height: 34px;
  padding: 0 5px 0 7px;
}

.mobile-shell--active-view .mobile-shell__title-action {
  grid-row: 1;
  width: 20px;
  height: 20px;
}

.mobile-shell--active-view .mobile-shell__header-actions {
  grid-column: 2;
  grid-row: 1;
  gap: 4px;
}

.mobile-shell--active-view .mobile-shell__icon-button {
  min-width: 36px;
  height: 34px;
}

.mobile-shell--active-view .mobile-shell__connection {
  min-width: 20px;
  margin-inline-end: 3px;
  border: 0;
  background: none;
}

.mobile-shell--active-view .mobile-shell__slice-panel {
  gap: 8px;
  padding: 6px 10px;
  padding-right: calc(10px + env(safe-area-inset-right, 0px));
}

.mobile-shell--active-view .mobile-shell__slice-icon-button {
  width: 34px;
  height: 34px;
}

.mobile-shell--active-view .mobile-shell__toolbar {
  --mobile-toolbar-row-height: var(--viewer-tool-button-size);
  gap: 5px;
  padding: 6px 8px calc(env(safe-area-inset-bottom, 0px) + 8px);
}

.mobile-shell--active-view .mobile-shell__toolbar-row {
  gap: 5px;
}

.mobile-shell--active-view .mobile-shell__tool {
  min-width: 44px;
  white-space: nowrap;
  gap: 1px;
  font-size: 10px;
}

@media (max-width: 350px) {
  .mobile-shell--active-view .mobile-shell__toolbar-row {
    gap: 3px;
  }

  .mobile-shell__source-actions--web > :not(:first-child, :last-child) {
    font-size: 12px;
    gap: 4px;
  }
}

.mobile-shell--active-view .mobile-shell__inline-tool-panel {
  gap: 5px;
}

.mobile-shell--active-view .mobile-shell__submenu-back {
  border-radius: var(--viewer-tool-radius);
}

.mobile-shell--active-view .mobile-shell__inline-tool-track {
  gap: 3px;
  padding: 0;
}

.mobile-shell--active-view .mobile-shell__inline-tool {
  padding-right: 4px;
}

.mobile-shell--active-view .mobile-shell__inline-tool-icon {
  width: var(--viewer-tool-icon-size);
  height: var(--viewer-tool-icon-size);
}

.mobile-shell--active-view .mobile-shell__inline-tool-label {
  font-size: 9px;
}

@media (max-width: 390px) {
  .mobile-shell__inline-tool-panel {
    grid-template-columns: 32px minmax(0, 1fr);
  }

  .mobile-shell__inline-tool {
    min-width: 54px;
    padding-inline: 6px;
  }
}

.mobile-shell__icp-footer {
  display: flex;
  min-height: 20px;
  align-items: center;
  justify-content: center;
  padding: 0 12px calc(env(safe-area-inset-bottom, 0px) + 2px);
  border-top: 0;
  background: transparent;
  color: var(--theme-text-muted);
  font-size: 11px;
  line-height: 1;
}

.mobile-shell__icp-footer a {
  color: inherit;
  text-decoration: none;
}

.mobile-shell__icp-footer a:active,
.mobile-shell__icp-footer a:focus-visible {
  color: var(--theme-text-secondary);
  text-decoration: underline;
  text-underline-offset: 3px;
}

.mobile-shell__sheet-backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: flex;
  align-items: flex-end;
  background: rgba(0, 0, 0, 0.48);
  overscroll-behavior: contain;
}

.mobile-shell__sheet {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: auto;
  max-height: min(68dvh, 560px);
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--theme-border-strong) 80%, transparent);
  border-bottom: 0;
  border-radius: 8px 8px 0 0;
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 96%, transparent);
  box-shadow: 0 -24px 60px rgba(0, 0, 0, 0.45);
  padding-right: env(safe-area-inset-right, 0px);
  isolation: isolate;
}

.mobile-shell__sheet--presentation-menu {
  height: min(56dvh, 460px);
  min-height: min(56dvh, 460px);
  max-height: min(56dvh, 460px);
}

.mobile-shell__sheet--presentation-menu.mobile-shell__sheet--color {
  height: min(56dvh, 460px);
  min-height: min(56dvh, 460px);
  max-height: min(56dvh, 460px);
}

.mobile-shell__sheet--presentation-menu .mobile-shell__sheet-content {
  flex: 1 1 0;
  height: 0;
}

.mobile-shell__sheet--presentation-menu .mobile-shell__sheet-handle {
  flex: 0 0 4px;
}

.mobile-shell__sheet--presentation-menu .mobile-shell__sheet-header {
  flex: 0 0 48px;
}

.mobile-shell__sheet--presentation-menu .mobile-shell__sheet-tabs {
  flex: 0 0 48px;
}

.mobile-shell__sheet-handle {
  width: 44px;
  height: 4px;
  margin: 6px auto 3px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--theme-text-muted) 56%, transparent);
}

.mobile-shell__sheet-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 3px 12px 7px;
}

.mobile-shell__sheet-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 16px;
  font-weight: 900;
  line-height: 1.15;
}

.mobile-shell__sheet-status {
  flex: 1;
  min-width: 0;
}

.mobile-shell__sheet-header:has(.mobile-shell__sheet-status) .mobile-shell__sheet-title {
  max-width: 26vw;
}

.mobile-shell__sheet-header:has(.mobile-shell__sheet-status) .mobile-shell__sheet-title span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-shell__sheet-close {
  min-width: 38px;
  height: 38px;
  border-radius: 10px;
}

.mobile-shell__sheet-tabs {
  display: flex;
  flex: 0 0 auto;
  gap: 6px;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  padding: 0 calc(10px + env(safe-area-inset-right, 0px)) 10px 10px;
  scrollbar-width: none;
  -ms-overflow-style: none;
  -webkit-overflow-scrolling: touch;
}

.mobile-shell__sheet-tabs::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.mobile-shell__sheet-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 78px;
  min-height: 38px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 80%, transparent);
  color: var(--theme-text-secondary);
  font-size: 12px;
  font-weight: 900;
}

.mobile-shell__sheet-tab--active {
  border-color: color-mix(in srgb, var(--theme-accent) 62%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent) 18%, var(--theme-surface-card));
  color: var(--theme-text-primary);
}

.mobile-shell__sheet-content {
  flex: 0 1 auto;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 0 8px max(10px, env(safe-area-inset-bottom, 0px));
  scrollbar-width: none;
  -ms-overflow-style: none;
  -webkit-overflow-scrolling: touch;
}

.mobile-shell__sheet-content--panel {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  height: 0;
  overflow: hidden;
}

.mobile-shell__sheet-content::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.mobile-shell__sheet-panel {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.mobile-shell__sheet-scroll {
  flex: 1 1 0;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding-right: 2px;
  scrollbar-width: none;
  -ms-overflow-style: none;
  -webkit-overflow-scrolling: touch;
}

.mobile-shell__sheet-scroll::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.mobile-shell__sheet-footer-actions {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(0, 1fr));
  gap: 8px;
  flex: 0 0 auto;
  margin-top: auto;
  padding: 8px 0 0;
  border-top: 1px solid color-mix(in srgb, var(--theme-border-soft) 64%, transparent);
}

.mobile-shell__series-list,
.mobile-shell__action-list {
  display: grid;
  align-content: start;
  gap: 6px;
}

.mobile-shell__action-group-label {
  margin: 10px 2px 2px;
  padding-top: 10px;
  border-top: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  color: var(--theme-text-secondary);
  font-size: 11px;
  font-weight: 800;
  line-height: 1.2;
}

.mobile-shell__action-group-label:first-child {
  margin-top: 0;
  padding-top: 0;
  border-top: 0;
}

.mobile-shell__series-footer {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  flex: 0 0 auto;
  padding: 8px calc(8px + env(safe-area-inset-right, 0px)) calc(env(safe-area-inset-bottom, 0px) + 8px) 8px;
  border-top: 1px solid color-mix(in srgb, var(--theme-border-soft) 64%, transparent);
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 98%, transparent);
}

.mobile-shell__series-load-button {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-width: 0;
  min-height: 42px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 76%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 82%, transparent);
  color: var(--theme-text-primary);
  padding: 6px 9px;
  font-size: 12px;
  font-weight: 900;
}

.mobile-shell__series-load-button span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-shell__series-footer--web {
  grid-template-columns: 1fr 1.1fr 0.85fr;
}

.mobile-shell__series-footer--web .mobile-shell__series-load-button {
  gap: 3px;
  padding-inline: 4px;
}

.mobile-shell__series-load-button:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.mobile-shell__window-panel {
  gap: 14px;
}

.mobile-shell__window-panel .mobile-shell__sheet-scroll {
  display: grid;
  align-content: start;
  gap: 14px;
}

.mobile-shell__window-panel .mobile-shell__footer-action {
  grid-template-columns: 20px minmax(0, 1fr);
  gap: 6px;
  padding-inline: 7px;
}

.mobile-shell__window-panel .mobile-shell__footer-action strong {
  white-space: normal;
  overflow-wrap: anywhere;
}

.mobile-shell__window-section {
  display: grid;
  gap: 8px;
}

.mobile-shell__window-system-list {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  padding-right: 2px;
}

.mobile-shell__window-system-list .mobile-shell__action-row {
  grid-template-columns: 32px minmax(0, 1fr);
  min-height: 58px;
  padding: 7px 8px;
}

.mobile-shell__window-system-list .mobile-shell__swatch,
.mobile-shell__window-system-list .mobile-shell__choice-check {
  grid-area: 1 / 1;
  place-self: center;
}

.mobile-shell__window-system-list .mobile-shell__choice-check {
  background: var(--theme-surface-panel-solid);
  border-radius: 50%;
}

.mobile-shell__window-system-list .mobile-shell__action-row :is(strong, small),
.mobile-shell__custom-preset-main :is(strong, small) {
  display: block;
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 1.25;
}

.mobile-shell__window-system-list small span {
  display: inline-block;
  max-width: 100%;
}

.mobile-shell__window-subhead,
.mobile-shell__window-subhead-row {
  color: var(--theme-text-secondary);
  font-size: 12px;
  font-weight: 900;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.mobile-shell__window-subhead-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.mobile-shell__window-limit {
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  border-radius: 999px;
  padding: 2px 8px;
  color: var(--theme-text-muted);
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.08em;
}

.mobile-shell__window-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.mobile-shell__window-action {
  min-height: 32px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 82%, transparent);
  color: var(--theme-text-secondary);
  font-size: 12px;
  font-weight: 800;
  padding: 0 10px;
}

.mobile-shell__window-action:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.mobile-shell__custom-preset-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 8px;
  align-items: stretch;
}

.mobile-shell__custom-preset-row--active .mobile-shell__custom-preset-main {
  border-color: color-mix(in srgb, var(--theme-accent) 64%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent) 17%, var(--theme-surface-card));
}

.mobile-shell__custom-preset-row--selected .mobile-shell__custom-preset-check {
  border-color: color-mix(in srgb, var(--theme-accent) 64%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent) 18%, var(--theme-surface-card));
  color: var(--theme-accent);
}

.mobile-shell__custom-preset-check {
  display: grid;
  place-items: center;
  width: 38px;
  min-height: 54px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 82%, transparent);
  color: transparent;
}

.mobile-shell__custom-preset-main {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 10px;
  align-items: center;
  width: 100%;
  min-height: 54px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 82%, transparent);
  color: var(--theme-text-primary);
  padding: 9px 10px;
  text-align: left;
}

.mobile-shell__window-form {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.mobile-shell__window-field {
  display: grid;
  gap: 5px;
  min-width: 0;
}

.mobile-shell__window-field span {
  color: var(--theme-text-muted);
  font-size: 11px;
  font-weight: 800;
}

.mobile-shell__window-field input {
  width: 100%;
  min-height: 40px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 88%, transparent);
  color: var(--theme-text-primary);
  font-size: 16px;
  padding: 0 10px;
}

.mobile-shell__window-field input:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.mobile-shell__window-hint {
  margin: 0;
  color: var(--theme-text-muted);
  font-size: 12px;
  line-height: 1.5;
}

.mobile-shell__window-submit {
  width: 100%;
  min-height: 42px;
  border: 1px solid color-mix(in srgb, var(--theme-accent) 58%, var(--theme-border-strong));
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-accent) 22%, var(--theme-surface-card));
  color: var(--theme-text-primary);
  font-size: 14px;
  font-weight: 900;
}

.mobile-shell__window-submit:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.mobile-shell__volume-params {
  display: flex;
  justify-content: center;
  padding: 4px 0 10px;
}

.mobile-shell__volume-params :deep(.theme-shell-panel) {
  width: 100%;
  max-width: min(100%, 420px);
  border-radius: 8px;
}

.mobile-shell__segmentation-panel {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 4px 0 0;
}

.mobile-shell__segmentation-panel > * {
  flex: 0 0 auto;
  width: 100%;
  min-width: 0;
  max-width: 460px;
}

.mobile-shell__segmentation-panel :deep(.mpr-segmentation-panel) {
  height: auto;
  overflow: visible;
}

.mobile-shell__segmentation-panel :deep(.mpr-segmentation-panel--mobile [data-testid='mpr-segmentation-record-list']) {
  flex: 0 0 auto;
  overflow: visible;
}

.mobile-shell__series-row {
  min-width: 0;
  width: 100%;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 82%, transparent);
  color: var(--theme-text-primary);
}

.mobile-shell__series-selector {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr) 18px;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 44px;
  padding: 9px 10px;
  border: 0;
  border-radius: inherit;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
}

.mobile-shell__series-selector:focus-visible {
  outline: 2px solid var(--theme-accent);
  outline-offset: -2px;
}

.mobile-shell__series-chevron {
  color: var(--theme-text-muted);
}

.mobile-shell__series-selector[aria-expanded='false'] .mobile-shell__series-chevron {
  transform: rotate(-90deg);
}

.mobile-shell__series-row--active {
  border-color: color-mix(in srgb, var(--theme-accent) 64%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent) 17%, var(--theme-surface-card));
}

.mobile-shell__series-modality {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border: 1px solid color-mix(in srgb, var(--theme-border-strong) 82%, transparent);
  border-radius: 8px;
  font-size: 12px;
  font-weight: 900;
}

.mobile-shell__series-body {
  min-width: 0;
}

.mobile-shell__series-title,
.mobile-shell__series-meta {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-shell__series-title {
  font-size: 15px;
  font-weight: 900;
}

.mobile-shell__series-selector[aria-expanded='true'] .mobile-shell__series-title {
  white-space: normal;
  overflow-wrap: anywhere;
}

.mobile-shell__series-meta {
  margin-top: 3px;
  color: var(--theme-text-muted);
  font-size: 12px;
}

.mobile-shell__series-actions {
  padding: 1px 10px 9px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}

.mobile-shell__series-actions button {
  min-height: 36px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 72%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 86%, transparent);
  color: var(--theme-text-primary);
  font-weight: 900;
}

.mobile-shell__phase-warning {
  grid-column: 1 / -1;
  color: var(--theme-text-primary);
  font-size: 13px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.mobile-shell__series-view-button--active {
  border-color: color-mix(in srgb, var(--theme-accent) 70%, var(--theme-border-strong)) !important;
  background:
    linear-gradient(180deg, color-mix(in srgb, var(--theme-accent) 30%, transparent), transparent),
    color-mix(in srgb, var(--theme-accent) 24%, var(--theme-surface-card)) !important;
  color: var(--theme-text-primary) !important;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--theme-accent) 24%, transparent);
}

.mobile-shell__compare-source,
.mobile-shell__empty-inline {
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 70%, transparent);
  color: var(--theme-text-secondary);
  padding: 10px 12px;
}

.mobile-shell__compare-source span,
.mobile-shell__compare-source strong {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-shell__compare-source span {
  color: var(--theme-text-muted);
  font-size: 11px;
  font-weight: 800;
}

.mobile-shell__compare-source strong {
  margin-top: 2px;
  color: var(--theme-text-primary);
  font-size: 14px;
}

.mobile-shell__favorite-panel,
.mobile-shell__history-panel {
  display: grid;
  gap: 8px;
}

.mobile-shell__favorite-summary {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  min-height: 44px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 70%, transparent);
  color: var(--theme-text-secondary);
  padding: 8px 10px;
  font-size: 13px;
  font-weight: 900;
}

.mobile-shell__favorite-summary strong {
  color: var(--theme-accent-warm);
  font-size: 18px;
}

.mobile-shell__favorite-row,
.mobile-shell__history-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 42px;
  gap: 7px;
  align-items: stretch;
}

.mobile-shell__favorite-open,
.mobile-shell__favorite-remove,
.mobile-shell__history-open,
.mobile-shell__history-remove {
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 82%, transparent);
  color: var(--theme-text-primary);
}

.mobile-shell__favorite-open,
.mobile-shell__history-open {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  align-items: center;
  gap: 9px;
  min-height: 56px;
  padding: 8px 10px;
  text-align: left;
}

.mobile-shell__favorite-open > .app-icon,
.mobile-shell__favorite-open > :first-child,
.mobile-shell__history-open > :first-child {
  justify-self: center;
  color: var(--theme-accent-warm);
}

.mobile-shell__favorite-open strong,
.mobile-shell__favorite-open small,
.mobile-shell__history-open strong,
.mobile-shell__history-open small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-shell__favorite-open small,
.mobile-shell__history-open small {
  margin-top: 3px;
  color: var(--theme-text-muted);
  font-size: 12px;
}

.mobile-shell__favorite-open small.mobile-shell__favorite-label {
  white-space: normal;
  overflow-wrap: anywhere;
}

.mobile-shell__favorite-open:disabled,
.mobile-shell__history-open:disabled {
  cursor: not-allowed;
  opacity: 0.48;
}

.mobile-shell__history-view {
  display: grid;
  width: 36px;
  min-width: 36px;
  min-height: 34px;
  place-items: center;
  border: 1px solid color-mix(in srgb, var(--theme-accent) 42%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-accent) 13%, var(--theme-surface-card));
  color: var(--theme-text-primary);
  font-size: 11px;
  font-weight: 900;
}

.mobile-shell__favorite-remove,
.mobile-shell__history-remove {
  display: grid;
  place-items: center;
  color: var(--theme-text-muted);
}

.mobile-shell__empty-inline {
  text-align: center;
  font-size: 13px;
  font-weight: 800;
}

.mobile-shell__action-row,
.mobile-shell__display-row {
  display: grid;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 50px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 82%, transparent);
  color: var(--theme-text-primary);
  padding: 7px 9px;
  text-align: left;
}

.mobile-shell__footer-action {
  display: grid;
  grid-template-columns: 38px minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 52px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 82%, transparent);
  color: var(--theme-text-primary);
  padding: 7px 9px;
  text-align: left;
}

.mobile-shell__footer-action--warning {
  border-color: color-mix(in srgb, var(--theme-accent-warm) 48%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent-warm) 13%, var(--theme-surface-card));
}

.mobile-shell__footer-action--primary {
  border-color: color-mix(in srgb, var(--theme-accent) 54%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent) 15%, var(--theme-surface-card));
}

.mobile-shell__footer-action--danger {
  border-color: color-mix(in srgb, var(--theme-status-danger-border) 64%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-status-danger-surface) 72%, var(--theme-surface-card));
}

.mobile-shell__footer-action:disabled {
  cursor: not-allowed;
  opacity: 0.48;
}

.mobile-shell__action-row {
  grid-template-columns: 38px minmax(0, 1fr) auto;
}

.mobile-shell__action-row--no-leading {
  grid-template-columns: minmax(0, 1fr);
}

.mobile-shell__action-row--pseudocolor {
  min-height: 44px;
  grid-template-columns: minmax(0, 1fr) minmax(132px, 34%) auto;
  padding-block: 6px;
}

.mobile-shell__action-row--pseudocolor > span:not(.mobile-shell__swatch) {
  grid-column: 1;
  grid-row: 1;
}

.mobile-shell__action-row--pseudocolor .mobile-shell__swatch {
  position: relative;
  grid-column: 2;
  grid-row: 1;
  align-self: center;
  width: 100%;
  height: 16px;
  overflow: hidden;
  border-radius: 999px;
  background: color-mix(in srgb, var(--theme-surface-card) 70%, transparent);
  isolation: isolate;
}

.mobile-shell__choice-check {
  grid-column: -2 / -1;
  color: var(--theme-accent);
}

.mobile-shell__action-row--pseudocolor .mobile-shell__swatch::before {
  position: absolute;
  inset: -1px;
  border-radius: inherit;
  background: var(--mobile-pseudocolor-gradient);
  content: "";
  transform: translateZ(0);
}

.mobile-shell__action-row--active {
  border-color: var(--theme-selection-border);
  background: var(--theme-selection-surface);
  box-shadow: var(--theme-selection-shadow);
}

.mobile-shell__action-row strong,
.mobile-shell__action-row small,
.mobile-shell__footer-action strong,
.mobile-shell__footer-action small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-shell__action-row strong,
.mobile-shell__footer-action strong {
  font-size: 14px;
  line-height: 1.18;
}

.mobile-shell__action-row small,
.mobile-shell__footer-action small {
  margin-top: 3px;
  color: var(--theme-text-muted);
  font-size: 12px;
}

.mobile-shell__sheet--presentation-focused.mobile-shell__sheet--color .mobile-shell__sheet-content,
.mobile-shell__sheet--presentation-focused.mobile-shell__sheet--segmentation .mobile-shell__sheet-content {
  padding-bottom: 8px;
}

.mobile-shell__sheet--presentation-focused.mobile-shell__sheet--color .mobile-shell__action-list {
  gap: 5px;
}

.mobile-shell__sheet--presentation-focused.mobile-shell__sheet--color,
.mobile-shell__sheet--presentation-focused.mobile-shell__sheet--segmentation {
  height: min(64dvh, 500px);
  min-height: min(54dvh, 420px);
  max-height: min(64dvh, 500px);
}

.mobile-shell__swatch {
  display: block;
  width: 34px;
  height: 34px;
  border: 1px solid color-mix(in srgb, var(--theme-border-strong) 76%, transparent);
  border-radius: 8px;
}

.mobile-shell__action-row--pseudocolor .mobile-shell__swatch {
  width: 100%;
  height: 16px;
  border-radius: 999px;
}

.mobile-shell__display-row {
  grid-template-columns: minmax(0, 1fr) auto;
}

.mobile-shell__display-leading {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  font-size: 15px;
  font-weight: 900;
}

.mobile-shell__sheet--compare .mobile-shell__display-leading :is(strong, small) {
  display: block;
  white-space: normal;
  overflow-wrap: anywhere;
}

.mobile-shell__switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 42px;
  height: 24px;
  border: 1px solid color-mix(in srgb, var(--theme-border-strong) 78%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 88%, transparent);
}

.mobile-shell__switch span {
  width: 18px;
  height: 18px;
  margin-left: 3px;
  border-radius: 999px;
  background: var(--theme-text-muted);
  transition: transform 160ms ease, background 160ms ease;
}

.mobile-shell__switch--on {
  border-color: color-mix(in srgb, var(--theme-accent) 64%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent) 30%, var(--theme-surface-panel-solid));
}

.mobile-shell__switch--on span {
  transform: translateX(17px);
  background: var(--theme-accent);
}

.mobile-shell__plane-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 7px;
}

.mobile-shell__fps-control {
  display: grid;
  gap: 8px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 72%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 78%, transparent);
  padding: 10px 11px 9px;
}

.mobile-shell__fps-copy {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  color: var(--theme-text-muted);
  font-size: 12px;
  font-weight: 900;
}

.mobile-shell__fps-copy strong {
  color: var(--theme-text-primary);
  font-size: 14px;
}

.mobile-shell__fps-range {
  width: 100%;
  min-width: 0;
  accent-color: var(--theme-accent);
  touch-action: pan-x;
}

.mobile-shell__fps-ticks {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  color: var(--theme-text-muted);
  font-size: 10px;
  font-weight: 800;
  text-align: center;
}

.mobile-shell__plane-grid button {
  display: grid;
  gap: 2px;
  padding: 7px;
}

.mobile-shell__plane-grid small {
  color: var(--theme-text-muted);
  font-size: 10px;
}

.mobile-shell__fusion-color-targets {
  margin-bottom: 6px;
}

.mobile-shell__fusion-color-targets button {
  min-height: 44px;
  align-items: center;
}

.mobile-shell__tag-view {
  display: grid;
  grid-template-rows: auto auto minmax(0, 1fr);
  height: 100%;
  min-height: 0;
  background: var(--theme-surface-panel-solid);
}

.mobile-shell__tag-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-bottom: 1px solid color-mix(in srgb, var(--theme-border-soft) 68%, transparent);
}

.mobile-shell__tag-header strong,
.mobile-shell__tag-header span {
  display: block;
}

.mobile-shell__tag-header span {
  color: var(--theme-text-muted);
  font-size: 12px;
}

.mobile-shell__tag-header small {
  display: block;
  font-size: 12px;
  line-height: 1.35;
  color: var(--theme-text-primary);
}

.mobile-shell__tag-status {
  grid-row: 2 / -1;
  overflow-y: auto;
  padding: 16px;
  text-align: center;
}

.mobile-shell__tag-pager {
  display: inline-flex;
  flex: none;
  gap: 6px;
}

.mobile-shell__tag-pager button:disabled {
  opacity: 0.42;
}

.mobile-shell__tag-pager button {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 72%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 82%, transparent);
  color: var(--theme-text-primary);
}

.mobile-shell__tag-search {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  margin: 10px 10px 0;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 72%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 82%, transparent);
  color: var(--theme-text-muted);
  padding: 0 9px;
}

.mobile-shell__tag-search input {
  min-width: 0;
  height: 38px;
  border: 0;
  background: transparent;
  color: var(--theme-text-primary);
  font-size: 16px;
  outline: none;
}

.mobile-shell__tag-search input::placeholder {
  color: color-mix(in srgb, var(--theme-text-muted) 82%, transparent);
}

.mobile-shell__tag-search button {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 72%, transparent);
  color: var(--theme-text-secondary);
}

.mobile-shell__tag-list {
  min-height: 0;
  overflow: auto;
  padding: 10px;
}

.mobile-shell__tag-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 7px;
  margin-bottom: 7px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 78%, transparent);
  padding: 9px;
}

.mobile-shell__tag-row strong,
.mobile-shell__tag-row p {
  min-width: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.mobile-shell__tag-row span,
.mobile-shell__tag-row small {
  color: var(--theme-text-muted);
  font-size: 12px;
}

.mobile-shell__tag-row p {
  grid-column: 1 / -1;
  margin: 0;
  color: var(--theme-text-secondary);
  font-size: 12px;
}

.mobile-shell__tag-empty {
  display: grid;
  place-items: center;
  color: var(--theme-text-muted);
}

.mobile-shell__dialog-backdrop {
  position: fixed;
  inset: 0;
  z-index: 72;
  display: grid;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  place-items: center;
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  border: 0;
  margin: 0;
  background: rgba(0, 0, 0, 0.42);
  padding: max(10px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right))
    max(10px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
}

.mobile-shell__dialog-backdrop::backdrop {
  background: transparent;
}

.mobile-shell__dialog {
  display: grid;
  width: min(100%, 420px);
  max-height: 100%;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  gap: 14px;
  border: 1px solid color-mix(in srgb, var(--theme-border-strong) 78%, transparent);
  border-radius: 10px;
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 97%, transparent);
  color: var(--theme-text-primary);
  padding: 14px;
  box-shadow: 0 24px 70px rgba(0, 0, 0, 0.42);
}

.mobile-shell__dialog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.mobile-shell__dialog-header strong,
.mobile-shell__dialog-header small {
  display: block;
}

.mobile-shell__dialog-header strong {
  font-size: 17px;
  font-weight: 900;
}

.mobile-shell__dialog-header small {
  margin-top: 3px;
  color: var(--theme-text-muted);
  font-size: 12px;
  font-weight: 800;
}

.mobile-shell__dialog-close {
  display: grid;
  width: 38px;
  height: 38px;
  place-items: center;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 82%, transparent);
  color: var(--theme-text-primary);
}

.mobile-shell__dialog-form {
  gap: 10px;
}

@media (max-height: 400px) {
  .mobile-shell__dialog {
    gap: 8px;
    padding: 8px 12px;
  }

  .mobile-shell__dialog-form {
    gap: 6px;
  }
}

.mobile-shell__dialog-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.mobile-shell__dialog-button {
  min-height: 42px;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 70%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-card) 84%, transparent);
  color: var(--theme-text-primary);
  font-size: 14px;
  font-weight: 900;
}

.mobile-shell__dialog-button:only-child {
  grid-column: 1 / -1;
}

.mobile-shell__dialog-button--primary {
  border-color: color-mix(in srgb, var(--theme-accent) 58%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent) 20%, var(--theme-surface-card));
}

.mobile-shell__dialog-button:disabled {
  cursor: not-allowed;
  opacity: 0.48;
}

.mobile-shell__toast {
  position: fixed;
  left: 12px;
  right: 12px;
  bottom: calc(env(safe-area-inset-bottom, 0px) + 74px);
  z-index: 60;
  display: flex;
  align-items: center;
  gap: 10px;
  border: 1px solid color-mix(in srgb, var(--theme-border-strong) 82%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 94%, transparent);
  color: var(--theme-text-primary);
  padding: 10px 12px;
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.34);
}

.mobile-shell--home {
  /* Keep the choices still while a message appears. This row is part of
     the empty home screen only and never reduces the image area. */
  grid-template-rows: auto minmax(0, 1fr) minmax(calc(68px + env(safe-area-inset-bottom, 0px)), auto) auto;
}

.mobile-shell--home .mobile-shell__icp-footer {
  grid-row: 4;
}

.mobile-shell__notices {
  display: contents;
}

/* An expired view can return to the source chooser while the previous
   export is still being confirmed. Keep both notices outside the choices. */
.mobile-shell--home .mobile-shell__notices {
  display: grid;
  grid-row: 3;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 256px), 1fr));
  gap: 8px;
  align-items: center;
  align-self: center;
  justify-self: center;
  width: min(100% - 2 * max(12px, env(safe-area-inset-left), env(safe-area-inset-right)), 880px);
  margin-bottom: max(4px, env(safe-area-inset-bottom, 0px));
}

.mobile-shell--home .mobile-shell__export-notice :deep(.break-all) {
  word-break: normal;
}

.mobile-shell--home .mobile-shell__toast,
.mobile-shell--home .mobile-shell__export-notice {
  position: static;
  justify-self: center;
  width: min(100%, 480px);
  max-height: max(64px, 30dvh);
  overflow-y: auto;
  overflow-wrap: anywhere;
  touch-action: pan-y;
  padding-block: 6px;
}

@media (orientation: landscape) and (min-width: 430px) and (max-height: 520px) {
  .mobile-shell--home .mobile-shell__empty {
    padding-block: 4px;
  }

  .mobile-shell--home .mobile-shell__empty-panel {
    width: min(100%, 414px);
    padding-block: 8px;
  }

  .mobile-shell--home .mobile-shell__source-actions--web {
    margin-top: 6px;
  }

  .mobile-shell--home .mobile-shell__source-actions--web > button {
    grid-column: auto;
    display: flex;
    justify-content: center;
    gap: 5px;
    padding-inline: 4px;
    font-size: 14px;
  }
}

.mobile-shell__toast[data-tone="error"] {
  border-color: rgba(248, 113, 113, 0.55);
}

.mobile-shell__toast-message {
  min-width: 0;
  flex: 1;
  font-size: 13px;
  line-height: 1.35;
}

/* Keep opposite faces together in the two existing tool rows. */
@media (orientation: portrait), (min-height: 521px) {
  .mobile-shell__toolbar--orientation .mobile-shell__toolbar-row {
    display: none;
  }

  .mobile-shell__toolbar--orientation .mobile-shell__inline-tool-panel {
    grid-row: span 2;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    grid-template-rows: repeat(2, minmax(0, 1fr));
    grid-auto-flow: column;
    height: 100%;
    padding: 0;
    border: 0;
    background: none;
  }

  .mobile-shell__toolbar--orientation .mobile-shell__inline-tool-track {
    display: contents;
  }

  .mobile-shell__toolbar--orientation .mobile-shell__submenu-back,
  .mobile-shell__toolbar--orientation .mobile-shell__inline-tool,
  .mobile-shell__toolbar--orientation .mobile-shell__inline-tool-footer {
    min-width: 0;
    height: 100%;
  }

  .mobile-shell__toolbar--orientation .mobile-shell__inline-tool {
    padding: 2px;
  }

  .mobile-shell__toolbar--orientation .mobile-shell__inline-tool-label {
    font-size: 11px;
    line-height: 1.25;
  }

  .mobile-shell__toolbar--orientation .mobile-shell__orientation-option-label {
    flex-wrap: wrap;
    justify-content: center;
  }

  .mobile-shell__toolbar--orientation .mobile-shell__orientation-option-secondary {
    flex-basis: 100%;
    margin-left: 0;
    font-size: 12px;
  }

  .mobile-shell__toolbar--orientation .mobile-shell__inline-tool-footer {
    grid-area: 2 / 1;
  }

  .mobile-shell__toolbar--orientation .mobile-shell__inline-footer-action {
    width: 100%;
    flex-direction: column;
    gap: 2px;
    padding: 2px;
    white-space: normal;
    line-height: 1.1;
  }
}

@media (orientation: landscape) and (max-height: 520px) {
  .mobile-shell__empty {
    padding-block: 8px;
  }

  .mobile-shell__empty-panel {
    padding: 12px;
  }

  .mobile-shell__empty-title {
    font-size: 17px;
  }

  .mobile-shell__source-actions {
    margin-top: 0;
  }

  .mobile-shell__header {
    min-height: 48px;
    padding: calc(env(safe-area-inset-top, 0px) + 6px) max(10px, env(safe-area-inset-right)) 6px max(10px, env(safe-area-inset-left));
  }

  .mobile-shell__title {
    font-size: 14px;
  }

  .mobile-shell__slice-panel {
    padding: 5px max(10px, env(safe-area-inset-right)) 5px max(10px, env(safe-area-inset-left));
  }

  .mobile-shell--active-view .mobile-shell__header,
  .mobile-shell--active-view .mobile-shell__slice-panel {
    padding-left: max(8px, env(safe-area-inset-left));
    padding-right: max(8px, env(safe-area-inset-right));
  }

  .mobile-shell__slice-panel--mpr {
    grid-template-columns: minmax(138px, 160px) auto minmax(160px, 1fr) auto;
  }

  .mobile-shell__plane-tabs {
    grid-column: auto;
    min-width: 0;
  }

  .mobile-shell__plane-tabs button {
    min-height: 30px;
  }

  .mobile-shell__slice-copy {
    min-width: 48px;
  }

  .mobile-shell__slice-range {
    grid-column: auto;
  }

  .mobile-shell--active-view .mobile-shell__toolbar {
    --mobile-toolbar-row-height: 46px;
    display: flex;
    gap: 4px;
    min-width: 0;
    overflow-x: auto;
    touch-action: pan-x;
    overscroll-behavior-x: contain;
    padding: 4px max(6px, env(safe-area-inset-right)) calc(env(safe-area-inset-bottom, 0px) + 4px) max(6px, env(safe-area-inset-left));
    scrollbar-width: none;
  }

  .mobile-shell__toolbar-row {
    display: contents;
  }

  .mobile-shell__toolbar--threshold .mobile-shell__segmentation-control {
    flex: 1 0 260px;
  }

  .mobile-shell__toolbar--inline .mobile-shell__toolbar-row {
    display: none;
  }

  .mobile-shell__inline-tool-panel {
    flex: 1;
  }

  .mobile-shell__tool {
    flex: 1 0 auto;
    height: var(--mobile-toolbar-row-height);
    gap: 2px;
    font-size: 10px;
  }

  .mobile-shell__sheet-backdrop {
    justify-content: flex-end;
  }

  .mobile-shell__sheet {
    width: min(100%, calc(460px + env(safe-area-inset-right)));
    max-height: 100%;
    padding-top: env(safe-area-inset-top);
    border-radius: 10px 0 0 10px;
  }

  .mobile-shell__sheet-handle {
    display: none;
  }

  .mobile-shell__sheet--presentation-menu,
  .mobile-shell__sheet--presentation-menu.mobile-shell__sheet--color {
    height: 100%;
    min-height: 0;
    max-height: 100%;
  }

  .mobile-shell__series-actions {
    grid-template-columns: repeat(auto-fit, minmax(88px, 1fr));
  }

  .mobile-shell__series-actions button {
    min-height: 40px;
  }

  .mobile-shell__toast {
    bottom: calc(env(safe-area-inset-bottom, 0px) + 54px);
  }
}

@media (orientation: landscape) and (min-width: 568px) and (min-height: 224px) and (max-height: 520px) {
  /* The rail stays the same size when changing tools so the image does not re-fit. */
  .mobile-shell--active-view {
    grid-template-columns: minmax(0, 1fr) clamp(276px, 38vw, 334px);
    grid-template-rows: auto auto minmax(0, 1fr);
    padding-inline: env(safe-area-inset-left, 0px) env(safe-area-inset-right, 0px);
  }

  .mobile-shell--active-view .mobile-shell__viewer {
    grid-column: 1;
    grid-row: 1 / -1;
  }

  .mobile-shell--active-view .mobile-shell__header,
  .mobile-shell--active-view .mobile-shell__slice-panel,
  .mobile-shell--active-view .mobile-shell__toolbar {
    grid-column: 2;
    min-width: 0;
    padding-inline: 8px;
  }

  .mobile-shell--active-view .mobile-shell__slice-panel {
    grid-template-columns: max-content minmax(52px, 1fr) max-content;
  }

  .mobile-shell--active-view .mobile-shell__plane-tabs {
    grid-column: 1 / -1;
  }

  .mobile-shell--active-view .mobile-shell__toolbar {
    grid-row: 3;
    min-height: 0;
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    grid-auto-rows: minmax(48px, 1fr);
    gap: 5px;
    padding-top: 8px;
    padding-bottom: max(8px, env(safe-area-inset-bottom));
    touch-action: pan-y;
    overflow: hidden auto;
    overscroll-behavior: contain;
  }

  .mobile-shell--active-view .mobile-shell__tool {
    height: 100%;
    text-align: center;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .mobile-shell--active-view .mobile-shell__toolbar--inline {
    display: block;
    touch-action: auto;
  }

  .mobile-shell--active-view .mobile-shell__toolbar .mobile-shell__inline-tool-panel {
    height: 100%;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    grid-auto-rows: minmax(54px, 1fr);
    gap: 5px;
    padding: 0;
    border: 0;
    background: none;
  }

  .mobile-shell--active-view .mobile-shell__toolbar--threshold {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(48px, 1fr);
  }

  .mobile-shell--active-view .mobile-shell__toolbar--threshold .mobile-shell__inline-tool-panel {
    grid-template-columns: 1.2fr 1fr 1fr minmax(40px, 0.8fr);
    grid-auto-rows: minmax(44px, 1fr);
  }

  @media (min-height: 310px) {
    .mobile-shell__segmentation-control {
      grid-template-columns: minmax(0, 1fr);
      gap: 4px;
    }

    .mobile-shell__segmentation-field {
      grid-template-columns: minmax(42px, max-content) minmax(0, 1fr) 80px;
    }
  }

  .mobile-shell__inline-tool-track {
    display: contents;
  }

  .mobile-shell--active-view .mobile-shell__submenu-back,
  .mobile-shell--active-view .mobile-shell__inline-tool {
    width: 100%;
    min-width: 0;
    height: 100%;
    grid-template-columns: minmax(0, 1fr);
    justify-items: center;
    align-content: center;
    gap: 2px;
    padding: 2px;
    font-size: 10px;
  }

  .mobile-shell__submenu-back::after {
    content: attr(aria-label);
  }

  .mobile-shell--active-view .mobile-shell__inline-tool-label {
    position: static;
    width: 100%;
    height: auto;
    clip-path: none;
    font-size: 10px;
    text-align: center;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .mobile-shell--active-view .mobile-shell__inline-tool-icon {
    justify-self: center;
  }

  .mobile-shell__orientation-option-label {
    display: inline-grid;
    grid-template-columns: max-content max-content;
    row-gap: 3px;
    white-space: nowrap;
  }

  .mobile-shell__orientation-option-secondary {
    grid-column: 1 / -1;
    margin-left: 0;
    font-size: 11px;
  }

  .mobile-shell__inline-playback,
  .mobile-shell__inline-tool-footer {
    grid-column: span 2;
  }
}

.mobile-shell__segmentation-field--signed {
  grid-template-columns: 54px minmax(0, 1fr) 84px;
}
@media (max-width: 440px), (max-height: 309px) {
  .mobile-shell__segmentation-control--hu {
    grid-template-columns: minmax(178px, 1.46fr) minmax(120px, 1fr);
    gap: 4px;
  }
  .mobile-shell__segmentation-control--hu .mobile-shell__segmentation-field {
    gap: 3px;
  }
  .mobile-shell__segmentation-field--signed {
    grid-template-columns: 50px minmax(0, 1fr) 80px;
  }
  .mobile-shell__segmentation-control--hu label {
    grid-template-columns: auto minmax(0, 1fr) 50px;
  }
}
@media (max-height: 309px) and (min-width: 568px), (max-width: 316px) {
  .mobile-shell__toolbar--threshold { grid-auto-rows: auto; }
  .mobile-shell__segmentation-control--hu {
    grid-template-columns: minmax(0, 1fr);
    gap: 3px;
  }
}
</style>
