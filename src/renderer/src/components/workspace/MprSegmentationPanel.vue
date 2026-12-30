<script setup lang="ts">
import { MPR_SEGMENTATION_OFFLINE, segmentationRejectionText, type SegmentationDelivery } from '../../composables/workspace/segmentation/mprSegmentationDelivery'
import { createSegmentationNumberReader } from '../../composables/measurements/mprSegmentationEdit'
import { ctAiEnabled } from '../../composables/ui/ctAiPreference'
defineOptions({
  inheritAttrs: false
})

import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { VIEW_RESIZE_BUSY } from '../../composables/workspace/core/resizeRenderScheduler'
import { segmentationDepthMaximum, segmentationThreshold, thresholdEdit, withPetSegmentationContext } from '../../composables/measurements/mprSegmentationThreshold'
import AppIcon from '../AppIcon.vue'
import ThresholdNumber from './ThresholdNumber.vue'
import HuIntervalLimit from './HuIntervalLimit.vue'
import { getPresentedMprDataVersion } from '../../rendering/presentedExportFrame'
import { useUiPreferences } from '../../composables/ui/useUiPreferences'
import { formatMeasurementNumber } from '../../rendering/slice/measurementPrecision'
import {
  MPR_SEGMENTATION_SIDECAR_EXTENSION,
  SegmentationSourceError,
  buildMprSegmentationSidecar,
  buildMprSegmentationSidecarFileName,
  mergeMprSegmentationSidecarItems,
  parseMprSegmentationSidecarText
} from '../../composables/workspace/segmentation/mprSegmentationSidecar'
import { dispatchWorkspaceStatusToast } from '../../composables/workspace/tasks/workspaceStatus'
import { chooseCustomExportDirectory, saveBinaryFile, type SaveFilePreference } from '../../platform/exporting'
import { viewerRuntime } from '../../platform/runtime'
import {
  MPR_SEGMENTATION_DEPTH_LIMITS,
  MPR_SEGMENTATION_MAX_THRESHOLD_REGIONS,
  MPR_SEGMENTATION_MAX_VOI_SPHERES,
  createDefaultMprSegmentationConfig,
  normalizeMprSegmentationConfig,
  supportsHuInterval,
  normalizeMprSegmentationPanelState,
  resolveMprLegacyVoiSphere,
  type MprSegmentationConfigActionType,
  type MprSegmentationConfig,
  type MprSegmentationPanelState,
  type MprPlaneInfo,
  type MprThresholdRegion,
  type MprVoiSphere,
  type MprViewportKey,
  type PetInfo
} from '../../types/viewer'

const props = defineProps<{
  config: MprSegmentationConfig
  tabKey?: string | null
  viewportViewIds?: Partial<Record<MprViewportKey, string>>
  panelState?: MprSegmentationPanelState | null
  viewportPlanes?: Partial<Record<MprViewportKey, MprPlaneInfo | null>> | null
  embedded?: boolean
  mobile?: boolean
  isProcessing?: boolean
  previewing?: boolean
  delivery?: SegmentationDelivery | null
  seriesId?: string | null
  seriesLabel?: string | null
  petInfo?: PetInfo | null
}>()

const emit = defineEmits<{
  close: []
  automatic: []
  configChange: [config: MprSegmentationConfig, actionType?: MprSegmentationConfigActionType]
  panelStateChange: [state: Partial<MprSegmentationPanelState>]
  modeChange: [mode: 'segmentation:threshold' | 'segmentation:voi', viewportKey?: string | null]
}>()

type PanelActionType = MprSegmentationConfigActionType

const PANEL_MARGIN_PX = 12
const DEFAULT_PANEL_TOP_PX = 80
const DEFAULT_PANEL_RIGHT_PX = 16
const DEFAULT_PANEL_WIDTH_PX = 520

interface PanelPosition {
  x: number
  y: number
}

interface PendingExportConfirmation {
  dataVersion: string
  defaultFileNameStem: string
  fileNameStem: string
  directoryPath: string | null
  selectedThresholdRegionIds: Set<string>
  selectedVoiSphereIds: Set<string>
}

type SegmentationMode = 'segmentation:threshold' | 'segmentation:voi'

const draftConfig = ref<MprSegmentationConfig | null>(null)
const localDraftActive = ref(false)
const previewing = computed(() => (!!props.previewing && !deliveryProblem.value) || localDraftActive.value)
const embeddedMode = ref<SegmentationMode>('segmentation:threshold')
const importInputRef = ref<HTMLInputElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
const recordListRef = ref<HTMLElement | null>(null)
const panelPosition = ref<PanelPosition | null>(null)
const panelDragState = ref<{ pointerId: number; offsetX: number; offsetY: number } | null>(null)
const pendingExportConfirmation = ref<PendingExportConfirmation | null>(null)
const openMetricHelpKey = ref<string | null>(null)
const { exportPreference, locale, measurementDecimalPlaces } = useUiPreferences()
const displayedConfig = computed(() =>
  withPetSegmentationContext(draftConfig.value ?? normalizeMprSegmentationConfig(props.config), props.petInfo)
)
const intensityContext = computed(() => displayedConfig.value.intensityContext)
const isPetSegmentation = computed(() =>
  props.petInfo != null ||
  ['PT', 'PET'].includes(String(intensityContext.value?.modality ?? '').trim().toUpperCase())
)
const intensityUnitLabel = computed(() =>
  String(intensityContext.value?.label ?? intensityContext.value?.unit ?? (isPetSegmentation.value ? 'PET' : 'HU'))
)
const intensityUnit = computed(() => intensityContext.value?.unit || (isPetSegmentation.value ? null : 'HU'))
// A resize or a just-completed edit can leave no confirmed pixels for one
// paint. Preserve drafts for that gap, but retire them on a different volume.
const visibleVolume = computed(() => getPresentedMprDataVersion(props.viewportViewIds))
const draftVolume = ref(visibleVolume.value)
watch(visibleVolume, version => {
  if (!version) return
  if (draftVolume.value && version !== draftVolume.value) invalidateFileSelection()
  draftVolume.value = version
}, { flush: 'sync' })
const resizing = inject(VIEW_RESIZE_BUSY, null)
const offline = inject(MPR_SEGMENTATION_OFFLINE, ref(false))
const editSession = ref(0)
const frameBusy = computed(() => offline.value || !visibleVolume.value || previewing.value || resizing?.value === true)
const importBlocked = computed(() => {
  if (offline.value || previewing.value || resizing?.value) return true
  const version = getPresentedMprDataVersion(props.viewportViewIds, 'choose-import')
  return !version || (!!props.delivery && props.delivery.dataVersion !== version)
})
// Socket progress can end before any pane has painted the new volume.
// A drag already bound to this volume must still be able to finish.
const awaitingPixels = computed(() => {
  if (offline.value) return true
  if (!props.config.supportsDataVersionCheck) return false
  const active = props.delivery
  if (active && active.revision === props.config.clientRevision) {
    if (visibleVolume.value && visibleVolume.value !== active.dataVersion) return true
    if (active.state === 'moving') return false
  }
  return !visibleVolume.value
})
const readingImport = ref<number | null>(null)
const showingProgress = computed(() => readingImport.value !== null || props.isProcessing || resizing?.value === true ||
  (awaitingPixels.value && displayedConfig.value.thresholdRegions.length > 0))
const allowsInterval = computed(() => !isPetSegmentation.value && supportsHuInterval(props.config))
function editUpper(region: MprThresholdRegion, upperThreshold?: number): void {
  if (frameBusy.value || !allowsInterval.value || thresholdControl(region).relative) return
  if (!getPresentedMprDataVersion(props.viewportViewIds)) return sourceError()
  const lower = thresholdControl(region).absolute
  patchRegion(region.id, { thresholdValue: lower, thresholdHu: lower, upperThreshold, stats: null }, 'end')
}
const regions = computed(() => displayedConfig.value.thresholdRegions)
const voiSpheres = computed(() => displayedConfig.value.voiSpheres)
const selectedRegion = computed(() =>
  regions.value.find((region) => region.id === displayedConfig.value.selectedRegionId) ?? null
)
const isZh = computed(() => locale.value === 'zh-CN')
const deliveryProblem = computed(() => segmentationRejectionText(props.delivery?.state, isZh.value))
const exportBlocked = computed(() => frameBusy.value || Boolean(props.delivery))
const editingMessage = computed(() => deliveryProblem.value ? (isZh.value ? '未确认' : 'Unconfirmed') : previewing.value
  ? (isZh.value ? '预览 · 统计待更新' : 'Preview · Metrics pending')
  : props.isProcessing && (regions.value.some(item => item.enabled && !item.stats) || voiSpheres.value.some(item => item.enabled && !item.stats))
    ? (isZh.value ? '计算中' : 'Calculating') : '')
const descriptionPlaceholder = computed(() => isZh.value ? '描述信息' : 'Description')
const panelCopy = computed(() => isZh.value
  ? {
      eyebrow: '分割',
      title: '阈值分割与球形 VOI',
      updating: '更新中',
      preview: '预览',
      import: '导入',
      importing: '导入中',
      reading: '正在读取分割文件，关闭面板将取消导入',
      cancelled: '已取消导入，分割文件未应用。',
      export: '导出',
      close: '关闭',
      emptyThreshold: '拖动绘制矩形选区。默认选取大于阈值的体素。',
      hideRegion: '隐藏分割',
      showRegion: '显示分割',
      deleteRegion: '删除分割',
      includeInExport: '包含在导出中',
      color: '颜色',
      description: '描述',
      absolute: '绝对值',
      percent: '百分比',
      depth: '深度',
      voiTitle: 'VOI 球体',
      voiEmpty: '在 VOI 模式中绘制圆形区域',
      item: '项',
      radius: '半径',
      hideVoi: '隐藏 VOI',
      showVoi: '显示 VOI',
      deleteVoi: '删除 VOI',
      clearRegions: '清除分割',
      clearAll: '全部清除',
      exportNoSelection: '请选择至少一个分割或 VOI 项。',
      exportConfirmTitle: '导出分割文件',
      exportConfirmMessage: (count: number) => `确认导出 ${count} 个分割项？`,
      exportPathLabel: '保存位置',
      exportFileLabel: '文件名',
      exportChoosePath: '选择',
      exportSuffixLabel: '固定格式',
      cancel: '取消',
      confirmExport: '确认导出',
      exportSuccess: '分割文件已导出',
      exportFailure: '分割导出失败',
      exportPathChooseFailure: '选择导出路径失败',
      importSuccess: '已导入分割项',
      importSkipped: (count: number) => `已达到数量上限，跳过 ${count} 个分割项。`,
      importFailure: '无法导入分割文件。请检查文件格式、区域坐标和阈值设置。',
      sourceError: '无法确认分割文件来源与当前影像一致。请核对序列并等待影像加载完毕。',
      unitError: '分割阈值与当前影像的计量单位不一致。请核对 PET 单位。',
      legacyUnit: (unit: string) => `旧文件未记录绝对阈值的单位。仅当原阈值以 ${unit} 计算时才能导入。确认继续？`,
      legacy: '旧版分割文件缺少影像来源校验。请核对患者、序列和位置。确认导入到当前影像？'
    }
  : {
      eyebrow: 'Segmentation',
      title: 'Threshold regions and spherical VOI',
      updating: 'Updating',
      preview: 'Preview',
      import: 'Import',
      importing: 'Importing',
      reading: 'Reading segmentation file. Closing this panel cancels the import.',
      cancelled: 'Import cancelled. The segmentation file was not applied.',
      export: 'Export',
      close: 'Close',
      emptyThreshold: 'Draw a rectangle. By default, voxels above the threshold are selected.',
      hideRegion: 'Hide region',
      showRegion: 'Show region',
      deleteRegion: 'Delete region',
      includeInExport: 'Include in export',
      color: 'Color',
      description: 'Description',
      absolute: 'Absolute',
      percent: 'Percent',
      depth: 'Depth',
      voiTitle: 'VOI sphere',
      voiEmpty: 'Draw a circle in VOI mode',
      item: 'item',
      radius: 'Radius',
      hideVoi: 'Hide VOI',
      showVoi: 'Show VOI',
      deleteVoi: 'Delete VOI',
      clearRegions: 'Clear regions',
      clearAll: 'Clear all',
      exportNoSelection: 'Select at least one segmentation or VOI item.',
      exportConfirmTitle: 'Export segmentation file',
      exportConfirmMessage: (count: number) => `Export ${count} segmentation item${count === 1 ? '' : 's'}?`,
      exportPathLabel: 'Save location',
      exportFileLabel: 'File name',
      exportChoosePath: 'Choose',
      exportSuffixLabel: 'Fixed format',
      cancel: 'Cancel',
      confirmExport: 'Export',
      exportSuccess: 'Segmentation file exported',
      exportFailure: 'Failed to export segmentation',
      exportPathChooseFailure: 'Failed to choose export location',
      importSuccess: 'Imported segmentation items',
      importSkipped: (count: number) => `Skipped ${count} item${count === 1 ? '' : 's'} because the limit was reached.`,
      importFailure: 'Cannot import the segmentation file. Check its format, coordinates and threshold settings.',
      sourceError: 'Cannot verify the segmentation source against this image. Check the series and wait for it to load.',
      unitError: 'The threshold unit does not match this image. Check the PET unit.',
      legacyUnit: (unit: string) => `This older file does not identify the absolute threshold unit. Import only if the original unit was ${unit}. Continue?`,
      legacy: 'This older file cannot verify the source images. Check the patient, series and position. Import into this image?'
    }
)
const emptyThresholdMessage = computed(() => {
  if (!isPetSegmentation.value) {
    return panelCopy.value.emptyThreshold
  }
  return isZh.value
    ? `在阈值分割模式中绘制一个或多个矩形区域。每个区域使用 ${intensityUnitLabel.value} > 阈值，也可按区域最大值百分比设置。`
    : `Draw one or more rectangles in threshold mode. Each region uses ${intensityUnitLabel.value} > threshold, or a percentage of the regional maximum.`
})
const statsCopy = computed(() => ({
  calculating: isZh.value ? '正在计算分割体积指标…' : 'Calculating segmentation volume metrics…',
  empty: isZh.value ? '没有体素满足当前阈值。' : 'No voxels satisfy the current threshold.',
  error: isZh.value ? '指标计算失败' : 'Metric calculation failed',
  retry: isZh.value ? '重试' : 'Retry'
}))
const panelRootStyle = computed<Record<string, string>>(() => {
  if (props.embedded) {
    return {} as Record<string, string>
  }
  const position = panelPosition.value
  if (position) {
    return {
      left: `${position.x}px`,
      top: `${position.y}px`,
      right: 'auto',
      maxHeight: `calc(100vh - ${PANEL_MARGIN_PX * 2}px)`
    }
  }
  return {
    left: 'auto',
    right: `${DEFAULT_PANEL_RIGHT_PX}px`,
    top: `${DEFAULT_PANEL_TOP_PX}px`,
    maxHeight: `calc(100vh - ${PANEL_MARGIN_PX * 2}px)`
  }
})

