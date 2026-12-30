<script setup lang="ts">
import { computed, defineAsyncComponent, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { AIR_PLACEMENT } from '../../../composables/qa/airPlacement'
import { onDrawingHandoff } from '../../../composables/workspace/slices/drawingHandoff'
import { useCancelResizedDrawings } from '../../../composables/workspace/slices/watchStackDrawing'
import QaAirPlacementLayer from '../overlays/QaAirPlacementLayer.vue'
import { ORGAN_MASKS } from '../../../composables/segmentation/useOrganMasks'
import { bitmapSampleRect, getContainedImageRect } from '../../../rendering/bitmapCoordinates'
import { legacyMaskMatrix, maskGeometryIdentity, type NumericMaskPresentation, type PresentedMaskPlane } from '../../../rendering/segmentation/maskFrames'
import type { OrganMaskBase } from '../../../types/viewer'
import ViewportOrganMaskOverlay from '../overlays/ViewportOrganMaskOverlay.vue'
import ViewportOrganBrush from '../overlays/ViewportOrganBrush.vue'
import ViewportNoduleOverlay from '../overlays/ViewportNoduleOverlay.vue'
import type {
  AnnotationDraft,
  AnnotationOverlay,
  CornerInfo,
  DraftMeasurementMode,
  MeasurementDraft,
  MeasurementOverlay,
  MprCrosshairInfo,
  MprFrameInfo,
  MprPlaneInfo,
  MprProjectionFrame,
  MprSegmentationConfigActionType,
  MprSegmentationConfig,
  MprSegmentationOverlay,
  OrientationInfo,
  Render3DMode,
  VolumeBlendMode,
  ScaleBarInfo,
  QaWaterAnalysis,
  ViewTransformInfo,
  ViewerMtfItem,
  WindowLevelInfo
} from '../../../types/viewer'
import {
  DEFAULT_MPR_SEGMENTATION_COLOR,
  DEFAULT_MPR_VOI_COLOR
} from '../../../types/viewer'
import VolumeOrientationCube from '../volume/VolumeOrientationCube.vue'
import ViewportAnnotationOverlay from '../overlays/ViewportAnnotationOverlay.vue'
import ViewportCornerOverlay from '../overlays/ViewportCornerOverlay.vue'
import ViewportCrosshairOverlay from '../overlays/ViewportCrosshairOverlay.vue'
import ViewportMtfOverlay from '../overlays/ViewportMtfOverlay.vue'
import { bitmapMtfPlane, mtfEdgeMatrix } from '../../../composables/workspace/core/mtfAnalysisState'
import type { MtfPlane } from '@shared/generated/backendApi'
import { useRoiGuideBounds } from '../overlays/useRoiGuideBounds'
import ViewportMeasurementOverlay from '../overlays/ViewportMeasurementOverlay.vue'
import ViewportOrientationOverlay from '../overlays/ViewportOrientationOverlay.vue'
import ViewportPseudocolorBarOverlay from '../overlays/ViewportPseudocolorBarOverlay.vue'
import ViewportQaWaterOverlay from '../overlays/ViewportQaWaterOverlay.vue'
import ViewportScaleBarOverlay from '../overlays/ViewportScaleBarOverlay.vue'
import type ViewportVoiOverlay from '../overlays/ViewportVoiOverlay.vue'
import { isFusionPaneKey, isMprViewportKey } from '../../../composables/workspace/views/viewerWorkspaceTabs'
import ViewportRampOverlay from '../overlays/ViewportRampOverlay.vue'
import ViewerPresentedImage from './ViewerPresentedImage.vue'
import ViewerNumericSlice from './ViewerNumericSlice.vue'
import type { OverlayImageFrame } from '../overlays/overlayGeometry'
import { useUiLocale } from '../../../composables/ui/useUiLocale'
import { FUSION_READING } from '../../../composables/workspace/views/fusionReading'
import { MPR_SLAB_READING } from '../../../composables/workspace/views/mprSlabReading'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import { applyViewportCornerInfoPreference, describeMprThickness } from '../../../composables/ui/viewportCornerInfo'
import { bindRenderedExportOverlays, renderedExportToken, renderedFrameIdentity, renderedImageOwner } from '../../../composables/workspace/views/renderedImageUrlRegistry'
import { DRAWING_WARNING, getPresentedFrameIdentity, registerPresentedExportPane, tagEvidence, type PngGuideSelection, type PresentedExportFrame, type PresentedFrameIdentity, type PresentedPngGuides } from '../../../rendering/presentedExportFrame'
import { bindGuideSource, calibratedWidth, frozenGuideSource, readDirections, readScale, sameExtent, sameScale } from '../../../rendering/presentedPngGuides'
import { getSliceViewport } from '../../../rendering/slice/runtime'
import { project2 } from '../../../rendering/slice/geometry'
import { localOrientation, localScaleBar } from '../../../rendering/slice/overlays'
import {
  acknowledgeThreeDVideoFrame,
  acquireThreeDWebRtcTransport,
  getPendingThreeDVideoFrameGeneration,
  getThreeDWebRtcState,
  getThreeDWebRtcStream,
  hasPresentedThreeDVideoFrame,
  releaseThreeDWebRtcTransport,
  shouldShowThreeDStillFrame,
  threeDTransportMode
} from '../../../services/threeDWebRtcTransport'
import { bindView } from '../../../services/socket'
import { isVolumeQuaternion, type VolumeOrientationFace } from '../../../composables/workspace/volume/volumeOrientation'
import { useVolumePresentation, type VolumePresentation } from '../../../composables/workspace/volume/useVolumePresentation'
import { getPseudocolorBackgroundColor, isPseudocolorBackgroundLight } from '../../../constants/pseudocolor'
import { isViewerPerfDebugEnabled } from '../../../composables/workspace/core/viewerPerfDebug'

// MPR containers supply this synchronously. Resolve it here only for standalone MPR stages.
const LazyVoiOverlay = defineAsyncComponent(() => import('../overlays/ViewportVoiOverlay.vue'))

const props = withDefaults(
  defineProps<{
    alt: string
    voiOverlay?: typeof ViewportVoiOverlay
    activeOperation?: string
    annotations?: AnnotationOverlay[]
    cornerInfo: CornerInfo
    mprProjection?: MprProjectionFrame | null
    cursorClass?: string
    draftAnnotation?: AnnotationDraft | null
    draftMeasurementMode?: DraftMeasurementMode | null
    draftMeasurement?: MeasurementDraft | null
    mtfDraftMode?: DraftMeasurementMode | null
    mtfDraft?: { mtfId?: string; points: { x: number; y: number }[] } | null
    mtfItems?: ViewerMtfItem[]
    mtfPlane?: MtfPlane | null
    qaWaterAnalysis?: QaWaterAnalysis | null
    selectedMtfId?: string | null
    measurements?: MeasurementOverlay[]
    labelViewId?: string
    exportViewId?: string | null
    imageClass?: string
    imageSrc: string
    organMaskBase?: OrganMaskBase | null
    organMasksEnabled?: boolean
    organViewId?: string | null
    organSeriesId?: string | null
    mediaViewId?: string | null
    volumeBlendMode?: VolumeBlendMode | null
    volumePreset?: string | null
    surfacePreset?: string | null
    render3dMode?: Render3DMode | null
    hideDraftHandles?: boolean
    compactLoading?: boolean
    noticeHost?: HTMLElement | null
    measurementObstacle?: HTMLElement | null
    isActive?: boolean
    isLoading?: boolean
    loadingLabel?: string
    loadingProgressPercent?: number | null
    mprCrosshair?: MprCrosshairInfo | null
    mprCrosshairPreview?: MprCrosshairInfo | null
    mprFrame?: MprFrameInfo | null
    mprPlane?: MprPlaneInfo | null
    mprSegmentationDefaultThresholdColor?: string
    mprSegmentationDefaultVoiColor?: string
    mprSegmentationConfig?: MprSegmentationConfig | null
    mprSegmentationOverlay?: MprSegmentationOverlay | null
    mprSegmentationPet?: boolean
    petCornerInfo?: boolean
    orientation: OrientationInfo
    placeholder: string
    pseudocolorPreset?: string | null
    pseudocolorWindowInfo?: WindowLevelInfo | null
    pseudocolorValueDecimalPlaces?: number | null
    renderRevision?: number | null
    renderSurfaceActive?: boolean
    scaleBar?: ScaleBarInfo | null
    showCornerInfo?: boolean
    showCrosshair?: boolean
    showPseudocolorBar?: boolean
    showScaleBar?: boolean
    showVolumeOrientationCube?: boolean
    stageSurfaceClass?: string
    lightSurface?: boolean
    viewportTransform?: ViewTransformInfo | null
    voiEditable?: boolean
    voiOblique?: boolean
    viewportClass?: string
    viewportKey: string
    sourceSliceIndex?: number | null
  }>(),
  {
    annotations: () => [],
    draftAnnotation: null,
    draftMeasurement: null,
    measurements: () => [],
    cursorClass: '',
    draftMeasurementMode: null,
    imageClass: '',
    organMasksEnabled: true,
    mediaViewId: null,
    hideDraftHandles: false,
    compactLoading: false,
    isActive: false,
    isLoading: false,
    loadingLabel: '',
    loadingProgressPercent: null,
    mprCrosshair: null,
    mprCrosshairPreview: null,
    mprFrame: null,
    mprPlane: null,
    mprSegmentationDefaultThresholdColor: DEFAULT_MPR_SEGMENTATION_COLOR,
    mprSegmentationDefaultVoiColor: DEFAULT_MPR_VOI_COLOR,
    mprSegmentationConfig: null,
    mprSegmentationOverlay: null,
    mprSegmentationPet: false,
    petCornerInfo: false,
    qaWaterAnalysis: null,
    pseudocolorPreset: null,
    pseudocolorWindowInfo: null,
    pseudocolorValueDecimalPlaces: null,
    renderRevision: null,
    renderSurfaceActive: false,
    scaleBar: null,
    sourceSliceIndex: null,
    showCornerInfo: true,
    showCrosshair: true,
    showPseudocolorBar: true,
    showScaleBar: true,
    showVolumeOrientationCube: true,
    stageSurfaceClass: '',
    lightSurface: false,
    viewportTransform: null,
    voiEditable: false,
    voiOblique: false,
    viewportClass: ''
  }
)

type OverlayFocusState = 'focus' | 'context' | 'neutral'
const LIGHT_SURFACE_SCALE_BAR_COLOR = '#132033'
const LIGHT_SURFACE_CLASS_PATTERN = /(?:^|\s)viewer-stage-surface--white(?:\s|$)/

const emit = defineEmits<{
  copyAnnotation: [payload: { viewportKey: string; annotationId: string }]
  deleteAnnotation: [payload: { viewportKey: string; annotationId: string }]
  copySelectedMeasurement: [viewportKey: string]
  copySelectedMtf: [viewportKey: string]
  deleteSelectedMeasurement: [viewportKey: string, measurementId?: string]
  clearMtf: []
  clickViewport: [viewportKey: string]
  doubleClickViewport: [viewportKey: string]
  hoverViewportChange: [payload: { viewportKey: string; x: number | null; y: number | null; row?: number | null; col?: number | null }]
  imageLoaded: [viewportKey: string]
  framePresented: [payload: { viewportKey: string; sourceSliceIndex: number | null; mprSource?: string }]
  openMtfCurve: []
  selectMtf: [payload: { mtfId: string | null }]
  pointerCancel: [event: PointerEvent]
  pointerDown: [event: PointerEvent, viewportKey: string]
  pendingTouch: [event: PointerEvent, viewportKey: string]
  pointerLeave: [viewportKey: string]
  pointerMove: [event: PointerEvent]
  pointerUp: [event: PointerEvent]
  volumeOrientationSelect: [face: VolumeOrientationFace]
  mprSegmentationConfigChange: [config: MprSegmentationConfig, actionType?: MprSegmentationConfigActionType]
  mprSegmentationModeChange: [mode: 'segmentation:threshold' | 'segmentation:voi', viewportKey?: string | null]
  updateAnnotationColor: [payload: { viewportKey: string; annotationId: string; color: string }]
  updateAnnotationSize: [payload: { viewportKey: string; annotationId: string; size: 'sm' | 'md' | 'lg' }]
  updateAnnotationText: [payload: { viewportKey: string; annotationId: string; text: string }]
  wheelViewport: [payload: {
    viewportKey: string
    deltaX: number
    deltaY: number
    deltaMode: number
    ctrlKey: boolean
    canvasX: number
    canvasY: number
    canvasWidth: number
    canvasHeight: number
  }]
}>()

const stageRef = ref<HTMLDivElement | null>(null)
const imageRef = ref<HTMLImageElement | null>(null)
const numericCanvas = ref<InstanceType<typeof ViewerNumericSlice> | null>(null)
const { viewerCopy, locale } = useUiLocale()
const slabReadings = inject(MPR_SLAB_READING, null)
const fusionReadings = inject(FUSION_READING, null)
const pendingImage = computed(() => slabReadings?.pending(props.exportViewId) ?? fusionReadings?.pending(props.exportViewId))
const stageSize = ref({
  width: 0,
  height: 0
})

interface RenderedFrameState {
  inputVolume?: string
  volume: VolumePresentation | null
  exportFrame?: PresentedExportFrame
  mtfPlane: MtfPlane | null
  organMaskBase: OrganMaskBase | null
  source: string
  receivedAtMs: number
  renderRevision: number | null
  annotations: AnnotationOverlay[]
  cornerInfo: CornerInfo
  measurements: MeasurementOverlay[]
  mprCrosshair: MprCrosshairInfo | null
  mprFrame: MprFrameInfo | null
  mprPlane: MprPlaneInfo | null
  mprSegmentationConfig: MprSegmentationConfig | null
  mprSegmentationOverlay: MprSegmentationOverlay | null
  orientation: OrientationInfo
  pseudocolorPreset: string | null
  pseudocolorWindowInfo: WindowLevelInfo | null
  scaleBar: ScaleBarInfo | null
  sourceSliceIndex: number | null
  viewportTransform: ViewTransformInfo | null
}

interface ImageRequest {
  url: string
  source: string
  boundViewId?: string
  viewId?: string
  dataVersion?: string | null
}
const imageRequest = computed<ImageRequest>(previous => {
  const source = props.imageSrc
  const requested = props.exportViewId || props.labelViewId || props.mediaViewId || undefined
  const numericId = source.startsWith('slice:') ? source.split(':')[1] : ''
  const owner = numericId ? { viewId: numericId, dataVersion: getSliceViewport(numericId)?.frame.header.dataVersion } :
    renderedImageOwner(source)
  // A cloned preview may have no registry record. Its URL cannot follow a
  // new view before that view supplies its own image. This grants no rights
  // to draw on or export the preview.
  const boundViewId = owner?.viewId || (previous?.url === source && previous.boundViewId) || requested
  return {
    url: source, boundViewId,
    source: requested && requested !== boundViewId ? '' : source,
    viewId: requested || boundViewId,
    dataVersion: owner?.dataVersion
  }
})
const bitmapGeneration = ref(0)
const failedInitialImage = ref(false)

const frameCornerInfo = computed(() =>
  describeMprThickness(props.cornerInfo, props.mprProjection, props.imageSrc, locale.value === 'zh-CN')
)

function captureRenderedFrame(): RenderedFrameState {
  return {
    mtfPlane:props.mtfPlane ?? null,
    organMaskBase: props.organMaskBase?.source === props.imageSrc ? props.organMaskBase : null,
    source: imageRequest.value.source,
    volume: isVolumeQuaternion(props.orientation.volumeQuaternion)
      ? {
          viewId: props.mediaViewId ?? '',
          viewportKey: props.viewportKey,
          orientation: props.orientation,
          blendMode: props.volumeBlendMode ?? null,
          volumePreset: props.volumePreset ?? null,
          surfacePreset: props.surfacePreset ?? null,
          render3dMode: props.render3dMode ?? null
        }
      : null,
    receivedAtMs: typeof performance === 'undefined' ? Date.now() : performance.now(),
    renderRevision: props.renderRevision,
    annotations: props.annotations,
    cornerInfo: frameCornerInfo.value,
    measurements: props.measurements,
    mprCrosshair: props.mprCrosshair,
    mprFrame: props.mprFrame,
    mprPlane: props.mprPlane,
    mprSegmentationConfig: props.mprSegmentationConfig,
    mprSegmentationOverlay: props.mprSegmentationOverlay,
    orientation: props.orientation,
    pseudocolorPreset: props.pseudocolorPreset,
    pseudocolorWindowInfo: props.pseudocolorWindowInfo,
    scaleBar: props.scaleBar,
    sourceSliceIndex: props.sourceSliceIndex,
    viewportTransform: props.viewportTransform
  }
}

const pendingRenderedFrames = new Map<string, RenderedFrameState>()
const presentedSource = ref(imageRequest.value.source)
const presentedFrame = shallowRef<RenderedFrameState>(captureRenderedFrame())
const presentedGspsAnnotations = shallowRef<AnnotationOverlay[]>([])
const presentedAnnotations = computed(() => presentedFrame.value.source.startsWith('slice:')
  ? [...presentedFrame.value.annotations, ...presentedGspsAnnotations.value]
  : presentedFrame.value.annotations)
const presentedMtfPlane = shallowRef<MtfPlane | null>(null)
const mtfTransformPending = computed(() => {
  if (!(props.activeOperation?.endsWith('mtf') || props.activeOperation?.endsWith('qa:ramp')) || !props.mtfPlane) return false
  const displayed = presentedMtfPlane.value, current = props.mtfPlane
  return displayed?.sopInstanceUid !== current.sopInstanceUid || displayed.sliceIndex !== current.sliceIndex ||
    displayed.pixelOrigin !== current.pixelOrigin || displayed.width !== current.width || displayed.height !== current.height ||
    current.matrix.some((v,i)=>Math.abs(v-displayed.matrix[i]) > 1e-9)
})

// The last painted slice may bridge a decode in one view, never a change of
// image owner. Unmount both bitmap slots and retire all overlays together.
function retirePreviousImage(frame: RenderedFrameState): void {
  bitmapGeneration.value++
  pendingRenderedFrames.clear()
  imageRef.value = null
  presentedSource.value = ''
  presentedFrame.value = { ...frame, source: '' }
  presentedGspsAnnotations.value = []
  presentedMtfPlane.value = null
  loadedExportSource = null
  paintedIdentity = null
  paintedRaster.value = null
  paintedVolume.value = null
  organPresentation.value = null
}

watch(
  () => ({ request: imageRequest.value, frame: captureRenderedFrame() }),
  ({ request, frame }, previousCapture) => {
    const old = previousCapture?.request
    if (request.source !== old?.source || request.viewId !== old?.viewId) failedInitialImage.value = false
    if (old && (old.viewId !== request.viewId || (old.source && !request.source) ||
        (old.dataVersion && request.dataVersion && old.dataVersion !== request.dataVersion))) {
      retirePreviousImage(frame)
    }
    if (frame.source) {
      const previous = pendingRenderedFrames.get(frame.source)
      // Capture the pane's resolved strings before decode. Metadata-only prop changes
      // must never attach different annotations or localized corner text to these pixels.
      if (previous) {
        frame.exportFrame = previous.exportFrame
        frame.inputVolume = previous.inputVolume
      } else if (props.exportViewId) {
        // The next bitmap can retire this one before it finishes decoding.
        // Keep proof of its original volume, never a usable frame or token.
        frame.inputVolume = renderedFrameIdentity(frame.source, props.exportViewId)?.dataVersion
        frame.exportFrame = bindRenderedExportOverlays(frame.source, props.exportViewId, props.viewportKey, {
          cornerInfo: frame.cornerInfo, annotations: frame.annotations, measurements: frame.measurements
        })
        if (frame.exportFrame) bindGuideSource(frame.exportFrame, frame)
      }
      pendingRenderedFrames.set(frame.source, previous ? { ...frame, volume: previous.volume, organMaskBase: previous.organMaskBase } : frame)
      while (pendingRenderedFrames.size > 4) pendingRenderedFrames.delete(pendingRenderedFrames.keys().next().value!)
    }
    // A local window edit keeps the same slice URL. Commit its labels and
    // legend with the next canvas paint. Overlay-only edits need no redraw.
    if (frame.source.startsWith('slice:') && numericCanvas.value?.paintPending) return
    if (!frame.source || frame.source === presentedSource.value) {
      presentedFrame.value = frame
    }
  },
  { immediate: true, flush: 'pre' }
)
function createEmptyImageFrame(): OverlayImageFrame {
  return {
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    naturalWidth: 0,
    naturalHeight: 0
  }
}

const imageFrame = ref<OverlayImageFrame>(createEmptyImageFrame())
const airPlacement = inject(AIR_PLACEMENT, null)
const numericQaMatrix = shallowRef<NumericMaskPresentation['matrix'] | null>(null)
const presentedLabelViewId = computed(() => {
  const id = props.labelViewId
  return id && props.isActive && props.renderSurfaceActive && !props.isLoading && numericQaMatrix.value &&
    props.imageSrc === presentedSource.value && props.imageSrc.startsWith(`slice:${id}:`) ? id : undefined
})
const organMasks = inject(ORGAN_MASKS, null)
const organPresentation = shallowRef<{ source: string; plane: PresentedMaskPlane; geometryIdentity: string; legacy: OrganMaskBase | null; numeric: NumericMaskPresentation | null } | null>(null)
const organMatrix = computed(() => {
  const p = organPresentation.value
  return p?.numeric?.matrix ?? (p?.legacy?.matrix ? legacyMaskMatrix(p.legacy.matrix, imageFrame.value) : null)
})
const organFrame = computed(() => organMasks && props.organMasksEnabled && props.organViewId ? organMasks.frameFor(props.organViewId) : null)
const brushOwnsGestures = computed(() => props.isActive && props.organMasksEnabled && !!props.organViewId && !!organMasks?.brushMaskId?.value)
const brushState = computed(() => {
  return brushOwnsGestures.value && !props.isLoading && organFrame.value?.pixelToLps?.length === 4 &&
    organMatrix.value && organPresentation.value?.source === props.imageSrc ? organMasks : null
})
function captureOrganPresentation(source: string, base: OrganMaskBase | null, geometryIdentity: string, numeric: NumericMaskPresentation | null = null): void {
  const reference = numeric?.reference ?? base?.reference
  organPresentation.value = reference && props.organViewId && props.organSeriesId ? {
    source, plane: { viewId: props.organViewId, seriesId: props.organSeriesId, reference }, geometryIdentity, legacy: base, numeric
  } : null
}
let lastValidImageFrame: OverlayImageFrame | null = null

function imageFramesEqual(left: OverlayImageFrame, right: OverlayImageFrame): boolean {
  return (
    left.left === right.left &&
    left.top === right.top &&
    left.width === right.width &&
    left.height === right.height &&
    left.naturalWidth === right.naturalWidth &&
    left.naturalHeight === right.naturalHeight
  )
}

function commitImageFrame(nextFrame: OverlayImageFrame): void {
  if (!imageFramesEqual(imageFrame.value, nextFrame)) {
    imageFrame.value = nextFrame
  }
  if (isValidImageFrame(nextFrame)) {
    lastValidImageFrame = nextFrame
  }
}

function isValidImageFrame(frame: OverlayImageFrame | null): frame is OverlayImageFrame {
  return Boolean(
    frame &&
    frame.width > 0 &&
    frame.height > 0 &&
    (frame.naturalWidth ?? 0) > 0 &&
    (frame.naturalHeight ?? 0) > 0
  )
}

function buildImageFrame(stageRect: DOMRect, imageRect: DOMRect, naturalWidth: number, naturalHeight: number): OverlayImageFrame {
  return {
    left: toStablePixel(imageRect.left - stageRect.left),
    top: toStablePixel(imageRect.top - stageRect.top),
    width: toStablePixel(imageRect.width),
    height: toStablePixel(imageRect.height),
    naturalWidth,
    naturalHeight
  }
}

function getFallbackImageFrame(stageRect: DOMRect): OverlayImageFrame | null {
  if (!isValidImageFrame(lastValidImageFrame) || !stageRect.width || !stageRect.height) {
    return lastValidImageFrame
  }
  const imageRect = getContainedImageRect(stageRect, lastValidImageFrame.naturalWidth ?? 0, lastValidImageFrame.naturalHeight ?? 0)
  return buildImageFrame(stageRect, imageRect, lastValidImageFrame.naturalWidth ?? 0, lastValidImageFrame.naturalHeight ?? 0)
}

const normalizedLoadingProgressPercent = computed(() => {
  if (typeof props.loadingProgressPercent !== 'number' || !Number.isFinite(props.loadingProgressPercent)) {
    return null
  }
  return Math.max(0, Math.min(100, Math.round(props.loadingProgressPercent)))
})

const videoRef = ref<HTMLVideoElement | null>(null)
const webRtcStream = computed(() =>
  threeDTransportMode.value === 'webrtc' ? getThreeDWebRtcStream(props.mediaViewId) : null
)
const webRtcState = computed(() => getThreeDWebRtcState(props.mediaViewId))
const pendingVideoFrameGeneration = computed(() =>
  getPendingThreeDVideoFrameGeneration(props.mediaViewId)
)
const hasPresentedWebRtcFrame = computed(() =>
  hasPresentedThreeDVideoFrame(props.mediaViewId)
)
// If signaling finishes first there is no presented frame yet. Mount the
// requested still so it can decode and confirm its own pixels and pose.
const showWebRtcStillFrame = computed(() =>
  Boolean(webRtcStream.value && imageRequest.value.source && shouldShowThreeDStillFrame(props.mediaViewId))
)
const showWebRtcVideoPixels = computed(() =>
  Boolean(webRtcStream.value && hasPresentedWebRtcFrame.value && !showWebRtcStillFrame.value)
)
watch(() => [organPresentation.value, props.imageSrc, props.organViewId, props.organSeriesId, props.organMasksEnabled, maskGeometryIdentity(props.mprPlane), webRtcStream.value] as const, () => {
  const p = organPresentation.value
  if (props.organMasksEnabled && p && p.source === props.imageSrc && p.plane.viewId === props.organViewId && p.plane.seriesId === props.organSeriesId &&
    p.geometryIdentity === maskGeometryIdentity(props.mprPlane) && !webRtcStream.value) organMasks?.present({...p.plane, imageSrc:p.source})
  else if (props.organViewId) organMasks?.present(null, props.organViewId)
}, { flush: 'sync' })
watch(() => props.organViewId, (id, previous) => { if (previous && previous !== id) organMasks?.present(null, previous) }, { flush: 'sync' })
onBeforeUnmount(() => { if (props.organViewId) organMasks?.present(null, props.organViewId) })

const waitingForStackPaint = computed(() => numericCanvas.value?.waitingForStackPaint === true)
const hasImageContent = computed(() =>
  !waitingForStackPaint.value && Boolean(presentedFrame.value.source || (webRtcStream.value && hasPresentedWebRtcFrame.value))
)
const isConnectingVolumeStream = computed(() =>
  Boolean(
    props.mediaViewId &&
    threeDTransportMode.value === 'webrtc' &&
    (webRtcState.value === 'connecting' || webRtcState.value === 'connected') &&
    !hasImageContent.value
  )
)
const shouldShowLoading = computed(() => props.isLoading || waitingForStackPaint.value || isConnectingVolumeStream.value)
const resolvedLoadingLabel = computed(() => {
  if (props.loadingLabel) {
    return props.loadingLabel
  }
  return isConnectingVolumeStream.value
    ? viewerCopy.value.connectingVolumeStream
    : viewerCopy.value.loadingView
})

const shouldShowImageOverlays = computed(() => hasImageContent.value)
const shouldShowCornerInfo = computed(() => props.showCornerInfo && hasImageContent.value)

const { viewportCornerInfoPreference } = useUiPreferences()
const colorBar = ref<InstanceType<typeof ViewportPseudocolorBarOverlay> | null>(null)
const scaleOverlay = ref<InstanceType<typeof ViewportScaleBarOverlay> | null>(null)
let paintedNumeric: NumericMaskPresentation | undefined
const cornerOverlay = ref<InstanceType<typeof ViewportCornerOverlay> | null>(null)
let loadedExportSource: string | null = null
let paintedIdentity: PresentedFrameIdentity | null = null
watch(() => [props.imageSrc, webRtcStream.value] as const, ([src, stream]) => {
  if (!src || stream || src.startsWith('slice:')) loadedExportSource = null
}, { flush: 'sync' })
const unregisterExportPane = registerPresentedExportPane({
  matches: (viewId, key) => props.exportViewId === viewId && props.viewportKey === key,
  probePoint(clientX, clientY) {
    if (stageLayoutPending.value || !hasImageContent.value || numericDrawingState(true) !== 'ready') return null
    const rect = stageRef.value?.getBoundingClientRect()
    if (!rect || clientX < rect.left || clientX >= rect.right || clientY < rect.top || clientY >= rect.bottom) return null
    return hoverPoint(clientX, clientY)
  },
  readDrawingOrigin: () => drawingPointer?.cancelled ? null : drawingPointer?.origin,
  readPaintedStack(seriesId) {
    const viewId = props.exportViewId
    if (!viewId || !props.imageSrc || props.isLoading || webRtcStream.value) return null
    if (!props.imageSrc.startsWith('slice:')) {
      // The parent also supplies overlay props. Depend on a raster change only,
      // not a fresh capture of those props on every parent render.
      const source = paintedRaster.value?.source
      return source === props.imageSrc && source === loadedExportSource ? renderedFrameIdentity(source, viewId) : null
    }
    const header = numericCanvas.value?.readPaintedStack?.()
    if (!header || viewId !== header.viewId ||
        header.metadata.seriesId !== seriesId || !props.imageSrc.startsWith(`slice:${viewId}:`)) return null
    return { mode: 'numeric', frameId: header.frameId, dataVersion: header.dataVersion,
      ...tagEvidence(header.metadata, true) }
  },
  readDisplayedVolume() {
    const { viewId, source, dataVersion } = imageRequest.value
    if (!viewId || viewId !== props.exportViewId || !source || pendingImage.value != null ||
        props.isLoading || webRtcStream.value || !dataVersion) return null
    // Retain the volume binding for input only when the last painted
    // frame and the incoming image belong to the same view and volume.
    if (source.startsWith('slice:')) {
      return numericCanvas.value?.hasDisplayedVolume(viewId, dataVersion) ? dataVersion : null
    }
    return loadedExportSource && paintedRaster.value?.source === loadedExportSource &&
      presentedFrame.value.source === loadedExportSource && presentedFrame.value.inputVolume === dataVersion
      ? dataVersion : null
  },
  readRefreshingWindow() {
    // A resize can be decoding after both panes have shown the requested layer.
    const viewId = props.exportViewId
    const next = props.imageSrc
    if (!viewId || props.isLoading || webRtcStream.value || pendingImage.value != null ||
        !loadedExportSource || presentedFrame.value.source !== loadedExportSource ||
        paintedRaster.value?.source !== loadedExportSource || imageRef.value?.getAttribute('src') !== loadedExportSource ||
        !next || next === loadedExportSource || !pendingRenderedFrames.has(next)) return null
    const shown = paintedIdentity
    const incoming = renderedFrameIdentity(next, viewId)
    const a = shown?.stackSource
    const b = incoming?.stackSource
    if (!shown?.supportsFrameCheck || !incoming?.supportsFrameCheck || !shown.windowSource || !incoming.windowSource ||
        !a || !b || a.index !== b.index || a.total !== b.total || a.sopInstanceUid !== b.sopInstanceUid ||
        shown.dataVersion !== incoming.dataVersion || shown.windowSource.domain !== incoming.windowSource.domain ||
        shown.windowSource.unit !== incoming.windowSource.unit) return null
    return { dataVersion: shown.dataVersion, windowSource: shown.windowSource }
  },
  readIdentity() {
    if (pendingImage.value != null) return null
    // Incoming socket metadata can be ahead of image decode or canvas paint.
    const viewId = props.exportViewId
    const source = presentedFrame.value.source
    if (!viewId || props.isLoading || webRtcStream.value || !source || source !== props.imageSrc) return null
    if (!source.startsWith('slice:')) {
      return source === loadedExportSource ? renderedFrameIdentity(source, viewId) : null
    }
    const header = getSliceViewport(viewId)?.frame.header
    if (!header || !numericCanvas.value?.isPresenting(viewId, header.frameId, header.dataVersion)) return null
    return { mode: 'numeric', frameId: header.frameId, dataVersion: header.dataVersion,
      ...tagEvidence(header.metadata, true, numericCanvas.value.readPaintedPet?.()),
      ...(header.metadata.supportsSourceGeometryExport === true && { supportsSourceGeometryExport: true }) }
  },
  readNumericCorners(frameId, dataVersion, selection) {
    if (pendingImage.value != null) return null
    if (!props.exportViewId || props.isLoading || webRtcStream.value ||
        props.imageSrc !== presentedFrame.value.source || !numericCanvas.value?.isPresenting(props.exportViewId, frameId, dataVersion)) return null
    const overlay = cornerOverlay.value
    // The canvas may already have painted while Vue is still displaying the previous frame's text.
    if (shouldShowCornerInfo.value ? !overlay || overlay.$props.cornerInfo !== presentedFrame.value.cornerInfo : !!overlay) return null
    const guides = readStageGuides(selection)
    return guides && { ...guides, cornerInfo: overlay?.displayCornerInfo ?? null }
  },
  read(selection) {
    if (pendingImage.value != null) return null
    const frame = presentedFrame.value
    if (!props.exportViewId || props.isLoading || webRtcStream.value || !loadedExportSource ||
        loadedExportSource !== props.imageSrc || frame.source !== loadedExportSource) return null
    const exportFrameToken = renderedExportToken(frame.source, props.exportViewId)
    const captured = frame.exportFrame
    if (!captured || captured.exportFrameToken !== exportFrameToken) return null
    const guides = readStageGuides(selection, captured)
    if (!guides) return null
    return {
      ...captured,
      ...guides,
      cornerInfoFrameToken: shouldShowCornerInfo.value ? captured.cornerInfoFrameToken : null,
      cornerInfo: shouldShowCornerInfo.value && captured.cornerInfo
        ? applyViewportCornerInfoPreference(captured.cornerInfo, viewportCornerInfoPreference.value) : null
    }
  }
})
onBeforeUnmount(unregisterExportPane)
const shouldShowCrosshair = computed(() => props.showCrosshair && hasImageContent.value)
const shouldShowScaleBar = computed(() => props.showScaleBar && hasImageContent.value)
// WebRTC metadata has no frame-to-PTS binding. Neither a metadata event
// nor the next decoded video frame proves which orientation is on screen.
const paintedVolume = shallowRef<VolumePresentation | null>(null)
const displayedVolume = computed(() => {
  const volume = paintedVolume.value
  if (!volume || !shouldShowImageOverlays.value || showWebRtcVideoPixels.value ||
    volume.viewId !== (props.mediaViewId ?? '') || volume.viewportKey !== props.viewportKey) return null
  return volume
})
useVolumePresentation(displayedVolume)
watch(showWebRtcVideoPixels, visible => {
  if (visible) paintedVolume.value = null
})

// A phone can rotate or promote an MPR thumbnail long before its new bitmap
// arrives. lengthNorm belongs to the painted pixels, not the requested viewport.
const paintedRaster = shallowRef<{ source: string; width: number; height: number } | null>(null)
const stageLayoutPending = ref(false)
const visibleMtfPlane = computed(() => {
  const plane = presentedMtfPlane.value
  const raster = paintedRaster.value
  if (!raster || raster.source !== presentedFrame.value.source || webRtcStream.value) return null
  if (!plane || raster.source.startsWith('slice:')) return plane
  return raster.width > 0 && raster.height > 0 ? bitmapMtfPlane(plane, raster.width, raster.height) : null
})
const fittedRaster = computed(() => {
  const raster = paintedRaster.value
  const { width, height } = stageSize.value
  if (stageLayoutPending.value || !raster || raster.source !== presentedFrame.value.source ||
      !(raster.width > 0 && raster.height > 0 && width > 0 && height > 0)) return null
  return getContainedImageRect(new DOMRect(0, 0, width, height), raster.width, raster.height)
})
const scaleImageWidth = computed(() => {
  const raster = paintedRaster.value
  const rect = fittedRaster.value
  if (!raster || !rect) return 0
  if (raster.source.startsWith('slice:')) {
    // The numeric renderer recalculates its physical scale on the next draw.
    const { width, height } = stageSize.value
    return sameExtent(width, raster.width) && sameExtent(height, raster.height) ? raster.width : 0
  }
  return rect.width
})
// A source VOI table can be non-monotonic, so a linear WW/WL legend would be misleading.
const presentedLutSource = ref<string | null>(null)
const shouldShowPseudocolorBar = computed(() =>
  presentedLutSource.value !== presentedFrame.value.source &&
  !presentedFrame.value.cornerInfo.tags?.windowLevel?.includes('VOI LUT') &&
  props.showPseudocolorBar && hasImageContent.value && props.viewportKey !== 'volume' && Boolean(presentedFrame.value.pseudocolorPreset)
)
const isLightSurface = computed(() =>
  props.lightSurface ||
  LIGHT_SURFACE_CLASS_PATTERN.test(props.stageSurfaceClass) ||
  (Boolean(presentedFrame.value.pseudocolorPreset) && isPseudocolorBackgroundLight(presentedFrame.value.pseudocolorPreset))
)
const scaleBarColorOverride = computed(() => (isLightSurface.value ? LIGHT_SURFACE_SCALE_BAR_COLOR : null))

function readStageGuides(selection?: PngGuideSelection, legacy?: PresentedExportFrame): { pngGuides?: PresentedPngGuides } | null {
  if (!selection?.directions && !selection?.scale) return {}
  const stage = stageRef.value
  if (!stage) return null
  let rect: DOMRect
  let bitmap: { width: number; height: number } | null = null
  let orientation: OrientationInfo | undefined
  let scale: ScaleBarInfo | null = null
  if (legacy) {
    const source = frozenGuideSource(legacy)
    const img = imageRef.value
    if (!source || !img || !stage.contains(img) || !img.classList.contains('viewer-image-buffer--active') ||
        img.getAttribute('src') !== loadedExportSource || !img.naturalWidth || !img.naturalHeight) return null
    rect = getRenderedImageRect(img)
    bitmap = { width: img.naturalWidth, height: img.naturalHeight }
    orientation = source.orientation
    scale = source.scaleBar
  } else {
    const canvas = numericCanvas.value?.canvas
    const paint = paintedNumeric
    const geometry = props.exportViewId && getSliceViewport(props.exportViewId)?.frame.header.geometry
    if (!(canvas instanceof HTMLCanvasElement) || !paint || !geometry) return null
    rect = canvas.getBoundingClientRect()
    if (!sameExtent(rect.width, paint.width) || !sameExtent(rect.height, paint.height)) return null
    if (selection.directions) orientation = localOrientation(geometry, paint.matrix)
    if (selection.scale) scale = localScaleBar(geometry, paint.matrix, paint.width)
  }
  if (!(rect.width > 0 && rect.height > 0)) return null
  const pngGuides: PresentedPngGuides = {}
  if (selection.directions && orientation) {
    const labels = readDirections(stage, rect, orientation)
    if (!labels) return null
    if (labels.length) pngGuides.directions = labels
  }
  if (selection.scale) {
    const root = stage.querySelector<HTMLElement>('[data-png-scale]')
    const overlay = scaleOverlay.value
    if (!shouldShowScaleBar.value) return root || overlay ? null : { pngGuides }
    if (!overlay || (scale && !(scaleImageWidth.value > 0))) return null
    const stageRect = stage.getBoundingClientRect()
    if (!sameExtent(overlay.$props.stageWidth, stageRect.width) || !sameExtent(overlay.$props.stageHeight, stageRect.height) ||
        !sameScale(scale, overlay.$props.scaleBar ?? null, rect.width, !!legacy)) return null
    const metrics = overlay.metrics
    if (!metrics) return root ? null : { pngGuides }
    // Export still requires the scale and all its marks to be on the
    // committed pixels. A transient fit on screen is not an export receipt.
    if (!root || !scale || metrics.label !== scale.label ||
        !calibratedWidth(metrics.lengthPx, scale.lengthNorm, rect.width, stageRect, bitmap)) return null
    const bar = readScale(root, rect, scale.label, metrics.lengthPx)
    if (!bar) return null
    pngGuides.scale = bar
  }
  return { pngGuides }
}
const lightSurfaceStyle = computed(() =>
  presentedFrame.value.pseudocolorPreset
    ? {
        background: getPseudocolorBackgroundColor(presentedFrame.value.pseudocolorPreset),
        backgroundImage: 'none'
      }
    : isLightSurface.value
    ? {
        background: '#fff',
        backgroundImage: 'none'
      }
    : undefined
)

function isRoi(item?: { toolType: string } | null) {
  return item?.toolType === 'freeform' || item?.toolType === 'ellipse' || item?.toolType === 'rect'
}

// A ruler can move vertically without a resize event.
// Rebind when its location or the set of mounted guide elements changes.
const measurementLabelGuides = useRoiGuideBounds(
  () => shouldShowImageOverlays.value && pendingImage.value == null &&
    (isRoi(props.draftMeasurement) || presentedFrame.value.measurements.some(isRoi))
    ? stageRef.value : null,
  () => {
    const { top, bottom, left, right } = presentedFrame.value.orientation
    return [props.viewportKey, shouldShowCornerInfo.value, shouldShowPseudocolorBar.value,
      scaleOverlay.value?.metrics?.top, top, bottom, left, right,
      !!props.draftAnnotation, props.draftAnnotation?.annotationId,
      ...presentedAnnotations.value.map(a => [
        a.annotationId, a.points[0]?.x, a.points[0]?.y, a.points[1]?.x, a.points[1]?.y
      ].join(':'))
    ].join('|')
  },
  () => props.measurementObstacle
)

const measurementFrame = computed(() => {
  if (webRtcStream.value || !paintedRaster.value) {
    return { left: 0, top: 0, width: toStablePixel(stageSize.value.width), height: toStablePixel(stageSize.value.height) }
  }
  const rect = fittedRaster.value
  if (!rect) return createEmptyImageFrame()
  const raster = paintedRaster.value
  return raster.source.startsWith('slice:') ? rect : bitmapSampleRect(rect, raster.width, raster.height)
})

// Both the confirmed and the optimistic remote cursor are sample coordinates.
// Translate positions only. Slab offsets and directions are vectors.
const visibleCrosshair = computed(() => {
  const p = props.mprCrosshairPreview ?? presentedFrame.value.mprCrosshair
  const raster = paintedRaster.value
  if (!p || !raster || raster.source.startsWith('slice:') || webRtcStream.value) return p
  const box = measurementFrame.value
  const stage = stageSize.value
  if (!box.width || !box.height || !stage.width || !stage.height) return null
  const x = (n: number) => (box.left + n * box.width) / stage.width
  const y = (n: number) => (box.top + n * box.height) / stage.height
  return { ...p, centerX: x(p.centerX), centerY: y(p.centerY),
    verticalPosition: p.verticalPosition == null ? p.verticalPosition : x(p.verticalPosition),
    horizontalPosition: p.horizontalPosition == null ? p.horizontalPosition : y(p.horizontalPosition) }
})

function toStablePixel(value: number): number {
  return Number.isFinite(value) ? Math.round(value) : 0
}

let resizeObserver: ResizeObserver | null = null
let observedStage: HTMLElement | null = null
let observedImage: Element | null = null
let stageMetricsRaf: number | null = null

const normalizedActiveOperation = computed(() =>
  props.activeOperation?.startsWith('stack:') ? props.activeOperation.slice('stack:'.length) : (props.activeOperation ?? '')
)

const activeOverlayKind = computed<'measurement' | 'annotation' | 'mtf' | null>(() => {
  const operation = normalizedActiveOperation.value
  if (operation.startsWith('measure:')) {
    return 'measurement'
  }
  if (operation.startsWith('annotate:')) {
    return 'annotation'
  }
  if (operation === 'qa:mtf' || operation.startsWith('qa:mtf') || operation === 'mtf' || operation.startsWith('mtf:')) {
    return 'mtf'
  }
  return null
})

// Touch hit testing can redirect a press just outside a clickable label.
// While placing geometry, the image must own the whole drawing surface.
const drawingOverCorners = computed(() => activeOverlayKind.value !== null ||
  normalizedActiveOperation.value.startsWith('segmentation:') ||
  normalizedActiveOperation.value === 'qa:ramp' || brushOwnsGestures.value || airPlacement?.armed.value)

function getOverlayFocusState(kind: 'measurement' | 'annotation' | 'mtf'): OverlayFocusState {
  if (activeOverlayKind.value == null) {
    return 'neutral'
  }
  return activeOverlayKind.value === kind ? 'focus' : 'context'
}

function getHoverImageRect(): DOMRect | null {
  const video = videoRef.value
  if (video && webRtcStream.value) {
    return getContainedImageRect(video.getBoundingClientRect(), video.videoWidth, video.videoHeight)
  }
  const image = imageRef.value
  if (image && presentedFrame.value.source) {
    return getRenderedImageRect(image)
  }

  const stage = stageRef.value
  if (!stage) {
    return null
  }

  const stageRect = stage.getBoundingClientRect()
  if (isValidImageFrame(imageFrame.value)) {
    return new DOMRect(
      stageRect.left + imageFrame.value.left,
      stageRect.top + imageFrame.value.top,
      imageFrame.value.width,
      imageFrame.value.height
    )
  }

  return hasImageContent.value ? stageRect : null
}

function emitHoverViewportPoint(event: PointerEvent | MouseEvent | null): void {
  if (event && pendingImage.value != null) return
  if (event && 'buttons' in event && event.buttons !== 0) {
    return
  }

  const point = event && hasImageContent.value ? hoverPoint(event.clientX, event.clientY) : null
  emit('hoverViewportChange', { viewportKey: props.viewportKey, x: point?.x ?? null, y: point?.y ?? null })
}

function hoverPoint(clientX: number, clientY: number) {
  const imageRect = getHoverImageRect()
  const stage = stageRef.value
  if (!imageRect || !imageRect.width || !imageRect.height || !stage) {
    return null
  }

  if (clientX < imageRect.left || clientX > imageRect.right || clientY < imageRect.top || clientY > imageRect.bottom) {
    return null
  }

  const stageRect = stage.getBoundingClientRect()
  if (!stageRect.width || !stageRect.height) {
    return null
  }

  // Hover uses the bitmap's outside edges. The server chooses the nearest
  // sample after inverting the fitted image, so don't shift these coordinates.
  const raster = paintedRaster.value
  const hit = raster && !raster.source.startsWith('slice:') && !webRtcStream.value ? imageRect : stageRect
  return {
    x: Math.max(0, Math.min(1, (clientX - hit.left) / hit.width)),
    y: Math.max(0, Math.min(1, (clientY - hit.top) / hit.height))
  }
}

function numericDrawingState(probe = false): 'ready' | 'waiting' | 'blocked' {
  if ((!probe && !activeOverlayKind.value) || !props.imageSrc.startsWith('slice:')) return 'ready'
  const view = getSliceViewport(props.imageSrc.split(':')[1])
  if (!view || view.source !== props.imageSrc) return 'blocked'
  const { metadata, viewId, frameId, dataVersion } = view.frame.header
  // Reject the gesture before creating a pointer draft. Its pointerup may
  // otherwise arrive on a different plane or 4D phase, even before Vue
  // updates the image source for an already committed socket frame.
  if (!numericCanvas.value?.isPresenting(viewId, frameId, dataVersion)) return 'blocked'
  return view.requestedIndex == null || view.requestedIndex === metadata.slice_info?.current ? 'ready' : 'waiting'
}

// Pointer tools use normalized *viewport* coordinates. The server may have
// already resized its viewport even though the client still shows an old frame.
const cancelResizedDrawings = useCancelResizedDrawings()
const warnDrawing = inject(DRAWING_WARNING, null)
let drawingPointer: { id: number; width: number; height: number; cancelled: boolean; origin?: PresentedFrameIdentity } | null = null
onDrawingHandoff(contacts => {
  // The parent has cancelled the drawing. A zoom preview must not block
  // moves from the first finger. Preserve a prior frame invalidation.
  if (drawingPointer && !drawingPointer.cancelled && contacts.has(drawingPointer.id)) drawingPointer = null
})
function cancelPaneDrawing(sameRemoteFrame = false): void {
  if (drawingPointer) drawingPointer.cancelled = true
  cancelResizedDrawings(props.viewportKey, sameRemoteFrame)
}
watch(pendingImage, (mm, previous) => {
  if (mm == null || previous != null) return
  emitHoverViewportPoint(null)
  if (drawingPointer || props.draftAnnotation || props.draftMeasurement || props.mtfDraft) cancelPaneDrawing()
}, { flush: 'sync' })
// A later redraw can return to the very same frame ID. Discard the old
// interaction at the first intervening change, including between angle taps.
watch(() => [props.imageSrc, props.exportViewId] as const, ([source, viewId], [previous, oldViewId]) => {
  if (!previous || (previous === source && oldViewId === viewId)) return
  if (!drawingPointer && !props.draftMeasurement && !props.draftAnnotation && !props.mtfDraft) return
  // A committed measurement can redraw the same frame. Preserve a selection
  // only if the owner also verifies that the returned contour matches it.
  const next = viewId && viewId === oldViewId && source && !drawingPointer && !props.isLoading &&
    props.draftMeasurementMode === 'selected' && previous === loadedExportSource && paintedIdentity?.supportsFrameCheck
    ? renderedFrameIdentity(source, viewId) : null
  cancelPaneDrawing(!!next?.supportsFrameCheck && next.frameId === paintedIdentity?.frameId &&
    next.dataVersion === paintedIdentity.dataVersion)
}, { flush: 'sync' })
function drawingExtent() {
  if (stageLayoutPending.value || props.imageSrc !== presentedSource.value) return null
  const bounds = stageRef.value?.getBoundingClientRect()
  const raster = paintedRaster.value
  if (!bounds?.width || !bounds.height || webRtcStream.value) return stageSize.value
  if (!raster || raster.source !== presentedFrame.value.source || !raster.width || !raster.height) return null
  const rect = getContainedImageRect(bounds, raster.width, raster.height)
  if (bounds.width - rect.width > 1 || bounds.height - rect.height > 1) return null
  return bounds
}
function drawingChanged(event: PointerEvent): boolean {
  if (!drawingPointer || event.pointerId !== drawingPointer.id) return false
  if (drawingPointer.cancelled) return true
  if (drawingPointer.origin?.mode === 'numeric') {
    const shown = props.exportViewId && getPresentedFrameIdentity(props.exportViewId, props.viewportKey)
    if (!shown || shown.mode !== 'numeric' || shown.frameId !== drawingPointer.origin.frameId ||
        shown.dataVersion !== drawingPointer.origin.dataVersion || numericDrawingState() !== 'ready') {
      drawingPointer.cancelled = true
      return true
    }
  }
  const current = drawingExtent()
  return !current || !sameExtent(drawingPointer.width, current.width) || !sameExtent(drawingPointer.height, current.height)
}
function finishPointer(event: PointerEvent, cancel = false): void {
  if (brushOwnsGestures.value) return
  const interrupted = cancel || mtfTransformPending.value || drawingChanged(event)
  try {
    if (interrupted) emit('pointerCancel', event)
    else emit('pointerUp', event)
  } finally {
    if (drawingPointer?.id === event.pointerId) drawingPointer = null
  }
}

function handlePointerDown(event: PointerEvent): void {
  if (pendingImage.value != null && drawingOverCorners.value) {
    // Let a mobile parent recognize a second two-finger scroll without
    // handing off the first contact to the drawing tools.
    if (event.pointerType === 'touch') emit('pendingTouch', event, props.viewportKey)
    return
  }
  if (brushOwnsGestures.value || mtfTransformPending.value) return
  if (activeOverlayKind.value && !hasImageContent.value) return
  if (event.button === 0) {
    const drawing = numericDrawingState()
    if (drawing !== 'ready') {
      // A pending slice may still be advanced with two fingers. Never
      // hand a contact on that previous frame to a drawing tool.
      if (drawing === 'waiting' && event.pointerType === 'touch') emit('pendingTouch', event, props.viewportKey)
      return
    }
  }
  if (event.button === 0 && activeOverlayKind.value && event.isPrimary !== false) {
    const extent = drawingExtent()
    if (!extent) { warnDrawing?.('changed'); return }
    let origin: PresentedFrameIdentity | undefined
    if (props.exportViewId) {
      const frame = getPresentedFrameIdentity(props.exportViewId, props.viewportKey)
      if (!frame || frame.mode !== (props.imageSrc.startsWith('slice:') ? 'numeric' : 'remote')) {
        warnDrawing?.('changed')
        return
      }
      if (frame.mode === 'remote' && !frame.supportsFrameCheck) { warnDrawing?.('upgrade'); return }
      origin = frame
    }
    drawingPointer = { id: event.pointerId, width: extent.width, height: extent.height, cancelled: false, origin }
  }
  if (event.button === 0 && event.currentTarget instanceof HTMLElement &&
      !(event.target instanceof Element && event.target.closest('button, a[href], input, textarea, select, [contenteditable="true"], [role="button"]'))) {
    event.currentTarget.focus({ preventScroll: true })
  }
  emit('hoverViewportChange', { viewportKey: props.viewportKey, x: null, y: null })
  emit('pointerDown', event, props.viewportKey)
}

function handlePointerMove(event: PointerEvent): void {
  const label = event.target instanceof Element ? event.target.closest('[data-measurement-label]') : null
  if (label?.hasPointerCapture?.(event.pointerId)) return
  if (brushOwnsGestures.value) return
  if (mtfTransformPending.value || drawingChanged(event)) return
  if (airPlacement?.dragging.value) return
  if (event.buttons === 0 && normalizedActiveOperation.value !== 'probe') {
    emitHoverViewportPoint(event)
  }
  emit('pointerMove', event)
}

function handlePointerLeave(): void {
  if (brushOwnsGestures.value) return
  // iOS and Chromium dispatch pointerleave after lifting a finger. A probe
  // can still be waiting for the sample of that exact displayed frame.
  if (normalizedActiveOperation.value !== 'probe') {
    emit('hoverViewportChange', { viewportKey: props.viewportKey, x: null, y: null })
  }
  emit('pointerLeave', props.viewportKey)
}

function handleWheel(event: WheelEvent): void {
  const target = event.currentTarget
  const rect = target instanceof HTMLElement ? target.getBoundingClientRect() : null
  const raster = paintedRaster.value
  const anchor = rect && event.ctrlKey && raster && !raster.source.startsWith('slice:') && !webRtcStream.value
    ? bitmapSampleRect(rect, raster.width, raster.height) : rect
  emit('wheelViewport', {
    viewportKey: props.viewportKey,
    deltaX: event.deltaX,
    deltaY: event.deltaY,
    deltaMode: event.deltaMode,
    ctrlKey: event.ctrlKey,
    canvasX: anchor ? event.clientX - anchor.left : 0,
    canvasY: anchor ? event.clientY - anchor.top : 0,
    canvasWidth: rect?.width ?? 0,
    canvasHeight: rect?.height ?? 0
  })
}

function brushFrameReady(): boolean {
  // Read the scroll gate at pointer-event time, before Vue patches or unmounts the surface.
  return !!brushState.value && !!organMasks?.canEdit.value
}

function handleMprSegmentationConfigChange(config: MprSegmentationConfig, actionType?: MprSegmentationConfigActionType): void {
  emit('mprSegmentationConfigChange', config, actionType)
}

function handleMprSegmentationModeChange(mode: 'segmentation:threshold' | 'segmentation:voi', viewportKey?: string | null): void {
  emit('mprSegmentationModeChange', mode, viewportKey)
}

function getRenderedImageRect(image: HTMLImageElement): DOMRect {
  const rect = image.getBoundingClientRect()
  const naturalWidth = image.naturalWidth
  const naturalHeight = image.naturalHeight
  if (!naturalWidth || !naturalHeight || !rect.width || !rect.height) {
    return rect
  }

  // The <img> uses object-contain, so the DOM box can include letterboxing.
  // Hover and image-space overlays need the actual rendered image rectangle.
  return getContainedImageRect(rect, naturalWidth, naturalHeight)
}

function updateStageMetricsNow(): void {
  const stage = stageRef.value
  const image = imageRef.value
  const video = videoRef.value

  if (!stage) {
    return
  }

  const stageRect = stage.getBoundingClientRect()
  const previous = stageSize.value
  if (previous.width > 0 && previous.height > 0 &&
      (!sameExtent(previous.width, stageRect.width) || !sameExtent(previous.height, stageRect.height)) &&
      (drawingPointer || props.draftMeasurement || props.draftAnnotation || props.mtfDraft)) {
    cancelPaneDrawing()
  }
  stageLayoutPending.value = false
  stageSize.value = {
    width: stageRect.width,
    height: stageRect.height
  }

  if (video && webRtcStream.value && video.videoWidth > 0 && video.videoHeight > 0) {
    const videoRect = getContainedImageRect(video.getBoundingClientRect(), video.videoWidth, video.videoHeight)
    const nextFrame = buildImageFrame(stageRect, videoRect, video.videoWidth, video.videoHeight)
    commitImageFrame(nextFrame)
    return
  }

  // A local slice has no HTML image. Its transform uses the canvas size at
  // paint time, in CSS pixels, even on a high-density screen. Reusing the
  // previous image's aspect ratio here moves VOI and threshold coordinates
  // when a phone rotates or an MPR reference pane is promoted.
  const raster = paintedRaster.value
  if (raster?.source.startsWith('slice:') && raster.source === presentedFrame.value.source &&
      raster.width > 0 && raster.height > 0 && stageRect.width > 0 && stageRect.height > 0) {
    const imageRect = getContainedImageRect(stageRect, raster.width, raster.height)
    commitImageFrame(buildImageFrame(stageRect, imageRect, raster.width, raster.height))
    return
  }

  if (!image || !presentedFrame.value.source) {
    const fallbackFrame = getFallbackImageFrame(stageRect)
    if (hasImageContent.value && isValidImageFrame(fallbackFrame)) {
      commitImageFrame(fallbackFrame)
      return
    }
    if (hasImageContent.value && stageRect.width > 0 && stageRect.height > 0) {
      const nextFrame = {
        left: 0,
        top: 0,
        width: toStablePixel(stageRect.width),
        height: toStablePixel(stageRect.height),
        naturalWidth: toStablePixel(stageRect.width),
        naturalHeight: toStablePixel(stageRect.height)
      }
      commitImageFrame(nextFrame)
      return
    }
    lastValidImageFrame = null
    commitImageFrame(createEmptyImageFrame())
    return
  }

  if (image.naturalWidth > 0 && image.naturalHeight > 0) {
    const imageRect = getRenderedImageRect(image)
    const nextFrame = buildImageFrame(stageRect, imageRect, image.naturalWidth, image.naturalHeight)
    commitImageFrame(nextFrame)
    return
  }

  commitImageFrame(getFallbackImageFrame(stageRect) ?? createEmptyImageFrame())
}

function scheduleStageMetricsUpdate(): void {
  if (stageMetricsRaf != null) {
    return
  }

  stageMetricsRaf = window.requestAnimationFrame(() => {
    stageMetricsRaf = null
    updateStageMetricsNow()
  })
}

function invalidateStageSize(): void {
  stageLayoutPending.value = true
  scheduleStageMetricsUpdate()
}

function observeLayout(): void {
  if (typeof ResizeObserver === 'undefined') {
    return
  }

  if (!resizeObserver) {
    resizeObserver = new ResizeObserver(entries => {
      if (entries.some(entry => entry.target === stageRef.value &&
        (!sameExtent(entry.contentRect.width, stageSize.value.width) ||
         !sameExtent(entry.contentRect.height, stageSize.value.height)))) {
        stageLayoutPending.value = true
      }
      scheduleStageMetricsUpdate()
    })
  }

  const nextStage = stageRef.value
  const nextImage = videoRef.value ?? imageRef.value
  if (observedStage === nextStage && observedImage === nextImage) {
    return
  }

  if (observedStage) {
    resizeObserver.unobserve(observedStage)
  }
  if (observedImage) {
    resizeObserver.unobserve(observedImage)
  }

  observedStage = nextStage
  observedImage = nextImage

  if (observedStage) {
    resizeObserver.observe(observedStage)
  }
  if (observedImage) {
    resizeObserver.observe(observedImage)
  }
}

onMounted(() => {
  observeLayout()
  scheduleStageMetricsUpdate()
  window.addEventListener('resize', invalidateStageSize)
})

onBeforeUnmount(() => {
  if (stageMetricsRaf != null) {
    window.cancelAnimationFrame(stageMetricsRaf)
    stageMetricsRaf = null
  }
  resizeObserver?.disconnect()
  resizeObserver = null
  observedStage = null
  observedImage = null
  window.removeEventListener('resize', invalidateStageSize)
})

function handlePresentedImage(image: HTMLImageElement, source: string): void {
  failedInitialImage.value = false
  paintedRaster.value = { source, width: image.naturalWidth, height: image.naturalHeight }
  presentedSource.value = source
  const frame = pendingRenderedFrames.get(source)
  paintedVolume.value = frame?.volume ?? null
  loadedExportSource = frame && !webRtcStream.value ? source : null
  paintedIdentity = loadedExportSource && props.exportViewId ? renderedFrameIdentity(source, props.exportViewId) : null
  presentedMtfPlane.value = frame?.mtfPlane ?? null
  if (frame) {
    presentedFrame.value = frame
    if (isViewerPerfDebugEnabled()) {
      const now = typeof performance === 'undefined' ? Date.now() : performance.now()
      console.debug('[viewer perf] frame presented', {
        viewportKey: props.viewportKey,
        mediaViewId: props.mediaViewId,
        renderRevision: frame.renderRevision,
        presentationMs: Math.round((now - frame.receivedAtMs) * 10) / 10,
        source
      })
    }
  }
  captureOrganPresentation(source, frame?.organMaskBase ?? null, maskGeometryIdentity(frame?.mprPlane))
  for (const pendingSource of pendingRenderedFrames.keys()) {
    if (pendingSource !== source && pendingSource !== props.imageSrc) {
      pendingRenderedFrames.delete(pendingSource)
    }
  }
  imageRef.value = image
  scheduleStageMetricsUpdate()
  emit('imageLoaded', props.viewportKey)
  notifyPresentation(source, frame)
}

function notifyPresentation(source: string, frame: RenderedFrameState | undefined): void {
  if (props.exportViewId && source === props.imageSrc) {
    if (isFusionPaneKey(props.viewportKey)) fusionReadings?.present(props.exportViewId, props.viewportKey, source)
    else slabReadings?.present(props.exportViewId, source)
  }
  emit('framePresented', {
    viewportKey: props.viewportKey,
    sourceSliceIndex: frame?.sourceSliceIndex ?? null,
    ...(props.viewportKey?.startsWith('mpr-') ? { mprSource: source } : {})
  })
}

function handlePresentedSlice(source: string, presentation?: NumericMaskPresentation): void {
  paintedVolume.value = null
  paintedRaster.value = presentation ? { source, width: presentation.width, height: presentation.height } : null
  paintedNumeric = presentation
  presentedSource.value = source
  numericQaMatrix.value = presentation?.matrix ?? null
  const view = getSliceViewport(source.split(':')[1])
  presentedLutSource.value = view?.source === source && view.display.layers.image?.windowFunction === 'LUT' ? source : null
  presentedGspsAnnotations.value = presentation && view?.source === source
    ? (view.frame.header.metadata.presentationAnnotations ?? []).map(({ pixelPoints, ...item }) => ({
        ...item,
        points: pixelPoints.map(point => {
          const [x, y] = project2(presentation.matrix, point)
          return { x: x / presentation.width, y: y / presentation.height }
        })
      }))
    : []
  const frame = pendingRenderedFrames.get(source)
  const plane = frame?.mtfPlane ?? (source === props.imageSrc ? props.mtfPlane : null)
  presentedMtfPlane.value = plane && presentation ? {...plane, matrix: mtfEdgeMatrix(
    presentation.matrix,plane.width,plane.height,presentation.width,presentation.height)} : null
  if (frame) presentedFrame.value = frame
  if (presentation) captureOrganPresentation(source, null, presentation.geometryIdentity, presentation)
  else organPresentation.value = null
  pendingRenderedFrames.clear()
  imageRef.value = null
  scheduleStageMetricsUpdate()
  emit('imageLoaded', props.viewportKey)
  notifyPresentation(source, frame)
}

function handlePresentedImageError(source: string): void {
  pendingRenderedFrames.delete(source)
  // A failed preview must not erase a valid, still displayed frame.
  if (source !== imageRequest.value.source || paintedRaster.value) return
  presentedSource.value = ''
  presentedFrame.value = { ...presentedFrame.value, source: '' }
  failedInitialImage.value = true
}

function handlePresentedImageElement(image: HTMLImageElement): void {
  imageRef.value = image
  scheduleStageMetricsUpdate()
}

let acquiredWebRtcViewId: string | null = null
type FrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: (now: number, metadata: unknown) => void) => number
  cancelVideoFrameCallback?: (handle: number) => void
}
let videoFrameCallbackHandle: number | null = null
let videoFrameFallbackTimer: number | null = null