function emitPanelStatePatch(patch: Partial<MprSegmentationPanelState>): void {
  const current = normalizeMprSegmentationPanelState(props.panelState)
  emit('panelStateChange', normalizeMprSegmentationPanelState({ ...current, ...patch }, current))
}

function restorePanelScrollPosition(): void {
  const targetScrollTop = normalizeMprSegmentationPanelState(props.panelState).scrollTop
  nextTick(() => {
    const element = recordListRef.value
    if (!element) {
      return
    }
    if (Math.abs(element.scrollTop - targetScrollTop) > 1) {
      element.scrollTop = targetScrollTop
    }
  })
}

function handleRecordListScroll(): void {
  const element = recordListRef.value
  if (!element) {
    return
  }
  emitPanelStatePatch({ scrollTop: element.scrollTop })
}

watch(
  [
    () => props.tabKey,
    () => props.seriesId,
    () => props.config.clientRevision
  ],
  () => {
    localDraftActive.value = false
    draftConfig.value = null
    const nextState = normalizeMprSegmentationPanelState(props.panelState)
    if (nextState.selectedKind === 'voi') {
      embeddedMode.value = 'segmentation:voi'
      if (
        nextState.expandedVoiId &&
        displayedConfig.value.selectedVoiId !== nextState.expandedVoiId &&
        voiSpheres.value.some((sphere) => sphere.id === nextState.expandedVoiId)
      ) {
        emitPatch({ selectedRegionId: null, selectedVoi: true, selectedVoiId: nextState.expandedVoiId }, 'select')
      }
    } else if (nextState.selectedKind === 'threshold') {
      embeddedMode.value = 'segmentation:threshold'
      if (
        nextState.expandedRegionId &&
        displayedConfig.value.selectedRegionId !== nextState.expandedRegionId &&
        regions.value.some((region) => region.id === nextState.expandedRegionId)
      ) {
        emitPatch({ selectedRegionId: nextState.expandedRegionId, selectedVoi: false, selectedVoiId: null }, 'select')
      }
    }
    restorePanelScrollPosition()
  },
  { immediate: true }
)

watch(
  () => props.panelState?.scrollTop,
  () => restorePanelScrollPosition()
)

watch(
  () => props.config,
  () => {
    if (draftConfig.value && localDraftActive.value) {
      return
    }
    draftConfig.value = null
  },
  { deep: true }
)

watch(
  () => regions.value.map((region) => [
    region.id,
    region.box.centerWorld.join(','),
    region.box.normalWorld.join(','),
    region.box.depthMm,
    props.viewportPlanes?.[region.box.sourceViewport]?.volumeBoundsWorld
      ?.flat()
      .join(',')
  ].join(':')).join('|'),
  () => {
    if (localDraftActive.value) {
      return
    }
    const overflowingRegion = regions.value.find((region) => region.box.depthMm > getDepthMaximum(region) + 1e-3)
    if (!overflowingRegion) {
      return
    }
    patchRegion(
      overflowingRegion.id,
      {
        box: {
          ...overflowingRegion.box,
          depthMm: getDepthMaximum(overflowingRegion)
        },
        stats: null
      },
      'end'
    )
  }
)

watch(
  () => [displayedConfig.value.selectedVoi, displayedConfig.value.selectedVoiId, displayedConfig.value.selectedRegionId] as const,
  ([selectedVoi, selectedVoiId, selectedRegionId]) => {
    if (selectedVoi || selectedVoiId) {
      embeddedMode.value = 'segmentation:voi'
      return
    }
    if (selectedRegionId) {
      embeddedMode.value = 'segmentation:threshold'
    }
  },
  { immediate: true }
)

const exportableItemCount = computed(() => regions.value.length + voiSpheres.value.length)
const isEmbeddedVoiMode = computed(() => props.embedded && embeddedMode.value === 'segmentation:voi')
const currentModeClearDisabled = computed(() => isEmbeddedVoiMode.value ? voiSpheres.value.length === 0 : regions.value.length === 0)
const currentModeClearLabel = computed(() => isEmbeddedVoiMode.value ? (isZh.value ? '清除 VOI' : 'Clear VOI') : panelCopy.value.clearRegions)
const currentModeClearIcon = computed(() => isEmbeddedVoiMode.value ? 'segmentation-voi' : 'segmentation-threshold')
const hasAnySegmentationItems = computed(() => regions.value.length > 0 || voiSpheres.value.length > 0)
const pendingExportSelectedCount = computed(() => {
  const request = pendingExportConfirmation.value
  if (!request) {
    return 0
  }
  return regions.value.filter((region) => request.selectedThresholdRegionIds.has(region.id)).length +
    voiSpheres.value.filter((sphere) => request.selectedVoiSphereIds.has(sphere.id)).length
})
watch(() => props.delivery, delivery => {
  if (delivery) pendingExportConfirmation.value = null
})
const isExportConfirmOpen = computed(() => pendingExportConfirmation.value !== null)
const isDesktopRuntime = computed(() => viewerRuntime.platform === 'desktop')

function emitConfig(config: MprSegmentationConfig, actionType: PanelActionType = 'end'): void {
  if (offline.value) return
  const normalized = normalizeMprSegmentationConfig(config)
  if (actionType === 'local') {
    localDraftActive.value = true
    draftConfig.value = normalized
    emit('configChange', normalized, actionType)
    return
  }

  if (actionType === 'select' || actionType === 'style') {
    localDraftActive.value = false
    draftConfig.value = normalized
    emit('configChange', normalized, actionType)
    return
  }

  if (actionType === 'move') {
    localDraftActive.value = true
    draftConfig.value = normalized
    emit('configChange', normalized, actionType)
  } else {
    localDraftActive.value = false
    draftConfig.value = null
    emit('configChange', normalized, actionType)
  }
}

function getMprSegmentationFileNameStem(fileName: string): string {
  const suffix = `.${MPR_SEGMENTATION_SIDECAR_EXTENSION}`
  return fileName.toLowerCase().endsWith(suffix)
    ? fileName.slice(0, -suffix.length)
    : fileName.replace(/\.json$/i, '')
}

function normalizeExportFileNameStem(fileNameStem: string, fallbackStem: string): string {
  const sanitized = fileNameStem
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\.+$/g, '')
    .trim()
  return sanitized || fallbackStem
}

function buildExportFileName(fileNameStem: string, fallbackStem: string): string {
  return `${normalizeExportFileNameStem(fileNameStem, fallbackStem)}.${MPR_SEGMENTATION_SIDECAR_EXTENSION}`
}

function getExportSavePreference(directoryPath?: string | null): SaveFilePreference {
  if (viewerRuntime.platform === 'desktop') {
    const directory = directoryPath?.trim()
    return directory
      ? {
          ...exportPreference.value,
          locationMode: 'custom',
          desktopDirectory: directory
        }
      : {
          ...exportPreference.value,
          locationMode: 'default'
        }
  }
  return {
    ...exportPreference.value,
    locationMode: 'default'
  }
}

async function resolveExportConfirmLocation(): Promise<string | null> {
  if (viewerRuntime.platform !== 'desktop') {
    return null
  }
  if (exportPreference.value.locationMode === 'custom') {
    return exportPreference.value.desktopDirectory?.trim() || null
  }
  try {
    const defaultDirectory = await window.viewerApi?.getDefaultExportDirectory?.()
    return typeof defaultDirectory === 'string' && defaultDirectory.trim() ? defaultDirectory.trim() : null
  } catch {
    return null
  }
}

function getAppVersion(): string | null {
  return typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : null
}

watch(offline, unavailable => {
  if (!unavailable) return
  editSession.value++
  localDraftActive.value = false
  draftConfig.value = null
  invalidateFileSelection()
}, { flush: 'sync' })

let sourceGeneration = 0
let pendingImport: { dataVersion: string; generation: number } | null = null
let cancelImportWait: (() => void) | null = null
function invalidateFileSelection(): void {
  ++sourceGeneration
  readingImport.value = null
  cancelImportWait?.()
  pendingImport = null
  pendingExportConfirmation.value = null
}
watch(() => JSON.stringify([props.tabKey, props.seriesId, props.viewportViewIds, props.petInfo?.petUnit, intensityUnit.value]),
  invalidateFileSelection, { flush: 'sync' })

function sourceError(): void {
  dispatchWorkspaceStatusToast(panelCopy.value.sourceError, 'error', { durationMs: 6000 })
}

function unitError(): void {
  dispatchWorkspaceStatusToast(panelCopy.value.unitError, 'error', { durationMs: 6000 })
}

function unitMatchesImage(): boolean {
  return Boolean(intensityUnit.value && (!props.petInfo?.petUnit || props.petInfo.petUnit === intensityUnit.value))
}

async function requestExportSelectedSegmentation(): Promise<void> {
  if (previewing.value || props.delivery) return
  if (exportableItemCount.value <= 0) {
    dispatchWorkspaceStatusToast(panelCopy.value.exportNoSelection, 'warning')
    return
  }

  const dataVersion = getPresentedMprDataVersion(props.viewportViewIds)
  if (!dataVersion) return sourceError()
  readingImport.value = null
  const generation = ++sourceGeneration
  const directoryPath = await resolveExportConfirmLocation()
  if (generation !== sourceGeneration || previewing.value || props.delivery) return
  if (getPresentedMprDataVersion(props.viewportViewIds) !== dataVersion) return sourceError()
  const defaultFileNameStem = getMprSegmentationFileNameStem(buildMprSegmentationSidecarFileName())
  pendingExportConfirmation.value = {
    dataVersion,
    defaultFileNameStem,
    fileNameStem: defaultFileNameStem,
    directoryPath,
    selectedThresholdRegionIds: new Set(regions.value.map((region) => region.id)),
    selectedVoiSphereIds: new Set(voiSpheres.value.map((sphere) => sphere.id))
  }
}

function closeExportConfirmDialog(): void {
  pendingExportConfirmation.value = null
}

function updatePendingExportFileNameStem(value: string): void {
  if (!pendingExportConfirmation.value) {
    return
  }
  pendingExportConfirmation.value.fileNameStem = value
}

function updatePendingExportDirectoryPath(value: string): void {
  if (!pendingExportConfirmation.value) {
    return
  }
  pendingExportConfirmation.value.directoryPath = value
}

function isPendingExportRegionSelected(regionId: string): boolean {
  return pendingExportConfirmation.value?.selectedThresholdRegionIds.has(regionId) ?? false
}

function isPendingExportVoiSelected(sphereId: string): boolean {
  return pendingExportConfirmation.value?.selectedVoiSphereIds.has(sphereId) ?? false
}

function updatePendingExportRegionSelection(regionId: string, checked: boolean): void {
  const request = pendingExportConfirmation.value
  if (!request) {
    return
  }
  const next = new Set(request.selectedThresholdRegionIds)
  if (checked) {
    next.add(regionId)
  } else {
    next.delete(regionId)
  }
  pendingExportConfirmation.value = {
    ...request,
    selectedThresholdRegionIds: next
  }
}

function updatePendingExportVoiSelection(sphereId: string, checked: boolean): void {
  const request = pendingExportConfirmation.value
  if (!request) {
    return
  }
  const next = new Set(request.selectedVoiSphereIds)
  if (checked) {
    next.add(sphereId)
  } else {
    next.delete(sphereId)
  }
  pendingExportConfirmation.value = {
    ...request,
    selectedVoiSphereIds: next
  }
}

async function choosePendingExportDirectory(): Promise<void> {
  const request = pendingExportConfirmation.value
  if (!request) return
  try {
    const selectedDirectory = await chooseCustomExportDirectory()
    if (request === pendingExportConfirmation.value && selectedDirectory?.desktopDirectory) {
      request.directoryPath = selectedDirectory.desktopDirectory
    }
  } catch {
    dispatchWorkspaceStatusToast(panelCopy.value.exportPathChooseFailure, 'error')
  }
}

async function confirmPendingExport(): Promise<void> {
  const exportRequest = pendingExportConfirmation.value
  if (!exportRequest || exportBlocked.value) {
    return
  }
  if (pendingExportSelectedCount.value <= 0) {
    dispatchWorkspaceStatusToast(panelCopy.value.exportNoSelection, 'warning')
    return
  }
  pendingExportConfirmation.value = null
  if (getPresentedMprDataVersion(props.viewportViewIds) !== exportRequest.dataVersion) return sourceError()
  if (!unitMatchesImage()) return unitError()

  try {
    const sidecar = buildMprSegmentationSidecar({
      appVersion: getAppVersion(),
      config: { ...displayedConfig.value, intensityContext: { ...intensityContext.value, unit: intensityUnit.value! } },
      selectedThresholdRegionIds: exportRequest.selectedThresholdRegionIds,
      selectedVoiSphereIds: exportRequest.selectedVoiSphereIds,
      source: {
        dataVersion: exportRequest.dataVersion,
        seriesId: props.seriesId ?? null,
        viewType: 'MPR'
      }
    })
    const data = new TextEncoder().encode(JSON.stringify(sidecar, null, 2))
    const result = await saveBinaryFile({
      data,
      fileName: buildExportFileName(exportRequest.fileNameStem, exportRequest.defaultFileNameStem),
      mimeType: 'application/json',
      preference: getExportSavePreference(exportRequest.directoryPath)
    })
    dispatchWorkspaceStatusToast(panelCopy.value.exportSuccess, 'success', {
      canOpenLocation: result.mode === 'filesystem',
      detail: result.locationDescription,
      directoryPath: result.directoryPath ?? null,
      filePath: result.filePath ?? null
    })
  } catch {
    dispatchWorkspaceStatusToast(panelCopy.value.exportFailure, 'error', { durationMs: 6000 })
  }
}

function openImportFilePicker(): void {
  if (previewing.value || resizing?.value) return
  const dataVersion = getPresentedMprDataVersion(props.viewportViewIds, 'choose-import')
  if (!dataVersion || (props.delivery && props.delivery.dataVersion !== dataVersion)) return sourceError()
  cancelImportWait?.()
  readingImport.value = null
  pendingImport = { generation: ++sourceGeneration, dataVersion }
  importInputRef.value?.click()
}

// A local file can finish reading between the state message and the next
// paint. Nothing can be applied until the ordinary frame check succeeds.
function waitForImportPaint(dataVersion: string): Promise<void> {
  return new Promise(resolve => {
    function finish(): void {
      clearTimeout(timeout)
      stop()
      cancelImportWait = null
      resolve()
    }
    const timeout = setTimeout(finish, 3000)
    const stop = watch(() => [
      getPresentedMprDataVersion(props.viewportViewIds),
      getPresentedMprDataVersion(props.viewportViewIds, 'choose-import'),
      previewing.value, resizing?.value
    ] as const, ([presented, picker, preview, resize]) => {
      if (presented || picker !== dataVersion || preview || resize) finish()
    })
    cancelImportWait = finish
  })
}

async function handleImportFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0] ?? null
  input.value = ''
  const ticket = pendingImport
  pendingImport = null
  if (!file || !ticket || ticket.generation !== sourceGeneration) return
  readingImport.value = ticket.generation
  try {
    const text = await file.text()
    if (ticket.generation !== sourceGeneration) return
    const importedItems = parseMprSegmentationSidecarText(text, { pet: isPetSegmentation.value })
    const source = importedItems.source
    if (!getPresentedMprDataVersion(props.viewportViewIds) &&
        getPresentedMprDataVersion(props.viewportViewIds, 'choose-import') === ticket.dataVersion) {
      await waitForImportPaint(ticket.dataVersion)
    }
    if (ticket.generation !== sourceGeneration) return
    if (previewing.value || resizing?.value || (props.delivery && props.delivery.dataVersion !== ticket.dataVersion) ||
        getPresentedMprDataVersion(props.viewportViewIds) !== ticket.dataVersion) return sourceError()
    // Registration IDs may change when the same volume is opened again.
    if (source?.dataVersion ? source.dataVersion !== ticket.dataVersion : source?.seriesId && source.seriesId !== props.seriesId) {
      return sourceError()
    }
    if (!allowsInterval.value && importedItems.thresholdRegions.some(item => item.upperThreshold !== undefined)) return unitError()
    const absolute = importedItems.thresholdRegions.some(item => ['hu', 'absolute'].includes(item.thresholdMode))
    if (!unitMatchesImage() || (absolute && source?.intensityUnit && source.intensityUnit !== intensityUnit.value)) {
      return unitError()
    }
    if (!source?.dataVersion) {
      if (!window.confirm(panelCopy.value.legacy) || ticket.generation !== sourceGeneration) return
      if (getPresentedMprDataVersion(props.viewportViewIds) !== ticket.dataVersion) return sourceError()
    }
    if (absolute && !source?.intensityUnit && isPetSegmentation.value) {
      if (!window.confirm(panelCopy.value.legacyUnit(intensityUnitLabel.value)) || ticket.generation !== sourceGeneration) return
      if (getPresentedMprDataVersion(props.viewportViewIds) !== ticket.dataVersion) return sourceError()
    }
    const mergeResult = mergeMprSegmentationSidecarItems(displayedConfig.value, importedItems, {
      maxThresholdRegions: MPR_SEGMENTATION_MAX_THRESHOLD_REGIONS,
      maxVoiSpheres: MPR_SEGMENTATION_MAX_VOI_SPHERES
    })
    readingImport.value = null
    const firstImportedRegionId = mergeResult.importedThresholdRegionIds[0] ?? null
    const firstImportedVoiId = mergeResult.importedVoiSphereIds[0] ?? null
    const importedCount = mergeResult.importedThresholdRegionIds.length + mergeResult.importedVoiSphereIds.length
    const skippedCount = mergeResult.skippedThresholdRegionCount + mergeResult.skippedVoiSphereCount
    if (importedCount <= 0) {
      dispatchWorkspaceStatusToast(panelCopy.value.importSkipped(skippedCount), 'warning', { durationMs: 6000 })
      return
    }
    const selectedImportedRegion = firstImportedRegionId
      ? mergeResult.config.thresholdRegions.find((region) => region.id === firstImportedRegionId) ?? null
      : null
    if (selectedImportedRegion) {
      emit('modeChange', 'segmentation:threshold', selectedImportedRegion.box.sourceViewport)
    } else if (firstImportedVoiId) {
      emit('modeChange', 'segmentation:voi')
    }
    emitConfig(mergeResult.config, 'end')
    dispatchWorkspaceStatusToast(`${panelCopy.value.importSuccess}: ${importedCount}`, 'success')
    if (skippedCount > 0) {
      dispatchWorkspaceStatusToast(panelCopy.value.importSkipped(skippedCount), 'warning', { durationMs: 6000 })
    }
  } catch (error) {
    if (ticket.generation !== sourceGeneration) return
    if (error instanceof SegmentationSourceError) return sourceError()
    dispatchWorkspaceStatusToast(panelCopy.value.importFailure, 'error', { durationMs: 6000 })
  } finally {
    // A replacement file may already own the progress indicator.
    if (readingImport.value === ticket.generation) readingImport.value = null
  }
}

function closeMetricHelpOnOutsideClick(event: MouseEvent): void {
  const target = event.target
  if (!(target instanceof Element)) {
    closeMetricHelp()
    return
  }
  if (
    target.closest('.mpr-segmentation-panel__metric-help-button') ||
    target.closest('.mpr-segmentation-panel__metric-help-popover')
  ) {
    return
  }
  closeMetricHelp()
}

function addMetricHelpOutsideListener(): void {
  document.addEventListener('click', closeMetricHelpOnOutsideClick, true)
}

function removeMetricHelpOutsideListener(): void {
  document.removeEventListener('click', closeMetricHelpOnOutsideClick, true)
}

function closeMetricHelp(): void {
  openMetricHelpKey.value = null
  removeMetricHelpOutsideListener()
}

onBeforeUnmount(() => {
  const cancelled = readingImport.value === sourceGeneration
  invalidateFileSelection()
  if (cancelled) dispatchWorkspaceStatusToast(panelCopy.value.cancelled, 'warning')
  stopPanelDrag()
  removeMetricHelpOutsideListener()
})

function emitPatch(patch: Partial<MprSegmentationConfig>, actionType: PanelActionType = 'end'): void {
  emitConfig(
    {
      ...displayedConfig.value,
      ...patch
    },
    actionType
  )
}

function hasStatsPatch(patch: Partial<MprThresholdRegion> | Partial<MprVoiSphere>): boolean {
  return Object.prototype.hasOwnProperty.call(patch, 'stats')
}

function patchRegion(regionId: string, patch: Partial<MprThresholdRegion>, actionType: PanelActionType = 'end'): void {
  emitPatch(
    {
      thresholdRegions: regions.value.map((region) =>
        region.id === regionId
          ? {
              ...region,
              ...patch,
              box: patch.box ?? region.box,
              stats: hasStatsPatch(patch) ? patch.stats ?? null : region.stats
            }
          : region
      )
    },
    actionType
  )
}

function selectRegion(regionId: string): void {
  const region = regions.value.find((candidate) => candidate.id === regionId)
  embeddedMode.value = 'segmentation:threshold'
  emitPanelStatePatch({
    selectedKind: 'threshold',
    expandedRegionId: regionId,
    expandedVoiId: null
  })
  emit('modeChange', 'segmentation:threshold', region?.box.sourceViewport ?? null)
  emitPatch({ selectedRegionId: regionId, selectedVoi: false, selectedVoiId: null }, 'select')
}

function toggleRegion(region: MprThresholdRegion): void {
  patchRegion(region.id, { enabled: !region.enabled }, 'end')
}

function deleteRegion(regionId: string): void {
  const nextRegions = regions.value.filter((region) => region.id !== regionId)
  const isDeletingSelectedRegion = displayedConfig.value.selectedRegionId === regionId
  emitPatch(
    {
      selectedRegionId: isDeletingSelectedRegion ? nextRegions[0]?.id ?? null : displayedConfig.value.selectedRegionId,
      selectedVoi: isDeletingSelectedRegion ? false : displayedConfig.value.selectedVoi,
      selectedVoiId: isDeletingSelectedRegion ? null : displayedConfig.value.selectedVoiId,
      thresholdRegions: nextRegions
    },
    'end'
  )
}

function confirmedEffectiveThreshold(region: MprThresholdRegion): number | null {
  if (editingMessage.value) return null
  const stats = region.stats
  const threshold = stats?.effectiveThresholdValue ?? stats?.effectiveThresholdHu
  return stats?.status !== 'error' && typeof threshold === 'number' && Number.isFinite(threshold)
    ? threshold : null
}

function updateThresholdMode(region: MprThresholdRegion, mode: MprThresholdRegion['thresholdMode']): void {
  const isRelativeMode = mode === 'percentMax' || mode === 'percentile'
  // A new PET region stores zero in the unused absolute field. Preserve the
  // unrounded effective threshold when changing the unit of that control.
  const nextThresholdValue = mode === 'absolute' && region.thresholdMode === 'percentMax'
    ? confirmedEffectiveThreshold(region)
    : region.thresholdValue ?? region.thresholdHu
  if (nextThresholdValue == null || !Number.isFinite(nextThresholdValue)) return
  patchRegion(
    region.id,
    {
      thresholdMode: mode,
      ...(isRelativeMode && { upperThreshold: undefined }),
      thresholdValue: isRelativeMode ? region.thresholdValue ?? nextThresholdValue : nextThresholdValue,
      thresholdHu: nextThresholdValue,
      thresholdPercentMax: thresholdControl(region).percent,
      thresholdPercentile: thresholdControl(region).percent,
      componentMode: isPetSegmentation.value ? 'hotspotConnected' : region.componentMode,
      stats: null
    },
    'end'
  )
}

const readRegionNumber = createSegmentationNumberReader()
function editRegionValue(region: MprThresholdRegion, field: 'threshold' | 'depth', event: Event): void {
  const input = event.currentTarget as HTMLInputElement
  if (awaitingPixels.value || input.closest<HTMLElement>('[data-edit-session]')?.dataset.editSession !== String(editSession.value)) return
  const current = field === 'threshold' ? thresholdControl(region).value : region.box.depthMm
  const upper = field === 'threshold' ? region.upperThreshold : undefined
  const owner = JSON.stringify([region.id, field, sourceGeneration, draftVolume.value, thresholdControl(region).mode, upper])
  const value = readRegionNumber(event, current, owner, upper)
  if (value == null) return
  const apply = field === 'threshold' ? updateThresholdControl : updateDepth
  apply(region, String(value), event.type === 'input' ? 'move' : 'end')
}

function updateDepth(region: MprThresholdRegion, value: string, actionType: 'move' | 'end' = 'move'): void {
  const depthMm = clampDepthForRegion(region, Number(value))
  patchRegion(
    region.id,
    {
      box: {
        ...region.box,
        depthMm
      },
      stats: actionType === 'move' ? region.stats : null
    },
    actionType
  )
}

function updateRegionColor(region: MprThresholdRegion, value: string): void {
  patchRegion(region.id, { color: value }, 'style')
}

function updateRegionLabel(region: MprThresholdRegion, value: string): void {
  patchRegion(region.id, { label: value }, 'style')
}

function clampPanelPosition(x: number, y: number): PanelPosition {
  if (typeof window === 'undefined') {
    return { x, y }
  }
  const panel = panelRef.value
  const width = panel?.offsetWidth || DEFAULT_PANEL_WIDTH_PX
  const height = panel?.offsetHeight || Math.min(520, window.innerHeight - PANEL_MARGIN_PX * 2)
  const maxX = Math.max(PANEL_MARGIN_PX, window.innerWidth - width - PANEL_MARGIN_PX)
  const maxY = Math.max(PANEL_MARGIN_PX, window.innerHeight - Math.min(height, window.innerHeight - PANEL_MARGIN_PX * 2) - PANEL_MARGIN_PX)
  return {
    x: Math.max(PANEL_MARGIN_PX, Math.min(maxX, x)),
    y: Math.max(PANEL_MARGIN_PX, Math.min(maxY, y))
  }
}

function stopPanelDrag(): void {
  if (typeof window !== 'undefined') {
    window.removeEventListener('pointermove', handlePanelPointerMove)
    window.removeEventListener('pointerup', handlePanelPointerUp)
    window.removeEventListener('pointercancel', handlePanelPointerUp)
  }
  panelDragState.value = null
}

function beginPanelDrag(event: PointerEvent): void {
  if (props.embedded) {
    return
  }
  if (event.button !== 0) {
    return
  }
  const panel = panelRef.value
  if (!panel) {
    return
  }
  const rect = panel.getBoundingClientRect()
  const currentPosition = panelPosition.value ?? { x: rect.left, y: rect.top }
  const clampedPosition = clampPanelPosition(currentPosition.x, currentPosition.y)
  panelPosition.value = clampedPosition
  panelDragState.value = {
    pointerId: event.pointerId,
    offsetX: event.clientX - clampedPosition.x,
    offsetY: event.clientY - clampedPosition.y
  }
  window.addEventListener('pointermove', handlePanelPointerMove)
  window.addEventListener('pointerup', handlePanelPointerUp)
  window.addEventListener('pointercancel', handlePanelPointerUp)
  event.preventDefault()
  event.stopPropagation()
}

function handlePanelPointerMove(event: PointerEvent): void {
  const dragState = panelDragState.value
  if (!dragState || dragState.pointerId !== event.pointerId) {
    return
  }
  panelPosition.value = clampPanelPosition(event.clientX - dragState.offsetX, event.clientY - dragState.offsetY)
}

function handlePanelPointerUp(event: PointerEvent): void {
  const dragState = panelDragState.value
  if (dragState && dragState.pointerId !== event.pointerId) {
    return
  }
  stopPanelDrag()
}

function clearThresholdRegions(): void {
  embeddedMode.value = 'segmentation:threshold'
  emitPanelStatePatch({ selectedKind: 'threshold', expandedRegionId: null, expandedVoiId: null })
  emit('modeChange', 'segmentation:threshold', null)
  emitPatch({
    enabled: true,
    selectedRegionId: null,
    selectedVoi: false,
    selectedVoiId: null,
    thresholdRegions: [],
    voiSphere: resolveMprLegacyVoiSphere(displayedConfig.value.voiSpheres, null)
  }, 'end')
}

function clearVoi(sphereId: string): void {
  const nextSpheres = voiSpheres.value.filter((sphere) => sphere.id !== sphereId)
  const isDeletingSelectedVoi = displayedConfig.value.selectedVoiId === sphereId
  const nextSelectedVoi = resolveMprLegacyVoiSphere(
    nextSpheres,
    isDeletingSelectedVoi ? nextSpheres[0]?.id ?? null : displayedConfig.value.selectedVoiId
  )
  embeddedMode.value = 'segmentation:voi'
  emitPanelStatePatch({
    selectedKind: 'voi',
    expandedRegionId: null,
    expandedVoiId: nextSelectedVoi?.id ?? null
  })
  emit('modeChange', 'segmentation:voi')
  emitPatch({
    enabled: true,
    selectedRegionId: null,
    selectedVoi: true,
    selectedVoiId: nextSelectedVoi?.id ?? null,
    voiSpheres: nextSpheres,
    voiSphere: nextSelectedVoi
  }, 'end')
}