function cancelPendingVideoFrameCallback(): void {
  const video = videoRef.value as FrameCallbackVideo | null
  if (videoFrameCallbackHandle != null) {
    video?.cancelVideoFrameCallback?.(videoFrameCallbackHandle)
    videoFrameCallbackHandle = null
  }
  if (videoFrameFallbackTimer != null) {
    window.clearTimeout(videoFrameFallbackTimer)
    videoFrameFallbackTimer = null
  }
}

async function waitForAnnouncedVideoFrame(
  viewId: string | null | undefined,
  frameGeneration: number | null
): Promise<void> {
  cancelPendingVideoFrameCallback()
  if (!viewId || frameGeneration == null) {
    return
  }
  await nextTick()
  const video = videoRef.value as FrameCallbackVideo | null
  if (!video) {
    return
  }
  const acknowledge = (): void => {
    videoFrameCallbackHandle = null
    if (acknowledgeThreeDVideoFrame(viewId, frameGeneration)) {
      scheduleStageMetricsUpdate()
      return
    }
    if (getPendingThreeDVideoFrameGeneration(viewId) === frameGeneration) {
      requestNextVideoFrame()
    }
  }
  const requestNextVideoFrame = (): void => {
    if (video.requestVideoFrameCallback) {
      videoFrameCallbackHandle = video.requestVideoFrameCallback(acknowledge)
      return
    }
    // Chromium exposes frame callbacks. Older WebKit clients receive a
    // conservative delay, then complete both confirmations at once.
    videoFrameFallbackTimer = window.setTimeout(() => {
      videoFrameFallbackTimer = null
      acknowledgeThreeDVideoFrame(viewId, frameGeneration)
      if (acknowledgeThreeDVideoFrame(viewId, frameGeneration)) {
        scheduleStageMetricsUpdate()
      }
    }, 120)
  }
  requestNextVideoFrame()
}