function clearVoiSpheres(): void {
  embeddedMode.value = 'segmentation:voi'
  emitPanelStatePatch({ selectedKind: 'voi', expandedRegionId: null, expandedVoiId: null })
  emit('modeChange', 'segmentation:voi')
  emitPatch({
    enabled: true,
    selectedRegionId: null,
    selectedVoi: true,
    selectedVoiId: null,
    voiSpheres: [],
    voiSphere: null
  }, 'end')
}

function clearCurrentModeItems(): void {
  if (isEmbeddedVoiMode.value) {
    clearVoiSpheres()
    return
  }
  clearThresholdRegions()
}

function patchVoiSphere(sphereId: string, patch: Partial<MprVoiSphere>, actionType: PanelActionType = 'end'): void {
  const sphere = voiSpheres.value.find((candidate) => candidate.id === sphereId)
  if (!sphere) {
    return
  }
  const nextSphere = {
    ...sphere,
    ...patch,
    stats: hasStatsPatch(patch) ? patch.stats ?? null : sphere.stats
  }
  const nextSpheres = voiSpheres.value.map((candidate) => (candidate.id === sphereId ? nextSphere : candidate))
  const legacyVoiSphere = resolveMprLegacyVoiSphere(nextSpheres, displayedConfig.value.selectedVoiId)
  emitPatch(
    {
      voiSpheres: nextSpheres,
      voiSphere: legacyVoiSphere
    },
    actionType
  )
}

function selectVoi(sphereId: string): void {
  if (!voiSpheres.value.some((sphere) => sphere.id === sphereId)) {
    return
  }
  embeddedMode.value = 'segmentation:voi'
  emitPanelStatePatch({
    selectedKind: 'voi',
    expandedRegionId: null,
    expandedVoiId: sphereId
  })
  emit('modeChange', 'segmentation:voi')
  emitPatch({ selectedRegionId: null, selectedVoi: true, selectedVoiId: sphereId }, 'select')
}

function selectSegmentationMode(mode: SegmentationMode): void {
  embeddedMode.value = mode
  if (mode === 'segmentation:voi') {
    const selectedVoi = displayedConfig.value.selectedVoiId
      ? voiSpheres.value.find((sphere) => sphere.id === displayedConfig.value.selectedVoiId) ?? null
      : null
    const targetVoi = selectedVoi ?? voiSpheres.value[0] ?? null
    if (targetVoi) {
      selectVoi(targetVoi.id)
      return
    }
    emitPanelStatePatch({ selectedKind: 'voi', expandedRegionId: null, expandedVoiId: null })
    emit('modeChange', 'segmentation:voi')
    emitPatch({ selectedRegionId: null, selectedVoi: true, selectedVoiId: null }, 'select')
    return
  }

  const selectedThreshold = displayedConfig.value.selectedRegionId
    ? regions.value.find((region) => region.id === displayedConfig.value.selectedRegionId) ?? null
    : null
  const targetRegion = selectedThreshold ?? regions.value[0] ?? null
  if (targetRegion) {
    selectRegion(targetRegion.id)
    return
  }
  emitPanelStatePatch({ selectedKind: 'threshold', expandedRegionId: null, expandedVoiId: null })
  emit('modeChange', 'segmentation:threshold', null)
  emitPatch({ selectedRegionId: null, selectedVoi: false, selectedVoiId: null }, 'select')
}

function updateVoiColor(sphere: MprVoiSphere, value: string): void {
  patchVoiSphere(sphere.id, { color: value }, 'style')
}

function updateVoiLabel(sphere: MprVoiSphere, value: string): void {
  patchVoiSphere(sphere.id, { label: value }, 'style')
}

function clearAll(): void {
  const mode = embeddedMode.value
  const isVoiMode = mode === 'segmentation:voi'
  emitPanelStatePatch({
    selectedKind: isVoiMode ? 'voi' : 'threshold',
    expandedRegionId: null,
    expandedVoiId: null,
    scrollTop: 0
  })
  emit('modeChange', mode, null)
  emitConfig(
    {
      ...createDefaultMprSegmentationConfig(),
      enabled: true,
      selectedVoi: isVoiMode
    },
    'end'
  )
}

function retryRegionStats(): void {
  emitConfig(displayedConfig.value, 'end')
}

function formatMetric(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '--'
  const places = measurementDecimalPlaces.value
  return places === 'auto' ? value.toFixed(2) : formatMeasurementNumber(value, places)
}

// An entered threshold defines a strict comparison. Decimal preferences
// for descriptive statistics must not round that boundary to another value.
function displayCutoff(value: number | null | undefined, percent = false): string {
  if (value == null || !Number.isFinite(value)) return '--'
  const preferred = percent ? value.toFixed(1) : formatMetric(value)
  return Number(preferred) === value ? preferred : String(value)
}

// Unit conversions can produce many significant digits. Keep the exact
// comparison in the record and its details, using a marked approximation
// only for the compact PET readout. Never round nonzero uptake to zero.
function effectiveReadout(value: number | null | undefined): string {
  if (!isPetSegmentation.value || value == null || !Number.isFinite(value)) return displayCutoff(value)
  const rounded = formatMetric(value)
  if (Number(rounded) === value) return rounded
  if (Number(rounded) === 0) return String(value)
  return '≈' + rounded
}

function formatStatsSummary(region: MprThresholdRegion): string {
  if (editingMessage.value) return editingMessage.value
  const stats = region.stats?.status === 'error' ? null : region.stats
  return [
    `mean ${formatMetric(stats?.valueMean ?? stats?.huMean)}`,
    `min ${formatMetric(stats?.valueMin ?? stats?.huMin)}`,
    `max ${formatMetric(stats?.valueMax ?? stats?.huMax)}`,
    `sd ${formatMetric(stats?.valueStdDev ?? stats?.huStdDev)}`,
    `vol ${formatMetric(stats?.volumeCm3)} cm3`,
    `n ${stats?.sampleCount ?? '--'}`,
    `eff ${effectiveReadout(stats?.effectiveThresholdValue ?? stats?.effectiveThresholdHu)}`
  ].join(' / ')
}

interface MetricRow {
  key: string
  label: string
  value: string
  description?: string
  notice?: string
}

function getPetMetricDescription(key: string, label: string, threshold?: number | null): string {
  if (!isPetSegmentation.value) {
    return ''
  }
  if (key === 'vol') {
    return isZh.value
      ? 'MTV 是满足当前阈值、并属于目标连通热点的代谢体积，单位为 cm³。'
      : 'MTV is the metabolic volume that satisfies the threshold and belongs to the target connected hotspot, in cm³.'
  }
  if (key === 'n') {
    return isZh.value
      ? 'N 是当前参与 PET 分割统计的三维体素数量。'
      : 'N is the number of 3D voxels included in the PET segmentation statistics.'
  }
  if (key === 'eff') {
    const explanation = isZh.value
      ? 'EFF 为实际阈值。百分比模式下，EFF 等于区域最大摄取值乘以所选百分比。'
      : 'EFF is the effective threshold. In percent mode it equals the regional maximum uptake times the selected percentage.'
    if (threshold == null || !Number.isFinite(threshold) || editingMessage.value) return explanation
    return `${explanation}\nEFF = ${threshold} ${intensityUnitLabel.value}`
  }
  if (key === 'peak') {
    return isZh.value
      ? `${label} 是在病灶内放置 1.0 ml 球形 VOI 时可得到的最高平均摄取值。`
      : `${label} is the highest mean uptake from a 1.0 ml spherical VOI placed inside the lesion.`
  }
  if (key === 'tlg') {
    return isZh.value
      ? 'TLG 仅在可确认 FDG 且单位为 SUVbw 时显示，计算为 SUVmean × MTV。'
      : 'TLG is shown only for confirmed FDG with SUVbw and is calculated as SUVmean × MTV.'
  }
  return ''
}

function localizeMetricNotice(reason?: string | null): string {
  if (!reason) {
    return ''
  }
  if (reason.includes('1.0 ml SUVpeak sphere')) {
    return isZh.value
      ? '分割区域小于 1.0 ml，无法计算 SUVpeak。'
      : 'The segmented region is smaller than 1.0 ml, so SUVpeak cannot be calculated.'
  }
  if (reason.includes('FDG')) {
    return isZh.value
      ? '当前示踪剂不是可确认的 FDG，不能计算 TLG。'
      : reason
  }
  return reason
}

function getThresholdMetricRows(region: MprThresholdRegion): MetricRow[] {
  const stats = region.stats?.status === 'error' ? null : region.stats
  const valuePrefix = isPetSegmentation.value && ['SUVbw', 'SUL'].includes(String(intensityContext.value?.valueType))
    ? String(intensityContext.value?.valueType) === 'SUL' ? 'SUL' : 'SUV'
    : ''
  const meanLabel = valuePrefix ? `${valuePrefix}mean` : 'MEAN'
  const maxLabel = valuePrefix ? `${valuePrefix}max` : 'MAX'
  const peakLabel = valuePrefix === 'SUL' ? 'SULpeak' : 'SUVpeak'
  const rows: MetricRow[] = [
    { key: 'mean', label: meanLabel, value: formatMetric(stats?.valueMean ?? stats?.huMean) },
    { key: 'min', label: 'MIN', value: formatMetric(stats?.valueMin ?? stats?.huMin) },
    { key: 'max', label: maxLabel, value: formatMetric(stats?.valueMax ?? stats?.huMax) },
    { key: 'sd', label: 'SD', value: formatMetric(stats?.valueStdDev ?? stats?.huStdDev) },
    { key: 'vol', label: isPetSegmentation.value ? 'MTV' : 'VOL', value: `${formatMetric(stats?.mtvCm3 ?? stats?.volumeCm3)} cm3` },
    { key: 'n', label: 'N', value: stats ? String(stats.sampleCount) : '--' },
    { key: 'eff', label: 'EFF', value: effectiveReadout(stats?.effectiveThresholdValue ?? stats?.effectiveThresholdHu) }
  ].map((row) => ({
    ...row,
    description: getPetMetricDescription(row.key, row.label, stats?.effectiveThresholdValue ?? stats?.effectiveThresholdHu)
  }))
  if (isPetSegmentation.value && valuePrefix) {
    rows.push({
      key: 'peak',
      label: peakLabel,
      value: formatMetric(stats?.uptakePeak),
      description: getPetMetricDescription('peak', peakLabel),
      notice: localizeMetricNotice(stats?.uptakePeakReason)
    })
  }
  if (stats?.tlgAvailable) {
    rows.push({
      key: 'tlg',
      label: 'TLG',
      value: formatMetric(stats.tlg),
      description: getPetMetricDescription('tlg', 'TLG')
    })
  }
  return rows
}

function getMetricHelpKey(regionId: string, metricKey: string): string {
  return `${regionId}:${metricKey}`
}

function getMetricHelpText(metric: MetricRow): string {
  return [metric.description, metric.notice].filter(Boolean).join('\n')
}

function toggleMetricHelp(regionId: string, metric: MetricRow): void {
  if (!getMetricHelpText(metric)) {
    return
  }
  const key = getMetricHelpKey(regionId, metric.key)
  if (openMetricHelpKey.value === key) {
    closeMetricHelp()
    return
  }
  openMetricHelpKey.value = key
  addMetricHelpOutsideListener()
}

function isMetricHelpOpen(regionId: string, metricKey: string): boolean {
  return openMetricHelpKey.value === getMetricHelpKey(regionId, metricKey)
}

function getRegionStatsStatus(region: MprThresholdRegion): 'calculating' | 'ready' | 'empty' | 'error' {
  if (!region.stats) {
    return 'calculating'
  }
  return region.stats.status ?? (region.stats.sampleCount > 0 ? 'ready' : 'empty')
}

function getRegionStatsMessage(region: MprThresholdRegion): string {
  const status = getRegionStatsStatus(region)
  if (status === 'calculating') {
    return statsCopy.value.calculating
  }
  if (status === 'empty') {
    return statsCopy.value.empty
  }
  if (status === 'error') {
    return region.stats?.message || statsCopy.value.error
  }
  return ''
}

function shouldShowRegionStatsStatus(region: MprThresholdRegion): boolean {
  const status = getRegionStatsStatus(region)
  return status === 'empty' || status === 'error'
}

function formatVoiStatsSummary(sphere: MprVoiSphere): string {
  if (editingMessage.value) return editingMessage.value
  const stats = sphere.stats
  return [
    `mean ${formatMetric(stats?.valueMean ?? stats?.huMean)}`,
    `min ${formatMetric(stats?.valueMin ?? stats?.huMin)}`,
    `max ${formatMetric(stats?.valueMax ?? stats?.huMax)}`,
    `sd ${formatMetric(stats?.valueStdDev ?? stats?.huStdDev)}`,
    `vol ${formatMetric(stats?.volumeCm3)} cm3`,
    `n ${stats?.sampleCount ?? '--'}`
  ].join(' / ')
}

function getVoiMetricRows(sphere: MprVoiSphere): Array<{ key: string; label: string; value: string }> {
  const stats = sphere.stats
  return [
    { key: 'mean', label: 'mean', value: formatMetric(stats?.valueMean ?? stats?.huMean) },
    { key: 'min', label: 'min', value: formatMetric(stats?.valueMin ?? stats?.huMin) },
    { key: 'max', label: 'max', value: formatMetric(stats?.valueMax ?? stats?.huMax) },
    { key: 'sd', label: 'sd', value: formatMetric(stats?.valueStdDev ?? stats?.huStdDev) },
    { key: 'vol', label: 'vol', value: `${formatMetric(stats?.volumeCm3)} cm3` },
    { key: 'n', label: 'n', value: stats ? String(stats.sampleCount) : '--' }
  ]
}

function formatEffectiveThreshold(region: MprThresholdRegion): string {
  return formatMetric(confirmedEffectiveThreshold(region))
}

function thresholdControl(region: MprThresholdRegion) {
  return segmentationThreshold(region, isPetSegmentation.value)
}

function thresholdLabel(region: MprThresholdRegion): string {
  if (thresholdControl(region).relative) return panelCopy.value.percent
  if (!allowsInterval.value) return intensityUnitLabel.value
  return isZh.value ? '下限（不含，HU）' : 'Lower limit (exclusive, HU)'
}

function updateThresholdControl(region: MprThresholdRegion, raw: string, actionType: 'move' | 'end'): void {
  const requested = Number(raw)
  if (!raw.trim() || !Number.isFinite(requested)) return
  const control = thresholdControl(region)
  const value = control.mode === 'hu' && region.upperThreshold === undefined
    ? Math.max(control.min, Math.min(control.max, requested)) : requested
  patchRegion(region.id, {
    ...thresholdEdit(control.mode, value),
    // Keep the last confirmed metrics during preview. Replace them on release.
    stats: actionType === 'move' ? region.stats : null
  }, actionType)
}

function getDepthMaximum(region: MprThresholdRegion): number {
  return segmentationDepthMaximum(region, props.viewportPlanes?.[region.box.sourceViewport])
}

function clampDepthForRegion(region: MprThresholdRegion, value: number): number {
  const fallback = region.box.depthMm
  const depth = Number.isFinite(value) ? value : fallback
  return Math.max(MPR_SEGMENTATION_DEPTH_LIMITS.min, Math.min(getDepthMaximum(region), depth))
}

function thresholdSuffix(region: MprThresholdRegion): string {
  if (thresholdControl(region).mode !== 'percentMax') return '% / HU'
  if (!isZh.value) return '% regional maximum'
  return isPetSegmentation.value ? '% 区域最大摄取值' : '% 区域最大值'
}

function formatThresholdSummary(region: MprThresholdRegion): string {
  if (thresholdControl(region).relative) {
    const suffix = thresholdSuffix(region)
    const effectiveThreshold = confirmedEffectiveThreshold(region) != null ? ` ~ ${formatEffectiveThreshold(region)} ${intensityUnitLabel.value}` : ''
    return `${displayCutoff(thresholdControl(region).percent, true)}${suffix}${effectiveThreshold}`
  }
  if (region.upperThreshold !== undefined) return intervalSummary(region)
  return `${intensityUnitLabel.value} > ${displayCutoff(thresholdControl(region).absolute)}`
}

function getThresholdSummaryUnitParts(): { primary: string; secondary: string } {
  const label = intensityUnitLabel.value.trim()
  const match = label.match(/^(.*?)\s*(\([^)]*\))$/)
  if (!match) {
    return { primary: label, secondary: '' }
  }
  const primary = match[1]?.trim() || label
  return { primary, secondary: match[2] ?? '' }
}

function intervalSummary(region: MprThresholdRegion): string {
  return `${thresholdControl(region).absolute} < HU ≤ ${region.upperThreshold}`
}

function formatThresholdPanelSummaryPrimary(region: MprThresholdRegion): string {
  const unitParts = getThresholdSummaryUnitParts()
  if (thresholdControl(region).relative) {
    const suffix = thresholdSuffix(region)
    const effectiveThreshold = confirmedEffectiveThreshold(region) != null ? ` ~ ${formatEffectiveThreshold(region)} ${unitParts.primary}` : ''
    return `${displayCutoff(thresholdControl(region).percent, true)}${suffix}${effectiveThreshold}`
  }
  if (region.upperThreshold !== undefined) return intervalSummary(region)
  return `${unitParts.primary} > ${displayCutoff(thresholdControl(region).absolute)}`
}

function formatThresholdPanelSummarySecondary(): string {
  return getThresholdSummaryUnitParts().secondary
}

function isThresholdMode(region: MprThresholdRegion, mode: MprThresholdRegion['thresholdMode']): boolean {
  return thresholdControl(region).mode === mode
}
</script>