watch(
  () => [props.mediaViewId, threeDTransportMode.value] as const,
  ([viewId, transport]) => {
    const nextViewId = transport === 'webrtc' ? viewId || null : null
    if (acquiredWebRtcViewId === nextViewId) {
      return
    }
    if (acquiredWebRtcViewId) {
      releaseThreeDWebRtcTransport(acquiredWebRtcViewId)
    }
    acquiredWebRtcViewId = nextViewId
    if (nextViewId) {
      acquireThreeDWebRtcTransport(nextViewId)
    } else if (transport === 'webp' && viewId) {
      // The WebRTC metadata path does not carry encoded pixels. Request a
      // fresh WebP frame immediately when the user switches back.
      bindView(viewId)
    }
  },
  { immediate: true }
)

watch(
  webRtcStream,
  async (stream) => {
    await nextTick()
    if (videoRef.value) {
      videoRef.value.srcObject = stream
      void videoRef.value.play().catch(() => undefined)
    }
    observeLayout()
    scheduleStageMetricsUpdate()
  },
  { immediate: true }
)

watch(
  () => [props.mediaViewId, pendingVideoFrameGeneration.value, webRtcStream.value] as const,
  ([viewId, frameGeneration]) => {
    void waitForAnnouncedVideoFrame(viewId, frameGeneration)
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  cancelPendingVideoFrameCallback()
  if (acquiredWebRtcViewId) {
    releaseThreeDWebRtcTransport(acquiredWebRtcViewId)
    acquiredWebRtcViewId = null
  }
})