<template>
  <div
    v-bind="$attrs"
    ref="panelRef"
    class="theme-shell-panel mpr-segmentation-panel flex flex-col overflow-hidden rounded-xl border border-sky-100/25 bg-[linear-gradient(180deg,color-mix(in_srgb,var(--theme-surface-panel-strong-solid)_98%,black_2%),color-mix(in_srgb,var(--theme-surface-panel-solid)_96%,black_4%))] px-3 pb-2.5 pt-0 backdrop-blur-xl"
    :class="[
      props.embedded ? 'mpr-segmentation-panel--embedded relative h-full min-h-0 w-full shadow-none ring-0' : 'mpr-segmentation-panel--floating fixed z-[60] w-[min(520px,calc(100vw-2.5rem))] shadow-[0_30px_80px_rgba(0,0,0,0.58),0_10px_24px_rgba(0,0,0,0.36),inset_0_1px_0_rgba(255,255,255,0.10),inset_0_0_0_1px_rgba(255,255,255,0.04)] ring-1 ring-black/45',
      { 'mpr-segmentation-panel--mobile': props.mobile }
    ]"
    :style="panelRootStyle"
  >
    <div class="mpr-segmentation-panel__chrome -mx-3 mb-2.5 flex items-center justify-between gap-3 rounded-t-xl border-b border-white/10 bg-white/[0.055] px-3 py-2.5 shadow-[inset_0_-1px_0_rgba(0,0,0,0.22)]">
      <div
        class="mpr-segmentation-panel__heading flex min-w-0 flex-1 select-none items-center gap-2"
        :class="props.embedded ? '' : 'cursor-move'"
        :data-testid="props.embedded ? undefined : 'mpr-segmentation-panel-drag-handle'"
        @pointerdown="beginPanelDrag"
      >
        <span class="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-white/10 bg-black/18 text-[var(--theme-text-muted)] shadow-inner">
          <span class="grid grid-cols-2 gap-0.5">
            <span class="h-1 w-1 rounded-full bg-current"></span>
            <span class="h-1 w-1 rounded-full bg-current"></span>
            <span class="h-1 w-1 rounded-full bg-current"></span>
            <span class="h-1 w-1 rounded-full bg-current"></span>
          </span>
        </span>
        <div class="mpr-segmentation-panel__heading-copy min-w-0">
          <div v-if="!props.embedded" class="text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--theme-text-muted)]">{{ panelCopy.eyebrow }}</div>
          <div class="mt-0.5 flex min-w-0 items-center gap-2">
            <span
              class="mpr-segmentation-panel__heading-title leading-4 text-[var(--theme-text-primary)]"
              :class="props.embedded ? 'text-[13px] font-semibold' : 'truncate text-[12px] font-medium'"
            >
              {{ props.embedded ? panelCopy.eyebrow : panelCopy.title }}
            </span>
            <span
              data-testid="mpr-segmentation-processing"
              role="status"
              :aria-hidden="!showingProgress"
              class="inline-flex w-[4.75rem] shrink-0 items-center gap-1 rounded-full border border-sky-300/30 bg-sky-400/12 px-2 py-0.5 text-[10px] font-semibold text-sky-100 transition-opacity"
              :class="showingProgress ? 'opacity-100' : 'pointer-events-none opacity-0'"
            >
              <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-200"></span>
              <span>{{ readingImport !== null ? panelCopy.importing : panelCopy.updating }}</span>
            </span>
          </div>
        </div>
      </div>
      <div class="mpr-segmentation-panel__top-actions flex shrink-0 items-center gap-2">
        <button v-if="!isPetSegmentation" type="button" data-testid="mpr-automatic" :disabled="!ctAiEnabled" :title="isZh ? '自动分割' : 'Automatic'" :aria-label="isZh ? '自动分割' : 'Automatic'" class="inline-flex h-8 w-8 items-center justify-center text-[var(--theme-text-primary)] disabled:opacity-50" @click="emit('automatic')">
          <AppIcon name="segmentation" :size="18" />
        </button>
        <input
          ref="importInputRef"
          class="hidden"
          type="file"
          accept=".dvsseg.json,.json,application/json"
          data-testid="mpr-segmentation-import-input"
          @change="handleImportFileChange"
          @cancel="handleImportFileChange"
        />
        <button
          class="mpr-segmentation-panel__preview-toggle inline-flex h-8 items-center gap-2 px-0 text-[11px] font-semibold transition"
          :class="displayedConfig.enabled ? 'text-[var(--theme-text-primary)]' : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'"
          type="button"
          :title="panelCopy.preview"
          :aria-pressed="displayedConfig.enabled"
          @click="emitPatch({ enabled: !displayedConfig.enabled }, 'end')"
        >
          <span
            class="relative h-4 w-7 rounded-full border transition"
            :class="displayedConfig.enabled ? 'border-[var(--theme-accent)] bg-[var(--theme-accent)]' : 'border-[var(--theme-border-strong)] bg-[var(--theme-surface-card)]'"
          >
            <span
              class="absolute top-1/2 h-3 w-3 -translate-y-1/2 rounded-full bg-[var(--theme-text-primary)] shadow-sm transition"
              :class="displayedConfig.enabled ? 'left-[13px]' : 'left-0.5 opacity-70'"
            ></span>
          </span>
          <span class="mpr-segmentation-panel__preview-label">{{ panelCopy.preview }}</span>
        </button>
        <button
          class="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card-soft)] text-[var(--theme-text-secondary)] transition hover:border-[var(--theme-border-strong)] hover:text-[var(--theme-text-primary)]"
          type="button"
          :aria-busy="readingImport !== null"
          :title="readingImport !== null ? panelCopy.reading : importBlocked ? (isZh ? '影像更新中' : 'Updating image') : panelCopy.import"
          :disabled="importBlocked"
          data-testid="mpr-segmentation-import"
          @click="openImportFilePicker"
        >
          <AppIcon name="import" :size="15" />
        </button>
        <button
          class="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card-soft)] text-[var(--theme-text-secondary)] transition hover:border-[var(--theme-border-strong)] hover:text-[var(--theme-text-primary)]"
          type="button"
          :title="deliveryProblem || (exportBlocked ? (isZh ? '影像更新中' : 'Updating image') : panelCopy.export)"
          :disabled="exportBlocked"
          data-testid="mpr-segmentation-export"
          @click="requestExportSelectedSegmentation"
        >
          <AppIcon name="export" :size="15" />
        </button>
        <button
          v-if="!props.embedded"
          class="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card-soft)] text-[var(--theme-text-secondary)] transition hover:border-[var(--theme-border-strong)] hover:text-[var(--theme-text-primary)]"
          type="button"
          :title="panelCopy.close"
          data-testid="mpr-segmentation-close"
          @click="emit('close')"
        >
          <AppIcon name="close" :size="15" />
        </button>
      </div>
    </div>

    <div v-if="deliveryProblem" role="alert" data-testid="mpr-segmentation-rejection"
      class="mb-2 shrink-0 text-xs text-[var(--theme-text-primary)]">
      {{ deliveryProblem }}
    </div>

    <div
      v-if="props.embedded"
      class="mpr-segmentation-panel__mode-tabs mb-2 grid grid-cols-2 gap-1 rounded-xl border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card-soft)] p-1"
      data-testid="mpr-segmentation-mode-tabs"
    >
      <button
        type="button"
        class="mpr-segmentation-panel__mode-tab inline-flex min-h-9 items-center justify-center gap-2 rounded-lg px-2 text-[12px] font-semibold transition"
        :class="embeddedMode === 'segmentation:threshold' ? 'bg-[var(--theme-accent)] text-white shadow-sm' : 'text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-surface)] hover:text-[var(--theme-text-primary)]'"
        :title="isZh ? '阈值分割' : 'Threshold'"
        data-testid="mpr-segmentation-mode-threshold"
        @click="selectSegmentationMode('segmentation:threshold')"
      >
        <AppIcon name="segmentation-threshold" :size="14" />
        <span class="mpr-segmentation-panel__mode-label">{{ isZh ? '阈值分割' : 'Threshold' }}</span>
        <span class="mpr-segmentation-panel__mode-count rounded-full bg-black/20 px-1.5 py-0.5 text-[10px]">{{ regions.length }}</span>
      </button>
      <button
        type="button"
        class="mpr-segmentation-panel__mode-tab inline-flex min-h-9 items-center justify-center gap-2 rounded-lg px-2 text-[12px] font-semibold transition"
        :class="embeddedMode === 'segmentation:voi' ? 'bg-[var(--theme-accent)] text-white shadow-sm' : 'text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-surface)] hover:text-[var(--theme-text-primary)]'"
        title="VOI"
        data-testid="mpr-segmentation-mode-voi"
        @click="selectSegmentationMode('segmentation:voi')"
      >
        <AppIcon name="segmentation-voi" :size="14" />
        <span class="mpr-segmentation-panel__mode-label">VOI</span>
        <span class="mpr-segmentation-panel__mode-count rounded-full bg-black/20 px-1.5 py-0.5 text-[10px]">{{ voiSpheres.length }}</span>
      </button>
    </div>

    <div
      ref="recordListRef"
      class="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1 [scrollbar-width:thin]"
      :class="props.embedded ? 'max-h-none' : 'max-h-[min(32rem,calc(100vh-14rem))]'"
      data-testid="mpr-segmentation-record-list"
      @scroll.passive="handleRecordListScroll"
    >
      <div
        v-if="!props.embedded || embeddedMode === 'segmentation:threshold'"
        class="flex items-center justify-between gap-3 px-0.5 pt-0.5"
      >
        <div class="min-w-0 truncate text-[12px] text-[var(--theme-text-secondary)]">
          <span class="font-semibold text-[var(--theme-text-primary)]">{{ isZh ? '阈值分割' : 'Threshold regions' }}</span>
          <span class="mx-1 text-[var(--theme-text-muted)]">/</span>
          <span>{{ regions.length }} {{ panelCopy.item }}{{ !isZh && regions.length === 1 ? '' : !isZh ? 's' : '' }}</span>
        </div>
      </div>

      <div
        v-if="(!props.embedded || embeddedMode === 'segmentation:threshold') && regions.length === 0"
        class="rounded-lg border border-dashed border-[var(--theme-border-soft)] px-3 py-3 text-[12px] text-[var(--theme-text-secondary)]"
      >
        {{ emptyThresholdMessage }}
      </div>

      <div
        v-for="region in regions"
        v-if="!props.embedded || embeddedMode === 'segmentation:threshold'"
        :key="JSON.stringify([region.id, editSession])"
        :data-edit-session="editSession"
        class="mpr-segmentation-panel__item rounded-md border px-2.5 py-2 transition"
        :class="region.id === displayedConfig.selectedRegionId ? 'mpr-segmentation-panel__item--active' : ''"
        :data-testid="`mpr-threshold-select-${region.id}`"
        @click="selectRegion(region.id)"
      >
        <div class="mpr-segmentation-panel__record-header grid min-w-0 grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-2">
          <button
            class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border transition"
            :class="region.enabled ? 'border-cyan-300/45 bg-cyan-400/20 text-cyan-100' : 'border-[var(--theme-border-soft)] bg-[var(--theme-surface-card)] text-[var(--theme-text-muted)]'"
            type="button"
            :aria-pressed="region.enabled"
            :title="region.enabled ? panelCopy.hideRegion : panelCopy.showRegion"
            @click.stop="toggleRegion(region)"
          >
            <AppIcon :name="region.enabled ? 'display' : 'display-off'" :size="15" />
          </button>
          <label
            class="relative flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-black/20"
            :title="panelCopy.color"
            @click.stop
          >
            <span class="h-3.5 w-3.5 rounded-full border border-white/35" :style="{ backgroundColor: region.color }"></span>
            <input
              class="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              type="color"
              :aria-label="panelCopy.color"
              :value="region.color"
              :data-testid="`mpr-threshold-color-${region.id}`"
              @input.stop="updateRegionColor(region, ($event.target as HTMLInputElement).value)"
              @change.stop="updateRegionColor(region, ($event.target as HTMLInputElement).value)"
            />
          </label>
          <input
            class="mpr-segmentation-panel__description-input h-7 min-w-0 rounded-md border border-white/10 bg-black/16 px-2 text-[12px] font-semibold text-[var(--theme-text-primary)] outline-none transition placeholder:text-[var(--theme-text-muted)] focus:border-cyan-200/55"
            type="text"
            :aria-label="panelCopy.description"
            :placeholder="descriptionPlaceholder"
            :value="region.label"
            :data-testid="`mpr-threshold-label-${region.id}`"
            @click.stop
            @input.stop="updateRegionLabel(region, ($event.target as HTMLInputElement).value)"
          />
          <button
            class="mpr-segmentation-panel__record-delete mpr-segmentation-panel__icon-action mpr-segmentation-panel__icon-action--danger"
            type="button"
            :title="panelCopy.deleteRegion"
            :data-testid="`mpr-threshold-delete-${region.id}`"
            @click.stop="deleteRegion(region.id)"
          >
            <AppIcon name="trash" :size="15" />
          </button>
        </div>
        <div
          class="mt-2 min-h-[3rem] rounded-lg border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card-soft)] px-2.5 py-2 text-[11px] leading-4 text-[var(--theme-text-secondary)]"
          :data-testid="`mpr-threshold-summary-${region.id}`"
        >
          <span
            class="block"
            :data-testid="`mpr-threshold-summary-primary-${region.id}`"
          >
            {{ formatThresholdPanelSummaryPrimary(region) }}
          </span>
          <span
            v-if="formatThresholdPanelSummarySecondary()"
            class="block"
            :data-testid="`mpr-threshold-summary-secondary-${region.id}`"
          >
            {{ formatThresholdPanelSummarySecondary() }}
          </span>
          <span
            v-else
            class="block"
            aria-hidden="true"
            :data-testid="`mpr-threshold-summary-secondary-${region.id}`"
          >
            &nbsp;
          </span>
        </div>

        <div
          class="mpr-segmentation-panel__metrics relative mt-2 grid min-h-[4.5rem] grid-cols-2 gap-1.5 text-[11px] sm:grid-cols-3"
          :data-testid="`mpr-threshold-metrics-${region.id}`"
        >
          <span v-if="editingMessage" class="mpr-segmentation-panel__metric-preview">{{ editingMessage }}</span>
          <div
            v-for="metric in getThresholdMetricRows(region)"
            :key="metric.key"
            class="mpr-segmentation-panel__metric-cell relative min-w-0 rounded-lg border px-2 py-1.5"
            :class="{ 'mpr-segmentation-panel__metric-cell--notice': metric.notice, invisible: !!editingMessage || shouldShowRegionStatsStatus(region) }"
          >
            <div class="mpr-segmentation-panel__metric-label flex items-center gap-1 text-[9px] font-semibold tracking-[0.08em] text-[var(--theme-text-muted)]">
              <span>{{ metric.label }}</span>
              <button
                v-if="getMetricHelpText(metric)"
                :disabled="!!editingMessage"
                type="button"
                class="mpr-segmentation-panel__metric-help-button"
                :title="getMetricHelpText(metric)"
                :aria-label="`${metric.label} ${isZh ? '说明' : 'details'}`"
                @click.stop="toggleMetricHelp(region.id, metric)"
              >
                <AppIcon name="explanation" :size="11" />
              </button>
            </div>
            <div class="mpr-segmentation-panel__metric-value mt-0.5 break-words font-semibold text-[var(--theme-text-secondary)]">{{ editingMessage ? '—' : metric.value }}</div>
            <div
              v-if="!editingMessage && isMetricHelpOpen(region.id, metric.key)"
              class="mpr-segmentation-panel__metric-help-popover"
              role="note"
              :data-testid="`mpr-threshold-metric-help-${region.id}-${metric.key}`"
            >
              <div class="mpr-segmentation-panel__metric-help-title">{{ metric.label }} {{ isZh ? '说明' : 'Details' }}</div>
              <p>{{ getMetricHelpText(metric) }}</p>
            </div>
          </div>
          <div
            v-if="!editingMessage && shouldShowRegionStatsStatus(region)"
            role="status"
            class="mpr-segmentation-panel__stats-status absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-lg border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card)] px-2.5 py-2 text-center text-[11px] text-[var(--theme-text-secondary)]"
            :class="`mpr-segmentation-panel__stats-status--${getRegionStatsStatus(region)}`"
          >
            <strong v-if="getRegionStatsStatus(region) === 'empty'" class="text-base tabular-nums">N 0</strong>
            <span class="min-h-0 overflow-y-auto break-words" :data-testid="`mpr-threshold-status-${region.id}`">{{ getRegionStatsMessage(region) }}</span>
            <button
              v-if="getRegionStatsStatus(region) === 'error'"
              type="button"
              class="shrink-0 rounded-md border border-[var(--theme-border-soft)] px-2 py-1 font-semibold text-[var(--theme-text-primary)] hover:border-[var(--theme-border-strong)]"
              @click.stop="retryRegionStats"
            >
              {{ statsCopy.retry }}
            </button>
          </div>
        </div>

        <div
          v-if="selectedRegion?.id === region.id"
          class="mt-2 space-y-2"
        >
          <div
            class="mpr-segmentation-panel__adjust-row mpr-segmentation-panel__adjust-row--threshold"
            :class="{ 'mpr-segmentation-panel__adjust-row--signed': mobile && thresholdControl(region).mode === 'hu' }"
          >
            <span class="mpr-segmentation-panel__adjust-label text-[12px] font-semibold text-[var(--theme-text-secondary)]">{{ thresholdControl(region).relative ? panelCopy.percent : allowsInterval ? 'HU >' : intensityUnitLabel }}</span>
            <div class="mpr-segmentation-panel__record-mode inline-flex shrink-0 rounded-md border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card)] p-0.5">
              <button
                class="h-6 rounded px-2 text-[11px] font-semibold transition"
                :class="isThresholdMode(region, isPetSegmentation ? 'absolute' : 'hu') ? 'bg-[var(--theme-accent)] text-white' : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'"
                type="button"
                :aria-pressed="isThresholdMode(region, isPetSegmentation ? 'absolute' : 'hu')"
                :disabled="isPetSegmentation && region.thresholdMode === 'percentMax' && confirmedEffectiveThreshold(region) == null"
                @click.stop="updateThresholdMode(region, isPetSegmentation ? 'absolute' : 'hu')"
              >
                {{ panelCopy.absolute }}
              </button>
              <button
                class="h-6 rounded px-2 text-[11px] font-semibold transition"
                :class="isThresholdMode(region, thresholdControl(region).relativeMode) ? 'bg-[var(--theme-accent)] text-white' : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'"
                type="button"
                :aria-pressed="isThresholdMode(region, thresholdControl(region).relativeMode)"
                @click.stop="updateThresholdMode(region, thresholdControl(region).relativeMode)"
              >
                %
              </button>
            </div>
            <input
              class="mpr-segmentation-panel__adjust-slider"
              type="range"
              :disabled="awaitingPixels"
              :aria-label="thresholdLabel(region)"
              :min="thresholdControl(region).min"
              :max="thresholdControl(region).max"
              :step="thresholdControl(region).step"
              :value="thresholdControl(region).value"
              @input.stop="editRegionValue(region, 'threshold', $event)"
              @change.stop="editRegionValue(region, 'threshold', $event)"
              @blur.stop="editRegionValue(region, 'threshold', $event)"
              @pointerup.stop="editRegionValue(region, 'threshold', $event)"
              @pointercancel.stop="editRegionValue(region, 'threshold', $event)"
            />
            <ThresholdNumber v-slot="{ value }"
              :key="JSON.stringify([tabKey, seriesId, viewportViewIds, draftVolume, region.id, thresholdControl(region).mode, region.upperThreshold])"
              :disabled="awaitingPixels" :current="thresholdControl(region).value" :upper="region.upperThreshold"
              class="mpr-segmentation-panel__threshold-value" :zh="isZh" :signed="!!mobile && thresholdControl(region).mode === 'hu'">
              <input
                class="mpr-segmentation-panel__adjust-input rounded-md border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card)] px-2 py-1 text-right text-[12px] text-[var(--theme-text-primary)] outline-none transition focus:border-[var(--theme-border-strong)]"
                type="number"
                :disabled="awaitingPixels" inputmode="decimal" autocomplete="off"
                :aria-label="thresholdLabel(region)"
                :min="thresholdControl(region).min"
                :max="region.upperThreshold ?? thresholdControl(region).max"
                :step="region.upperThreshold !== undefined || (thresholdControl(region).mode === 'hu' && !Number.isInteger(Number(value))) ? 'any' : thresholdControl(region).step"
                :value="value"
                @input.stop="editRegionValue(region, 'threshold', $event)"
                @change.stop="editRegionValue(region, 'threshold', $event)"
                @blur.stop="editRegionValue(region, 'threshold', $event)"
              />
            </ThresholdNumber>
          </div>

          <HuIntervalLimit v-if="allowsInterval && !thresholdControl(region).relative"
            :key="JSON.stringify([tabKey, seriesId, viewportViewIds, draftVolume, region.id])" :busy="frameBusy"
            :lower="thresholdControl(region).absolute" :upper="region.upperThreshold" :zh="isZh" :mobile="mobile"
            @commit="editUpper(region, $event)" />

          <div class="mpr-segmentation-panel__adjust-row mpr-segmentation-panel__adjust-row--with-unit">
            <span class="mpr-segmentation-panel__adjust-label text-[12px] font-semibold text-[var(--theme-text-secondary)]">{{ panelCopy.depth }}</span>
            <input
              class="mpr-segmentation-panel__adjust-slider"
              type="range"
              :disabled="awaitingPixels"
              :min="MPR_SEGMENTATION_DEPTH_LIMITS.min"
              :max="getDepthMaximum(region)"
              step="0.1"
              :value="clampDepthForRegion(region, region.box.depthMm)"
              @input.stop="editRegionValue(region, 'depth', $event)"
              @change.stop="editRegionValue(region, 'depth', $event)"
              @blur.stop="editRegionValue(region, 'depth', $event)"
              @pointerup.stop="editRegionValue(region, 'depth', $event)"
              @pointercancel.stop="editRegionValue(region, 'depth', $event)"
            />
            <input
              class="mpr-segmentation-panel__adjust-input rounded-md border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card)] px-2 py-1 text-right text-[12px] text-[var(--theme-text-primary)] outline-none transition focus:border-[var(--theme-border-strong)]"
              type="number"
              :disabled="awaitingPixels"
              :min="MPR_SEGMENTATION_DEPTH_LIMITS.min"
              :max="getDepthMaximum(region)"
              step="0.1"
              :value="clampDepthForRegion(region, region.box.depthMm)"
              @input.stop="editRegionValue(region, 'depth', $event)"
              @change.stop="editRegionValue(region, 'depth', $event)"
              @blur.stop="editRegionValue(region, 'depth', $event)"
            />
            <span class="mpr-segmentation-panel__adjust-unit text-[11px] font-semibold text-[var(--theme-text-muted)]">mm</span>
          </div>
        </div>
      </div>

      <div
        v-if="!props.embedded || embeddedMode === 'segmentation:voi'"
        class="flex items-center justify-between gap-3 px-0.5 pt-1.5"
      >
        <div class="min-w-0 truncate text-[12px] text-[var(--theme-text-secondary)]">
          <span class="font-semibold text-[var(--theme-text-primary)]">VOI</span>
          <span class="mx-1 text-[var(--theme-text-muted)]">/</span>
          <span>{{ voiSpheres.length }} {{ panelCopy.item }}{{ !isZh && voiSpheres.length === 1 ? '' : !isZh ? 's' : '' }}</span>
        </div>
      </div>

      <div
        v-if="(!props.embedded || embeddedMode === 'segmentation:voi') && voiSpheres.length === 0"
        class="rounded-lg border border-dashed border-[var(--theme-border-soft)] px-3 py-3 text-[12px] text-[var(--theme-text-secondary)]"
      >
        {{ panelCopy.voiEmpty }}
      </div>

      <div
        v-for="sphere in voiSpheres"
        v-if="!props.embedded || embeddedMode === 'segmentation:voi'"
        :key="sphere.id"
        class="mpr-segmentation-panel__item rounded-md border px-2.5 py-2 transition"
        :class="displayedConfig.selectedVoiId === sphere.id ? 'mpr-segmentation-panel__item--active' : ''"
        :data-testid="`mpr-voi-select-${sphere.id}`"
        @click="selectVoi(sphere.id)"
      >
          <div class="mpr-segmentation-panel__record-header mpr-segmentation-panel__record-header--voi grid min-w-0 grid-cols-[auto_auto_minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2">
            <button
              class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border transition"
              :class="sphere.enabled ? 'border-cyan-300/45 bg-cyan-400/20 text-cyan-100' : 'border-[var(--theme-border-soft)] bg-[var(--theme-surface-card)] text-[var(--theme-text-muted)]'"
              type="button"
              :aria-pressed="sphere.enabled"
              :title="sphere.enabled ? panelCopy.hideVoi : panelCopy.showVoi"
              @click.stop="patchVoiSphere(sphere.id, { enabled: !sphere.enabled }, 'end')"
            >
              <AppIcon :name="sphere.enabled ? 'display' : 'display-off'" :size="15" />
            </button>
            <label
              class="relative flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-black/20"
              :title="panelCopy.color"
              @click.stop
            >
              <span class="h-3.5 w-3.5 rounded-full border border-white/35" :style="{ backgroundColor: sphere.color }"></span>
              <input
                class="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                type="color"
                :aria-label="panelCopy.color"
                :value="sphere.color"
                :data-testid="`mpr-voi-color-${sphere.id}`"
                @input.stop="updateVoiColor(sphere, ($event.target as HTMLInputElement).value)"
                @change.stop="updateVoiColor(sphere, ($event.target as HTMLInputElement).value)"
              />
            </label>
            <input
              class="h-7 min-w-0 flex-[0_1_7.5rem] rounded-md border border-white/10 bg-black/16 px-2 text-[12px] font-semibold text-[var(--theme-text-primary)] outline-none transition placeholder:text-[var(--theme-text-muted)] focus:border-cyan-200/55"
              type="text"
              :aria-label="panelCopy.description"
              :placeholder="descriptionPlaceholder"
              :value="sphere.label"
              :data-testid="`mpr-voi-label-${sphere.id}`"
              @click.stop
              @input.stop="updateVoiLabel(sphere, ($event.target as HTMLInputElement).value)"
            />
            <span class="min-w-0 flex-1 truncate text-[12px] text-[var(--theme-text-secondary)]">
              {{ panelCopy.radius }} {{ formatMetric(sphere.radiusMm) }} mm
            </span>
            <button
              class="mpr-segmentation-panel__record-delete mpr-segmentation-panel__icon-action mpr-segmentation-panel__icon-action--danger"
              type="button"
              :title="panelCopy.deleteVoi"
              :data-testid="`mpr-voi-delete-${sphere.id}`"
              @click.stop="clearVoi(sphere.id)"
            >
              <AppIcon name="trash" :size="15" />
            </button>
          </div>
          <div
            class="mpr-segmentation-panel__metrics relative mt-2 grid min-h-[4.5rem] grid-cols-2 gap-1.5 text-[11px] sm:grid-cols-3"
            :data-testid="`mpr-voi-metrics-${sphere.id}`"
          >
            <span v-if="editingMessage" class="mpr-segmentation-panel__metric-preview">{{ editingMessage }}</span>
            <div
              v-for="metric in getVoiMetricRows(sphere)"
              :class="{ invisible: !!editingMessage }"
              :key="metric.key"
              class="mpr-segmentation-panel__metric-cell min-w-0 rounded-lg border px-2 py-1.5"
            >
              <div class="mpr-segmentation-panel__metric-label text-[9px] font-semibold uppercase tracking-[0.08em] text-[var(--theme-text-muted)]">{{ metric.label }}</div>
              <div class="mpr-segmentation-panel__metric-value mt-0.5 break-words font-semibold text-[var(--theme-text-secondary)]">{{ editingMessage ? '—' : metric.value }}</div>
            </div>
          </div>
        </div>

    </div>

    <div class="mpr-segmentation-panel__footer" data-testid="mpr-segmentation-footer">
      <button
        class="mpr-segmentation-panel__clear-button"
        type="button"
        :disabled="currentModeClearDisabled"
        data-testid="mpr-segmentation-clear-current"
        @click="clearCurrentModeItems"
      >
        <AppIcon :name="currentModeClearIcon" :size="14" />
        <span class="mpr-segmentation-panel__clear-label">{{ currentModeClearLabel }}</span>
      </button>
      <button
        class="mpr-segmentation-panel__clear-button mpr-segmentation-panel__clear-button--danger"
        type="button"
        :disabled="!hasAnySegmentationItems"
        data-testid="mpr-segmentation-clear-all"
        @click="clearAll"
      >
        <AppIcon name="trash" :size="14" />
        <span class="mpr-segmentation-panel__clear-label">{{ panelCopy.clearAll }}</span>
      </button>
    </div>

  <Teleport to="body">
    <div
      v-if="isExportConfirmOpen && pendingExportConfirmation"
      class="fixed inset-0 z-[120] grid place-items-center bg-[var(--theme-overlay-backdrop)] p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      :aria-label="panelCopy.exportConfirmTitle"
      data-testid="mpr-segmentation-export-confirm-dialog"
      @click.self="closeExportConfirmDialog"
      @keydown.esc.prevent="closeExportConfirmDialog"
    >
      <div
        class="w-[min(520px,100%)] overflow-hidden rounded-[20px] border border-[color:color-mix(in_srgb,var(--theme-accent)_30%,var(--theme-border-strong))] bg-[color:color-mix(in_srgb,var(--theme-surface-panel-strong-solid)_96%,#050914)] shadow-[0_28px_72px_rgba(0,0,0,0.58),inset_0_1px_0_rgba(255,255,255,0.06)]"
      >
        <div class="flex items-start gap-3 border-b border-[var(--theme-border-soft)] bg-[color:color-mix(in_srgb,var(--theme-surface-card)_58%,transparent)] px-4 py-3.5">
          <span class="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-[color:color-mix(in_srgb,var(--theme-accent)_36%,var(--theme-border-soft))] bg-[color:color-mix(in_srgb,var(--theme-accent)_14%,var(--theme-surface-card))] text-[var(--theme-text-primary)]">
            <AppIcon name="export" :size="18" />
          </span>
          <div class="min-w-0">
            <div class="text-sm font-semibold text-[var(--theme-text-primary)]">{{ panelCopy.exportConfirmTitle }}</div>
            <div class="mt-1 text-xs leading-5 text-[var(--theme-text-secondary)]">
              {{ panelCopy.exportConfirmMessage(pendingExportSelectedCount) }}
            </div>
          </div>
        </div>

        <div class="space-y-3 px-4 py-3.5">
          <div
            class="rounded-xl border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card-soft)] px-3 py-2.5"
            data-testid="mpr-segmentation-export-selection"
          >
            <div class="mb-2 flex items-center justify-between gap-3">
              <span class="text-[11px] font-semibold uppercase text-[var(--theme-text-muted)]">
                {{ isZh ? '导出项目' : 'Items to export' }}
              </span>
              <span class="text-[11px] font-semibold text-[var(--theme-text-secondary)]">
                {{ pendingExportSelectedCount }} / {{ exportableItemCount }}
              </span>
            </div>

            <div class="max-h-48 space-y-3 overflow-y-auto pr-1 [scrollbar-width:thin]">
              <div v-if="regions.length > 0" class="space-y-1.5">
                <div class="text-[11px] font-semibold text-[var(--theme-text-secondary)]">
                  {{ isZh ? '阈值分割' : 'Threshold regions' }}
                </div>
                <div
                  v-for="region in regions"
                  :key="`export-region-${region.id}`"
                  class="rounded-lg border border-[var(--theme-border-soft)] bg-[var(--theme-surface-panel-solid)] px-2.5 py-2 transition hover:border-[var(--theme-border-strong)]"
                >
                  <div class="flex min-w-0 items-center gap-2">
                    <input
                      class="h-3.5 w-3.5 shrink-0 accent-[var(--theme-accent)]"
                      type="checkbox"
                      :checked="isPendingExportRegionSelected(region.id)"
                      :data-testid="`mpr-export-dialog-threshold-${region.id}`"
                      @change="updatePendingExportRegionSelection(region.id, ($event.target as HTMLInputElement).checked)"
                    />
                    <span class="h-3 w-3 shrink-0 rounded-full border border-white/35" :style="{ backgroundColor: region.color }"></span>
                    <input
                      class="h-7 min-w-0 flex-1 rounded-md border border-white/10 bg-black/14 px-2 text-xs font-semibold text-[var(--theme-text-primary)] outline-none transition placeholder:text-[var(--theme-text-muted)] focus:border-cyan-200/55"
                      type="text"
                      :aria-label="panelCopy.description"
                      :placeholder="descriptionPlaceholder"
                      :value="region.label"
                      :data-testid="`mpr-export-dialog-threshold-label-${region.id}`"
                      @input.stop="updateRegionLabel(region, ($event.target as HTMLInputElement).value)"
                    />
                    <span class="shrink-0 text-[11px] text-[var(--theme-text-secondary)]">
                      {{ formatThresholdSummary(region) }}
                    </span>
                  </div>
                  <div
                    class="mt-1.5 truncate pl-[3.25rem] text-[11px] leading-4 text-[var(--theme-text-secondary)]"
                    :data-testid="`mpr-export-dialog-threshold-metrics-${region.id}`"
                  >
                    {{ formatStatsSummary(region) }}
                  </div>
                </div>
              </div>

              <div v-if="voiSpheres.length > 0" class="space-y-1.5">
                <div class="text-[11px] font-semibold text-[var(--theme-text-secondary)]">
                  VOI
                </div>
                <div
                  v-for="sphere in voiSpheres"
                  :key="`export-voi-${sphere.id}`"
                  class="rounded-lg border border-[var(--theme-border-soft)] bg-[var(--theme-surface-panel-solid)] px-2.5 py-2 transition hover:border-[var(--theme-border-strong)]"
                >
                  <div class="flex min-w-0 items-center gap-2">
                    <input
                      class="h-3.5 w-3.5 shrink-0 accent-[var(--theme-accent)]"
                      type="checkbox"
                      :checked="isPendingExportVoiSelected(sphere.id)"
                      :data-testid="`mpr-export-dialog-voi-${sphere.id}`"
                      @change="updatePendingExportVoiSelection(sphere.id, ($event.target as HTMLInputElement).checked)"
                    />
                    <span class="h-3 w-3 shrink-0 rounded-full border border-white/35" :style="{ backgroundColor: sphere.color }"></span>
                    <input
                      class="h-7 min-w-0 flex-1 rounded-md border border-white/10 bg-black/14 px-2 text-xs font-semibold text-[var(--theme-text-primary)] outline-none transition placeholder:text-[var(--theme-text-muted)] focus:border-cyan-200/55"
                      type="text"
                      :aria-label="panelCopy.description"
                      :placeholder="descriptionPlaceholder"
                      :value="sphere.label"
                      :data-testid="`mpr-export-dialog-voi-label-${sphere.id}`"
                      @input.stop="updateVoiLabel(sphere, ($event.target as HTMLInputElement).value)"
                    />
                    <span class="shrink-0 text-[11px] text-[var(--theme-text-secondary)]">
                      {{ panelCopy.radius }} {{ formatMetric(sphere.radiusMm) }} mm
                    </span>
                  </div>
                  <div
                    class="mt-1.5 truncate pl-[3.25rem] text-[11px] leading-4 text-[var(--theme-text-secondary)]"
                    :data-testid="`mpr-export-dialog-voi-metrics-${sphere.id}`"
                  >
                    {{ formatVoiStatsSummary(sphere) }}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div
            v-if="isDesktopRuntime"
            class="rounded-xl border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card)] px-3 py-2.5"
          >
            <label class="text-[11px] font-semibold uppercase text-[var(--theme-text-muted)]" for="mpr-segmentation-export-directory">
              {{ panelCopy.exportPathLabel }}
            </label>
            <div class="mt-2 flex min-w-0 gap-2">
              <input
                id="mpr-segmentation-export-directory"
                class="min-w-0 flex-1 rounded-lg border border-[var(--theme-border-soft)] bg-[var(--theme-surface-panel-solid)] px-3 py-2 text-xs text-[var(--theme-text-primary)] outline-none transition placeholder:text-[var(--theme-text-muted)] focus:border-[var(--theme-accent)]"
                type="text"
                :value="pendingExportConfirmation.directoryPath ?? ''"
                data-testid="mpr-segmentation-export-directory-input"
                @input="updatePendingExportDirectoryPath(($event.target as HTMLInputElement).value)"
                @keydown.esc.prevent="closeExportConfirmDialog"
              />
              <button
                type="button"
                class="rounded-lg border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card-soft)] px-3 py-2 text-xs font-semibold text-[var(--theme-text-secondary)] transition hover:border-[var(--theme-border-strong)] hover:text-[var(--theme-text-primary)]"
                data-testid="mpr-segmentation-export-directory-choose"
                @click="choosePendingExportDirectory"
              >
                {{ panelCopy.exportChoosePath }}
              </button>
            </div>
          </div>
          <div class="rounded-xl border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card-soft)] px-3 py-2.5">
            <label class="text-[11px] font-semibold uppercase text-[var(--theme-text-muted)]" for="mpr-segmentation-export-file-name">
              {{ panelCopy.exportFileLabel }}
            </label>
            <div class="mt-2 flex min-w-0 overflow-hidden rounded-lg border border-[var(--theme-border-soft)] bg-[var(--theme-surface-panel-solid)] transition focus-within:border-[var(--theme-accent)]">
              <input
                id="mpr-segmentation-export-file-name"
                class="min-w-0 flex-1 bg-transparent px-3 py-2 text-xs text-[var(--theme-text-primary)] outline-none placeholder:text-[var(--theme-text-muted)]"
                type="text"
                :value="pendingExportConfirmation.fileNameStem"
                data-testid="mpr-segmentation-export-file-name-stem-input"
                @input="updatePendingExportFileNameStem(($event.target as HTMLInputElement).value)"
                @keydown.esc.prevent="closeExportConfirmDialog"
              />
              <span
                class="flex shrink-0 items-center border-l border-[var(--theme-border-soft)] bg-[color:color-mix(in_srgb,var(--theme-accent)_12%,var(--theme-surface-card))] px-3 text-[11px] font-semibold text-[var(--theme-text-secondary)]"
                data-testid="mpr-segmentation-export-file-name-suffix"
                :title="panelCopy.exportSuffixLabel"
              >
                .{{ MPR_SEGMENTATION_SIDECAR_EXTENSION }}
              </span>
            </div>
          </div>
        </div>

        <div class="flex items-center justify-end gap-2 border-t border-[var(--theme-border-soft)] px-4 py-3.5">
          <button
            type="button"
            class="rounded-2xl border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card)] px-4 py-2.5 text-xs font-semibold text-[var(--theme-text-secondary)] transition hover:border-[var(--theme-border-strong)] hover:text-[var(--theme-text-primary)]"
            data-testid="mpr-segmentation-export-confirm-cancel"
            @click="closeExportConfirmDialog"
          >
            {{ panelCopy.cancel }}
          </button>
          <button
            type="button"
            class="theme-button-primary rounded-2xl px-5 py-2.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-45"
            data-testid="mpr-segmentation-export-confirm-submit"
            :disabled="exportBlocked || pendingExportSelectedCount <= 0"
            @click="confirmPendingExport"
          >
            {{ panelCopy.confirmExport }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
  </div>
</template>

<style scoped>
.mpr-segmentation-panel {
  container-type: inline-size;
}

.mpr-segmentation-panel__chrome,
.mpr-segmentation-panel__heading,
.mpr-segmentation-panel__heading-copy,
.mpr-segmentation-panel__mode-tab {
  min-width: 0;
}

.mpr-segmentation-panel__heading-copy {
  flex: 1 1 auto;
  overflow: hidden;
}

.mpr-segmentation-panel__heading-title,
.mpr-segmentation-panel__preview-label,
.mpr-segmentation-panel__mode-label,
.mpr-segmentation-panel__clear-label,
.mpr-segmentation-panel__metric-value {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mpr-segmentation-panel__heading-title,
.mpr-segmentation-panel__preview-label,
.mpr-segmentation-panel__mode-label {
  min-width: 0;
}

.mpr-segmentation-panel__metric-preview {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: grid;
  place-items: center;
  text-align: center;
  padding: 0.5rem;
  border-radius: 0.5rem;
  color: var(--theme-text-primary);
  background: var(--theme-surface-card);
}

.mpr-segmentation-panel__top-actions {
  max-width: 72%;
}

.mpr-segmentation-panel__preview-toggle {
  flex: 0 1 auto;
  min-width: 0;
}

.mpr-segmentation-panel__preview-label {
  max-width: 4.5rem;
}

.mpr-segmentation-panel__mode-tab {
  overflow: hidden;
}

.mpr-segmentation-panel__mode-count {
  flex-shrink: 0;
}

.mpr-segmentation-panel__record-header > input {
  min-width: 0;
}

.mpr-segmentation-panel__adjust-row {
  display: grid;
  grid-template-areas: 'label slider input';
  grid-template-columns: minmax(2.25rem, 3.5rem) minmax(6rem, 1fr) minmax(3.5rem, 4.5rem);
  align-items: center;
  gap: 0.5rem;
}

.mpr-segmentation-panel__adjust-row--with-unit {
  grid-template-areas: 'label slider input unit';
  grid-template-columns: minmax(2.25rem, 3.5rem) minmax(6rem, 1fr) minmax(3.5rem, 4.5rem) auto;
}

.mpr-segmentation-panel__adjust-row--threshold {
  grid-template-areas: 'label mode slider input';
  grid-template-columns: minmax(2.25rem, 3.5rem) auto minmax(6rem, 1fr) minmax(3.5rem, 4.5rem);
  min-height: 2.25rem;
}

.mpr-segmentation-panel__adjust-label {
  grid-area: label;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mpr-segmentation-panel__adjust-slider {
  grid-area: slider;
  width: 100%;
  min-width: 0;
  accent-color: var(--theme-accent);
}

.mpr-segmentation-panel__adjust-input {
  grid-area: input;
  width: 100%;
  min-width: 0;
  appearance: textfield;
  -moz-appearance: textfield;
}

.mpr-segmentation-panel__adjust-input::-webkit-outer-spin-button,
.mpr-segmentation-panel__adjust-input::-webkit-inner-spin-button {
  margin: 0;
  -webkit-appearance: none;
}

@container (max-width: 480px) {
  .mpr-segmentation-panel__adjust-row--with-unit {
    grid-template-areas:
      'label input unit'
      'slider slider slider';
    grid-template-columns: minmax(2rem, 1fr) minmax(3.75rem, 5rem) auto;
    row-gap: 0.3rem;
  }

  .mpr-segmentation-panel__adjust-row--threshold {
    grid-template-areas:
      'label mode input'
      'slider slider slider';
    grid-template-columns: minmax(0, 1fr) auto minmax(3.75rem, 4.75rem);
    row-gap: 0.3rem;
  }
}

.mpr-segmentation-panel__adjust-unit {
  grid-area: unit;
  min-width: 0;
  white-space: nowrap;
}

.mpr-segmentation-panel__record-mode {
  grid-area: mode;
}

.mpr-segmentation-panel__metric-cell--notice {
  cursor: help;
  border-color: color-mix(in srgb, var(--theme-accent) 28%, var(--theme-border-soft));
}

:global(:root[data-theme="clinical-light"]) .mpr-segmentation-panel__adjust-input {
  background: color-mix(in srgb, var(--theme-surface-card) 92%, #ffffff);
  border-color: color-mix(in srgb, var(--theme-border-soft) 82%, var(--theme-accent));
  color: var(--theme-text-primary);
}

.mpr-segmentation-panel--mobile {
  height: 100%;
  min-height: 0;
  border-color: color-mix(in srgb, var(--theme-border-strong) 62%, transparent);
  background:
    linear-gradient(
      180deg,
      color-mix(in srgb, var(--theme-surface-panel-strong-solid) 94%, var(--theme-accent) 6%),
      color-mix(in srgb, var(--theme-surface-panel-solid) 98%, transparent)
    );
}

.mpr-segmentation-panel--mobile [data-testid='mpr-segmentation-record-list'] {
  flex: 1 1 0;
  min-height: 0;
  padding-bottom: 0.25rem;
}

.mpr-segmentation-panel__item {
  position: relative;
  min-width: 0;
  overflow: visible;
  border-color: var(--theme-border-soft);
  background: color-mix(in srgb, var(--theme-surface-card) 84%, transparent);
}

.mpr-segmentation-panel__item::before {
  content: '';
  position: absolute;
  inset: 10px auto 10px 0;
  width: 3px;
  border-radius: 999px;
  background: transparent;
}

.mpr-segmentation-panel__item--active {
  border-color: color-mix(in srgb, var(--theme-accent) 58%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent) 13%, var(--theme-surface-card));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--theme-accent) 12%, transparent);
}

.mpr-segmentation-panel__item--active::before {
  background: var(--theme-accent);
}

.mpr-segmentation-panel__metric-cell {
  border-color: var(--theme-border-soft);
  background: color-mix(in srgb, var(--theme-surface-card-soft) 88%, transparent);
}

.mpr-segmentation-panel__metric-help-button {
  display: inline-flex;
  width: 1rem;
  height: 1rem;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  color: color-mix(in srgb, var(--theme-text-muted) 84%, var(--theme-accent));
  transition:
    background-color 160ms ease,
    color 160ms ease,
    transform 160ms ease;
}

.mpr-segmentation-panel__metric-help-button:hover,
.mpr-segmentation-panel__metric-help-button:focus-visible {
  background: color-mix(in srgb, var(--theme-accent) 18%, transparent);
  color: var(--theme-accent);
  outline: none;
}

.mpr-segmentation-panel__metric-help-popover {
  overflow-wrap: anywhere;
  position: absolute;
  z-index: 30;
  top: calc(100% + 0.25rem);
  left: 0;
  width: min(15rem, calc(100vw - 2rem));
  max-width: calc(100vw - 2rem);
  border: 1px solid color-mix(in srgb, var(--theme-accent) 36%, var(--theme-border-strong));
  border-radius: 0.75rem;
  background: color-mix(in srgb, var(--theme-surface-panel-strong-solid) 96%, black);
  box-shadow: 0 18px 40px rgba(2, 8, 23, 0.34);
  padding: 0.625rem 0.75rem;
  color: var(--theme-text-secondary);
  font-size: 0.6875rem;
  line-height: 1.45;
}

.mpr-segmentation-panel__metric-cell:nth-child(2n) .mpr-segmentation-panel__metric-help-popover {
  right: 0;
  left: auto;
}

.mpr-segmentation-panel__metric-help-title {
  margin-bottom: 0.25rem;
  color: var(--theme-text-primary);
  font-size: 0.625rem;
  font-weight: 700;
  letter-spacing: 0.08em;
}

@container (max-width: 360px) {
  .mpr-segmentation-panel__chrome {
    gap: 0.5rem;
  }

  .mpr-segmentation-panel__top-actions {
    gap: 0.25rem;
    max-width: 68%;
  }

  .mpr-segmentation-panel__preview-label {
    max-width: 3.25rem;
  }

  .mpr-segmentation-panel__mode-tab {
    gap: 0.375rem;
    padding-inline: 0.375rem;
  }

  .mpr-segmentation-panel__metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    min-height: 0;
  }

  .mpr-segmentation-panel__metric-cell {
    padding-inline: 0.5rem;
  }

  .mpr-segmentation-panel__adjust-row {
    grid-template-columns: minmax(1.875rem, 2.75rem) minmax(4.75rem, 1fr) minmax(3.25rem, 4rem);
    gap: 0.375rem;
  }

  .mpr-segmentation-panel__adjust-row--with-unit {
    grid-template-columns: minmax(1.875rem, 2.75rem) minmax(4.75rem, 1fr) minmax(3.25rem, 4rem) auto;
  }

  .mpr-segmentation-panel__adjust-row--threshold {
    grid-template-areas:
      'label mode input'
      'slider slider slider';
    grid-template-columns: minmax(0, 1fr) auto minmax(3.5rem, 4.25rem);
    row-gap: 0.25rem;
  }

  .mpr-segmentation-panel__adjust-input {
    padding-inline: 0.45rem;
  }

  .mpr-segmentation-panel__top-actions > button:not(.mpr-segmentation-panel__preview-toggle) {
    width: 1.75rem;
    height: 1.75rem;
  }

  .mpr-segmentation-panel__record-header:not(.mpr-segmentation-panel__record-header--voi) {
    grid-template-columns: auto auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.375rem;
  }

  .mpr-segmentation-panel__record-header:not(.mpr-segmentation-panel__record-header--voi) .mpr-segmentation-panel__description-input {
    grid-column: 1 / -1;
    grid-row: 2;
  }

  .mpr-segmentation-panel__record-header:not(.mpr-segmentation-panel__record-header--voi) .mpr-segmentation-panel__record-delete {
    grid-column: 4;
    grid-row: 1;
  }
}

@container (max-width: 320px) {
  .mpr-segmentation-panel__top-actions {
    gap: 0.25rem;
  }

  .mpr-segmentation-panel__preview-label,
  .mpr-segmentation-panel__mode-label {
    display: none;
  }

  .mpr-segmentation-panel__mode-tab {
    min-height: 2.25rem;
    gap: 0.25rem;
  }

  .mpr-segmentation-panel__footer {
    gap: 0.375rem;
  }

  .mpr-segmentation-panel__clear-button {
    flex: 0 1 50%;
    min-width: 2.25rem;
    padding-inline: 0.5rem;
  }

  .mpr-segmentation-panel__adjust-row {
    grid-template-areas:
      'label input'
      'slider slider';
    grid-template-columns: minmax(2rem, 1fr) minmax(3.75rem, 5rem);
    row-gap: 0.25rem;
  }

  .mpr-segmentation-panel__adjust-row--with-unit {
    grid-template-areas:
      'label input unit'
      'slider slider slider';
    grid-template-columns: minmax(2rem, 1fr) minmax(3.75rem, 5rem) auto;
  }

  .mpr-segmentation-panel__adjust-row--threshold {
    grid-template-areas:
      'label mode input'
      'slider slider slider';
    grid-template-columns: minmax(0, 1fr) auto minmax(3.5rem, 4rem);
  }

  .mpr-segmentation-panel__adjust-slider {
    min-height: 1.375rem;
  }

  .mpr-segmentation-panel__top-actions > button:not(.mpr-segmentation-panel__preview-toggle) {
    width: 1.625rem;
    height: 1.625rem;
  }
}