watch(
  () => [props.imageSrc, webRtcStream.value, props.isActive, props.viewportKey] as const,
  async () => {
    await nextTick()
    observeLayout()
    scheduleStageMetricsUpdate()
  }
)
</script>

<template>
  <div
    class="viewer-viewport relative h-full w-full overflow-hidden rounded-2xl border border-[color:var(--theme-border-soft)] bg-black text-[var(--theme-overlay-text)]"
    tabindex="-1"
    :class="[
      viewportClass,
      stageSurfaceClass,
      isLightSurface ? 'viewer-viewport--light-surface' : '',
      isLightSurface ? 'viewer-viewport--light-overlay' : '',
      cursorClass,
      isActive ? 'viewer-viewport--active' : ''
    ]"
    :style="lightSurfaceStyle"
    :data-light-surface="isLightSurface ? 'true' : 'false'"
    :data-active-viewport="isActive ? 'true' : 'false'"
    :data-viewport-key="viewportKey"
    @click="!brushOwnsGestures && emit('clickViewport', viewportKey)"
    @contextmenu.prevent
    @dblclick.stop="!brushOwnsGestures && emit('doubleClickViewport', viewportKey)"
    @wheel.prevent="handleWheel"
    @pointerdown="handlePointerDown"
    @pointermove.capture="handlePointerMove"
    @pointerup="finishPointer($event)"
    @pointercancel="finishPointer($event, true)"
    @pointerleave="handlePointerLeave"
  >
    <div
      ref="stageRef"
      class="relative grid h-full w-full place-items-center overflow-hidden bg-black"
      :class="[stageSurfaceClass, isLightSurface ? 'viewer-stage-surface--light' : '']"
      :style="lightSurfaceStyle"
      :data-active-render-surface="renderSurfaceActive ? 'true' : 'false'"
      :data-viewport-key="viewportKey"
      :data-qa-presented-source="qaWaterAnalysis?.source === presentedSource ? presentedSource : undefined"
      :data-qa-presented-index="qaWaterAnalysis ? presentedFrame.sourceSliceIndex : undefined"
    >
      <ViewerPresentedImage
        v-if="!webRtcStream && !imageSrc.startsWith('slice:')"
        :key="bitmapGeneration"
        :alt="alt"
        :display-class="[
          'viewer-image block h-full w-full select-none object-contain object-center pointer-events-none',
          imageClass
        ]"
        :source="imageRequest.source"
        @element-ready="handlePresentedImageElement"
        @error="handlePresentedImageError"
        @presented="handlePresentedImage"
      />
      <ViewerNumericSlice v-if="imageRequest.source.startsWith('slice:')" ref="numericCanvas"
        :source="imageRequest.source" :alt="alt" :corner-insets="cornerOverlay?.cornerInsets"
        :color-bar-label="colorBar?.upperLabel" :notice-host="noticeHost" @presented="handlePresentedSlice" />
      <video
        v-if="webRtcStream"
        ref="videoRef"
        class="viewer-image block h-full w-full select-none object-contain object-center pointer-events-none"
        :class="[
          imageClass,
          { 'viewer-image--transport-hidden': !showWebRtcVideoPixels }
        ]"
        autoplay
        muted
        playsinline
        @loadedmetadata="() => { scheduleStageMetricsUpdate(); emit('imageLoaded', viewportKey) }"
        @resize="scheduleStageMetricsUpdate"
      />
      <ViewerPresentedImage
        v-if="showWebRtcStillFrame"
        :key="'still:' + bitmapGeneration"
        :alt="alt"
        :display-class="[
          'viewer-image pointer-events-none absolute inset-0 z-[1] block h-full w-full select-none object-contain object-center',
          imageClass
        ]"
        :source="imageRequest.source"
        @element-ready="handlePresentedImageElement"
        @error="handlePresentedImageError"
        @presented="handlePresentedImage"
      />
      <slot v-if="mediaViewId" name="volume-locator"
        :source="!webRtcStream && presentedSource === imageSrc && presentedFrame.source === imageSrc ? imageSrc : ''" />
      <ViewportOrganMaskOverlay v-if="organMasks && organMasksEnabled && organViewId"
        :frame="organFrame" :masks="organMasks.masks.value" :matrix="organMatrix"
        :width="organPresentation?.numeric?.width ?? stageSize.width" :height="organPresentation?.numeric?.height ?? stageSize.height"
        :mode="organMasks.mode.value" :opacity="organMasks.opacity.value" :base-renderer="organPresentation?.numeric?.renderer ?? 'legacy'" />
      <ViewportOrganBrush v-if="brushState && organFrame && organMatrix && organViewId"
        :state="brushState" :view-id="organViewId" :frame="organFrame" :matrix="organMatrix" :frame-ready="brushFrameReady"
        :width="organPresentation?.numeric?.width ?? stageSize.width" :height="organPresentation?.numeric?.height ?? stageSize.height" />
      <ViewportNoduleOverlay v-if="organFrame && organMatrix && organMasksEnabled" :frame="organFrame" :matrix="organMatrix"
        :width="organPresentation?.numeric?.width ?? stageSize.width" :height="organPresentation?.numeric?.height ?? stageSize.height"/>
      <ViewportCrosshairOverlay
        v-if="shouldShowCrosshair"
        :corner-info="presentedFrame.cornerInfo"
        :stage-width="stageSize.width"
        :stage-height="stageSize.height"
        :image-frame="imageFrame"
        :mpr-crosshair="visibleCrosshair"
        :mpr-frame="presentedFrame.mprFrame"
        :mpr-plane="presentedFrame.mprPlane"
        :viewport-key="viewportKey"
        :is-active="isActive"
      />
      <component
        :is="voiOverlay ?? LazyVoiOverlay"
        :view-id="props.exportViewId"
        :volume-version="imageRequest.dataVersion"
        v-if="isMprViewportKey(viewportKey) && shouldShowImageOverlays && pendingImage == null"
        :active-operation="props.activeOperation"
        :config="presentedFrame.mprSegmentationConfig"
        :editable="voiEditable"
        :image-frame="imageFrame"
        :is-active="isActive"
        :is-oblique="voiOblique"
        :mpr-plane="presentedFrame.mprPlane"
        :default-threshold-color="mprSegmentationDefaultThresholdColor"
        :default-voi-color="mprSegmentationDefaultVoiColor"
        :pet-segmentation="mprSegmentationPet"
        :segmentation-overlay="presentedFrame.mprSegmentationOverlay"
        :viewport-transform="presentedFrame.viewportTransform"
        :viewport-key="viewportKey"
        @config-change="handleMprSegmentationConfigChange"
        @mode-change="handleMprSegmentationModeChange"
      />
      <ViewportScaleBarOverlay
        v-if="shouldShowScaleBar"
        ref="scaleOverlay"
        :image-width="scaleImageWidth"
        :stage-width="stageSize.width"
        :stage-height="stageSize.height"
        :scale-bar="presentedFrame.scaleBar"
        :orientation="presentedFrame.orientation"
        :corner-insets="cornerOverlay?.cornerInsets"
        :color-override="scaleBarColorOverride"
      />
      <ViewportPseudocolorBarOverlay
        v-if="shouldShowPseudocolorBar" ref="colorBar"
        :scale-position="scaleOverlay?.metrics"
        :left-orientation="presentedFrame.orientation.left"
        :stage-width="stageSize.width"
        :stage-height="stageSize.height"
        :pseudocolor-preset="presentedFrame.pseudocolorPreset"
        :window-info="presentedFrame.pseudocolorWindowInfo"
        :value-decimal-places="pseudocolorValueDecimalPlaces"
        :light-surface="isLightSurface"
      />
      <ViewportMeasurementOverlay
        v-if="shouldShowImageOverlays && pendingImage == null"
        :viewport-size="stageSize"
        :mobile-mpr="!!measurementObstacle"
        :label-guides="measurementLabelGuides"
        :label-view-id="presentedLabelViewId"
        :focus-state="getOverlayFocusState('measurement')"
        :draft-measurement-mode="draftMeasurementMode"
        :draft-measurement="draftMeasurement"
        :measurements="presentedFrame.measurements"
        :image-frame="measurementFrame"
        :viewport-transform="presentedFrame.viewportTransform"
        :hide-draft-handles="hideDraftHandles"
        @copy-selected-measurement="emit('copySelectedMeasurement', props.viewportKey)"
        @delete-selected-measurement="emit('deleteSelectedMeasurement', props.viewportKey, $event)"
      />
      <ViewportAnnotationOverlay
        v-if="shouldShowImageOverlays && pendingImage == null"
        :focus-state="getOverlayFocusState('annotation')"
        :annotations="presentedAnnotations"
        :selected-annotation-id="draftAnnotation?.annotationId ?? null"
        :draft-annotation="draftAnnotation"
        :image-frame="measurementFrame"
        @copy-annotation="emit('copyAnnotation', { viewportKey: props.viewportKey, annotationId: $event })"
        @delete-annotation="emit('deleteAnnotation', { viewportKey: props.viewportKey, annotationId: $event })"
        @update-annotation-color="emit('updateAnnotationColor', { viewportKey: props.viewportKey, ...$event })"
        @update-annotation-size="emit('updateAnnotationSize', { viewportKey: props.viewportKey, ...$event })"
        @update-annotation-text="emit('updateAnnotationText', { viewportKey: props.viewportKey, ...$event })"
      />
      <ViewportRampOverlay v-if="props.activeOperation?.endsWith('qa:ramp') && visibleMtfPlane"
        :plane="visibleMtfPlane" :frame="imageFrame" :pending="mtfTransformPending || !props.mtfPlane" />
      <ViewportMtfOverlay
        v-if="shouldShowImageOverlays && pendingImage == null"
        :focus-state="getOverlayFocusState('mtf')"
        :mtf-plane="visibleMtfPlane"
        :image-frame="imageFrame"
        :mtf-draft-mode="mtfDraftMode ?? null"
        :mtf-draft="mtfDraft ?? null"
        :mtf-items="mtfItems ?? []"
        :selected-mtf-id="selectedMtfId ?? null"
        @clear="emit('clearMtf')"
        @copy="emit('copySelectedMtf', props.viewportKey)"
        @open-curve="emit('openMtfCurve')"
      />
      <ViewportQaWaterOverlay
        :water-editable="qaWaterAnalysis?.source === imageSrc && imageSrc === presentedSource &&
          qaWaterAnalysis?.sample?.index === presentedFrame.sourceSliceIndex"
        :air-editable="!!airPlacement?.available.value && !airPlacement.armed.value && qaWaterAnalysis?.source === imageSrc &&
          imageSrc === presentedSource && qaWaterAnalysis?.sample?.index === presentedFrame.sourceSliceIndex"
        v-if="shouldShowImageOverlays && (!imageSrc?.startsWith('slice:') || (qaWaterAnalysis?.source === presentedSource && numericQaMatrix))"
        :numeric-matrix="imageSrc?.startsWith('slice:') ? numericQaMatrix : null"
        :analysis="qaWaterAnalysis ?? null"
        :image-frame="imageFrame"
      />
      <QaAirPlacementLayer v-if="airPlacement?.armed.value && qaWaterAnalysis?.source && qaWaterAnalysis.sample &&
        qaWaterAnalysis.source === imageSrc && imageSrc === presentedSource &&
        qaWaterAnalysis.sample.index === presentedFrame.sourceSliceIndex"
        :analysis="qaWaterAnalysis" :matrix="numericQaMatrix" :frame="imageFrame" />
      <ViewportCornerOverlay
        v-if="shouldShowCornerInfo"
        ref="cornerOverlay"
        :class="{ 'viewer-corner-overlay--drawing': drawingOverCorners }"
        :corner-info="presentedFrame.cornerInfo"
        :pet="petCornerInfo"
        :pseudocolor-preset="presentedFrame.pseudocolorPreset"
        :viewport-key="viewportKey"
      />
      <ViewportOrientationOverlay v-if="shouldShowImageOverlays" :orientation="presentedFrame.orientation" />
      <div
        v-if="pendingImage != null"
        :data-testid="isFusionPaneKey(viewportKey) ? 'fusion-frame-pending' : 'mpr-slab-pending'"
        role="status"
        class="pointer-events-none absolute inset-x-0 top-[19%] z-[4] mx-auto w-fit max-w-full rounded bg-black/85 px-2 py-1 text-center text-xs text-amber-200"
      >
        {{ pendingImage === 'palette' ? (locale === 'zh-CN' ? '正在更新色表，请等待新图像' : 'Waiting for the selected palette')
          : pendingImage === 'scroll' ? (locale === 'zh-CN' ? '正在翻层，请等待目标图像' : 'Waiting for the requested slice')
          : pendingImage === 'reconnect' ? (locale === 'zh-CN' ? '等待重连并刷新融合图像' : 'Waiting for fusion images after reconnect')
          : locale === 'zh-CN'
          ? (pendingImage ? '等待 ' + pendingImage + ' mm 终图' : '等待单层图像')
          : (pendingImage ? 'Waiting for ' + pendingImage + ' mm image' : 'Waiting for single slice') }}
      </div>
      <VolumeOrientationCube
        v-if="showVolumeOrientationCube && displayedVolume"
        :orientation="displayedVolume.orientation"
        :style="{ top: `${Math.max(14, (cornerOverlay?.cornerInsets?.topRight ?? 0) + 4)}px` }"
        @select-face="emit('volumeOrientationSelect', $event)"
      />
      <div
        v-if="failedInitialImage && !hasImageContent"
        class="absolute inset-0 z-[5] flex items-center justify-center p-3 text-center text-sm text-[var(--theme-text-muted)]"
        role="alert"
      >
        {{ viewerCopy.imageLoadFailed }}
      </div>
      <div
        v-else-if="shouldShowLoading"
        class="absolute inset-0 z-[5] grid place-items-center bg-[linear-gradient(180deg,rgba(2,5,10,0.92),rgba(2,5,10,0.98))] backdrop-blur-[2px]"
      >
        <div
          v-if="compactLoading"
          class="viewer-loading-spinner"
          role="status"
          :aria-label="resolvedLoadingLabel"
        ></div>
        <div v-else class="viewer-loading-card w-[min(18rem,calc(100%-2rem))] rounded-2xl border px-4 py-3 text-sm shadow-[0_14px_28px_rgba(0,0,0,0.28)]">
          <div class="flex items-center gap-3">
            <span class="viewer-loading-dot h-2.5 w-2.5 shrink-0 animate-pulse rounded-full"></span>
            <span class="min-w-0 flex-1 truncate">{{ resolvedLoadingLabel }}</span>
            <span v-if="normalizedLoadingProgressPercent !== null" class="w-10 shrink-0 text-right text-xs font-semibold text-sky-200">
              {{ normalizedLoadingProgressPercent }}%
            </span>
          </div>
          <div v-if="normalizedLoadingProgressPercent !== null" class="mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--theme-border-soft)]">
            <div
              class="h-full rounded-full bg-[var(--theme-accent)] transition-[width] duration-200 ease-out"
              :style="{ width: `${normalizedLoadingProgressPercent}%` }"
            ></div>
          </div>
        </div>
      </div>
      <span
        v-if="!hasImageContent && !shouldShowLoading && !failedInitialImage"
        class="absolute left-3 top-3 rounded-full border border-[var(--theme-border-soft)] bg-[var(--theme-surface-panel-solid)] px-3 py-1 text-xs text-[var(--theme-text-muted)]"
      >
        {{ placeholder }}
      </span>
    </div>
  </div>