@container (max-width: 270px) {
  .mpr-segmentation-panel__clear-label {
    display: none;
  }

  .mpr-segmentation-panel__clear-button {
    flex-basis: auto;
    width: 2.25rem;
  }
}

@container (max-width: 240px) {
  .mpr-segmentation-panel__heading-title {
    display: none;
  }
}

@container (max-width: 280px) {
  .mpr-segmentation-panel__metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    min-height: 0;
  }
}

@container (max-width: 250px) {
  .mpr-segmentation-panel__record-header:not(.mpr-segmentation-panel__record-header--voi) {
    grid-template-columns: auto auto minmax(0, 1fr) auto;
    align-items: center;
  }

  .mpr-segmentation-panel__record-header:not(.mpr-segmentation-panel__record-header--voi) .mpr-segmentation-panel__record-delete {
    grid-column: 4;
    grid-row: 1;
  }

  .mpr-segmentation-panel__record-header--voi {
    grid-template-columns: auto auto minmax(0, 1fr) auto;
  }

  .mpr-segmentation-panel__record-header--voi > :nth-child(4) {
    grid-column: 3 / -1;
    grid-row: 2;
  }
}

.mpr-segmentation-panel--mobile .mpr-segmentation-panel__metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  min-height: 0;
  gap: 0.375rem;
}

.mpr-segmentation-panel--mobile .mpr-segmentation-panel__metric-cell {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.15rem 0.35rem;
  min-height: 1.75rem;
  border-radius: 0.5rem;
  padding: 0.3rem 0.45rem;
}

.mpr-segmentation-panel--mobile .mpr-segmentation-panel__metric-label {
  font-size: 0.55rem;
  letter-spacing: 0.06em;
}

.mpr-segmentation-panel--mobile .mpr-segmentation-panel__metric-value {
  margin: 0 0 0 auto;
  min-width: 0;
  overflow-wrap: anywhere;
  text-align: right;
}

.mpr-segmentation-panel__icon-action {
  display: inline-flex;
  width: 1.75rem;
  height: 1.75rem;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  color: var(--theme-text-secondary);
  transition: color 0.16s ease, background 0.16s ease;
}

.mpr-segmentation-panel__icon-action--danger:hover {
  background: var(--theme-status-danger-surface);
  color: var(--theme-status-danger-text);
}

.mpr-segmentation-panel__footer {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.5rem;
  border-top: 1px solid var(--theme-border-soft);
  padding-top: 0.5rem;
}

.mpr-segmentation-panel--mobile .mpr-segmentation-panel__footer {
  margin-top: auto;
  padding-bottom: 0.125rem;
}

.mpr-segmentation-panel__clear-button {
  display: inline-flex;
  min-height: 2rem;
  flex: 1 1 0;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  border: 1px solid var(--theme-border-soft);
  border-radius: 999px;
  background: var(--theme-surface-card-soft);
  color: var(--theme-text-primary);
  padding: 0.375rem 0.625rem;
  font-size: 0.6875rem;
  font-weight: 700;
  transition: border-color 0.16s ease, background 0.16s ease, color 0.16s ease;
}

.mpr-segmentation-panel__clear-button:hover:not(:disabled) {
  border-color: var(--theme-border-strong);
  background: var(--theme-hover-surface);
}

.mpr-segmentation-panel__clear-button--danger {
  border-color: var(--theme-status-danger-border);
  background: var(--theme-status-danger-surface);
  color: var(--theme-status-danger-text);
}

.mpr-segmentation-panel__clear-button--danger:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--theme-status-danger-border) 78%, var(--theme-text-primary));
  background: color-mix(in srgb, var(--theme-status-danger-surface) 84%, var(--theme-status-danger-text) 16%);
}

.mpr-segmentation-panel__clear-button:disabled {
  cursor: not-allowed;
  opacity: 0.72;
  filter: grayscale(0.28);
}

.mpr-segmentation-panel__threshold-value { grid-area: input; }
.mpr-segmentation-panel__adjust-row--signed {
  grid-template-areas: 'label mode input' 'slider slider slider';
  grid-template-columns: minmax(2rem, 1fr) auto minmax(112px, 132px);
  gap: 4px;
}
.mpr-segmentation-panel__adjust-row--signed .mpr-segmentation-panel__record-mode button {
  height: 40px;
  white-space: nowrap;
  padding-inline: 6px;
}
@container (max-width: 262px) {
  .mpr-segmentation-panel__adjust-row--signed {
    grid-template-columns: minmax(2rem, 1fr) auto 116px;
  }
}
@container (max-width: 280px) {
  .mpr-segmentation-panel__adjust-row--signed {
    grid-template-areas: 'mode mode' 'label input' 'slider slider';
    grid-template-columns: 32px minmax(0, 1fr);
  }
}
</style>