</template>

<style scoped>
.viewer-viewport--light-surface,
.viewer-stage-surface--light,
.viewer-stage-surface--white {
  background: #fff !important;
  background-image: none !important;
}
</style>

<style scoped>
.viewer-viewport,
.viewer-viewport * {
  touch-action: none;
}

.viewer-viewport {
  overscroll-behavior: contain;
  transition:
    border-color 140ms ease,
    box-shadow 140ms ease;
}

.viewer-viewport--active {
  border-color: color-mix(in srgb, var(--theme-accent, #7dd3fc) 92%, #ffffff 8%) !important;
  box-shadow:
    0 0 0 2px color-mix(in srgb, var(--theme-accent, #7dd3fc) 72%, transparent),
    0 0 0 6px color-mix(in srgb, var(--theme-accent, #7dd3fc) 18%, transparent),
    inset 0 0 0 2px color-mix(in srgb, var(--theme-accent, #7dd3fc) 42%, transparent),
    0 18px 36px rgba(0, 0, 0, 0.3);
}

.viewer-viewport--light-surface.viewer-viewport--active {
  border-color: color-mix(in srgb, var(--theme-accent, #4b9ac6) 90%, #0f172a 10%) !important;
  box-shadow:
    0 0 0 2px color-mix(in srgb, var(--theme-accent, #4b9ac6) 70%, transparent),
    0 0 0 6px color-mix(in srgb, var(--theme-accent, #4b9ac6) 18%, transparent),
    inset 0 0 0 2px color-mix(in srgb, var(--theme-accent, #4b9ac6) 40%, transparent),
    inset 4px 0 0 color-mix(in srgb, var(--theme-accent, #4b9ac6) 86%, transparent),
    0 16px 32px rgba(15, 23, 42, 0.2);
}

.viewer-image {
  -webkit-touch-callout: none;
  -webkit-user-drag: none;
}

.viewer-loading-spinner {
  width: 34px;
  height: 34px;
  border: 3px solid rgba(226, 244, 255, 0.22);
  border-top-color: color-mix(in srgb, var(--theme-accent, #7dd3fc) 82%, #ffffff);
  border-radius: 999px;
  box-shadow: 0 0 0 8px rgba(2, 8, 16, 0.24);
  animation: viewer-loading-spin 780ms linear infinite;
}

.viewer-loading-card {
  border-color: color-mix(in srgb, var(--theme-border-strong) 72%, transparent);
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 88%, transparent);
  color: var(--theme-text-primary);
}

.viewer-image--transport-hidden {
  opacity: 0 !important;
}

.viewer-loading-dot {
  background: var(--theme-accent);
  box-shadow: 0 0 0 6px color-mix(in srgb, var(--theme-accent) 16%, transparent);
}

@keyframes viewer-loading-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
