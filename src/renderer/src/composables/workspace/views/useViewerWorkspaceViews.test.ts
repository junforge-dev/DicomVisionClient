import { flushPromises } from '@vue/test-utils'
import { computed, effectScope, ref, watch } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AnnotationOverlay, CornerInfo, FolderSeriesItem, FusionInfo, MeasurementOverlay, MprCrosshairInfo, MprPlaneInfo, MprViewportKey, ViewerTabItem } from '../../../types/viewer'
import { createDefaultMprMipConfig } from '../../../types/viewer'
import { useViewerWorkspaceViews } from './useViewerWorkspaceViews'
import { registerPresentedExportPane } from '../../../rendering/presentedExportFrame'
import { getApiBaseURL, setApiBaseURL } from '../../../services/apiBase'
import { getWorkspaceId, resetWorkspaceIdentityForTest, WORKSPACE_HEADER } from '../../../services/workspaceIdentity'
import { imagingModeController } from '../../../rendering/modes/imagingMode'
import * as sliceRuntime from '../../../rendering/slice/runtime'
import { useUiPreferences } from '../../ui/useUiPreferences'
import { createDefaultVolumeRenderConfig } from '../volume/volumeRenderConfig'
import { createUniformLayoutTemplate } from '../layout/viewerLayoutTemplates'
import type { ActiveMprCrosshairDragLock } from './mprInteractionGuard'
import {
  createDefaultTransformInfo,
  createEmptyCornerInfo,
  createEmptyFusionComposites,
  createEmptyFusionCornerInfos,
  createEmptyFusionImages,
  createEmptyFusionLayerImages,
  createEmptyFusionOrientations,
  createEmptyFusionPseudocolorPresets,
  createEmptyFusionScaleBars,
  createEmptyFusionSliceLabels,
  createEmptyFusionTransformStates,
  createEmptyFusionViewIds,
  createEmptyFusionWindowLabels,
  createDefaultPetInfo,
  createEmptyMprSegmentationOverlays,
  createEmptyMprTransformStates,
  createEmptyOrientationInfo,
  FUSION_OVERLAY_AXIAL_PANE_KEY,
  FUSION_CT_AXIAL_PANE_KEY,
  FUSION_PET_AXIAL_PANE_KEY,
  FUSION_PET_CORONAL_MIP_PANE_KEY
} from './viewerWorkspaceTabs'

const postApiMock = vi.hoisted(() => vi.fn())
const socketMock = vi.hoisted(() => ({ connected: true, id: undefined as string | undefined, io: { engine: {} } }))
const transportMode = vi.hoisted(() => ({ value: 'webp' as 'webp' | 'webrtc' }))
const requestInitialStackFrameMock = vi.hoisted(() => vi.fn(async () => false))
const conditionalFirstFrame = vi.hoisted(() => vi.fn(() => false))
const bindViewMock = vi.hoisted(() => vi.fn())
const bindViewSilentlyMock = vi.hoisted(() => vi.fn())
const bindViewSilentlyWithAckMock = vi.hoisted(() => vi.fn(async (_viewId: string) => true))
const bindInitialViewWithAckMock = vi.hoisted(() => vi.fn((viewId: string, _current: () => boolean) =>
  bindViewSilentlyWithAckMock(viewId)))
const emitViewOperationWithAckMock = vi.hoisted(() => vi.fn(async (_payload: {opType:string; interactionId?:string}) => true))

vi.mock('../../../services/typedApi', () => ({
  postApi: postApiMock
}))

vi.mock('../../../services/threeDWebRtcTransport', () => ({ threeDTransportMode: transportMode }))

vi.mock('../../../services/socket', () => ({
  VIEWER_IMAGE_TRANSPORT_FORMAT: 'webp',
  bindInitialViewWithAck: bindInitialViewWithAckMock,
  getSocket: () => socketMock,
  FIRST_STACK_TRANSFER_LIMIT_MS: 60_000,
  isReceivingBinaryEvent: () => false,
  supportsConditionalFirstFrame: conditionalFirstFrame,
  requestInitialStackFrame: requestInitialStackFrameMock,
  bindView: bindViewMock,
  bindViewSilently: bindViewSilentlyMock,
  bindViewSilentlyWithAck: bindViewSilentlyWithAckMock,
  emitViewOperationWithAck: emitViewOperationWithAckMock
}))

afterEach(() => {
  transportMode.value = 'webp'
  socketMock.id = undefined
  socketMock.connected = true
  postApiMock.mockReset()
  requestInitialStackFrameMock.mockReset()
  conditionalFirstFrame.mockReset()
  bindViewMock.mockReset()
  bindViewSilentlyMock.mockReset()
  bindViewSilentlyWithAckMock.mockReset()
  bindInitialViewWithAckMock.mockClear()
  emitViewOperationWithAckMock.mockClear()
  emitViewOperationWithAckMock.mockResolvedValue(true)
  vi.unstubAllGlobals()
})

function stubMontageDisplayConfig(options: {
  modality?: string
  petInfo?: ReturnType<typeof createDefaultPetInfo> | null
  windowInfo?: { ww: number; wl: number }
} = {}): void {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    seriesId: options.petInfo?.seriesId ?? 'ct-series',
    modality: options.modality ?? 'CT',
    windowInfo: options.windowInfo ?? { ww: 400, wl: 40 },
    ...(options.petInfo ? { petInfo: options.petInfo } : {})
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  })))
}

function createFusionInfo(revision: number): FusionInfo {
  return {
    paneRole: FUSION_OVERLAY_AXIAL_PANE_KEY,
    ctSeriesId: 'ct-series',
    petSeriesId: 'pet-series',
    petPseudocolorPreset: 'petct-rainbow',
    alpha: 0.52,
    revision,
    registration: {
      translateRowMm: 0,
      translateColMm: 0,
      rotationDegrees: 0,
      saved: false
    }
  }
}

function createMprCrosshair(centerX: number, centerY: number): MprCrosshairInfo {
  return {
    centerX,
    centerY,
    hitRadius: 8,
    horizontalPosition: centerY,
    verticalPosition: centerX,
    horizontalAngleRad: 0,
    verticalAngleRad: Math.PI / 2
  }
}

function createFusionTab(): ViewerTabItem {
  const cornerInfo = createEmptyCornerInfo()
  return {
    key: 'fusion-tab',
    seriesId: 'ct-series',
    seriesTitle: 'CT',
    title: 'PET/CT',
    viewType: 'PETCTFusion',
    viewId: '',
    imageSrc: '',
    sliceLabel: '',
    windowLabel: '',
    cornerInfo,
    orientation: createEmptyOrientationInfo(),
    fusionSeriesIds: { ctSeriesId: 'ct-series', petSeriesId: 'pet-series' },
    fusionViewIds: {
      ...createEmptyFusionViewIds(),
      [FUSION_OVERLAY_AXIAL_PANE_KEY]: 'overlay-view'
    },
    fusionImages: {
      ...createEmptyFusionImages(),
      [FUSION_OVERLAY_AXIAL_PANE_KEY]: 'blob:ct-base'
    },
    fusionLayerImages: {
      ...createEmptyFusionLayerImages(),
      [FUSION_OVERLAY_AXIAL_PANE_KEY]: {
        ct: 'blob:ct-base',
        pet: 'blob:pet-old',
        revision: 1,
        width: 200,
        height: 200
      }
    },
    fusionComposites: createEmptyFusionComposites(),
    fusionCornerInfos: {
      ...createEmptyFusionCornerInfos(),
      [FUSION_OVERLAY_AXIAL_PANE_KEY]: cornerInfo
    },
    fusionOrientations: createEmptyFusionOrientations(),
    fusionTransformStates: {
      ...createEmptyFusionTransformStates(),
      [FUSION_OVERLAY_AXIAL_PANE_KEY]: createDefaultTransformInfo()
    },
    fusionPseudocolorPresets: createEmptyFusionPseudocolorPresets(),
    fusionScaleBars: createEmptyFusionScaleBars(),
    fusionSliceLabels: createEmptyFusionSliceLabels(),
    fusionWindowLabels: createEmptyFusionWindowLabels(),
    fusionInfo: createFusionInfo(1),
    fusionRegistrationDragActive: false
  } as ViewerTabItem
}

function createMprTab(): ViewerTabItem {
  const cornerInfo = createEmptyCornerInfo()
  return {
    key: 'mpr-tab',
    seriesId: 'ct-series',
    seriesTitle: 'CT',
    title: 'MPR',
    viewType: 'MPR',
    viewId: '',
    imageSrc: '',
    sliceLabel: '',
    windowLabel: '',
    cornerInfo,
    orientation: createEmptyOrientationInfo(),
    transformState: createDefaultTransformInfo(),
    pseudocolorPreset: 'gray',
    viewportViewIds: {
      'mpr-ax': 'mpr-ax-view',
      'mpr-cor': '',
      'mpr-sag': ''
    },
    viewportImages: {
      'mpr-ax': 'blob:mpr-ax',
      'mpr-cor': '',
      'mpr-sag': ''
    },
    viewportMeasurements: {
      'mpr-ax': [
        {
          measurementId: 'm1',
          toolType: 'line',
          points: [{ x: 0.2, y: 0.3 }, { x: 0.7, y: 0.8 }],
          labelLines: ['12 mm']
        }
      ]
    },
    viewportTransformStates: {
      ...createEmptyMprTransformStates(),
      'mpr-ax': {
        ...createDefaultTransformInfo(),
        zoom: 1.7,
        offsetX: 12,
        offsetY: -8
      }
    },
    viewportSegmentationOverlays: createEmptyMprSegmentationOverlays(),
    mprSegmentationConfig: {
      enabled: true,
      clientRevision: 4,
      selectedRegionId: 'r1',
      selectedVoi: false,
      selectedVoiId: null,
      thresholdRegions: [
        {
          id: 'r1',
          enabled: true,
          label: '1',
          thresholdHu: 300,
          thresholdMode: 'hu',
          thresholdPercentile: 80,
          color: '#ff4df8',
          box: {
            centerWorld: [0, 0, 0],
            rowWorld: [0, 1, 0],
            colWorld: [0, 0, 1],
            normalWorld: [1, 0, 0],
            widthMm: 10,
            heightMm: 10,
            depthMm: 2,
            sourceViewport: 'mpr-ax'
          },
          stats: null
        }
      ],
      voiSpheres: [],
      voiSphere: null,
      voiBox: null,
      lowerHu: 300,
      upperHu: 700,
      opacity: 0.35,
      color: '#ff4df8'
    }
  } as ViewerTabItem
}

function createStackTab(): ViewerTabItem {
  const cornerInfo = createEmptyCornerInfo()
  return {
    key: 'stack-tab',
    seriesId: 'ct-series',
    seriesTitle: 'CT',
    title: 'Stack',
    viewType: 'Stack',
    viewId: 'stack-view',
    imageSrc: 'blob:stack',
    sliceLabel: '',
    windowLabel: '',
    cornerInfo,
    orientation: createEmptyOrientationInfo(),
    transformState: {
      ...createDefaultTransformInfo(),
      zoom: 1.6,
      offsetX: 9,
      offsetY: -5
    },
    pseudocolorPreset: 'gray',
    measurements: [
      {
        measurementId: 'm1',
        toolType: 'line',
        points: [{ x: 0.1, y: 0.2 }, { x: 0.8, y: 0.9 }],
        labelLines: ['20 mm']
      }
    ],
    annotations: [
      {
        annotationId: 'a1',
        toolType: 'arrow',
        points: [{ x: 0.2, y: 0.2 }, { x: 0.4, y: 0.4 }],
        text: 'A',
        color: '#ffd166',
        size: 'md'
      }
    ]
  } as ViewerTabItem
}

function createTagTab(): ViewerTabItem {
  return {
    key: 'tag-tab',
    seriesId: 'ct-series',
    seriesTitle: 'Patient CT',
    title: 'Patient CT · Tag',
    viewType: 'Tag',
    viewId: '',
    imageSrc: '',
    sliceLabel: '',
    windowLabel: '',
    cornerInfo: createEmptyCornerInfo(),
    orientation: createEmptyOrientationInfo(),
    tagIndex: 0,
    tagDataVersion: 'volume::' + 'a'.repeat(64),
    tagSourceStatus: 'verified',
    tagTotal: 3,
    tagItems: [{ tag: '(0010,0010)', name: 'Patient Name', keyword: 'PatientName', vr: 'PN', value: 'Patient CT' }],
    tagIsLoading: false,
    tagLoadError: null
  } as ViewerTabItem
}

function createVolumeTab(): ViewerTabItem {
  const cornerInfo = createEmptyCornerInfo()
  return {
    key: 'volume-tab',
    seriesId: 'ct-series',
    seriesTitle: 'CT',
    title: '3D',
    viewType: '3D',
    viewId: 'volume-view',
    imageSrc: 'blob:volume',
    sliceLabel: '',
    windowLabel: '',
    cornerInfo,
    orientation: createEmptyOrientationInfo(),
    transformState: createDefaultTransformInfo(),
    pseudocolorPreset: 'gray',
    volumePreset: 'volumePreset:bone',
    render3dMode: 'volume',
    volumeRenderConfig: createDefaultVolumeRenderConfig('bone'),
    measurements: [],
    annotations: []
  } as ViewerTabItem
}

function createPetTab(pseudocolorPreset = 'bwinverse'): ViewerTabItem {
  const cornerInfo = createEmptyCornerInfo()
  return {
    key: 'pet-tab',
    seriesId: 'pet-series',
    seriesTitle: 'PET',
    title: 'PET',
    viewType: 'PET',
    viewId: 'pet-view',
    imageSrc: 'blob:pet',
    sliceLabel: '',
    windowLabel: '',
    cornerInfo,
    orientation: createEmptyOrientationInfo(),
    transformState: createDefaultTransformInfo(),
    pseudocolorPreset,
    petInfo: {
      ...createDefaultPetInfo('pet-series'),
      pseudocolorPreset
    }
  } as ViewerTabItem
}

function createPetLayoutTab(): ViewerTabItem {
  const pet = createPetTab('rainbow')
  const petInfo = { ...pet.petInfo!, petUnit: 'SUVbw', petUnitLabel: 'SUVbw', petWindowMin: 0.5, petWindowMax: 6.5 }
  return {
    ...pet,
    key: 'layout',
    viewType: 'Layout',
    viewId: '',
    imageSrc: '',
    petInfo,
    petSeriesDisplayPending: { petUnit: 'SUVbw', petWindowMax: 6.5 },
    layoutSlots: [{
      id: 'single', row: 0, column: 0, rowSpan: 1, columnSpan: 1,
      seriesId: pet.seriesId, viewType: 'PET', sourceViewType: 'PET', viewId: pet.viewId,
      imageSrc: pet.imageSrc, sliceLabel: '4 / 320', pseudocolorPreset: pet.pseudocolorPreset, petInfo,
      initialWindowInfo: { ww: 7, wl: 3.5 }, currentWindowInfo: { ww: 6, wl: 3.5 }
    }]
  }
}

function createAnnotatedLayoutTab(): ViewerTabItem {
  const tab = createPetLayoutTab()
  const stack = createStackTab()
  const arrow = stack.annotations![0]
  return {
    ...tab,
    layoutSlots: [
      { ...tab.layoutSlots![0], id: 'slot-1-1' },
      {
        id: 'slot-1-2', row: 0, column: 1, rowSpan: 1, columnSpan: 1,
        seriesId: stack.seriesId, viewType: 'Stack', viewId: stack.viewId, imageSrc: 'slice:stack-view:1'
      }
    ],
    viewportAnnotations: {
      'slot-1-1': [{ ...arrow, annotationId: 'pet-arrow', scope: 'series' }],
      'slot-1-2': [{ ...arrow, annotationId: 'ct-arrow', scope: 'image', sliceIndex: 0 }]
    },
    viewportMeasurements: {
      'slot-1-1': [{ ...stack.measurements![0], measurementId: 'pet-line' }],
      'slot-1-2': stack.measurements
    },
    mtfState: {
      items: [
        { mtfId: 'pet-mtf', viewportKey: 'slot-1-1', points: [], status: 'ready' },
        { mtfId: 'ct-mtf', viewportKey: 'slot-1-2', points: [], status: 'ready' }
      ],
      selectedMtfId: 'ct-mtf'
    }
  }
}

function createSeriesItem(seriesId = 'ct-series'): FolderSeriesItem {
  return {
    seriesId,
    seriesDescription: seriesId === 'ct-series' ? 'CT' : seriesId,
    seriesInstanceUid: seriesId,
    studyInstanceUid: 'study-1',
    modality: 'CT',
    width: 512,
    height: 512,
    instanceCount: 320,
    isImageSeries: true
  } as FolderSeriesItem
}

function createLifecycleHarness(
  initialTabs: ViewerTabItem[],
  activeTabKeyValue: string,
  seriesItems: FolderSeriesItem[] = [createSeriesItem('ct-series')],
  selectedSeriesIdValue = seriesItems[0]?.seriesId ?? '',
  viewerStageElement: HTMLElement | null = null
) {
  const viewerTabs = ref<ViewerTabItem[]>(initialTabs)
  const activeTabKey = ref(activeTabKeyValue)
  const activeViewportKey = ref('single')
  const selectedSeriesId = ref(selectedSeriesIdValue)
  const seriesList = ref<FolderSeriesItem[]>(seriesItems)
  const emptyCornerInfo: CornerInfo = createEmptyCornerInfo()
  const onViewUnavailable = vi.fn()
  const isViewLoading = ref(false)
  const message = ref('')
  const onBackgroundRenderError = vi.fn()
  const ensureSeriesCornerInfo = vi.fn(async () => emptyCornerInfo)
  const views = useViewerWorkspaceViews({
    activeMprCrosshairDragLock: ref(null),
    activeTabKey,
    activeViewportKey,
    clearPendingVolumeConfig: vi.fn(),
    completeActiveMprCrosshairDragLock: vi.fn(),
    ensureSeriesCornerInfo,
    isViewLoading,
    message,
    onBackgroundRenderError,
    onViewUnavailable,
    selectedSeries: computed(() => seriesList.value.find((item) => item.seriesId === selectedSeriesId.value) ?? null),
    selectedSeriesId,
    seriesCornerInfoMap: ref(
      seriesItems.reduce<Record<string, CornerInfo>>((accumulator, series) => {
        accumulator[series.seriesId] = emptyCornerInfo
        return accumulator
      }, {})
    ),
    seriesList,
    stripHoverCornerInfo: (cornerInfo) => cornerInfo,
    viewportElements: ref({}),
    viewerStage: ref(viewerStageElement),
    viewerTabs,
    withHoverCornerInfo: (cornerInfo) => cornerInfo
  })
  return { activeTabKey, activeViewportKey, message, onBackgroundRenderError, onViewUnavailable, selectedSeriesId, seriesList, viewerTabs, views, isViewLoading, ensureSeriesCornerInfo }
}

function createMprViewportStage(): HTMLElement {
  const stage = document.createElement('div')
  ;(['mpr-ax', 'mpr-cor', 'mpr-sag'] as const).forEach((viewportKey, index) => {
    const element = document.createElement('div')
    element.dataset.activeRenderSurface = 'true'
    element.dataset.viewportKey = viewportKey
    element.getBoundingClientRect = vi.fn(() => ({
      width: 640 + index,
      height: 420 + index,
      top: 0,
      left: 0,
      right: 640 + index,
      bottom: 420 + index,
      x: 0,
      y: 0,
      toJSON: () => ({})
    }))
    stage.appendChild(element)
  })
  document.body.appendChild(stage)
  return stage
}

function createSingleViewportStage(width = 640, height = 420): HTMLElement {
  const stage = document.createElement('div')
  stage.dataset.activeRenderSurface = 'true'
  stage.dataset.viewportKey = 'single'
  stage.getBoundingClientRect = vi.fn(() => ({
    width,
    height,
    top: 0,
    left: 0,
    right: width,
    bottom: height,
    x: 0,
    y: 0,
    toJSON: () => ({})
  }))
  document.body.appendChild(stage)
  return stage
}

function createHarness() {
  const viewerTabs = ref<ViewerTabItem[]>([createFusionTab()])
  const emptyCornerInfo: CornerInfo = createEmptyCornerInfo()
  const views = useViewerWorkspaceViews({
    activeMprCrosshairDragLock: ref(null),
    activeTabKey: ref('fusion-tab'),
    activeViewportKey: ref(FUSION_OVERLAY_AXIAL_PANE_KEY),
    clearPendingVolumeConfig: vi.fn(),
    completeActiveMprCrosshairDragLock: vi.fn(),
    ensureSeriesCornerInfo: vi.fn(async () => emptyCornerInfo),
    isViewLoading: ref(false),
    message: ref(''),
    selectedSeries: computed(() => null),
    selectedSeriesId: ref('ct-series'),
    seriesCornerInfoMap: ref({
      'ct-series': emptyCornerInfo,
      'pet-series': emptyCornerInfo
    }),
    seriesList: ref([]),
    stripHoverCornerInfo: (cornerInfo) => cornerInfo,
    viewportElements: ref({}),
    viewerStage: ref(null),
    viewerTabs,
    withHoverCornerInfo: (cornerInfo) => cornerInfo
  })
  return { viewerTabs, views }
}

function createMprHarness(
  activeMprCrosshairDragLock = ref<ActiveMprCrosshairDragLock | null>(null)
) {
  const viewerTabs = ref<ViewerTabItem[]>([createMprTab()])
  const emptyCornerInfo: CornerInfo = createEmptyCornerInfo()
  const views = useViewerWorkspaceViews({
    activeMprCrosshairDragLock,
    activeTabKey: ref('mpr-tab'),
    activeViewportKey: ref('mpr-ax'),
    clearPendingVolumeConfig: vi.fn(),
    completeActiveMprCrosshairDragLock: vi.fn(),
    ensureSeriesCornerInfo: vi.fn(async () => emptyCornerInfo),
    isViewLoading: ref(false),
    message: ref(''),
    selectedSeries: computed(() => null),
    selectedSeriesId: ref('ct-series'),
    seriesCornerInfoMap: ref({
      'ct-series': emptyCornerInfo
    }),
    seriesList: ref([]),
    stripHoverCornerInfo: (cornerInfo) => cornerInfo,
    viewportElements: ref({}),
    viewerStage: ref(null),
    viewerTabs,
    withHoverCornerInfo: (cornerInfo) => cornerInfo
  })
  return { activeMprCrosshairDragLock, viewerTabs, views }
}

function createStackHarness(lastHoverSample: {
  displayText: string
} | null = null) {
  const viewerTabs = ref<ViewerTabItem[]>([createStackTab()])
  const emptyCornerInfo: CornerInfo = createEmptyCornerInfo()
  const withHoverCornerInfo = vi.fn((cornerInfo: CornerInfo, sample = lastHoverSample) =>
    sample
      ? {
          ...cornerInfo,
          bottomRight: [...cornerInfo.bottomRight, sample.displayText]
        }
      : cornerInfo
  )
  const views = useViewerWorkspaceViews({
    activeMprCrosshairDragLock: ref(null),
    activeTabKey: ref('stack-tab'),
    activeViewportKey: ref('single'),
    clearPendingVolumeConfig: vi.fn(),
    completeActiveMprCrosshairDragLock: vi.fn(),
    ensureSeriesCornerInfo: vi.fn(async () => emptyCornerInfo),
    isViewLoading: ref(false),
    message: ref(''),
    selectedSeries: computed(() => null),
    selectedSeriesId: ref('ct-series'),
    seriesCornerInfoMap: ref({
      'ct-series': emptyCornerInfo
    }),
    seriesList: ref([]),
    stripHoverCornerInfo: (cornerInfo) => cornerInfo,
    getLastHoverSample: (viewId) => (viewId === 'stack-view' ? lastHoverSample : null),
    viewportElements: ref({}),
    viewerStage: ref(null),
    viewerTabs,
    withHoverCornerInfo
  })
  return { viewerTabs, views, withHoverCornerInfo }
}

function createVolumeHarness(initialTab: ViewerTabItem = createVolumeTab()) {
  const viewerTabs = ref<ViewerTabItem[]>([initialTab])
  const emptyCornerInfo: CornerInfo = createEmptyCornerInfo()
  const views = useViewerWorkspaceViews({
    activeMprCrosshairDragLock: ref(null),
    activeTabKey: ref(initialTab.key),
    activeViewportKey: ref(initialTab.viewType === 'Layout' ? 'slot-1-1' : 'volume'),
    clearPendingVolumeConfig: vi.fn(),
    completeActiveMprCrosshairDragLock: vi.fn(),
    ensureSeriesCornerInfo: vi.fn(async () => emptyCornerInfo),
    isViewLoading: ref(false),
    message: ref(''),
    selectedSeries: computed(() => null),
    selectedSeriesId: ref('ct-series'),
    seriesCornerInfoMap: ref({
      'ct-series': emptyCornerInfo
    }),
    seriesList: ref([]),
    stripHoverCornerInfo: (cornerInfo) => cornerInfo,
    viewportElements: ref({}),
    viewerStage: ref(null),
    viewerTabs,
    withHoverCornerInfo: (cornerInfo) => cornerInfo
  })
  return { viewerTabs, views }
}

function createPetHarness(pseudocolorPreset = 'bwinverse') {
  const viewerTabs = ref<ViewerTabItem[]>([createPetTab(pseudocolorPreset)])
  const emptyCornerInfo: CornerInfo = createEmptyCornerInfo()
  const views = useViewerWorkspaceViews({
    activeMprCrosshairDragLock: ref(null),
    activeTabKey: ref('pet-tab'),
    activeViewportKey: ref('single'),
    clearPendingVolumeConfig: vi.fn(),
    completeActiveMprCrosshairDragLock: vi.fn(),
    ensureSeriesCornerInfo: vi.fn(async () => emptyCornerInfo),
    isViewLoading: ref(false),
    message: ref(''),
    selectedSeries: computed(() => null),
    selectedSeriesId: ref('pet-series'),
    seriesCornerInfoMap: ref({
      'pet-series': emptyCornerInfo
    }),
    seriesList: ref([]),
    stripHoverCornerInfo: (cornerInfo) => cornerInfo,
    viewportElements: ref({}),
    viewerStage: ref(null),
    viewerTabs,
    withHoverCornerInfo: (cornerInfo) => cornerInfo
  })
  return { viewerTabs, views }
}

describe('Stack layout changes before initial pixels arrive', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each(['socket', 'http'])('never reports a withdrawn layout source as loaded after a %s rejection', async transport => {
    vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(false)
    const tab = createPetLayoutTab()
    const series = createSeriesItem()
    const stage = document.createElement('div')
    stage.appendChild(createSingleViewportStage())
    document.body.appendChild(stage)
    const { views, viewerTabs } = createLifecycleHarness([tab], tab.key, [series], series.seriesId, stage)
    const drop = () => views.setLayoutSlotSeries({ tabKey: tab.key, slotId: 'single', series })
    let created = 0
    postApiMock.mockImplementation((name, body) => {
      if (name === 'CreateViewApiV1ViewCreatePost') return { viewId: 'remote-' + ++created }
      if (name === 'SetViewSizeApiV1ViewSetSizePost' && body.viewId === 'remote-1') {
        if (transport === 'http') throw { response: { status: 409, data: { detail: { code: 'source-changed' } } } }
        views.markSourceChanged(body.viewId)
      }
      return {}
    })
    try {
      expect(await drop()).toBe(false)
      const slot = () => viewerTabs.value[0].layoutSlots![0]
      expect(slot().changedSourceViewId).toBe('remote-1')
      expect(await drop()).toBe(true)
      expect(slot().viewId).toBe('remote-2')
      views.markSourceChanged('remote-1')
      expect(slot().changedSourceViewId).toBeUndefined()
    } finally {
      views.closeTab(tab.key)
      stage.remove()
    }
  })

  it.each(['delayed', 'unconfirmed', 'conditional', 'error', 'timeout', 'palette'])(
    'tracks the first encoded frame of a remote layout slot during %s', async scenario => {
      vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(false)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const tab = createPetLayoutTab()
      const series = createSeriesItem()
      const stage = document.createElement('div')
      const surface = stage.appendChild(createSingleViewportStage())
      document.body.appendChild(stage)
      const { views, viewerTabs } = createLifecycleHarness([tab], tab.key, [series], series.seriesId, stage)
      const drop = () => views.setLayoutSlotSeries({ tabKey: tab.key, slotId: 'single', series })
      let created = 0
      const sizes: string[] = []
      const widths: number[] = []
      postApiMock.mockImplementation((name, body) => {
        if (name === 'CreateViewApiV1ViewCreatePost') return { viewId: 'remote-' + ++created }
        if (name === 'SetViewSizeApiV1ViewSetSizePost') {
          sizes.push(body.viewId)
          widths.push(body.size.width)
          if (scenario === 'conditional') return { supportsConditionalBind: true }
        }
        return {}
      })
      const unconfirmed = scenario === 'unconfirmed' || scenario === 'conditional'
      if (unconfirmed) bindViewSilentlyWithAckMock.mockResolvedValueOnce(false)
      try {
        expect(await drop()).toBe(true)
        const fallback = scenario === 'conditional' ? ['remote-1', 'webp', 'if-unbound'] : ['remote-1']
        expect(bindViewMock.mock.calls).toEqual(unconfirmed ? [fallback] : [])
        if (scenario === 'delayed') {
          for (const width of [590, 530]) {
            surface.getBoundingClientRect = () => new DOMRect(0, 0, width, 420)
            await views.renderTab(tab.key)
          }
        }
        if (scenario === 'error') views.failInitialStackFrame('remote-1')
        if (scenario === 'palette') viewerTabs.value[0].layoutSlots![0].pseudocolorPreset = 'rainbow'
        if (scenario === 'timeout') {
          await vi.advanceTimersByTimeAsync(30_000)
          expect(bindViewMock).toHaveBeenCalledExactlyOnceWith('remote-1')
        }
        const live = scenario === 'delayed' || unconfirmed
        expect(await drop()).toBe(true)
        expect(sizes).toEqual(live ? ['remote-1'] : ['remote-1', 'remote-2'])
        const viewId = 'remote-' + created
        if (scenario === 'palette') expect(emitViewOperationWithAckMock).toHaveBeenCalledWith(expect.objectContaining({
          viewId, pseudocolorPreset: 'rainbow'
        }))
        views.updateTabImage(tab.key, { viewId }, new Uint8Array([1]), {}, 'blob:encoded')
        if (scenario === 'delayed') {
          await vi.waitFor(() => expect(widths).toEqual([640, 530]))
          expect(bindViewMock).not.toHaveBeenCalled()
        }
        expect(await drop()).toBe(true)
        expect(viewerTabs.value[0].layoutSlots![0].imageSrc).toBe('blob:encoded')
        expect(created).toBe(live ? 1 : 2)
        bindViewMock.mockClear()
        await vi.advanceTimersByTimeAsync(30_000)
        expect(bindViewMock).not.toHaveBeenCalled()
        expect(requestInitialStackFrameMock).not.toHaveBeenCalled()
      } finally {
        views.closeTab(tab.key)
        stage.remove()
        vi.useRealTimers()
      }
    })

  it.each(['binding', 'superseded', 'failure', 'unknown failure', 'palette'])(
    'reselects a blank layout slot during %s', async scenario => {
      vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(true)
      const tab = createAnnotatedLayoutTab()
      const series = createSeriesItem('new-ct'), other = createSeriesItem('other')
      const stage = document.createElement('div')
      stage.appendChild(createSingleViewportStage()).dataset.viewportKey = 'slot-1-2'
      document.body.appendChild(stage)
      const { views, viewerTabs, activeViewportKey } = createLifecycleHarness(
        [tab], tab.key, [series, other], series.seriesId, stage)
      const drop = { tabKey: tab.key, slotId: 'slot-1-2', series, activateSlot: false }
      activeViewportKey.value = 'slot-1-1'
      const sizes: string[] = []
      let created = 0
      let resume: (() => void) | undefined
      if (scenario === 'binding') {
        bindViewSilentlyWithAckMock.mockImplementationOnce(() => new Promise(resolve => { resume = () => resolve(true) }))
      }
      postApiMock.mockImplementation((name, body) => {
        if (name === 'CreateViewApiV1ViewCreatePost') {
          if (body.seriesId === other.seriesId) {
            return new Promise(resolve => { resume = () => resolve({ viewId: 'other' }) })
          }
          return { viewId: 'new-' + ++created }
        }
        if (name === 'SetViewSizeApiV1ViewSetSizePost') sizes.push(body.viewId)
        return {}
      })
      try {
        let earlier = views.setLayoutSlotSeries(drop)
        if (scenario !== 'binding') await earlier
        if (scenario === 'superseded') earlier = views.setLayoutSlotSeries({ ...drop, series: other, activateSlot: true })
        if (scenario === 'failure') views.failInitialStackFrame('new-1')
        if (scenario === 'unknown failure') views.failInitialStackFrame()
        if (scenario === 'palette') viewerTabs.value[0].layoutSlots![1].pseudocolorPreset = 'rainbow'
        const pending = scenario === 'binding' || scenario === 'superseded'
        if (pending) await vi.waitFor(() => expect(resume).toBeDefined())
        const repeated = views.setLayoutSlotSeries(drop)
        resume?.()
        expect(await repeated).toBe(true)
        if (pending) expect(await earlier).toBe(false)
        expect(created).toBe(pending ? 1 : 2)
        expect(sizes).toEqual(pending ? ['new-1'] : ['new-1', 'new-2'])
        for (const [name, body] of postApiMock.mock.calls) {
          if (name === 'SetViewSizeApiV1ViewSetSizePost') expect(body).not.toHaveProperty('preserveRelativeZoom')
        }
        expect(activeViewportKey.value).toBe('slot-1-1')
        const slot = viewerTabs.value[0].layoutSlots![1]
        expect(slot.viewId).toBe('new-' + created)
        if (scenario === 'palette') expect(slot.pseudocolorPreset).toBe('rainbow')
        if (scenario === 'superseded') {
          await vi.waitFor(() => expect(postApiMock).toHaveBeenCalledWith('CloseViewApiV1ViewClosePost', { viewId: 'other' }))
        }
      } finally {
        resume?.()
        views.closeTab(tab.key)
        stage.remove()
      }
    })

  it('sizes a late layout slot only when its own tab is active again', async () => {
    vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(true)
    const tab = createPetLayoutTab()
    const other = { ...createPetLayoutTab(), key: 'other', layoutSlots: [] }
    const series = createSeriesItem('replacement')
    const stage = document.createElement('div')
    const surface = stage.appendChild(createSingleViewportStage(910))
    document.body.appendChild(stage)
    const { views, viewerTabs } = createLifecycleHarness([tab, other], tab.key, [series], series.seriesId, stage)
    const sizes: number[] = []
    let finish!: (value: { viewId: string }) => void
    postApiMock.mockImplementation((operation, body) => {
      if (operation === 'CreateViewApiV1ViewCreatePost') return new Promise(resolve => { finish = resolve })
      if (operation === 'SetViewSizeApiV1ViewSetSizePost') sizes.push(body.size.width)
      return {}
    })
    try {
      const opening = views.setLayoutSlotSeries({ tabKey: tab.key, slotId: 'single', series })
      await vi.waitFor(() => expect(finish).toBeDefined())
      views.activateTab(other.key)
      finish({ viewId: 'late' })
      await opening
      // A request queued just before switching tabs can run on the next animation frame.
      await views.renderTab(tab.key)
      expect(sizes).toEqual([])
      surface.getBoundingClientRect = () => new DOMRect(0, 0, 570, 420)
      views.activateTab(tab.key)
      await views.renderTab(tab.key)
      expect(sizes).toEqual([570])
      expect(bindInitialViewWithAckMock).toHaveBeenCalledExactlyOnceWith('late', expect.any(Function))
      views.updateTabImage(tab.key, { viewId: 'late' }, new Uint8Array(), {}, 'slice:late:1')
      expect(viewerTabs.value[0].layoutSlots![0].imageSrc).toBe('slice:late:1')
    } finally {
      views.closeTab(tab.key)
      stage.remove()
    }
  })

  it('shares the first size when another slot opens before layout pixels arrive', async () => {
    vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(true)
    const resize = vi.spyOn(sliceRuntime, 'resizeSliceViewport')
    const tab = createAnnotatedLayoutTab()
    const first = createSeriesItem('first'), second = createSeriesItem('second')
    const stage = document.createElement('div')
    const left = stage.appendChild(createSingleViewportStage())
    left.dataset.viewportKey = 'slot-1-1'
    stage.appendChild(createSingleViewportStage()).dataset.viewportKey = 'slot-1-2'
    document.body.appendChild(stage)
    const { views } = createLifecycleHarness([tab], tab.key, [first, second], first.seriesId, stage)
    const sizes: string[] = []
    postApiMock.mockImplementation((operation, body) => {
      if (operation === 'CreateViewApiV1ViewCreatePost') return { viewId: body.seriesId }
      if (operation === 'SetViewSizeApiV1ViewSetSizePost') sizes.push(body.viewId)
      return {}
    })
    try {
      await views.setLayoutSlotSeries({ tabKey: tab.key, slotId: 'slot-1-1', series: first })
      left.getBoundingClientRect = () => new DOMRect(0, 0, 530, 420)
      await views.setLayoutSlotSeries({ tabKey: tab.key, slotId: 'slot-1-2', series: second })
      expect(sizes.filter(id => id === 'first' || id === 'second')).toEqual(['first', 'second'])
      views.updateTabImage(tab.key, { viewId: 'first' }, new Uint8Array(), {}, 'slice:first:1')
      expect(resize).toHaveBeenCalledWith('first', 530, 420)
    } finally {
      views.closeTab(tab.key)
      stage.remove()
    }
  })

  it.each([true, false])('recovers only the blank remote Compare pane (conditional bind %s)', async supported => {
    vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(false)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const stage = document.createElement('div')
    for (const key of ['compare-a', 'compare-b']) stage.appendChild(createSingleViewportStage()).dataset.viewportKey = key
    document.body.appendChild(stage)
    const series = [createSeriesItem('source'), createSeriesItem('target')]
    const { views, activeTabKey, viewerTabs } = createLifecycleHarness([], '', series, 'source', stage)
    const sizes: string[] = []
    postApiMock.mockImplementation((name, body) => {
      if (name === 'CreateViewApiV1ViewCreatePost') return { viewId: body.seriesId }
      if (name === 'SetViewSizeApiV1ViewSetSizePost') sizes.push(body.viewId)
      return supported ? { supportsConditionalBind: true } : {}
    })
    bindViewSilentlyWithAckMock.mockResolvedValueOnce(false).mockResolvedValueOnce(false)
    try {
      await views.openSeriesCompare('source', 'target')
      expect(sizes.sort()).toEqual(['source', 'target'])
      for (const id of sizes) {
        expect(bindViewMock).toHaveBeenCalledWith(...(supported ? [id, 'webp', 'if-unbound'] : [id]))
      }
      expect(bindViewMock).toHaveBeenCalledTimes(2)
      bindViewMock.mockClear()
      views.updateTabImage(activeTabKey.value, { viewId: 'target' }, new Uint8Array([1]), {}, 'blob:target')
      await vi.advanceTimersByTimeAsync(15_000)
      expect(bindViewMock).toHaveBeenCalledExactlyOnceWith('source')
      views.updateTabImage(activeTabKey.value, { viewId: 'source' }, new Uint8Array([1]), {}, 'blob:source')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(bindViewMock).toHaveBeenCalledOnce()
      expect(viewerTabs.value[0].compareImages).toEqual({ 'compare-a': 'blob:source', 'compare-b': 'blob:target' })
      expect(requestInitialStackFrameMock).not.toHaveBeenCalled()
    } finally {
      views.closeTab(activeTabKey.value)
      stage.remove()
      vi.useRealTimers()
    }
  })

  function startStack(clientSlices = true, conditional = false) {
    vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(clientSlices)
    const stage = createSingleViewportStage()
    const { activeTabKey, views } = createLifecycleHarness([], '', [createSeriesItem()], 'ct-series', stage)
    const sizes: number[] = []
    postApiMock.mockImplementation(async (operation, body) => {
      if (operation === 'CreateViewApiV1ViewCreatePost') return { viewId: 'stack' }
      if (operation === 'SetViewSizeApiV1ViewSetSizePost') sizes.push(body.size.width)
      return conditional ? { supportsConditionalBind: true } : {}
    })
    const resize = (width: number, force = false) => {
      stage.getBoundingClientRect = () => new DOMRect(0, 0, width, 420)
      return views.renderTab(activeTabKey.value, force)
    }
    const open = () => views.openSeriesView('ct-series', 'Stack')
    return { stage, views, activeTabKey, sizes, resize, open }
  }

  it.each([
    ['Stack', 'before'], ['Stack', 'after'], ['PET', 'before'], ['PET', 'after']
  ] as const)('shares one %s resize when a second open runs %s palette confirmation', async (viewType, timing) => {
    vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(true)
    const stage = createSingleViewportStage()
    const pet = viewType === 'PET'
    const series = { ...createSeriesItem('single'), modality: pet ? 'PT' : 'CT' } as FolderSeriesItem
    const { activeTabKey, views } = createLifecycleHarness([], '', [series], series.seriesId, stage)
    const preferences = useUiPreferences()
    const palette = pet ? preferences.defaultPetPseudocolorKey : preferences.defaultCtPseudocolorKey
    const initial = palette.value
    palette.value = 'rainbow'
    const sizes: number[] = []
    postApiMock.mockImplementation(async (operation, body) => {
      if (operation === 'CreateViewApiV1ViewCreatePost') return { viewId: 'one' }
      if (operation === 'SetViewSizeApiV1ViewSetSizePost') sizes.push(body.size.width)
      return {}
    })
    let finish!: (ok: boolean) => void
    emitViewOperationWithAckMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    vi.useFakeTimers()
    try {
      const opening = views.openSeriesView(series.seriesId, viewType)
      await vi.advanceTimersByTimeAsync(50)
      expect(finish).toBeDefined()
      const second = views.openSeriesView(series.seriesId, viewType)
      // The second open may still be queued in requestAnimationFrame when
      // the first HTTP size completes. No actual pixels have arrived yet.
      await vi.advanceTimersByTimeAsync(timing === 'before' ? 100 : 0)
      expect(sizes).toEqual([])
      finish(true)
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(100)
      await Promise.all([opening, second])
      expect(sizes).toEqual([640])
      const resizeRequest = postApiMock.mock.calls.find(([name]) => name === 'SetViewSizeApiV1ViewSetSizePost')?.[1]
      expect(resizeRequest?.preserveRelativeZoom).toBe(pet ? undefined : true)
      expect(emitViewOperationWithAckMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        viewId: 'one', opType: pet ? 'petConfig' : 'pseudocolor', pseudocolorPreset: 'rainbow', sliceProtocol: 'slice-v1'
      }))
      const resize = vi.spyOn(sliceRuntime, 'resizeSliceViewport')
      stage.getBoundingClientRect = () => new DOMRect(0, 0, 555, 420)
      const resized = views.renderTab(activeTabKey.value)
      await vi.advanceTimersByTimeAsync(100)
      await resized
      expect(sizes).toEqual([640])
      views.updateTabImage(activeTabKey.value, { viewId: 'one' }, new Uint8Array(), {}, 'slice:one:first')
      expect(resize).toHaveBeenCalledExactlyOnceWith('one', 555, 420)
      await vi.advanceTimersByTimeAsync(17_000)
      expect(bindViewMock).not.toHaveBeenCalled()
    } finally {
      finish?.(true)
      views.closeTab(activeTabKey.value)
      palette.value = initial
      vi.useRealTimers()
      stage.remove()
    }
  })

  it.each(['Stack', 'PET'] as const)('keeps the initial %s palette on the encoded transport in remote mode', async type => {
    vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(false)
    const stage = createSingleViewportStage()
    const series = { ...createSeriesItem('single'), modality: type === 'PET' ? 'PT' : 'CT' } as FolderSeriesItem
    const { activeTabKey, views } = createLifecycleHarness([], '', [series], series.seriesId, stage)
    const preferences = useUiPreferences()
    const palette = type === 'PET' ? preferences.defaultPetPseudocolorKey : preferences.defaultCtPseudocolorKey
    const initial = palette.value
    palette.value = 'rainbow'
    postApiMock.mockResolvedValueOnce({ viewId: 'one' }).mockResolvedValue({})
    try {
      await views.openSeriesView(series.seriesId, type)
      await views.openSeriesView(series.seriesId, type)
      expect(postApiMock.mock.calls.filter(([name]) => name === 'SetViewSizeApiV1ViewSetSizePost')).toHaveLength(1)
      expect(emitViewOperationWithAckMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        viewId: 'one', pseudocolorPreset: 'rainbow'
      }))
      expect(emitViewOperationWithAckMock.mock.calls[0][0]).not.toHaveProperty('sliceProtocol')
      expect(requestInitialStackFrameMock).not.toHaveBeenCalled()
    } finally {
      views.closeTab(activeTabKey.value)
      palette.value = initial
      stage.remove()
    }
  })

  it.each([true, false])('sizes once after a silent timeout on a capable connection (first frame arrives: %s)', async delivered => {
    const { stage, views, activeTabKey, sizes, open } = startStack(true, true)
    conditionalFirstFrame.mockReturnValue(true)
    bindViewSilentlyWithAckMock.mockResolvedValueOnce(false)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await open()
      expect(sizes).toEqual([640])
      expect(requestInitialStackFrameMock).not.toHaveBeenCalled()
      expect(bindViewMock).toHaveBeenCalledExactlyOnceWith('stack', 'webp', 'if-unbound')
      if (delivered) {
        views.updateTabImage(activeTabKey.value, { viewId: 'stack' }, new Uint8Array(), {}, 'slice:stack:first')
      }
      await vi.advanceTimersByTimeAsync(14_999)
      expect(bindViewMock).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(30_001)
      expect(bindViewMock).toHaveBeenCalledTimes(delivered ? 1 : 2)
      if (!delivered) expect(bindViewMock).toHaveBeenLastCalledWith('stack')
      expect(sizes).toEqual([640])
    } finally {
      vi.useRealTimers()
      stage.remove()
    }
  })

  it('uses one socket resize for an unconfirmed numeric Stack instead of requesting two renders', async () => {
    const { stage, views, activeTabKey, sizes, resize, open } = startStack()
    const localSize = vi.spyOn(sliceRuntime, 'resizeSliceViewport')
    bindViewSilentlyWithAckMock.mockResolvedValueOnce(false)
    requestInitialStackFrameMock.mockResolvedValueOnce(true)
    try {
      await open()
      expect(requestInitialStackFrameMock).toHaveBeenCalledExactlyOnceWith('stack', { width: 640, height: 420 }, expect.any(Function))
      await resize(550)
      expect(sizes).toEqual([])
      expect(bindViewMock).not.toHaveBeenCalled()
      views.updateTabImage(activeTabKey.value, { viewId: 'stack' }, new Uint8Array(), {}, 'slice:stack:first')
      expect(localSize).toHaveBeenCalledExactlyOnceWith('stack', 550, 420)
    } finally {
      stage.remove()
    }
  })

  it.each(['closed', 'painted', 'missing'])('guards HTTP recovery if the socket resize ACK is lost (%s)', async state => {
    const { stage, views, activeTabKey, sizes, open } = startStack()
    let finish!: (value: boolean) => void
    bindViewSilentlyWithAckMock.mockResolvedValueOnce(false)
    requestInitialStackFrameMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const opening = open()
      await vi.waitFor(() => expect(finish).toBeDefined())
      if (state === 'closed') views.closeTab(activeTabKey.value)
      if (state === 'painted') {
        views.updateTabImage(activeTabKey.value, { viewId: 'stack' }, new Uint8Array(), {}, 'slice:stack:first')
      }
      finish(false)
      await opening
      expect(sizes).toEqual(state === 'missing' ? [640] : [])
      expect(bindViewMock).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(7600)
      expect(bindViewMock).toHaveBeenCalledTimes(state === 'missing' ? 1 : 0)
    } finally {
      finish?.(false)
      vi.useRealTimers()
      stage.remove()
    }
  })

  it('keeps only the latest local dimensions after HTTP success and a reconnect', async () => {
    const { stage, views, activeTabKey, sizes, resize, open } = startStack()
    const localSize = vi.spyOn(sliceRuntime, 'resizeSliceViewport')
    try {
      await open()
      await resize(570)
      expect(sizes).toEqual([640])
      expect(bindViewMock).not.toHaveBeenCalled()
      views.rebindOpenViews()
      await resize(555)
      expect(bindViewMock).toHaveBeenCalledExactlyOnceWith('stack', 'webp', 'always', expect.any(Function))
      expect(sizes).toEqual([640])
      views.updateTabImage(activeTabKey.value, { viewId: 'stack' }, new Uint8Array(), {}, 'slice:stack:first')
      expect(localSize).toHaveBeenCalledExactlyOnceWith('stack', 555, 420)
    } finally {
      stage.remove()
    }
  })

  it('keeps absolute sizing for both panes of a comparison', async () => {
    vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(false)
    const tab: ViewerTabItem = {
      ...createStackTab(), viewType: 'CompareStack', viewId: '',
      compareViewIds: { 'compare-a': 'first', 'compare-b': 'second' }
    }
    const stage = document.createElement('div')
    for (const key of ['compare-a', 'compare-b']) {
      const pane = createSingleViewportStage()
      pane.dataset.viewportKey = key
      stage.appendChild(pane)
    }
    document.body.appendChild(stage)
    const { views } = createLifecycleHarness([tab], tab.key, [createSeriesItem()], tab.seriesId, stage)
    try {
      postApiMock.mockResolvedValue({})
      await views.renderTab(tab.key, true)
      const requests = postApiMock.mock.calls.filter(([name]) => name === 'SetViewSizeApiV1ViewSetSizePost')
      expect(requests.map(([, payload]) => payload.viewId).sort()).toEqual(['first', 'second'])
      for (const [, payload] of requests) expect(payload).not.toHaveProperty('preserveRelativeZoom')
    } finally {
      stage.remove()
    }
  })

  it.each([true, false])('requests only the final deferred size for encoded pixels (numeric %s)', async clientSlices => {
    const { stage, views, activeTabKey, sizes, resize, open } = startStack(clientSlices)
    try {
      await open()
      await resize(570)
      await resize(550)
      expect(sizes).toEqual([640])
      views.updateTabImage(activeTabKey.value, { viewId: 'stack' }, new Uint8Array([1]), {}, 'blob:first')
      await vi.waitFor(() => expect(sizes).toEqual([640, 550]))
      expect(postApiMock).toHaveBeenCalledWith('SetViewSizeApiV1ViewSetSizePost', expect.objectContaining({
        viewId: 'stack', size: { width: 550, height: 420 }, preserveRelativeZoom: true
      }))
      expect(bindViewMock).not.toHaveBeenCalled()
      expect(bindViewSilentlyWithAckMock).toHaveBeenCalledTimes(1)
    } finally {
      stage.remove()
    }
  })

  it.each([true, false])('coalesces an open while HTTP-sized pixels are pending and permits reopening after failure (numeric %s)', async clientSlices => {
    const { stage, views, activeTabKey, sizes, open } = startStack(clientSlices)
    try {
      await open()
      await open()
      expect(sizes).toEqual([640])
      expect(bindViewSilentlyWithAckMock).toHaveBeenCalledOnce()
      views.failInitialStackFrame('stack')
      await open()
      expect(sizes).toEqual([640, 640])
      expect(bindViewSilentlyWithAckMock).toHaveBeenCalledTimes(2)
    } finally {
      views.closeTab(activeTabKey.value)
      stage.remove()
    }
  })

  it.each(['before size acceptance', 'after size acceptance'] as const)(
    'retains one lost remote frame retry when reconnect shares the opening %s', async when => {
      const { stage, views, activeTabKey, sizes, open } = startStack(false, true)
      const early = when === 'before size acceptance'
      let acceptSize: (() => void) | undefined
      postApiMock.mockImplementation(async (operation, body) => {
        if (operation === 'CreateViewApiV1ViewCreatePost') return { viewId: 'stack' }
        if (operation === 'SetViewSizeApiV1ViewSetSizePost') {
          sizes.push(body.size.width)
          if (early) await new Promise<void>(resolve => { acceptSize = resolve })
        }
        return { supportsConditionalBind: true }
      })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const opening = open()
        if (early) await vi.waitFor(() => expect(acceptSize).toBeDefined())
        else await opening
        views.rebindOpenViews()
        if (early) {
          expect(bindViewMock).toHaveBeenCalledExactlyOnceWith('stack', 'webp', 'share-initial')
          acceptSize!()
          await opening
        } else {
          expect(bindViewMock).toHaveBeenCalledExactlyOnceWith('stack', 'webp', 'always', expect.any(Function))
          bindViewMock.mock.calls[0][3]()
        }
        await vi.advanceTimersByTimeAsync(14_999)
        expect(bindViewMock).toHaveBeenCalledTimes(1)
        await vi.advanceTimersByTimeAsync(30_001)
        expect(bindViewMock).toHaveBeenCalledTimes(2)
        expect(bindViewMock).toHaveBeenLastCalledWith('stack')
        expect(sizes).toEqual([640])
      } finally {
        acceptSize?.()
        views.closeTab(activeTabKey.value)
        vi.useRealTimers()
        stage.remove()
      }
    })

  it.each(['lost', 'reconnect'])('recovers a blank remote Stack once during %s and releases a failed transfer', async reason => {
    const { stage, views, activeTabKey, sizes, open } = startStack(false)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await open()
      if (reason === 'reconnect') views.rebindOpenViews()
      await open()
      expect(sizes).toEqual([640])
      await vi.advanceTimersByTimeAsync(30_000)
      expect(bindViewMock).toHaveBeenCalledOnce()
      await open()
      expect(sizes).toEqual([640, 640])
      views.updateTabImage(activeTabKey.value, { viewId: 'stack' }, new Uint8Array([1]), {}, 'blob:retry')
      await open()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(sizes).toEqual([640, 640])
      expect(bindViewMock).toHaveBeenCalledOnce()
      expect(requestInitialStackFrameMock).not.toHaveBeenCalled()
    } finally {
      views.closeTab(activeTabKey.value)
      stage.remove()
      vi.useRealTimers()
    }
  })

  it('permits an explicit retry and a same-size retry after a render error', async () => {
    const { stage, views, sizes, resize, open } = startStack()
    try {
      await open()
      await resize(570, true)
      expect(sizes).toEqual([640, 570])
      views.failInitialStackFrame('stack')
      await resize(570)
      expect(sizes).toEqual([640, 570, 570])
    } finally {
      stage.remove()
    }
  })

  it('cancels a deferred resize when the layout returns to the initial width', async () => {
    const { stage, views, activeTabKey, sizes, resize, open } = startStack()
    try {
      await open()
      await resize(570)
      await resize(640)
      views.updateTabImage(activeTabKey.value, { viewId: 'stack' }, new Uint8Array([1]), {}, 'blob:first')
      await resize(640)
      expect(sizes).toEqual([640])
      await resize(600)
      expect(sizes).toEqual([640, 600])
    } finally {
      stage.remove()
    }
  })

  it('does not replay a stale deferred width after a switch to remote transport', async () => {
    const { stage, views, activeTabKey, sizes, resize, open } = startStack()
    try {
      await open()
      await resize(570)
      vi.mocked(imagingModeController.isClientSliceModeActive).mockReturnValue(false)
      await resize(640)
      views.updateTabImage(activeTabKey.value, { viewId: 'stack' }, new Uint8Array([1]), {}, 'blob:remote')
      await resize(640)
      expect(sizes).toEqual([640])
      await resize(600)
      expect(sizes).toEqual([640, 600])
    } finally {
      stage.remove()
    }
  })

  it('isolates the new owner when a view ID is reused during a pending resize', async () => {
    const { stage, views, activeTabKey, sizes, resize, open } = startStack()
    let finish!: () => void
    bindViewSilentlyWithAckMock.mockResolvedValueOnce(false)
    postApiMock.mockResolvedValueOnce({ viewId: 'stack' })
      .mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    try {
      const old = open()
      await vi.waitFor(() => expect(finish).toBeDefined())
      views.closeTab(activeTabKey.value)
      const reopened = open()
      await vi.waitFor(() => expect(sizes).toEqual([640]))
      finish()
      await Promise.all([old, reopened])
      await resize(570)
      expect(sizes).toEqual([640])
      expect(bindViewMock).not.toHaveBeenCalled()
    } finally {
      finish?.()
      stage.remove()
    }
  })

  it('keeps a pending ACK from submitting sizes or rebinding after close', async () => {
    const { stage, views, activeTabKey, sizes, open } = startStack()
    let finish!: (bound: boolean) => void
    bindViewSilentlyWithAckMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    try {
      const opening = open()
      await vi.waitFor(() => expect(finish).toBeDefined())
      const [, current] = bindInitialViewWithAckMock.mock.calls[0]
      expect(current()).toBe(true)
      views.closeTab(activeTabKey.value)
      expect(current()).toBe(false)
      finish(true)
      await opening
      expect(sizes).toEqual([])
      views.rebindOpenViews()
      expect(bindViewMock).not.toHaveBeenCalled()
    } finally {
      stage.remove()
    }
  })
})

describe('useViewerWorkspaceViews tab lifecycle', () => {
  it('protects upload view groups across background tabs but skips synthetic views and a withdrawn empty slot', () => {
    const [a,b,one,two,three,four] = Array.from({length:6},(_,i) => '00000000-0000-4000-9000-' + String(i).padStart(12,'0'))
    const tab = { ...createStackTab(), seriesId:a, viewId:one }
    const compare: ViewerTabItem = { ...tab, key:'compare', viewType:'CompareStack', viewId:'local-only',
      compareSeriesIds:{'compare-a':a, 'compare-b':b}, compareViewIds:{'compare-a':two,'compare-b':three} }
    const layout = createAnnotatedLayoutTab()
    layout.seriesId=a
    Object.assign(layout.layoutSlots![0], {seriesId:a,viewId:four})
    Object.assign(layout.layoutSlots![1], {seriesId:b,viewId:one,imageSrc:'',changedSourceViewId:one})
    const {views,viewerTabs} = createLifecycleHarness([tab,compare,layout],tab.key)
    const expected = { seriesIds:[a,b], viewIds:[two,three], hasLocalEdits:false }
    expect(views.getUploadViewGroups()).toEqual([expected])
    viewerTabs.value[2].layoutSlots![1].imageSrc='blob:shown'
    expect(views.getUploadViewGroups()).toEqual([expected,{seriesIds:[a,b],viewIds:[four,one],hasLocalEdits:false}])
    viewerTabs.value[2].layoutSlots![1].imageSrc=''
    viewerTabs.value[2].layoutSlots![1].changedSourceViewId=undefined
    expect(views.getUploadViewGroups()).toHaveLength(2)
    views.closeTab('compare')
    expect(views.getUploadViewGroups()).toHaveLength(1)
  })

  it.each([640, 0])('starts the first remote Stack resize immediately only for a ready surface (width %i)', async width => {
    const mode = vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(false)
    const stage = createSingleViewportStage(width, 420)
    const queued: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => queued.push(callback))
    const { activeTabKey, views } = createLifecycleHarness([], '', [createSeriesItem()], 'ct-series', stage)
    const sizes: number[] = []
    postApiMock.mockImplementation(async (operation, request) => {
      if (operation === 'CreateViewApiV1ViewCreatePost') return { viewId: 'ready-stack' }
      if (operation === 'SetViewSizeApiV1ViewSetSizePost') sizes.push(request.size.width)
      return {}
    })
    try {
      const opening = views.openSeriesView('ct-series', 'Stack')
      await vi.waitFor(() => expect(queued.length + sizes.length).toBeGreaterThan(0))
      expect(sizes).toEqual(width ? [640] : [])
      if (!width) {
        stage.getBoundingClientRect = () => new DOMRect(0, 0, 640, 420)
        queued.shift()!(0)
      }
      await opening
      expect(sizes).toEqual([640])
      views.updateTabImage(activeTabKey.value, { viewId: 'ready-stack' }, new Uint8Array([1]), {}, 'blob:first')
      stage.getBoundingClientRect = () => new DOMRect(0, 0, 900, 420)
      const resize = views.renderTab(activeTabKey.value)
      expect(queued).toHaveLength(1)
      queued.shift()!(1)
      await resize
      expect(sizes).toEqual([640, 900])
    } finally {
      mode.mockRestore()
      stage.remove()
    }
  })

  it.each([true, false])('relies on resize only when the initial remote Stack subscription succeeded (%s)', async ack => {
    const mode = vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(false)
    const stage = createSingleViewportStage()
    const { activeTabKey, views } = createLifecycleHarness([], '', [createSeriesItem()], 'ct-series', stage)
    postApiMock.mockImplementation(async operation =>
      operation === 'CreateViewApiV1ViewCreatePost' ? { viewId: 'initial-stack' } : {})
    bindViewSilentlyWithAckMock.mockResolvedValueOnce(ack)
    try {
      await views.openSeriesView('ct-series', 'Stack')
      expect(bindViewSilentlyWithAckMock).toHaveBeenCalledExactlyOnceWith('initial-stack')
      expect(requestInitialStackFrameMock).not.toHaveBeenCalled()
      expect(postApiMock.mock.calls.filter(([name]) => name === 'SetViewSizeApiV1ViewSetSizePost')).toHaveLength(1)
      expect(bindViewMock.mock.calls).toEqual(ack ? [] : [['initial-stack']])
      views.updateTabImage(activeTabKey.value, { viewId: 'initial-stack' }, new Uint8Array([1]), {}, 'blob:first')
      views.rebindOpenViews()
      expect(bindViewMock).toHaveBeenLastCalledWith('initial-stack')
      expect(bindViewMock).toHaveBeenCalledTimes(ack ? 1 : 2)
    } finally {
      mode.mockRestore()
      stage.remove()
    }
  })

  it('requests a fallback render only for the unconfirmed MPR pane', async () => {
    const stage = createMprViewportStage()
    const { views } = createLifecycleHarness([], '', [createSeriesItem()], 'ct-series', stage)
    const created = ['ax', 'cor', 'sag']
    postApiMock.mockImplementation(async operation =>
      operation === 'CreateViewApiV1ViewCreatePost' ? { viewId: created.shift() } : {})
    bindViewSilentlyWithAckMock.mockImplementation(async id => id !== 'cor')
    try {
      await views.openSeriesView('ct-series', 'MPR')
      expect(postApiMock.mock.calls.filter(([name]) => name === 'SetViewSizeApiV1ViewSetSizePost')).toHaveLength(3)
      expect(bindViewMock).toHaveBeenCalledExactlyOnceWith('cor')
    } finally {
      stage.remove()
    }
  })

  it('does not request a fallback for a tab closed while its first resize was in flight', async () => {
    const stage = createSingleViewportStage()
    const { activeTabKey, views } = createLifecycleHarness([], '', [createSeriesItem()], 'ct-series', stage)
    let completeResize: (() => void) | undefined
    postApiMock.mockImplementation(async operation => {
      if (operation === 'CreateViewApiV1ViewCreatePost') return { viewId: 'closed-stack' }
      if (operation === 'SetViewSizeApiV1ViewSetSizePost') {
        return new Promise<void>(resolve => { completeResize = resolve })
      }
      return {}
    })
    bindViewSilentlyWithAckMock.mockResolvedValueOnce(false)
    try {
      const opening = views.openSeriesView('ct-series', 'Stack')
      await vi.waitFor(() => expect(completeResize).toBeDefined())
      views.closeTab(activeTabKey.value)
      completeResize!()
      await opening
      expect(bindViewMock).not.toHaveBeenCalled()
    } finally {
      stage.remove()
    }
  })

  it('releases every fusion pane and its displayed images when the tab closes', async () => {
    let sequence = 0
    const revoke = vi.fn()
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:fusion-' + ++sequence, revokeObjectURL: revoke })
    const tab = createFusionTab()
    const panes = tab.fusionViewIds!
    Object.assign(panes, {
      [FUSION_CT_AXIAL_PANE_KEY]: 'ct-view',
      [FUSION_PET_AXIAL_PANE_KEY]: 'pet-view',
      [FUSION_PET_CORONAL_MIP_PANE_KEY]: 'mip-view'
    })
    const { views } = createLifecycleHarness([tab], tab.key)
    views.updateTabImage(tab.key, { viewId: 'overlay-view', imageFormat: 'webp', fusionInfo: createFusionInfo(2) }, new Uint8Array([1]))
    views.closeTab(tab.key)
    await vi.waitFor(() => expect(postApiMock.mock.calls.filter(([name]) => name === 'CloseViewApiV1ViewClosePost')
      .map(([, request]) => request.viewId).sort()).toEqual(['ct-view', 'mip-view', 'overlay-view', 'pet-view']))
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:fusion-1')
  })

  it('rebinds the active 4D phase once when its view is also present in the phase cache', () => {
    const tab = createMprTab()
    tab.viewType = '4D'
    tab.fourDPhaseViewIds = { '0': tab.viewportViewIds! }
    const { views } = createLifecycleHarness([tab], tab.key)
    views.rebindOpenViews()
    expect(bindViewMock).toHaveBeenCalledExactlyOnceWith('mpr-ax-view')
  })

  function startPendingFusion() {
    const source = { ...createStackTab(), key: 'previous', seriesId: 'previous' }
    const ct = createSeriesItem('ct'), pet = { ...createSeriesItem('pet'), modality: 'PT' }
    const setup = createLifecycleHarness(
      [source, { ...createStackTab(), key: 'other', viewId: 'other-view' }], source.key,
      [createSeriesItem('previous'), ct, pet, { ...pet, seriesId: 'second' }]
    )
    const jobs: Array<(failure?: unknown) => void> = []
    const closed: string[] = []
    postApiMock.mockImplementation((name, payload) => {
      if (name === 'CreateViewApiV1ViewCreatePost') return new Promise((resolve, reject) => {
        const viewId = 'staged-' + jobs.length
        jobs.push(failure => failure ? reject(failure) : resolve({ viewId }))
      })
      if (name === 'CloseViewApiV1ViewClosePost') closed.push(payload.viewId)
      return {}
    })
    const expectOriginal = () => {
      expect(setup.activeTabKey.value).toBe('previous')
      expect(setup.selectedSeriesId.value).toBe('previous')
      expect(setup.activeViewportKey.value).toBe('single')
      expect(setup.viewerTabs.value.map(tab => tab.key)).toEqual(['previous', 'other'])
      expect(setup.viewerTabs.value[0].imageSrc).toBe('blob:stack')
      expect(setup.isViewLoading.value).toBe(false)
    }
    return { ...setup, jobs, closed, expectOriginal }
  }

  it('keeps the existing image while awaiting fusion authorization and displays a safe rejection', async () => {
    const { views, jobs, closed, message, onBackgroundRenderError, expectOriginal } = startPendingFusion()
    const opening = views.openPetCtFusion('ct', 'pet')
    await vi.waitFor(() => expect(jobs).toHaveLength(4))
    expectOriginal()
    jobs[0]()
    jobs[1]({ response: { status: 422, data: { detail: 'private-issuer-test' } } })
    jobs[2]()
    jobs[3]()
    await opening
    expectOriginal()
    expect(message.value).toMatch(/issuer|签发机构/i)
    expect(message.value).not.toContain('private-issuer-test')
    expect(onBackgroundRenderError).toHaveBeenCalledWith(message.value)
    await vi.waitFor(() => expect(closed.sort()).toEqual(['staged-0', 'staged-2', 'staged-3']))
  })

  it('gives reload instructions for a changed fusion source and retires partial panes', async () => {
    const { views, jobs, closed, message, onBackgroundRenderError, expectOriginal } = startPendingFusion()
    const opening = views.openPetCtFusion('ct', 'pet')
    await vi.waitFor(() => expect(jobs).toHaveLength(4))
    jobs[0]()
    jobs[1]({ response: { status: 409, data: { detail: { code: 'source-changed', path: 'private-test-source' } } } })
    jobs[2]()
    jobs[3]()
    await opening
    expectOriginal()
    expect(message.value).toMatch(/reload|重新加载/i)
    expect(message.value).not.toContain('private-test-source')
    expect(onBackgroundRenderError).toHaveBeenCalledWith(message.value, ['ct', 'pet'])
    await vi.waitFor(() => expect(closed.sort()).toEqual(['staged-0', 'staged-2', 'staged-3']))
  })

  it.each(['switch back', 'replace source', 'dismiss sheet', 'close request'])(
    'does not activate or leak an accepted pair after %s', async action => {
      const { views, jobs, closed, seriesList, onBackgroundRenderError, expectOriginal } = startPendingFusion()
      let requested = true
      const opening = views.openPetCtFusion('ct', 'pet', () => requested)
      await vi.waitFor(() => expect(jobs).toHaveLength(4))
      if (action === 'switch back') {
        views.activateTab('other')
        views.activateTab('previous')
      } else if (action === 'replace source') {
        seriesList.value = seriesList.value.map(series => series.seriesId === 'ct' ? { ...series } : series)
      } else if (action === 'close request') {
        views.closeTab('fusion:ct:pet')
      } else {
        requested = false
      }
      jobs.forEach(done => done())
      await opening
      expectOriginal()
      expect(onBackgroundRenderError).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(closed.sort()).toEqual(['staged-0', 'staged-1', 'staged-2', 'staged-3']))
    }
  )

  it.each(['pet', 'second'])('ignores the previous accepted fusion after a newer %s request failed', async id => {
    const { views, jobs, closed, message, onBackgroundRenderError, expectOriginal } = startPendingFusion()
    const old = views.openPetCtFusion('ct', 'pet')
    await vi.waitFor(() => expect(jobs).toHaveLength(4))
    const fresh = views.openPetCtFusion('ct', id)
    await vi.waitFor(() => expect(jobs).toHaveLength(8))
    jobs.slice(4).forEach(done => done({ response: { status: 422 } }))
    await fresh
    const rejection = message.value
    jobs.slice(0, 4).forEach(done => done())
    await old
    expectOriginal()
    expect(message.value).toBe(rejection)
    expect(onBackgroundRenderError).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(closed).toHaveLength(4))
  })

  it('retires late panes through the original server when the destination changes', async () => {
    const oldBase = getApiBaseURL()
    const owner = getWorkspaceId()
    const release = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', release)
    try {
      const { views, jobs, closed, expectOriginal } = startPendingFusion()
      const opening = views.openPetCtFusion('ct', 'pet')
      await vi.waitFor(() => expect(jobs).toHaveLength(4))
      setApiBaseURL('http://127.0.0.1:27889/api/v1')
      jobs.forEach(done => done())
      await opening
      expectOriginal()
      expect(closed).toEqual([])
      expect(release).toHaveBeenCalledTimes(4)
      for (const index of [0, 1, 2, 3]) {
        expect(release).toHaveBeenCalledWith(oldBase + '/view/close', expect.objectContaining({
          headers: expect.objectContaining({ [WORKSPACE_HEADER]: owner }),
          redirect: 'error',
          body: JSON.stringify({ viewId: 'staged-' + index })
        }))
      }
    } finally {
      setApiBaseURL(oldBase)
    }
  })

  it('reports a source conflict while creating the comparison and releases its healthy peer', async () => {
    const ct = createSeriesItem('ct'), pt = { ...createSeriesItem('pt'), modality: 'PT' }
    const { views, onBackgroundRenderError } = createLifecycleHarness([], '', [ct, pt])
    const closed: string[] = []
    postApiMock.mockImplementation(async (name, payload) => {
      if (name === 'CreateViewApiV1ViewCreatePost') {
        if (payload.seriesId === 'ct') throw { response: { status: 409, data: { detail: { code: 'source-changed' } } } }
        return { viewId: 'healthy' }
      }
      if (name === 'CloseViewApiV1ViewClosePost') closed.push(payload.viewId)
      return {}
    })
    await views.openSeriesCompare('ct', 'pt')
    await vi.waitFor(() => expect(closed).toEqual(['healthy']))
    expect(onBackgroundRenderError).toHaveBeenCalledWith(expect.stringMatching(/reload|重新加载/i), ['ct', 'pt'])
  })

  it.each(['CompareStack', 'PETCTFusion'] as const)('retires the other %s panes after partial creation', async mode => {
    const ct = { ...createSeriesItem(), dataVersion: 'volume::' + 'a'.repeat(64) }
    const pet = { ...createSeriesItem('pet'), modality: 'PT', dataVersion: 'volume::' + 'b'.repeat(64) }
    const { views, viewerTabs } = createLifecycleHarness([], '', [ct, pet])
    const created: string[] = [], closed: string[] = []
    postApiMock.mockImplementation(async (name, payload) => {
      if (name === 'CreateViewApiV1ViewCreatePost') {
        if (payload.viewType === 'PET' || payload.viewType === 'FusionPETAxial') throw new Error('Pane unavailable')
        const viewId = 'view-' + created.length
        created.push(viewId)
        return { viewId }
      }
      if (name === 'CloseViewApiV1ViewClosePost') closed.push(payload.viewId)
      return {}
    })
    if (mode === 'CompareStack') await views.openSeriesCompare(ct.seriesId, pet.seriesId)
    else await views.openPetCtFusion(ct.seriesId, pet.seriesId)
    const requests = postApiMock.mock.calls.filter(([operation]) => operation === 'CreateViewApiV1ViewCreatePost')
    expect(requests).toHaveLength(mode === 'CompareStack' ? 2 : 4)
    for (const [, request] of requests) {
      expect(request.expectedDataVersion).toBe(request.seriesId === ct.seriesId ? ct.dataVersion : pet.dataVersion)
      expect(request.expectedSecondaryDataVersion).toBe(mode === 'CompareStack' ? undefined : pet.dataVersion)
    }
    expect(created).toHaveLength(mode === 'CompareStack' ? 1 : 3)
    await vi.waitFor(() => expect(closed.sort()).toEqual(created.sort()))
    expect(viewerTabs.value).toEqual([])
  })

  it('keeps a reset baseline only within one continuous window domain and source version', () => {
    const tab = createStackTab()
    const { views, viewerTabs } = createLifecycleHarness([tab], tab.key, [createSeriesItem(tab.seriesId)])
    const show = (windowDomain: string | undefined, wl: number, dataVersion = 'a', windowUnit?: string) => {
      views.updateTabImage(tab.key, {
        viewId: tab.viewId, windowDomain, windowLayerUnit: windowUnit, dataVersion, window_info: { ww: 256, wl }
      }, new Uint8Array(), {}, 'slice:stack:1')
      return viewerTabs.value[0].initialWindowInfo
    }
    const initial = show('0', 128)
    expect(show('0', -600)).toBe(initial)
    expect(show('1', 1152)?.wl).toBe(1152)
    expect(show('0', 128)).not.toBe(initial)
    expect(show('0', 50, 'b')?.wl).toBe(50)
    const legacy = show(undefined, 60, 'b', 'HU')
    expect(show(undefined, 75, 'b', 'HU')).toBe(legacy)
    expect(show(undefined, 1152, 'b', 'Bq/ml')?.wl).toBe(1152)
  })

  it.each(['Stack', 'CompareStack', 'Layout'] as const)('rebases a legacy %s only when a new slice also changes the displayed window', type => {
    const tab: ViewerTabItem = { ...createStackTab(), viewType: type }
    if (type === 'Layout') {
      tab.layoutSlots = [{ id:'single', row:0, column:0, rowSpan:1, columnSpan:1, seriesId:tab.seriesId,
        viewType:'Stack', viewId:'stack-view' }]
      tab.viewId = ''
    } else if (type === 'CompareStack') {
      tab.compareViewIds = { 'compare-a': 'stack-view', 'compare-b': 'other-view' }
      tab.viewId = ''
    }
    const { views, viewerTabs } = createLifecycleHarness([tab], tab.key, [createSeriesItem(tab.seriesId)])
    const show = (current: number, wl: number) => {
      views.updateTabImage(tab.key, {
        viewId: 'stack-view', slice_info: { current, total: 3 }, window_info: { ww: 256, wl }
      }, new Uint8Array([1]))
      const active = viewerTabs.value[0]
      return type === 'Layout' ? active.layoutSlots![0].initialWindowInfo
        : type === 'CompareStack' ? active.compareInitialWindowInfos?.['compare-a'] : active.initialWindowInfo
    }
    const initial = show(0, 128)
    expect(initial?.wl).toBe(128)
    expect(show(0, -600)).toBe(initial)
    expect(show(1, -600)).toBe(initial)
    expect(show(2, 1152)?.wl).toBe(1152)
    expect(show(1, 128)).not.toBe(initial)
  })

  it.each(['CT', 'PT'])('isolates layout display settings when replacing PET with another %s series', async modality => {
    const tab = createPetLayoutTab()
    const source = { ...createSeriesItem(tab.seriesId), modality: 'PT' }
    const series = { ...createSeriesItem('replacement'), modality }
    const { views, viewerTabs } = createLifecycleHarness([tab], tab.key, [source, series])
    postApiMock.mockImplementation(name => name === 'CreateViewApiV1ViewCreatePost' ? { viewId: 'new-view' } : {})

    expect(await views.setLayoutSlotSeries({ tabKey: tab.key, slotId: 'single', series, activateSlot: false })).toBe(true)
    const pending = viewerTabs.value[0]
    expect.soft(pending.petInfo).toBeNull()
    expect.soft(pending.petSeriesDisplayPending).toBeNull()
    expect.soft(pending.layoutSlots![0]).toMatchObject({
      seriesId: series.seriesId, viewId: 'new-view', petInfo: null, initialWindowInfo: null, currentWindowInfo: null
    })
    if (modality === 'PT') {
      expect.soft(emitViewOperationWithAckMock.mock.calls.at(-1)?.[0]).toMatchObject({
        opType: 'petConfig', viewId: 'new-view', petUnit: undefined, petWindowMin: undefined, petWindowMax: undefined
      })
    }

    views.updateTabImage(tab.key, {
      viewId: 'new-view', renderIntent: 'pixel-only', window_info: { ww: 480, wl: 40 },
      ...(modality === 'PT' ? { petInfo: { seriesId: series.seriesId } } : {})
    }, new Uint8Array(), {}, 'slice:new-view:1')
    const first = viewerTabs.value[0].layoutSlots![0]
    expect.soft(first.initialWindowInfo).toEqual({ ww: 480, wl: 40 })
    expect(first.currentWindowInfo).toEqual({ ww: 480, wl: 40 })
    if (modality === 'CT') {
      expect.soft(first.windowLabel).toBe('WW 480  WL 40')
      expect(first.petInfo).toBeNull()
    } else {
      expect(first.petInfo).toMatchObject({ seriesId: series.seriesId, petUnit: 'source', petWindowMin: 0, petWindowMax: 1 })
    }
  })

  it('keeps the displayed PET view and settings when it supersedes another layout drop in the same slot', async () => {
    const tab = createPetLayoutTab()
    const source = { ...createSeriesItem(tab.seriesId), modality: 'PT' }
    const series = createSeriesItem()
    const { views, viewerTabs } = createLifecycleHarness([tab], tab.key, [source, series])
    postApiMock.mockImplementation(name => name === 'CreateViewApiV1ViewCreatePost' ? { viewId: 'new-view' } : {})
    const replacing = views.setLayoutSlotSeries({ tabKey: tab.key, slotId: 'single', series })
    expect(await views.setLayoutSlotSeries({ tabKey: tab.key, slotId: 'single', series: source })).toBe(true)
    expect(await replacing).toBe(false)
    expect(viewerTabs.value[0].layoutSlots).toEqual(tab.layoutSlots)
    expect(postApiMock).not.toHaveBeenCalled()
  })

  it('retries a blank PET slot without changing display settings for the active neighbour', async () => {
    const tab = createPetLayoutTab()
    const series = { ...createSeriesItem('retry'), modality: 'PT' }
    tab.layoutSlots!.push({
      id: 'retry', row: 0, column: 1, rowSpan: 1, columnSpan: 1,
      seriesId: series.seriesId, viewType: 'PET', viewId: 'blank-view', imageSrc: ''
    })
    const { views, viewerTabs, activeViewportKey } = createLifecycleHarness([tab], tab.key, [series])
    postApiMock.mockImplementation(name => name === 'CreateViewApiV1ViewCreatePost' ? { viewId: 'new-view' } : {})
    expect(await views.setLayoutSlotSeries({ tabKey: tab.key, slotId: 'retry', series, activateSlot: false })).toBe(true)
    expect(viewerTabs.value[0].layoutSlots![1].viewId).toBe('new-view')
    expect(viewerTabs.value[0].petInfo).toEqual(tab.petInfo)
    expect(viewerTabs.value[0].petSeriesDisplayPending).toEqual(tab.petSeriesDisplayPending)
    expect(activeViewportKey.value).toBe('single')
  })

  it('removes layout drawings only from the replaced view before a pixel-only first frame', async () => {
    const tab = createAnnotatedLayoutTab()
    const source = { ...createSeriesItem(tab.seriesId), modality: 'PT' }
    const series = createSeriesItem('new-ct')
    const { views, viewerTabs, activeViewportKey } = createLifecycleHarness([tab], tab.key, [source, createSeriesItem(), series])
    const drop = { tabKey: tab.key, slotId: 'slot-1-1', series, activateSlot: false }
    activeViewportKey.value = drop.slotId
    postApiMock.mockRejectedValueOnce(new Error('view unavailable'))
    expect(await views.setLayoutSlotSeries(drop)).toBe(false)
    expect(viewerTabs.value[0].viewportAnnotations).toEqual(tab.viewportAnnotations)
    expect(await views.setLayoutSlotSeries({ ...drop, series: source })).toBe(true)
    expect(viewerTabs.value[0].viewportAnnotations).toEqual(tab.viewportAnnotations)

    postApiMock.mockImplementation(name => name === 'CreateViewApiV1ViewCreatePost' ? { viewId: 'new-view' } : {})
    expect(await views.setLayoutSlotSeries(drop)).toBe(true)
    expect.soft(viewerTabs.value[0].viewportAnnotations?.[drop.slotId]).toEqual([])
    views.updateTabImage(tab.key, {
      viewId: 'new-view', renderIntent: 'pixel-only', slice_info: { current: 0, total: 320 }
    }, new Uint8Array(), {}, 'slice:new-view:1')
    expect(viewerTabs.value[0].viewportAnnotations).toEqual({ ...tab.viewportAnnotations, [drop.slotId]: [] })
    expect(viewerTabs.value[0].viewportMeasurements).toEqual({ ...tab.viewportMeasurements, [drop.slotId]: [] })
    expect(viewerTabs.value[0].mtfState).toEqual({ items: [tab.mtfState!.items[1]], selectedMtfId: 'ct-mtf' })
  })

  it('moves layout drawings with the retained view when the second slot becomes the first', async () => {
    const tab = createAnnotatedLayoutTab()
    tab.mtfState!.selectedMtfId = 'pet-mtf'
    const source = { ...createSeriesItem(tab.seriesId), modality: 'PT' }
    const { views, viewerTabs, activeViewportKey } = createLifecycleHarness([tab], tab.key, [source, createSeriesItem()])
    activeViewportKey.value = 'slot-1-2'
    await views.openLayoutView(createUniformLayoutTemplate(1, 1))
    const retained = viewerTabs.value[0]
    expect(retained.layoutSlots![0]).toMatchObject({ id: 'slot-1-1', viewId: 'stack-view' })
    expect.soft(retained.viewportAnnotations).toEqual({ 'slot-1-1': tab.viewportAnnotations!['slot-1-2'] })
    expect.soft(retained.viewportMeasurements).toEqual({ 'slot-1-1': tab.viewportMeasurements!['slot-1-2'] })
    expect(retained.mtfState).toEqual({
      items: [{ ...tab.mtfState!.items[1], viewportKey: 'slot-1-1' }],
      selectedMtfId: null
    })
  })

  it('keeps existing Stack annotations and measurements on transfer to a live layout view', async () => {
    const tab = { ...createStackTab(), imageSrc: 'slice:stack-view:1' }
    const { views, viewerTabs } = createLifecycleHarness([tab], tab.key)
    await views.openLayoutView(createUniformLayoutTemplate(1, 2))
    expect(viewerTabs.value[0].viewportAnnotations?.['slot-1-1']).toEqual(tab.annotations)
    expect(viewerTabs.value[0].viewportMeasurements?.['slot-1-1']).toEqual(tab.measurements)
  })

  it('keeps Compare PET settings on its retained layout view when CT becomes active', async () => {
    const source = createSeriesItem()
    const pet = { ...createSeriesItem('pet-series'), modality: 'PT' }
    const petInfo = createPetLayoutTab().petInfo!
    const tab: ViewerTabItem = {
      ...createStackTab(), viewType: 'CompareStack', viewId: '', imageSrc: '', petInfo,
      compareSeriesIds: { 'compare-a': source.seriesId, 'compare-b': pet.seriesId },
      compareSeriesModalities: { 'compare-a': 'CT', 'compare-b': 'PT' },
      compareViewIds: { 'compare-a': 'ct-view', 'compare-b': 'pet-view' },
      comparePetInfos: { 'compare-b': petInfo },
      comparePseudocolorPresets: { 'compare-a': 'bw', 'compare-b': 'rainbow' }
    }
    const { views, viewerTabs, activeViewportKey } = createLifecycleHarness([tab], tab.key, [source, pet])
    activeViewportKey.value = 'compare-b'
    await views.openLayoutView(createUniformLayoutTemplate(1, 2))
    const layout = viewerTabs.value[0]
    expect(activeViewportKey.value).toBe('slot-1-1')
    expect.soft(layout.petInfo).toBeNull()
    expect.soft(layout.layoutSlots![1]).toMatchObject({ viewId: 'pet-view', petInfo, pseudocolorPreset: 'rainbow' })
    expect(emitViewOperationWithAckMock).toHaveBeenCalledWith({
      opType: 'petConfig', viewId: 'pet-view', pseudocolorPreset: 'rainbow',
      petUnit: 'SUVbw', petWindowMin: 0.5, petWindowMax: 6.5
    })
  })

  it.each(['failure', 'superseded', 'closed'] as const)('keeps layout slot ownership consistent after %s', async outcome => {
    const a = createSeriesItem('a'), b = createSeriesItem('b'), original = createSeriesItem('original')
    const tab: ViewerTabItem = { ...createStackTab(), key:'layout', viewType:'Layout', viewId:'', seriesId:original.seriesId,
      layoutSlots: [{ id:'single', row:0, column:0, rowSpan:1, columnSpan:1, seriesId:original.seriesId,
        viewType:'Stack', viewId:'original-view' }] }
    const stage = document.createElement('div')
    stage.appendChild(createSingleViewportStage())
    document.body.appendChild(stage)
    const { views, viewerTabs } = createLifecycleHarness([tab], tab.key, [original, a, b], original.seriesId, stage)
    let finish!: (value: {viewId: string}) => void
    let fail!: (error: Error) => void
    const closed: string[] = []
    postApiMock.mockImplementation((name, payload) => {
      if (name === 'CreateViewApiV1ViewCreatePost') {
        if (payload.seriesId === 'a') return new Promise((resolve, reject) => { finish = resolve; fail = reject })
        return { viewId: 'b-view' }
      }
      if (name === 'CloseViewApiV1ViewClosePost') closed.push(payload.viewId)
      return {}
    })
    try {
      const changing = views.setLayoutSlotSeries({ tabKey:tab.key, slotId:'single', series:a })
      await vi.waitFor(() => expect(finish).toBeDefined())
      expect(closed).toEqual([])
      if (outcome === 'failure') {
        fail(new Error('Could not open a'))
        await changing
        expect(viewerTabs.value[0].layoutSlots![0].viewId).toBe('original-view')
        expect(closed).toEqual([])
      } else {
        if (outcome === 'closed') views.closeTab(tab.key)
        else await views.setLayoutSlotSeries({ tabKey:tab.key, slotId:'single', series:b })
        finish({viewId:'a-view'})
        await changing
        expect(viewerTabs.value[0]?.layoutSlots?.[0].viewId).toBe(outcome === 'closed' ? undefined : 'b-view')
        await vi.waitFor(() => expect(closed.sort()).toEqual(['a-view','original-view']))
      }
    } finally { stage.remove() }
  })

  it.each(['Stack', 'MPR', 'CompareStack', 'PETCTFusion'] as const)('releases %s panes created after a tab closes', async mode => {
    const ct = createSeriesItem('ct'), pet = { ...createSeriesItem('pet'), modality: 'PT' }
    const { views, viewerTabs, activeTabKey, isViewLoading } = createLifecycleHarness([], '', [ct, pet])
    const completions: Array<() => void> = [], closed: string[] = []
    postApiMock.mockImplementation((name, payload) => {
      if (name === 'CreateViewApiV1ViewCreatePost') return new Promise(resolve => {
        const viewId = 'late-' + completions.length
        completions.push(() => resolve({ viewId }))
      })
      if (name === 'CloseViewApiV1ViewClosePost') closed.push(payload.viewId)
      return {}
    })
    const count = mode === 'Stack' ? 1 : mode === 'MPR' ? 3 : mode === 'CompareStack' ? 2 : 4
    const opening = mode === 'CompareStack' ? views.openSeriesCompare('ct', 'pet')
      : mode === 'PETCTFusion' ? views.openPetCtFusion('ct', 'pet') : views.openSeriesView('ct', mode)
    await vi.waitFor(() => expect(completions).toHaveLength(count))
    views.closeTab(mode === 'PETCTFusion' ? 'fusion:ct:pet' : viewerTabs.value[0].key)
    expect(isViewLoading.value).toBe(false)
    completions.forEach(complete => complete())
    await opening
    expect(viewerTabs.value).toEqual([])
    expect(activeTabKey.value).toBe('')
    await vi.waitFor(() => expect(closed).toHaveLength(count))
  })

  it('keeps the requested source title and current focus when two stack views open concurrently', async () => {
    const { views, viewerTabs, activeTabKey } = createLifecycleHarness([], '', [createSeriesItem('first'), createSeriesItem('second')])
    let complete!: () => void
    postApiMock.mockImplementation((name, payload) => {
      if (name !== 'CreateViewApiV1ViewCreatePost') return {}
      if (payload.seriesId === 'first') return new Promise(resolve => { complete = () => resolve({ viewId: 'first-view' }) })
      return { viewId: 'second-view' }
    })
    const first = views.openSeriesView('first', 'Stack')
    await vi.waitFor(() => expect(complete).toBeDefined())
    await views.openSeriesView('second', 'Stack')
    complete()
    await first
    expect(viewerTabs.value.find(tab => tab.seriesId === 'first')?.title).toContain('first')
    expect(viewerTabs.value.find(tab => tab.key === activeTabKey.value)?.seriesId).toBe('second')
  })

  it('closes a late-created MPR volume pane and shares duplicate layout requests', async () => {
    const tab = createMprTab()
    tab.viewId = ''
    const { views } = createLifecycleHarness([tab], tab.key)
    let complete!: () => void
    const creations: string[] = []
    postApiMock.mockImplementation((name, body) => {
      if (name !== 'CreateViewApiV1ViewCreatePost') return {}
      creations.push(body.seriesId)
      return new Promise(resolve => { complete = () => resolve({ viewId: 'late-volume' }) })
    })
    const a = views.ensureMprVolumeView(tab.key)
    const b = views.ensureMprVolumeView(tab.key)
    await vi.waitFor(() => expect(complete).toBeDefined())
    expect(creations).toHaveLength(1)
    views.closeTab(tab.key)
    complete()
    await Promise.all([a, b])
    await vi.waitFor(() => expect(postApiMock).toHaveBeenCalledWith('CloseViewApiV1ViewClosePost', { viewId: 'late-volume' }))
  })

  it('retains the source layout and retires staged views if applying another template fails', async () => {
    const slot = (id: string, viewId: string | null) => ({
      id, row: 0, column: 0, rowSpan: 1, columnSpan: 1, seriesId: id, viewType: 'Stack' as const, viewId
    })
    const tab = { ...createStackTab(), viewId: '', viewType: 'Layout' as const,
      layoutSlots: [slot('kept', 'existing-view'), slot('success', null), slot('failure', null)] }
    const { views, viewerTabs } = createLifecycleHarness([tab], tab.key,
      [createSeriesItem(tab.seriesId), ...tab.layoutSlots.map(s => createSeriesItem(s.id))])
    const closed: string[] = []
    postApiMock.mockImplementation((name, body) => {
      if (name === 'CloseViewApiV1ViewClosePost') closed.push(body.viewId)
      if (name !== 'CreateViewApiV1ViewCreatePost') return {}
      if (body.seriesId === 'failure') return Promise.reject(new Error('no view'))
      return { viewId: 'new-' + body.seriesId }
    })
    await views.openLayoutView(createUniformLayoutTemplate(2, 2)).catch(() => undefined)
    expect(viewerTabs.value[0].layoutSlots).toEqual(tab.layoutSlots)
    await vi.waitFor(() => expect(closed).toEqual(['new-success']))
  })

  function delayedFourDOpen() {
    const series=createSeriesItem('temporal')
    const phases=[{phaseIndex:0,label:'A',seriesId:'a'},{phaseIndex:1,label:'B',seriesId:'b'}]
    Object.assign(series,{isFourDSeries:true,fourDPhaseCount:2,fourDPhases:phases,viewCapabilities:{'4d':{supported:true}}})
    const stage=createMprViewportStage()
    const h=createLifecycleHarness([], '', [series], series.seriesId,stage)
    const creates:{group:string;id:string;ok:()=>void;fail:()=>void}[]=[], closed:string[]=[]
    postApiMock.mockImplementation((name,payload)=>{
      if(name==='GetFourDPhasesApiV1DicomFourDPhasesPost')return {seriesId:series.seriesId,isFourDSeries:true,fourDPhaseCount:2,fourDPhases:phases}
      if(name==='CreateViewApiV1ViewCreatePost')return new Promise((resolve,reject)=>{
        const id='created-'+creates.length
        creates.push({group:payload.viewGroupKey,id,ok:()=>resolve({viewId:id}),fail:()=>reject(new Error('late failure'))})
      })
      if(name==='CloseViewApiV1ViewClosePost')closed.push(payload.viewId)
      else if(payload.viewId && h.viewerTabs.value.length)h.views.updateTabImage(h.viewerTabs.value[0].key,{viewId:payload.viewId},new Uint8Array(),{},'image-'+payload.viewId)
      return {}
    })
    const open=()=>h.views.openSeriesView(series.seriesId,'4D')
    return {...h,open,creates,closed,stage}
  }

  it.each(['success','partial failure'])('isolates a same-key reopen from late group creation: %s',async outcome=>{
    const {open,views,viewerTabs,creates,closed,stage,onViewUnavailable}=delayedFourDOpen()
    try {
      const old=open()
      await vi.waitFor(()=>expect(creates).toHaveLength(3))
      const key=viewerTabs.value[0].key
      views.closeTab(key)
      const fresh=open()
      await vi.waitFor(()=>expect(creates).toHaveLength(6))
      creates.slice(3).forEach(c=>c.ok());await fresh
      const restored=viewerTabs.value[0]
      expect(restored.key).toBe(key)
      creates.slice(0,3).forEach((c,i)=>outcome==='partial failure' && i===1?c.fail():c.ok())
      await old
      expect(viewerTabs.value[0]).toBe(restored)
      expect(onViewUnavailable).not.toHaveBeenCalled()
      expect(closed.sort()).toEqual(outcome==='success'?['created-0','created-1','created-2']:['created-0','created-2'])
      expect(creates[0].group).not.toBe(creates[3].group)
    }finally{stage.remove()}
  })

  it('releases loading on close even after focus leaves, without clearing the reopened request',async()=>{
    const h=delayedFourDOpen(), releases:(()=>void)[]=[]
    h.ensureSeriesCornerInfo.mockImplementation(()=>new Promise(r=>releases.push(()=>r(createEmptyCornerInfo()))))
    try {
      const old=h.open()
      await vi.waitFor(()=>expect(releases.length).toBeGreaterThan(0))
      const oldInfos=releases.splice(0), key=h.viewerTabs.value[0].key
      h.activeTabKey.value='another-tab'
      h.views.closeTab(key)
      expect(h.isViewLoading.value).toBe(false)
      const fresh=h.open()
      await vi.waitFor(()=>expect(releases.length).toBeGreaterThan(0))
      oldInfos.forEach(done=>done());await old
      expect(h.isViewLoading.value).toBe(true)
      h.views.closeTab(key)
      releases.forEach(done=>done());await fresh
      expect(h.isViewLoading.value).toBe(false)
      expect(h.creates).toHaveLength(0)
    } finally {h.stage.remove()}
  })

  it('shares the open and preload creation for a phase and releases it if both outlive close',async()=>{
    const {open,views,viewerTabs,creates,closed,stage}=delayedFourDOpen()
    try {
      const foreground=open()
      await vi.waitFor(()=>expect(creates).toHaveLength(3))
      const key=viewerTabs.value[0].key
      const preload=views.preloadFourDPhases(key)
      await new Promise(resolve=>setTimeout(resolve,0))
      const count=creates.length
      views.closeTab(key)
      creates.forEach(c=>c.ok())
      await Promise.all([foreground,preload])
      expect(count).toBe(3)
      expect(closed.sort()).toEqual(['created-0','created-1','created-2'])
      expect(viewerTabs.value).toEqual([])
      expect(bindViewSilentlyWithAckMock).not.toHaveBeenCalled()
    }finally{stage.remove()}
  })

  it.each([false,true])('shares preload of B with the selection, including a later return to A: %s',async returnToA=>{
    const {open,views,viewerTabs,creates,closed,stage}=delayedFourDOpen()
    try {
      const opened=open()
      await vi.waitFor(()=>expect(creates).toHaveLength(3))
      creates.forEach(c=>c.ok());await opened
      const key=viewerTabs.value[0].key
      let syncId:string|undefined
      emitViewOperationWithAckMock.mockImplementation(async payload=>{
        if (payload.opType==='mprStateSync') syncId=payload.interactionId
        return true
      })
      const preloading=views.preloadFourDPhases(key)
      await vi.waitFor(()=>expect(creates).toHaveLength(6))
      const selecting=views.setFourDPhase(key,1)
      await vi.waitFor(()=>expect(viewerTabs.value[0].fourDPhaseIndex).toBe(1))
      creates.slice(3).forEach(c=>c.ok())
      await vi.waitFor(()=>expect(syncId).toBeTruthy())
      if (returnToA) {
        await views.setFourDPhase(key,0)
        await selecting
        expect(viewerTabs.value[0].fourDPhaseIndex).toBe(0)
      }
      for (const c of creates.slice(3)) {
        views.updateTabImage(key,{viewId:c.id,interactionId:syncId},new Uint8Array(),{},'synced-'+c.id)
      }
      await Promise.all([preloading,selecting])
      expect(creates).toHaveLength(6)
      expect(emitViewOperationWithAckMock.mock.calls.filter(([p])=>p.opType==='mprStateSync')).toHaveLength(1)
      expect(closed).toEqual([])
      expect(viewerTabs.value[0].viewportViewIds?.['mpr-ax']).toBe(returnToA?'created-0':'created-3')
      expect(viewerTabs.value[0].fourDPhaseCache?.['1']?.status).toBe('ready')
    }finally{stage.remove()}
  })

  function warmPhases(stage: HTMLElement | null = null) {
    const a = { 'mpr-ax':'ax-a', 'mpr-cor':'cor-a', 'mpr-sag':'sag-a' }
    const b = { 'mpr-ax':'ax-b', 'mpr-cor':'cor-b', 'mpr-sag':'sag-b' }
    const tab: ViewerTabItem = { ...createMprTab(), viewType:'4D', viewportViewIds:a,
      fourDPhaseIndex:0, fourDPhaseItems:[{phaseIndex:0, label:'A', seriesId:'a'}, {phaseIndex:1, label:'B', seriesId:'b'}],
      fourDPhaseViewIds:{'0':a,'1':b}, fourDPhaseCache:{'0':{status:'ready',viewportImages:a},'1':{status:'ready',viewportImages:b}} }
    return {tab, ...createLifecycleHarness([tab],tab.key,undefined,undefined,stage)}
  }


  it.each(['all', 'axial', 'none', 'error'])('rechecks a warm 4D bitmap against the mounted viewport sizes (%s)', async change => {
    const stage = createMprViewportStage()
    try {
      const { tab, views, viewerTabs } = warmPhases(stage)
      const image = (viewId: string, interactionId?: string) => views.updateTabImage(tab.key,
        { viewId, interactionId }, new Uint8Array(), {}, `rendered-${viewId}`)
      let rotated = false
      const widths: Record<string, number> = {}
      postApiMock.mockImplementation(async (_name, payload) => {
        if (rotated && payload.viewId.endsWith('-a')) {
          widths[payload.viewId] = payload.size.width
          if (change === 'error') throw new Error('phase resize unavailable')
          expect(viewerTabs.value[0].viewportViewIds?.['mpr-ax']).toBe('ax-b')
        }
        image(payload.viewId)
        return {}
      })
      emitViewOperationWithAckMock.mockImplementation(async payload => {
        if (payload.opType === 'mprStateSync') {
          const next = rotated ? 'a' : 'b'
          expect(payload).toMatchObject({ viewId: 'ax-' + next, sourceViewId: rotated ? 'ax-b' : 'ax-a' })
          for (const plane of ['ax', 'cor', 'sag']) image(plane + '-' + next, payload.interactionId)
        }
        return true
      })
      await views.renderTab(tab.key)
      await views.setFourDPhase(tab.key, 1)
      expect(viewerTabs.value[0].viewportViewIds?.['mpr-ax']).toBe('ax-b')
      for (const [i, pane] of Array.from(stage.children).entries()) {
        if (change === 'none' || (change === 'axial' && i !== 0)) continue
        pane.getBoundingClientRect = () => new DOMRect(0, 0, 220 + i, 320)
      }
      await views.renderTab(tab.key)
      rotated = true
      postApiMock.mockClear()
      emitViewOperationWithAckMock.mockClear()
      const switching = views.setFourDPhase(tab.key, 0)
      if (change === 'error') {
        await expect(switching).rejects.toThrow('phase resize unavailable')
        expect(viewerTabs.value[0].fourDPhaseIndex).toBe(1)
        expect(viewerTabs.value[0].viewportViewIds?.['mpr-ax']).toBe('ax-b')
        return
      }
      await switching
      expect(viewerTabs.value[0].viewportViewIds?.['mpr-ax']).toBe('ax-a')
      if (change === 'none') {
        expect(postApiMock).not.toHaveBeenCalled()
        expect(emitViewOperationWithAckMock).not.toHaveBeenCalled()
      } else {
        expect(widths).toEqual(change === 'axial' ? { 'ax-a': 220 } : { 'ax-a': 220, 'cor-a': 221, 'sag-a': 222 })
      }
    } finally { stage.remove() }
  })


  it('rechecks the final canvas if the phone turns back during a phase switch', async () => {
    const stage = createMprViewportStage()
    try {
      const { tab, views, viewerTabs } = warmPhases(stage)
      const image = (viewId: string, interactionId?: string) => views.updateTabImage(tab.key,
        { viewId, interactionId }, new Uint8Array(), {}, `rendered-${viewId}`)
      const widths: number[] = []
      const pane = stage.children[0]
      const initialRect = pane.getBoundingClientRect
      postApiMock.mockImplementation(async (_name, payload) => {
        if (payload.viewId === 'ax-a') widths.push(payload.size.width)
        image(payload.viewId)
        return {}
      })
      emitViewOperationWithAckMock.mockImplementation(async payload => {
        if (payload.opType === 'mprStateSync') {
          const phase = viewerTabs.value[0].fourDPhaseIndex === 0 ? 'a' : 'b'
          if (phase === 'a') {
            expect(viewerTabs.value[0].viewportViewIds?.['mpr-ax']).toBe('ax-b')
            pane.getBoundingClientRect = initialRect
          }
          for (const plane of ['ax', 'cor', 'sag']) image(plane + '-' + phase, payload.interactionId)
        }
        return true
      })
      await views.renderTab(tab.key)
      await views.setFourDPhase(tab.key, 1)
      await views.renderTab(tab.key)
      pane.getBoundingClientRect = () => new DOMRect(0, 0, 220, 320)
      await views.setFourDPhase(tab.key, 0)
      expect(widths).toEqual([640, 220, 640])
      expect(viewerTabs.value[0].viewportViewIds?.['mpr-ax']).toBe('ax-a')
    } finally { stage.remove() }
  })


  it.each(['preload', 'interrupt'])('confirms resized planes before reusing a phase after %s', async action => {
    const stage = createMprViewportStage()
    try {
      const { tab, views, viewerTabs } = warmPhases(stage)
      const image = (viewId: string, interactionId?: string) => views.updateTabImage(tab.key,
        { viewId, interactionId }, new Uint8Array(), {}, `rendered-${viewId}`)
      const revisions: string[] = []
      postApiMock.mockImplementation(async (_name, payload) => { image(payload.viewId); return {} })
      emitViewOperationWithAckMock.mockImplementation(async payload => {
        if (payload.opType !== 'mprStateSync') return true
        expect(payload).toMatchObject({ sourceViewId: 'ax-b', viewId: 'ax-a' })
        revisions.push(payload.interactionId!)
        image('ax-a', payload.interactionId)
        if (action === 'interrupt' && revisions.length === 1) return true
        image('cor-a', payload.interactionId)
        image('sag-a', payload.interactionId)
        return true
      })
      await views.renderTab(tab.key)
      await views.setFourDPhase(tab.key, 1)
      await views.renderTab(tab.key)
      stage.children[0].getBoundingClientRect = () => new DOMRect(0, 0, 220, 320)
      await views.renderTab(tab.key)
      if (action === 'preload') {
        await views.preloadFourDPhases(tab.key)
        expect(revisions).toHaveLength(1)
      } else {
        const interrupted = views.setFourDPhase(tab.key, 0)
        await vi.waitFor(() => expect(revisions).toHaveLength(1))
        await views.setFourDPhase(tab.key, 1)
        await interrupted
        image('cor-a', revisions[0])
        image('sag-a', revisions[0])
      }
      expect(viewerTabs.value[0].viewportViewIds?.['mpr-ax']).toBe('ax-b')
      await views.setFourDPhase(tab.key, 0)
      expect(viewerTabs.value[0].viewportViewIds?.['mpr-ax']).toBe('ax-a')
      expect(new Set(revisions).size).toBe(action === 'preload' ? 1 : 2)
      expect(viewerTabs.value[0].fourDPhaseCache?.['0']?.pendingMprSync).toBeUndefined()
    } finally { stage.remove() }
  })

  it('keeps the displayed phase if a plane is rejected after checking the cycle', async () => {
    const { tab, viewerTabs, views } = warmPhases()
    delete viewerTabs.value[0].fourDPhaseViewIds!['1']
    delete viewerTabs.value[0].fourDPhaseCache!['1']
    postApiMock.mockRejectedValue({ response: { status: 422 } })
    await expect(views.setFourDPhase(tab.key, 1)).rejects.toBeDefined()
    expect(viewerTabs.value[0].fourDPhaseIndex).toBe(0)
    expect(viewerTabs.value[0].viewportViewIds).toEqual(tab.fourDPhaseViewIds!['0'])
    expect(viewerTabs.value[0].fourDPhaseCache!['1'].status).toBe('error')
  })

  it.each((['current', 'moved', 'closed', 'interrupted'] as const).flatMap(owner => [
    { owner, response: { status: 422 } },
    { owner, response: { status: 409, data: { detail: { code: 'source-changed' } } } }
  ]))(
    'rechecks the source on a rejected phase without interrupting another task ($owner, $response.status)',
    async ({ owner, response }) => {
      const { tab, views, viewerTabs, activeTabKey, seriesList, onViewUnavailable } = warmPhases()
      seriesList.value = [{ ...createSeriesItem(tab.seriesId), isFourDSeries: true, fourDPhaseCount: 2,
        fourDPhases: tab.fourDPhaseItems, viewCapabilities: { '4d': { supported: true } } }]
      delete viewerTabs.value[0].fourDPhaseViewIds!['1']
      delete viewerTabs.value[0].fourDPhaseCache!['1']
      let rejectPane!: () => void
      const failed = new Promise((_resolve, reject) => {
        rejectPane = () => reject({ response })
      })
      const manifest = 'GetFourDPhasesApiV1DicomFourDPhasesPost'
      postApiMock.mockImplementation(async (id) => {
        if (id === 'CreateViewApiV1ViewCreatePost') return failed
        if (id === manifest) {
          return { seriesId: tab.seriesId, isFourDSeries: false, fourDPhaseCount: 0, fourDPhases: [],
            viewCapability: { supported: false, blockedCode: 'phase-source-conflict' } }
        }
        return { ok: true }
      })
      const pending = views.setFourDPhase(tab.key, 1)
      await vi.waitFor(() => expect(postApiMock.mock.calls.filter(([id]) =>
        id === 'CreateViewApiV1ViewCreatePost')).toHaveLength(3))
      if (owner === 'moved') {
        activeTabKey.value = 'other'
        activeTabKey.value = tab.key
      }
      if (owner === 'closed') views.closeTab(tab.key)
      if (owner === 'interrupted') views.interruptFourDTab(tab)
      rejectPane()
      await pending

      const checked = owner === 'current' || owner === 'moved'
      expect(postApiMock.mock.calls.filter(([id]) => id === manifest)).toHaveLength(checked ? 1 : 0)
      expect(viewerTabs.value).toHaveLength(owner === 'interrupted' ? 1 : 0)
      expect(onViewUnavailable).toHaveBeenCalledTimes(owner === 'current' ? 1 : 0)
      if (owner === 'current') {
        expect(onViewUnavailable).toHaveBeenCalledWith({ viewType: '4D', blockedCode: 'phase-source-conflict' })
      }
    }
  )

  it('drops a pending warm phase when registration begins, retaining the last displayed phase', async () => {
    const { tab, views, viewerTabs } = warmPhases()
    const pending = views.setFourDPhase(tab.key, 1)
    views.interruptFourDTab(tab)
    await pending
    expect(bindViewSilentlyMock.mock.calls.flat()).not.toContain('ax-b')
    expect(viewerTabs.value[0].fourDPhaseIndex).toBe(0)
    expect(viewerTabs.value[0].viewportViewIds?.['mpr-ax']).toBe('ax-a')
  })

  it.each(['complete', 'reject', 'retry', 'moved', 'reopened'] as const)(
    'rolls back a deferred 4D selection at registration and isolates its late planes (%s)',
    async outcome => {
      const { open, views, viewerTabs, activeTabKey, creates, stage, onViewUnavailable } = delayedFourDOpen()
      try {
        const opening = open()
        await vi.waitFor(() => expect(creates).toHaveLength(3))
        creates.forEach(plane => plane.ok())
        await opening
        const { key, viewportViewIds } = viewerTabs.value[0]
        const pending = views.setFourDPhase(key, 1)
        await vi.waitFor(() => expect(creates).toHaveLength(6))
        expect(viewerTabs.value[0].fourDPhaseIndex).toBe(1)
        expect(viewerTabs.value[0].viewportViewIds).toEqual(viewportViewIds)
        const current = views.interruptFourDTab(viewerTabs.value[0])
        const restored = viewerTabs.value[0].fourDPhaseIndex
        const status = viewerTabs.value[0].fourDPhaseCache?.['1'].status
        let syncId: string | undefined
        if (outcome === 'moved') activeTabKey.value = 'other'
        if (outcome === 'reopened') {
          views.closeTab(key)
          const reopening = open()
          await vi.waitFor(() => expect(creates).toHaveLength(9))
          creates.slice(6).forEach(plane => plane.ok())
          await reopening
          expect(current()).toBe(false)
        }
        if (outcome === 'retry') {
          emitViewOperationWithAckMock.mockImplementation(async payload => {
            if (payload.opType === 'mprStateSync') syncId = payload.interactionId
            return true
          })
          await views.setFourDPhase(key, 1)
        }
        creates.slice(3, 6).forEach(plane => outcome === 'reject' ? plane.fail() : plane.ok())
        if (outcome === 'retry') {
          await vi.waitFor(() => expect(syncId).toBeTruthy())
          for (const { id } of creates.slice(3, 6)) {
            views.updateTabImage(key, { viewId: id, interactionId: syncId }, new Uint8Array(), {}, 'synced-' + id)
          }
        }
        await pending
        expect(restored).toBe(0)
        expect(status).toBe('pending')
        expect(viewerTabs.value[0].fourDPhaseIndex).toBe(outcome === 'retry' ? 1 : 0)
        const index = outcome === 'retry' ? 3 : outcome === 'reopened' ? 6 : 0
        expect(viewerTabs.value[0].viewportViewIds?.['mpr-ax']).toBe('created-' + index)
        expect(activeTabKey.value).toBe(outcome === 'moved' ? 'other' : key)
        expect(onViewUnavailable).not.toHaveBeenCalled()
      } finally {
        stage.remove()
      }
    }
  )

  it('does not infer a displayed phase from a single plane during registration', async () => {
    const { tab, views, viewerTabs } = warmPhases()
    delete viewerTabs.value[0].fourDPhaseViewIds!['1']
    delete viewerTabs.value[0].fourDPhaseCache!['1']
    let release!: () => void
    const delayed = new Promise<void>(resolve => { release = resolve })
    postApiMock.mockImplementation(async (_id, payload) => {
      await delayed
      return { viewId: 'late-' + payload.viewType }
    })
    const selection = views.setFourDPhase(tab.key, 1)
    await vi.waitFor(() => expect(viewerTabs.value[0].fourDPhaseIndex).toBe(1))
    const current = viewerTabs.value[0]
    current.viewportViewIds = { ...current.viewportViewIds, 'mpr-sag': 'sag-b' }
    views.interruptFourDTab(current)
    release()
    await selection
    expect(viewerTabs.value[0].fourDPhaseIndex).toBe(1)
  })

  it('checks the latest manifest after a registration without accepting a late pre-upload response', async () => {
    const { tab, views, seriesList, viewerTabs, onViewUnavailable } = warmPhases()
    const previous = { ...createSeriesItem(tab.seriesId), isFourDSeries: true, fourDPhaseCount: 2,
      fourDPhases: tab.fourDPhaseItems, viewCapabilities: { '4d': { supported: true } } }
    seriesList.value = [previous]
    let resolve!: () => void
    postApiMock.mockImplementationOnce(() => new Promise(done => {
      resolve = () => done(previous)
    })).mockResolvedValueOnce({
      seriesId: tab.seriesId, isFourDSeries: false, fourDPhaseCount: 0, fourDPhases: [],
      viewCapability: { supported: false, blockedCode: 'phase-source-conflict' }
    }).mockResolvedValue({ok: true})
    const old = views.verifyFourDTab(tab.key)
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'))
    const current = views.interruptFourDTab(tab)
    expect(current()).toBe(true)
    expect(await views.verifyFourDTab(tab.key, { passive: true })).toBe(false)
    resolve()
    expect(await old).toBe(false)
    expect(current()).toBe(false)
    expect(viewerTabs.value).toHaveLength(0)
    expect(seriesList.value[0].isFourDSeries).toBe(false)
    expect(onViewUnavailable).toHaveBeenCalledExactlyOnceWith({ viewType: '4D', blockedCode: 'phase-source-conflict' })
  })

  it('does not infer a source conflict or close the view if the passive check fails', async () => {
    const { tab, views, viewerTabs, onViewUnavailable } = warmPhases()
    postApiMock.mockRejectedValueOnce({ response: { status: 503 } })
    expect(await views.verifyFourDTab(tab.key, { passive: true })).toBe(false)
    expect(viewerTabs.value).toHaveLength(1)
    expect(onViewUnavailable).not.toHaveBeenCalled()
  })

  it('shares a single check for rapid 4D selections and accepts only the last one', async () => {
    const { tab, views, seriesList } = warmPhases()
    const series = { ...createSeriesItem(tab.seriesId), isFourDSeries: true, fourDPhaseCount: 2,
      fourDPhases: tab.fourDPhaseItems, viewCapabilities: { '4d': { supported: true } } }
    seriesList.value = [series]
    postApiMock.mockResolvedValueOnce(series)
    expect(await Promise.all([views.verifyFourDTab(tab.key), views.verifyFourDTab(tab.key)])).toEqual([false, true])
    expect(postApiMock).toHaveBeenCalledOnce()
  })

  it('commits MPR annotations only in the 4D phase that supplied the image', () => {
    const { tab, views, viewerTabs } = warmPhases()
    const arrow: AnnotationOverlay = {
      annotationId: 'phase2', toolType: 'arrow', points: [{ x: .3, y: .2 }, { x: .5, y: .6 }],
      color: '#ffffff', text: 'Phase B', size: 'md', scope: 'image', sliceIndex: 1
    }
    views.updateTabImage(tab.key, { viewId: 'ax-b', imageFormat: 'png', annotations: [arrow] }, new Uint8Array([1]))
    const cache = viewerTabs.value[0]!.fourDPhaseCache
    expect(cache?.['1']?.viewportAnnotations?.['mpr-ax']).toEqual([arrow])
    expect(cache?.['0']?.viewportAnnotations?.['mpr-ax'] ?? []).toEqual([])
    expect(viewerTabs.value[0]!.viewportAnnotations?.['mpr-ax'] ?? []).toEqual([])
  })

  it('does not bind the intermediate warm phase after the user has already returned to A', async () => {
    const {tab,views,viewerTabs}=warmPhases()
    const switching=views.setFourDPhase(tab.key,1)
    await views.setFourDPhase(tab.key,0)
    await switching
    expect(bindViewSilentlyMock.mock.calls.flat()).not.toContain('ax-b')
    expect(viewerTabs.value[0].viewportViewIds?.['mpr-ax']).toBe('ax-a')
  })

  it('does not revalidate a stale phase when just one delayed frame arrives', () => {
    const {tab,views,viewerTabs}=warmPhases()
    views.invalidateFourDMprState(tab.key)
    views.updateTabImage(tab.key, {viewId:'ax-b',mprRevision:1}, new Uint8Array(), {}, 'old-B')
    expect(viewerTabs.value[0].fourDPhaseCache?.['1']?.status).not.toBe('ready')
  })

  it('does not combine two 4D phases with equal interaction and revision numbers', async () => {
    let index = 0
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:frame-' + ++index, revokeObjectURL: vi.fn() })
    vi.stubGlobal('Image', class { decode() { return Promise.resolve() } })
    const { tab, views, viewerTabs } = warmPhases()
    const send = (phase: string, plane: string) => views.queueMprFrameBatch(tab.key, {
      viewId: plane + '-' + phase, interactionId: 'drag', mprRevision: 23, mprBatchId: 'drag:23:final',
      mprBatchFinal: true, mprBatchViewportKeys: ['mpr-ax','mpr-cor'], imageFormat: 'webp'
    }, new Uint8Array([1]), {})
    send('a', 'ax')
    send('b', 'cor')
    await flushPromises()
    expect(index).toBe(0)
    send('a', 'cor')
    await flushPromises()
    expect(viewerTabs.value[0].fourDPhaseCache?.['0']?.viewportMprImageRevisions?.['mpr-cor']).toBe(23)
    expect(viewerTabs.value[0].fourDPhaseCache?.['1']?.viewportMprImageRevisions?.['mpr-cor']).toBeUndefined()
    send('b', 'ax')
    await flushPromises()
    expect(viewerTabs.value[0].fourDPhaseCache?.['1']?.viewportMprImageRevisions?.['mpr-ax']).toBe(23)
  })

  it('decodes interleaved crosshair batches independently for different 4D phase groups', async () => {
    let index = 0
    vi.stubGlobal('URL', {createObjectURL: () => `blob:phase-${++index}`, revokeObjectURL: vi.fn()})
    vi.stubGlobal('Image', class { decode() { return Promise.resolve() } })
    const {tab,views,viewerTabs} = warmPhases()
    const send = (phase:string, plane:'ax'|'cor', rev:number) => views.queueMprFrameBatch(tab.key, {
      viewId:`${plane}-${phase}`, interactionId:`drag-${phase}`, mprRevision:rev, mprBatchId:`drag-${phase}:${rev}:final`,
      mprBatchFinal:true, mprBatchViewportKeys:['mpr-ax','mpr-cor'], imageFormat:'webp'
    }, new Uint8Array([1]), {})
    send('a','ax',23); send('b','ax',2); send('b','cor',2); send('a','cor',23)
    await vi.waitFor(() => {
      expect(viewerTabs.value[0].fourDPhaseCache?.['1']?.viewportMprImageRevisions?.['mpr-cor']).toBe(2)
      expect(viewerTabs.value[0].fourDPhaseCache?.['0']?.viewportMprImageRevisions?.['mpr-cor']).toBe(23)
    })
  })

  it.each([false,true])('publishes only a confirmed target, even if its old images exist (ack=%s)', async ok => {
    const stage=createMprViewportStage()
    try {
      const {tab,views,viewerTabs}=warmPhases(stage)
      const image = (viewId:string, interactionId?:string) => views.updateTabImage(tab.key,
        {viewId,interactionId}, new Uint8Array(), {}, `rendered-${viewId}`)
      postApiMock.mockImplementation(async (_name, payload) => { image(payload.viewId); return {} })
      emitViewOperationWithAckMock.mockImplementation(async payload => {
        if (payload.opType !== 'mprStateSync') return true
        if (ok) {
          expect(payload.interactionId).toBeTruthy()
          image('ax-b',payload.interactionId); image('cor-b',payload.interactionId)
          expect(viewerTabs.value[0].viewportViewIds?.['mpr-ax']).toBe('ax-a')
          image('sag-b',payload.interactionId)
        }
        return ok
      })
      views.invalidateFourDMprState(tab.key)
      await views.setFourDPhase(tab.key,1)
      expect(viewerTabs.value[0].fourDPhaseIndex).toBe(ok ? 1 : 0)
      expect(viewerTabs.value[0].viewportViewIds?.['mpr-ax']).toBe(ok ? 'ax-b' : 'ax-a')
      expect(viewerTabs.value[0].fourDPhaseCache?.['1']?.status).toBe(ok ? 'ready' : 'error')
    } finally { stage.remove() }
  })

  it('does not wait for a missing B frame or publish it after a user returns to A', async () => {
    const stage = createMprViewportStage()
    try {
      const {tab,views,viewerTabs}=warmPhases(stage)
      const image = (viewId:string, interactionId?:string) => views.updateTabImage(tab.key,
        {viewId,interactionId}, new Uint8Array(), {}, `rendered-${viewId}`)
      postApiMock.mockImplementation(async (_name, payload) => { image(payload.viewId); return {} })
      let syncId: string | undefined
      emitViewOperationWithAckMock.mockImplementation(async payload => {
        if (payload.opType === 'mprStateSync') {
          syncId=payload.interactionId
          image('ax-b',syncId); image('cor-b',syncId)
        }
        return true
      })
      views.invalidateFourDMprState(tab.key)
      const switching = views.setFourDPhase(tab.key,1)
      await vi.waitFor(() => expect(syncId).toBeTruthy())
      await views.setFourDPhase(tab.key,0)
      await switching
      image('sag-b',syncId)
      expect(viewerTabs.value[0].fourDPhaseIndex).toBe(0)
      expect(viewerTabs.value[0].viewportViewIds?.['mpr-ax']).toBe('ax-a')
      expect(viewerTabs.value[0].fourDPhaseCache?.['1']?.status).not.toBe('ready')
    } finally { stage.remove() }
  }, 1500)

  it('allows a fresh selection of B before its cancelled foreground sync receives an ack', async () => {
    const stage = createMprViewportStage()
    try {
      const { tab, views, viewerTabs } = warmPhases(stage)
      const image = (viewId: string, interactionId?: string) => views.updateTabImage(tab.key,
        { viewId, interactionId }, new Uint8Array(), {}, 'image-' + viewId)
      postApiMock.mockImplementation(async (_name, payload) => { image(payload.viewId); return {} })
      let oldAck: (() => void) | undefined
      emitViewOperationWithAckMock.mockImplementation(async payload => {
        if (payload.opType !== 'mprStateSync') return true
        if (!oldAck) return new Promise(resolve => { oldAck = () => resolve(true) })
        for (const viewId of ['ax-b', 'cor-b', 'sag-b']) image(viewId, payload.interactionId)
        return true
      })
      views.invalidateFourDMprState(tab.key)
      const old = views.setFourDPhase(tab.key, 1)
      await vi.waitFor(() => expect(oldAck).toBeTypeOf('function'))
      await views.setFourDPhase(tab.key, 0)
      await old
      const fresh = views.setFourDPhase(tab.key, 1)
      try {
        await vi.waitFor(() => expect(viewerTabs.value[0].viewportViewIds?.['mpr-ax']).toBe('ax-b'))
      } finally {
        oldAck!()
        await fresh
      }
    } finally { stage.remove() }
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('retries the same 2D viewport size after a failed resize request', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      queueMicrotask(() => callback(0))
      return 1
    })
    const stage = createSingleViewportStage(960, 640)
    const stackTab = createStackTab()
    const { views } = createLifecycleHarness(
      [stackTab],
      stackTab.key,
      [createSeriesItem('ct-series')],
      'ct-series',
      stage
    )
    postApiMock
      .mockRejectedValueOnce(new Error('temporary resize failure'))
      .mockResolvedValueOnce({ success: true })

    await expect(views.renderTab(stackTab.key)).rejects.toThrow('temporary resize failure')
    await expect(views.renderTab(stackTab.key)).resolves.toBeUndefined()

    const sizeRequests = postApiMock.mock.calls.filter(
      ([operation]) => operation === 'SetViewSizeApiV1ViewSetSizePost'
    )
    expect(sizeRequests).toHaveLength(2)
    expect(sizeRequests.map(([, payload]) => payload)).toEqual([
      expect.objectContaining({ viewId: 'stack-view', size: { width: 960, height: 640 } }),
      expect.objectContaining({ viewId: 'stack-view', size: { width: 960, height: 640 } })
    ])
  })

  it('updates live window values in every desktop viewport family', () => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:window-preview-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })

    const cases: Array<{
      label: string
      tab: ViewerTabItem
      viewId: string
      readWindowLabel: (tab: ViewerTabItem) => string | null | undefined
      expectedWindowLabel?: string
    }> = [
      {
        label: '2D',
        tab: createStackTab(),
        viewId: 'stack-view',
        readWindowLabel: (tab) => tab.windowLabel
      },
      {
        label: 'PET',
        tab: createPetTab(),
        viewId: 'pet-view',
        readWindowLabel: (tab) => tab.windowLabel,
        expectedWindowLabel: 'PET:0.00--1.00Source'
      },
      {
        label: '3D',
        tab: createVolumeTab(),
        viewId: 'volume-view',
        readWindowLabel: (tab) => tab.windowLabel
      },
      {
        label: 'MPR',
        tab: createMprTab(),
        viewId: 'mpr-ax-view',
        readWindowLabel: (tab) => tab.windowLabel
      },
      {
        label: '4D',
        tab: {
          ...createMprTab(),
          key: 'four-d-tab',
          viewType: '4D'
        },
        viewId: 'mpr-ax-view',
        readWindowLabel: (tab) => tab.windowLabel
      },
      {
        label: '2D compare',
        tab: {
          ...createStackTab(),
          key: 'compare-tab',
          viewType: 'CompareStack',
          viewId: '',
          compareViewIds: {
            'compare-a': 'compare-a-view',
            'compare-b': 'compare-b-view'
          }
        },
        viewId: 'compare-a-view',
        readWindowLabel: (tab) => tab.compareWindowLabels?.['compare-a']
      },
      {
        label: 'layout stack slot',
        tab: {
          ...createStackTab(),
          key: 'layout-tab',
          viewType: 'Layout',
          viewId: '',
          layoutSlots: [{
            id: 'slot-stack',
            row: 0,
            column: 0,
            rowSpan: 1,
            columnSpan: 1,
            viewType: 'Stack',
            viewId: 'layout-stack-view'
          }]
        },
        viewId: 'layout-stack-view',
        readWindowLabel: (tab) => tab.layoutSlots?.[0]?.windowLabel
      },
      {
        label: 'layout volume slot',
        tab: {
          ...createVolumeTab(),
          key: 'layout-volume-tab',
          viewType: 'Layout',
          viewId: '',
          layoutSlots: [{
            id: 'slot-volume',
            row: 0,
            column: 0,
            rowSpan: 1,
            columnSpan: 1,
            viewType: '3D',
            viewId: 'layout-volume-view'
          }]
        },
        viewId: 'layout-volume-view',
        readWindowLabel: (tab) => tab.layoutSlots?.[0]?.windowLabel
      },
      {
        label: 'PET/CT fusion CT pane',
        tab: createFusionTab(),
        viewId: 'overlay-view',
        readWindowLabel: (tab) => tab.fusionWindowLabels?.[FUSION_OVERLAY_AXIAL_PANE_KEY],
        expectedWindowLabel: 'PET:0.00--1.00'
      }
    ]

    cases.forEach(({ label, tab, viewId, readWindowLabel, expectedWindowLabel = 'WW 640  WL 80' }) => {
      const { viewerTabs, views } = createLifecycleHarness([tab], tab.key)
      views.updateTabImage(
        tab.key,
        {
          viewId,
          imageFormat: 'png',
          renderIntent: 'pixel-only',
          window_info: { ww: 640, wl: 80 }
        },
        new Uint8Array([1, 2, 3])
      )

      expect(readWindowLabel(viewerTabs.value[0]), label).toBe(expectedWindowLabel)
    })
  })

  it('preserves low-contrast MR window values on the stack frame label', () => {
    const tab = createStackTab()
    const { viewerTabs, views } = createLifecycleHarness([tab], tab.key)
    views.updateTabImage(tab.key, { viewId: tab.viewId, imageFormat: 'png', renderIntent: 'pixel-only',
      window_info: { ww: 0.0147, wl: 0.0075 } }, new Uint8Array([1]))
    expect(viewerTabs.value[0].windowLabel).toBe('WW 0.0147  WL 0.0075')
  })

  it.each([
    'subscribed', 'no presented image', 'missing version', 'same size', 'no handshake', 'legacy response',
    'no response', 'rejected size', 'another view', 'disconnected', 'new SID', 'new engine', 'closed', 'other tab',
    'negotiating', 'WebRTC', 'switch to WebRTC', 'reconnected'
  ])('asks for a missing subscription only on a confirmed WebP volume resize (%s)', async scenario => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      queueMicrotask(() => callback(0))
      return 1
    })
    const stage = createSingleViewportStage(390, 660)
    stage.dataset.viewportKey = 'volume'
    const tab = createVolumeTab()
    const { views, activeTabKey } = createLifecycleHarness([tab], tab.key, undefined, undefined, stage)
    socketMock.id = 'sid'
    conditionalFirstFrame.mockReturnValue(true)
    const accepted = { success: true, viewId: tab.viewId, supportsConditionalBind: true }
    postApiMock.mockResolvedValue(accepted)
    const unregister = registerPresentedExportPane({
      matches: (id, key) => id === tab.viewId && key === 'volume',
      readIdentity: () => scenario === 'no presented image' ? null
        : { mode: 'remote', frameId: 'frame', dataVersion: scenario === 'missing version' ? '' : 'volume::' + 'a'.repeat(64) },
      read: () => null, readNumericCorners: () => null
    })
    try {
      await views.renderTab(tab.key)
      expect(bindViewMock).toHaveBeenCalledExactlyOnceWith(tab.viewId)
      bindViewMock.mockClear()
      if (scenario !== 'same size') stage.getBoundingClientRect = () => new DOMRect(0, 0, 660, 390)
      if (scenario === 'no handshake') conditionalFirstFrame.mockReturnValue(false)
      if (scenario === 'WebRTC') transportMode.value = 'webrtc'
      if (scenario === 'negotiating') views.rebindOpenViews({ deferVolumes: true })
      postApiMock.mockImplementationOnce(async () => {
        if (scenario === 'no response') return undefined
        if (scenario === 'legacy response') return { success: true, viewId: tab.viewId }
        if (scenario === 'rejected size') return { ...accepted, success: false }
        if (scenario === 'another view') return { ...accepted, viewId: 'other' }
        if (scenario === 'closed') views.closeTab(tab.key)
        if (scenario === 'other tab') activeTabKey.value = 'other'
        if (scenario === 'disconnected') socketMock.connected = false
        if (scenario === 'new SID') socketMock.id = 'replacement'
        if (scenario === 'new engine') socketMock.io.engine = {}
        if (scenario === 'switch to WebRTC') transportMode.value = 'webrtc'
        if (scenario === 'reconnected') views.rebindOpenViews()
        return accepted
      })
      await views.renderTab(tab.key, scenario === 'same size')
      if (scenario === 'subscribed') {
        expect(bindViewMock).toHaveBeenCalledExactlyOnceWith(tab.viewId, 'webp', 'if-unbound')
      } else if (scenario === 'closed') {
        expect(bindViewMock).not.toHaveBeenCalled()
      } else if (scenario === 'reconnected') {
        expect(bindViewMock.mock.calls).toEqual([[tab.viewId], [tab.viewId]])
      } else {
        expect(bindViewMock).toHaveBeenCalledExactlyOnceWith(tab.viewId)
      }
    } finally {
      unregister()
      stage.remove()
    }
  })

  it('opens a 3D tab by creating a backend view and selecting the volume viewport', async () => {
    postApiMock.mockResolvedValueOnce({ viewId: 'created-volume-view' })
    const series = createSeriesItem('open-series')
    const { activeTabKey, activeViewportKey, viewerTabs, views } = createLifecycleHarness(
      [],
      '',
      [series],
      'open-series'
    )

    await views.openSeriesView('open-series', '3D')

    expect(postApiMock).toHaveBeenCalledWith('CreateViewApiV1ViewCreatePost', {
      seriesId: 'open-series',
      viewType: '3D'
    })
    expect(bindViewSilentlyWithAckMock).toHaveBeenCalledWith('created-volume-view')
    expect(activeTabKey.value).toBe('open-series::3D')
    expect(activeViewportKey.value).toBe('volume')
    expect(viewerTabs.value).toHaveLength(1)
    expect(viewerTabs.value[0]).toMatchObject({
      key: 'open-series::3D',
      viewId: 'created-volume-view',
      viewType: '3D'
    })
  })

  it('reports a known volume compatibility failure without creating an empty tab or backend view', async () => {
    const series = createSeriesItem('blocked-series')
    series.viewCapabilities = {
      mpr: {
        supported: false,
        blockedCode: 'irregular-slice-spacing',
        blockedReason: 'The series contains irregular slice spacing and requires resampling.'
      }
    }
    const { onViewUnavailable, viewerTabs, views } = createLifecycleHarness([], '', [series], series.seriesId)

    await views.openSeriesView(series.seriesId, 'MPR')

    expect(postApiMock).not.toHaveBeenCalled()
    expect(viewerTabs.value).toEqual([])
    expect(onViewUnavailable).toHaveBeenCalledOnce()
    expect(onViewUnavailable).toHaveBeenCalledWith({
      viewType: 'MPR',
      blockedCode: 'irregular-slice-spacing',
      detail: 'The series contains irregular slice spacing and requires resampling.'
    })
  })

  it('refreshes 4D capability before opening and reports a blocked phase without creating a tab', async () => {
    const series = createSeriesItem('four-d-series')
    series.isFourDSeries = true
    series.fourDPhaseCount = 2
    series.fourDPhases = [
      { phaseIndex: 0, label: '25%', seriesId: 'phase-25' },
      { phaseIndex: 1, label: '50%', seriesId: 'phase-50' }
    ]
    postApiMock.mockResolvedValueOnce({
      seriesId: series.seriesId,
      isFourDSeries: true,
      fourDPhaseCount: 2,
      fourDPhases: series.fourDPhases,
      viewCapability: {
        supported: false,
        blockedCode: 'phase-mpr-unavailable',
        blockedReason: 'Phase 25%: irregular slice spacing.'
      }
    })
    const { onViewUnavailable, viewerTabs, views } = createLifecycleHarness([], '', [series], series.seriesId)

    await views.openSeriesView(series.seriesId, '4D')

    expect(postApiMock).toHaveBeenCalledOnce()
    expect(postApiMock).toHaveBeenCalledWith('GetFourDPhasesApiV1DicomFourDPhasesPost', {
      seriesId: series.seriesId
    }, expect.objectContaining({ headers: { [WORKSPACE_HEADER]: getWorkspaceId() } }))
    expect(viewerTabs.value).toEqual([])
    expect(onViewUnavailable).toHaveBeenCalledWith({
      viewType: '4D',
      blockedCode: 'phase-mpr-unavailable',
      detail: 'Phase 25%: irregular slice spacing.'
    })
  })

  it('keeps the active stack when another import withdrew a formerly supported cycle', async () => {
    const stack = createStackTab()
    const series = createSeriesItem(stack.seriesId)
    Object.assign(series, {
      isFourDSeries: true, fourDPhaseCount: 2,
      fourDPhases: [{ phaseIndex: 0, label: 'A', seriesId: stack.seriesId }, { phaseIndex: 1, label: 'B', seriesId: 'other' }],
      viewCapabilities: { '4d': { supported: true } }
    })
    const h = createLifecycleHarness([stack], stack.key, [series])
    const activated: string[] = []
    const stop = watch(h.activeTabKey, key => activated.push(key), { flush: 'sync' })
    postApiMock.mockResolvedValueOnce({
      seriesId: series.seriesId, isFourDSeries: false, fourDPhaseCount: 0, fourDPhases: [],
      viewCapability: { supported: false, blockedCode: 'not-four-d-series' }
    }).mockResolvedValue({ ok: false })
    try {
      await h.views.openSeriesView(series.seriesId, '4D')
      expect(postApiMock).toHaveBeenCalledOnce()
      expect(h.ensureSeriesCornerInfo).not.toHaveBeenCalled()
      expect(activated).toEqual([])
      expect(h.viewerTabs.value).toEqual([stack])
      expect(h.activeViewportKey.value).toBe('single')
      expect(h.onViewUnavailable).toHaveBeenCalledWith(expect.objectContaining({ blockedCode: 'not-four-d-series' }))
      expect(h.isViewLoading.value).toBe(false)
    } finally {
      stop()
    }
  })

  it.each(['switch-back', 'new-source'])('ignores a late positive 4D response after %s', async action => {
    const stack = createStackTab()
    const series = createSeriesItem(stack.seriesId)
    const h = createLifecycleHarness([stack], stack.key, [series])
    let resolve!: () => void
    postApiMock.mockImplementationOnce(() => new Promise(done => {
      resolve = () => done({
        seriesId: series.seriesId, isFourDSeries: true, fourDPhaseCount: 2,
        fourDPhases: [{ phaseIndex: 0, label: 'A', seriesId: stack.seriesId }, { phaseIndex: 1, label: 'B', seriesId: 'other' }]
      })
    }))
    const pending = h.views.openSeriesView(series.seriesId, '4D')
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'))
    if (action === 'switch-back') {
      h.activeTabKey.value = 'other'
      h.activeTabKey.value = stack.key
    } else {
      h.seriesList.value = [{ ...series, sourceRevision: 'new', isFourDSeries: false }]
    }
    resolve()
    await pending
    expect(postApiMock).toHaveBeenCalledOnce()
    expect(h.viewerTabs.value).toEqual([stack])
    expect(h.activeTabKey.value).toBe(stack.key)
    if (action === 'new-source') expect(h.seriesList.value[0].isFourDSeries).toBe(false)
  })

  it.each(['workspace', 'server-and-back'])('drops a late 4D manifest when switching %s', async action => {
    const stack = createStackTab()
    const series = { ...createSeriesItem(stack.seriesId), isFourDSeries: true }
    const h = createLifecycleHarness([stack], stack.key, [series])
    const oldBase = getApiBaseURL(), oldWorkspace = getWorkspaceId()
    let resolve!: () => void
    postApiMock.mockImplementationOnce(() => new Promise(done => {
      resolve = () => done({ seriesId: stack.seriesId, isFourDSeries: false, fourDPhases: [] })
    }))
    try {
      const pending = h.views.openSeriesView(stack.seriesId, '4D')
      await vi.waitFor(() => expect(resolve).toBeTypeOf('function'))
      if (action === 'workspace') resetWorkspaceIdentityForTest('different-workspace')
      else {
        setApiBaseURL('http://127.0.0.1:27889/api/v1')
        setApiBaseURL(oldBase)
      }
      resolve()
      await pending
      expect(h.seriesList.value).toEqual([series])
      expect(h.viewerTabs.value).toEqual([stack])
      expect(h.onViewUnavailable).not.toHaveBeenCalled()
    } finally {
      resetWorkspaceIdentityForTest(oldWorkspace)
      setApiBaseURL(oldBase)
    }
  })

  it.each(['new', 'active', 'away-and-back'])('reports a conflicting 4D source only for the current %s request', async status => {
    const stack = createStackTab(), cycle = createMprTab()
    cycle.viewType = '4D'
    cycle.seriesId = stack.seriesId
    cycle.fourDPhaseViewIds = { '0': cycle.viewportViewIds! }
    const series = { ...createSeriesItem(stack.seriesId), isFourDSeries: true }
    const h = status === 'new'
      ? createLifecycleHarness([stack], stack.key, [series])
      : createLifecycleHarness([stack, cycle], cycle.key, [series])
    let resolve!: () => void
    postApiMock.mockImplementationOnce(() => new Promise(done => {
      resolve = () => done({
        seriesId: series.seriesId, isFourDSeries: false, fourDPhaseCount: 0, fourDPhases: [],
        viewCapability: { supported: false, blockedCode: 'phase-source-conflict', blockedReason: 'private path' }
      })
    })).mockResolvedValue({ ok: true })
    const check = status === 'new' ? h.views.openSeriesView(series.seriesId, '4D') : h.views.verifyFourDTab(cycle.key)
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'))
    if (status === 'away-and-back') {
      h.activeTabKey.value = stack.key
      h.activeTabKey.value = cycle.key
    }
    resolve()
    await check
    expect(h.viewerTabs.value).toEqual([stack])
    expect(h.activeTabKey.value).toBe(stack.key)
    expect(h.seriesList.value[0].viewCapabilities?.['4d']?.blockedCode).toBe('phase-source-conflict')
    expect(h.onViewUnavailable).toHaveBeenCalledTimes(status === 'away-and-back' ? 0 : 1)
    if (status !== 'away-and-back') {
      expect(h.onViewUnavailable).toHaveBeenCalledWith({ viewType: '4D', blockedCode: 'phase-source-conflict' })
    }
    expect(postApiMock.mock.calls.some(([name]) => name.includes('CreateView'))).toBe(false)
  })

  it.each(['withdrawn', 'replaced', 'unsupported'])('disposes an open %s cycle but retains the independent stack', async status => {
    const stack = createStackTab(), cycle = createMprTab()
    cycle.viewType = '4D'
    cycle.seriesId = stack.seriesId
    cycle.fourDPhaseViewIds = { '0': cycle.viewportViewIds! }
    cycle.fourDPhaseItems = [
      { phaseIndex: 0, seriesId: stack.seriesId, label: 'A', stablePhaseKey: 'a'.repeat(64) },
      { phaseIndex: 1, seriesId: 'other', label: 'B', stablePhaseKey: 'b'.repeat(64) }
    ]
    const series = { ...createSeriesItem(stack.seriesId), isFourDSeries: true }
    postApiMock.mockResolvedValueOnce(status === 'withdrawn' ? {
      seriesId: series.seriesId, isFourDSeries: false, fourDPhaseCount: 0, fourDPhases: []
    } : {
      seriesId: series.seriesId, isFourDSeries: true, fourDPhaseCount: 2,
      fourDPhases: status === 'unsupported' ? cycle.fourDPhaseItems :
        [cycle.fourDPhaseItems[0], { ...cycle.fourDPhaseItems[1], stablePhaseKey: 'c'.repeat(64) }],
      viewCapability: { supported: status !== 'unsupported' }
    }).mockResolvedValue({ ok: true })
    const h = createLifecycleHarness([stack, cycle], stack.key, [series])
    await h.views.openSeriesView(series.seriesId, '4D')
    expect(h.viewerTabs.value).toEqual([stack])
    expect(h.activeTabKey.value).toBe(stack.key)
    await vi.waitFor(() => expect(postApiMock).toHaveBeenCalledWith('CloseViewApiV1ViewClosePost', { viewId: 'mpr-ax-view' }))
  })

  it('releases partially created MPR views and closes the unfinished tab', async () => {
    postApiMock
      .mockResolvedValueOnce({ viewId: 'created-ax-view' })
      .mockRejectedValueOnce({ response: { status: 422, data: { detail: 'Irregular slice spacing' } } })
      .mockResolvedValueOnce({ viewId: 'created-sag-view' })
      .mockResolvedValue({ ok: true })
    const series = createSeriesItem('mpr-series')
    const { onViewUnavailable, viewerTabs, views } = createLifecycleHarness([], '', [series], series.seriesId)

    await views.openSeriesView(series.seriesId, 'MPR')

    await vi.waitFor(() => {
      expect(postApiMock).toHaveBeenCalledWith('CloseViewApiV1ViewClosePost', { viewId: 'created-ax-view' })
      expect(postApiMock).toHaveBeenCalledWith('CloseViewApiV1ViewClosePost', { viewId: 'created-sag-view' })
    })
    expect(viewerTabs.value).toEqual([])
    expect(onViewUnavailable).toHaveBeenCalledWith({
      viewType: 'MPR',
      blockedCode: 'view-open-failed',
      detail: 'Irregular slice spacing'
    })
  })

  it('applies the configured default pseudocolor before rendering a standalone PET view', async () => {
    const preferences = useUiPreferences()
    const previousPreset = preferences.defaultPetPseudocolorKey.value
    preferences.defaultPetPseudocolorKey.value = 'rainbow'
    postApiMock.mockResolvedValueOnce({ viewId: 'created-pet-view' })
    const petSeries = {
      ...createSeriesItem('pet-series'),
      modality: 'PT'
    } as FolderSeriesItem
    const { viewerTabs, views } = createLifecycleHarness([], '', [petSeries], 'pet-series')

    try {
      await views.openSeriesView('pet-series', 'PET')

      expect(viewerTabs.value[0]).toMatchObject({
        viewType: 'PET',
        pseudocolorPreset: 'rainbow',
        petInfo: {
          pseudocolorPreset: 'rainbow'
        }
      })
      expect(emitViewOperationWithAckMock).toHaveBeenCalledWith(
        expect.objectContaining({
          viewId: 'created-pet-view',
          opType: 'petConfig',
          pseudocolorPreset: 'rainbow'
        })
      )
    } finally {
      preferences.defaultPetPseudocolorKey.value = previousPreset
    }
  })

  it('keeps PET display intensity after the last same-series tab is closed', async () => {
    postApiMock.mockResolvedValueOnce({ viewId: 'created-pet-view' })
    const petSeries = {
      ...createSeriesItem('pet-series'),
      modality: 'PT'
    } as FolderSeriesItem
    const montageTab = {
      ...createPetTab('hotiron'),
      key: 'pet-series::Montage',
      viewType: 'Montage' as const,
      viewId: ''
    }
    const { viewerTabs, views } = createLifecycleHarness(
      [montageTab],
      montageTab.key,
      [petSeries],
      'pet-series'
    )
    const sharedPetInfo = {
      ...montageTab.petInfo!,
      petUnit: 'SUVbw',
      petWindowMin: 0.2,
      petWindowMax: 7.5,
      controlWindowMax: 30,
      unitOptions: [{ unit: 'SUVbw', label: 'g/ml (SUVbw)', available: true }]
    }
    views.rememberPetSeriesDisplayInfo(sharedPetInfo)
    views.closeTab(montageTab.key)

    await views.openSeriesView('pet-series', 'PET')

    expect(viewerTabs.value.find((tab) => tab.viewType === 'PET')?.petInfo).toMatchObject({
      petUnit: 'SUVbw',
      petWindowMin: 0.2,
      petWindowMax: 7.5,
      controlWindowMax: 30
    })
    expect(emitViewOperationWithAckMock).toHaveBeenCalledWith(
      expect.objectContaining({
        viewId: 'created-pet-view',
        opType: 'petConfig',
        petUnit: 'SUVbw',
        petWindowMin: 0.2,
        petWindowMax: 7.5,
        petControlWindowMax: 30
      })
    )
  })

  it.each(['missing', 'wrong', 'matched'] as const)('checks the montage source before using its window (%s)', async evidence => {
    const version = 'volume::' + 'a'.repeat(64)
    const { viewerTabs, views } = createLifecycleHarness([], '',
      [{ ...createSeriesItem('ct-series'), dataVersion: version }], 'ct-series')
    const headers = new Headers()
    if (evidence !== 'missing') headers.set('X-DicomVision-Data-Version',
      evidence === 'matched' ? version : 'volume::' + 'b'.repeat(64))
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      seriesId: 'ct-series', modality: 'CT', windowInfo: { ww: 527, wl: 65 }
    }, { headers })))
    await views.openSeriesView('ct-series', 'Montage')
    const tab = viewerTabs.value.find(t => t.viewType === 'Montage')!
    if (evidence === 'matched') {
      expect(tab.currentWindowInfo).toMatchObject({ ww: 527, wl: 65 })
      expect(tab.montageDataVersion).toBe(version)
    } else {
      expect(tab.montageDisplayConfigError).toMatch(
        evidence === 'missing' ? /更新服务|Update the server/ : /刷新序列|Refresh the series/
      )
      expect(tab.currentWindowInfo?.ww).not.toBe(527)
    }
  })

  it.each([true, false])('does not let an old montage retry write to the reopened tab (success=%s)', async ok => {
    const { viewerTabs, views } = createLifecycleHarness([], '', [createSeriesItem('ct-series')], 'ct-series')
    stubMontageDisplayConfig()
    await views.openSeriesView('ct-series', 'Montage')
    const key = viewerTabs.value.find(t => t.viewType === 'Montage')!.key
    let finish!: (value: Response) => void
    const late = vi.fn(() => new Promise<Response>(resolve => { finish = resolve }))
    vi.stubGlobal('fetch', late)
    const first = views.retryMontageDisplayConfig(key)
    expect(late).toHaveBeenCalledOnce()
    views.closeTab(key)
    stubMontageDisplayConfig({ windowInfo: { ww: 615, wl: 52 } })
    await views.openSeriesView('ct-series', 'Montage')
    const current = () => viewerTabs.value.find(t => t.key === key)!
    expect(current().currentWindowInfo?.ww).toBe(615)
    finish(Response.json({ seriesId: 'ct-series', modality: 'CT', windowInfo: { ww: 378, wl: 17 } },
      { status: ok ? 200 : 409 }))
    await first
    expect(current().montageDisplayConfigError).toBeFalsy()
    expect(current().currentWindowInfo).toMatchObject({ ww: 615, wl: 52 })
  })

  it('inherits a same-series CT stack pseudocolor when creating a montage tab even if another tab is active', async () => {
    stubMontageDisplayConfig()
    const stackTab = {
      ...createStackTab(),
      pseudocolorPreset: 'blackbody'
    }
    const activeTagTab = createTagTab()
    const { viewerTabs, views } = createLifecycleHarness(
      [stackTab, activeTagTab],
      activeTagTab.key,
      [createSeriesItem('ct-series')],
      'ct-series'
    )

    await views.openSeriesView('ct-series', 'Montage')

    const montageTab = viewerTabs.value.find((tab) => tab.viewType === 'Montage')
    expect(montageTab).toMatchObject({
      viewId: '',
      pseudocolorPreset: 'blackbody'
    })
    expect(postApiMock).not.toHaveBeenCalledWith('CreateViewApiV1ViewCreatePost', expect.anything())

    viewerTabs.value = viewerTabs.value.map((tab) =>
      tab.viewType === 'Stack' ? { ...tab, pseudocolorPreset: 'rainbow' } : tab
    )
    await views.openSeriesView('ct-series', 'Montage')
    expect(viewerTabs.value.find((tab) => tab.viewType === 'Montage')?.pseudocolorPreset).toBe('blackbody')
  })

  it('uses the configured CT pseudocolor when a montage has no active stack source', async () => {
    const preferences = useUiPreferences()
    const previousPreset = preferences.defaultCtPseudocolorKey.value
    preferences.defaultCtPseudocolorKey.value = 'bwinverse'
    stubMontageDisplayConfig()
    const { viewerTabs, views } = createLifecycleHarness(
      [],
      '',
      [createSeriesItem('ct-series')],
      'ct-series'
    )

    try {
      await views.openSeriesView('ct-series', 'Montage')
      expect(viewerTabs.value.find((tab) => tab.viewType === 'Montage')?.pseudocolorPreset).toBe('bwinverse')
    } finally {
      preferences.defaultCtPseudocolorKey.value = previousPreset
    }
  })

  it('uses the configured PET pseudocolor when a montage has no PET 2D source', async () => {
    const preferences = useUiPreferences()
    const previousPreset = preferences.defaultPetPseudocolorKey.value
    preferences.defaultPetPseudocolorKey.value = 'rainbow'
    const petInfo = {
      ...createDefaultPetInfo('pet-series'),
      sourceUnit: 'BQML',
      petUnit: 'source',
      petWindowMin: 0,
      petWindowMax: 1,
      unitOptions: [{ unit: 'source', label: 'Source', available: true }]
    }
    stubMontageDisplayConfig({ modality: 'PT', petInfo })
    const petSeries = {
      ...createSeriesItem('pet-series'),
      modality: 'PT'
    } as FolderSeriesItem
    const { viewerTabs, views } = createLifecycleHarness([], '', [petSeries], 'pet-series')

    try {
      await views.openSeriesView('pet-series', 'Montage')
      expect(viewerTabs.value.find((tab) => tab.viewType === 'Montage')).toMatchObject({
        pseudocolorPreset: 'rainbow',
        petInfo: { pseudocolorPreset: 'rainbow' }
      })
    } finally {
      preferences.defaultPetPseudocolorKey.value = previousPreset
    }
  })

  it('inherits a non-active same-series PET 2D pseudocolor and its shared intensity when creating a montage tab', async () => {
    const preferences = useUiPreferences()
    const previousPreset = preferences.defaultPetPseudocolorKey.value
    preferences.defaultPetPseudocolorKey.value = 'rainbow'
    const authoritativePetInfo = {
      ...createDefaultPetInfo('pet-series'),
      sourceUnit: 'BQML',
      petUnit: 'source',
      petWindowMin: 0,
      petWindowMax: 1,
      controlWindowMax: 100_000,
      unitOptions: [{ unit: 'source', label: 'Source', available: true }]
    }
    stubMontageDisplayConfig({
      modality: 'PT',
      petInfo: authoritativePetInfo,
      windowInfo: { ww: 1, wl: 0.5 }
    })
    const petTab = createPetTab('hotiron')
    petTab.petInfo = {
      ...petTab.petInfo!,
      petUnit: 'SUVbw',
      petWindowMin: 0.12,
      petWindowMax: 6.25,
      pseudocolorPreset: 'hotiron',
      unitOptions: [{ unit: 'SUVbw', label: 'g/ml (SUVbw)', available: true }]
    }
    const unrelatedTab = createStackTab()
    const petSeries = {
      ...createSeriesItem('pet-series'),
      modality: 'PT',
      instanceCount: 104
    } as FolderSeriesItem
    const { viewerTabs, views } = createLifecycleHarness(
      [petTab, unrelatedTab],
      unrelatedTab.key,
      [petSeries],
      'pet-series'
    )

    try {
      await views.openSeriesView('pet-series', 'Montage')

      expect(viewerTabs.value.find((tab) => tab.viewType === 'Montage')).toMatchObject({
        viewId: '',
        pseudocolorPreset: 'hotiron',
        petInfo: {
          petUnit: 'SUVbw',
          petWindowMin: 0.12,
          petWindowMax: 6.25,
          pseudocolorPreset: 'hotiron'
        }
      })
      expect(postApiMock).not.toHaveBeenCalledWith('CreateViewApiV1ViewCreatePost', expect.anything())
    } finally {
      preferences.defaultPetPseudocolorKey.value = previousPreset
    }
  })

  it('sends the initial PET display config before rendering the first MPR frame', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0)
      return 1
    })

    const stage = document.createElement('div')
    ;(['mpr-ax', 'mpr-cor', 'mpr-sag'] as const).forEach((viewportKey, index) => {
      const element = document.createElement('div')
      element.dataset.activeRenderSurface = 'true'
      element.dataset.viewportKey = viewportKey
      element.getBoundingClientRect = vi.fn(() => ({
        width: 640 + index,
        height: 420 + index,
        top: 0,
        left: 0,
        right: 640 + index,
        bottom: 420 + index,
        x: 0,
        y: 0,
        toJSON: () => ({})
      }))
      stage.appendChild(element)
    })
    document.body.appendChild(stage)

    const createdViewIds = ['mpr-ax-view', 'mpr-cor-view', 'mpr-sag-view']
    postApiMock.mockImplementation(async (operation: string) => {
      if (operation === 'CreateViewApiV1ViewCreatePost') {
        return { viewId: createdViewIds.shift() }
      }
      return { success: true }
    })
    const petSeries = {
      ...createSeriesItem('pet-series'),
      modality: 'PT'
    } as FolderSeriesItem
    const sourcePetTab = createPetTab('rainbow')
    const unrelatedTab = createStackTab()
    const { viewerTabs, views } = createLifecycleHarness(
      [sourcePetTab, unrelatedTab],
      unrelatedTab.key,
      [petSeries],
      'pet-series',
      stage
    )

    await views.openSeriesView('pet-series', 'MPR')

    const petConfigOrders = emitViewOperationWithAckMock.mock.invocationCallOrder.slice(0, 3)
    const lastPetConfigOrder = Math.max(...petConfigOrders)
    const setSizeCalls = postApiMock.mock.calls
      .map((call, index) => ({ call, order: postApiMock.mock.invocationCallOrder[index] }))
      .filter(({ call }) => call[0] === 'SetViewSizeApiV1ViewSetSizePost')

    expect(setSizeCalls).toHaveLength(3)
    expect(Math.min(...setSizeCalls.map(({ order }) => order))).toBeGreaterThan(lastPetConfigOrder)
    expect(setSizeCalls.map(({ call }) => call[1])).toEqual([
      expect.objectContaining({ viewId: 'mpr-ax-view', size: { width: 640, height: 420 } }),
      expect.objectContaining({ viewId: 'mpr-cor-view', size: { width: 641, height: 421 } }),
      expect.objectContaining({ viewId: 'mpr-sag-view', size: { width: 642, height: 422 } })
    ])
    expect(
      (emitViewOperationWithAckMock.mock.calls as unknown as Array<[Record<string, unknown>]>).map(([payload]) => payload)
    ).toEqual([
      expect.objectContaining({ viewId: 'mpr-ax-view', opType: 'petConfig', pseudocolorPreset: 'rainbow' }),
      expect.objectContaining({ viewId: 'mpr-cor-view', opType: 'petConfig', pseudocolorPreset: 'rainbow' }),
      expect.objectContaining({ viewId: 'mpr-sag-view', opType: 'petConfig', pseudocolorPreset: 'rainbow' })
    ])
    expect(viewerTabs.value.find((tab) => tab.viewType === 'MPR')?.viewportPseudocolorPresets).toEqual({
      'mpr-ax': 'rainbow',
      'mpr-cor': 'rainbow',
      'mpr-sag': 'rainbow'
    })
  })

  it('keeps a plane selected before MPR viewport creation finishes', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0)
      return 1
    })
    const stack = createStackTab()
    const { views, activeViewportKey, viewerTabs } = createLifecycleHarness([stack], stack.key)
    const ids = ['ax-view', 'cor-view', 'sag-view']
    postApiMock.mockImplementation(async (operation: string) => {
      if (operation !== 'CreateViewApiV1ViewCreatePost') return { success: true }
      if (ids.length === 3) activeViewportKey.value = 'mpr-sag'
      return { viewId: ids.shift() }
    })

    await views.openSeriesView('ct-series', 'MPR')

    expect(ids).toHaveLength(0)
    expect(viewerTabs.value.find(tab => tab.viewType === 'MPR')?.viewportViewIds?.['mpr-sag']).toBe('sag-view')
    expect(activeViewportKey.value).toBe('mpr-sag')
  })

  it('inherits the same-series CT stack pseudocolor across all MPR viewports', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0)
      return 1
    })

    const stage = document.createElement('div')
    ;(['mpr-ax', 'mpr-cor', 'mpr-sag'] as const).forEach((viewportKey) => {
      const element = document.createElement('div')
      element.dataset.activeRenderSurface = 'true'
      element.dataset.viewportKey = viewportKey
      element.getBoundingClientRect = vi.fn(() => ({
        width: 640,
        height: 420,
        top: 0,
        left: 0,
        right: 640,
        bottom: 420,
        x: 0,
        y: 0,
        toJSON: () => ({})
      }))
      stage.appendChild(element)
    })
    document.body.appendChild(stage)

    const createdViewIds = ['mpr-ax-view', 'mpr-cor-view', 'mpr-sag-view']
    postApiMock.mockImplementation(async (operation: string) =>
      operation === 'CreateViewApiV1ViewCreatePost'
        ? { viewId: createdViewIds.shift() }
        : { success: true }
    )
    const sourceStackTab = {
      ...createStackTab(),
      pseudocolorPreset: 'blackbody'
    }
    const activeTagTab = createTagTab()
    const { viewerTabs, views } = createLifecycleHarness(
      [sourceStackTab, activeTagTab],
      activeTagTab.key,
      [createSeriesItem('ct-series')],
      'ct-series',
      stage
    )

    await views.openSeriesView('ct-series', 'MPR')

    expect(viewerTabs.value.find((tab) => tab.viewType === 'MPR')?.viewportPseudocolorPresets).toEqual({
      'mpr-ax': 'blackbody',
      'mpr-cor': 'blackbody',
      'mpr-sag': 'blackbody'
    })
    expect(
      (emitViewOperationWithAckMock.mock.calls as unknown as Array<[Record<string, unknown>]>).map(([payload]) => payload)
    ).toEqual([
      expect.objectContaining({ viewId: 'mpr-ax-view', opType: 'pseudocolor', pseudocolorPreset: 'blackbody' }),
      expect.objectContaining({ viewId: 'mpr-cor-view', opType: 'pseudocolor', pseudocolorPreset: 'blackbody' }),
      expect.objectContaining({ viewId: 'mpr-sag-view', opType: 'pseudocolor', pseudocolorPreset: 'blackbody' })
    ])
  })

  it.each([
    { modality: 'CT', preset: 'blackbody', operationType: 'pseudocolor' },
    { modality: 'PT', preset: 'rainbow', operationType: 'petConfig' }
  ])('uses the configured $modality 2D default for MPR when no 2D tab exists', async ({ modality, preset, operationType }) => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0)
      return 1
    })
    const preferences = useUiPreferences()
    const preference = modality === 'PT'
      ? preferences.defaultPetPseudocolorKey
      : preferences.defaultCtPseudocolorKey
    const previousPreset = preference.value
    preference.value = preset
    const stage = createMprViewportStage()
    const createdViewIds = ['mpr-ax-view', 'mpr-cor-view', 'mpr-sag-view']
    postApiMock.mockImplementation(async (operation: string) =>
      operation === 'CreateViewApiV1ViewCreatePost'
        ? { viewId: createdViewIds.shift() }
        : { success: true }
    )
    const series = {
      ...createSeriesItem(modality === 'PT' ? 'pet-series' : 'ct-series'),
      modality
    } as FolderSeriesItem
    const { viewerTabs, views } = createLifecycleHarness(
      [],
      '',
      [series],
      series.seriesId,
      stage
    )

    try {
      await views.openSeriesView(series.seriesId, 'MPR')

      expect(viewerTabs.value.find((tab) => tab.viewType === 'MPR')?.viewportPseudocolorPresets).toEqual({
        'mpr-ax': preset,
        'mpr-cor': preset,
        'mpr-sag': preset
      })
      expect(
        (emitViewOperationWithAckMock.mock.calls as unknown as Array<[Record<string, unknown>]>).map(([payload]) => payload)
      ).toEqual([
        expect.objectContaining({ viewId: 'mpr-ax-view', opType: operationType, pseudocolorPreset: preset }),
        expect.objectContaining({ viewId: 'mpr-cor-view', opType: operationType, pseudocolorPreset: preset }),
        expect.objectContaining({ viewId: 'mpr-sag-view', opType: operationType, pseudocolorPreset: preset })
      ])
    } finally {
      preference.value = previousPreset
    }
  })

  it('keeps an existing MPR pseudocolor when the same-series 2D pseudocolor changes', async () => {
    const sourceStackTab = {
      ...createStackTab(),
      pseudocolorPreset: 'rainbow'
    }
    const mprTab = {
      ...createMprTab(),
      pseudocolorPreset: 'blackbody',
      viewportPseudocolorPresets: {
        'mpr-ax': 'blackbody',
        'mpr-cor': 'blackbody',
        'mpr-sag': 'blackbody'
      }
    }
    const { activeTabKey, viewerTabs, views } = createLifecycleHarness(
      [sourceStackTab, mprTab],
      sourceStackTab.key,
      [createSeriesItem('ct-series')],
      'ct-series'
    )

    await views.openSeriesView('ct-series', 'MPR')

    expect(activeTabKey.value).toBe(mprTab.key)
    expect(viewerTabs.value.find((tab) => tab.viewType === 'MPR')?.viewportPseudocolorPresets).toEqual({
      'mpr-ax': 'blackbody',
      'mpr-cor': 'blackbody',
      'mpr-sag': 'blackbody'
    })
    expect(emitViewOperationWithAckMock).not.toHaveBeenCalled()
  })

  it('switches between 2D and 3D tabs without releasing backend views', () => {
    const stackTab = createStackTab()
    const volumeTab = createVolumeTab()
    const { activeTabKey, activeViewportKey, selectedSeriesId, views } = createLifecycleHarness(
      [stackTab, volumeTab],
      stackTab.key,
      [createSeriesItem('ct-series')]
    )

    views.activateTab(volumeTab.key)

    expect(activeTabKey.value).toBe(volumeTab.key)
    expect(activeViewportKey.value).toBe('volume')
    expect(selectedSeriesId.value).toBe(volumeTab.seriesId)
    expect(postApiMock).not.toHaveBeenCalled()

    views.activateTab(stackTab.key)

    expect(activeTabKey.value).toBe(stackTab.key)
    expect(activeViewportKey.value).toBe('single')
    expect(postApiMock).not.toHaveBeenCalled()
  })

  it('rebinds every backend view owned by open tabs after a socket reconnect', () => {
    const compareTab = {
      ...createStackTab(),
      key: 'compare-tab',
      viewId: '',
      viewType: 'CompareStack',
      compareViewIds: {
        left: 'compare-left-view',
        right: 'compare-right-view'
      }
    } as ViewerTabItem
    const layoutTab = {
      ...createVolumeTab(),
      key: 'layout-tab',
      viewId: '',
      viewType: 'Layout',
      layoutSlots: [
        {
          id: 'slot-1-1',
          row: 0,
          column: 0,
          rowSpan: 1,
          columnSpan: 1,
          seriesId: 'ct-series',
          viewType: '3D',
          sourceViewType: '3D',
          viewId: 'layout-view',
          imageSrc: 'blob:layout'
        }
      ]
    } as ViewerTabItem
    const { views } = createLifecycleHarness(
      [createStackTab(), compareTab, createFusionTab(), createMprTab(), layoutTab],
      'stack-tab'
    )

    views.rebindOpenViews()

    expect(bindViewMock.mock.calls.map(([viewId]) => viewId)).toEqual([
      'stack-view',
      'compare-left-view',
      'compare-right-view',
      'overlay-view',
      'mpr-ax-view',
      'layout-view'
    ])
  })

  it('revokes hidden tag tables and their paths on a backend change even when the owner immediately returns', async () => {
    const initial = getApiBaseURL()
    const scope = effectScope()
    const tab = { ...createTagTab(), tagFilePath: 'private.dcm', tagSelectedIndex: 1, tagSopInstanceUid: '1.2.3' }
    try {
      const { viewerTabs, views } = scope.run(() => createLifecycleHarness([createStackTab(), tab], 'stack-tab'))!
      setApiBaseURL('http://127.0.0.1:19844/api/v1')
      setApiBaseURL(initial)
      expect(viewerTabs.value[1]).toMatchObject({
        tagItems: [], tagFilePath: null, tagSelectedIndex: undefined, tagSourceStatus: 'changed',
        tagIndex: 0, tagTotal: 0, tagDataVersion: null, tagSopInstanceUid: null
      })
      expect(viewerTabs.value[1].tagLoadError).toBeTruthy()
      const requests = postApiMock.mock.calls.length
      await views.setTagTabIndex(tab.key, 2)
      expect(postApiMock.mock.calls).toHaveLength(requests)
    } finally {
      scope.stop()
      setApiBaseURL(initial)
    }
  })

  it('binds tags to the displayed instance even when returning to an open tag tab and the list is newer', async () => {
    const version = 'volume::' + 'a'.repeat(64)
    const unregister = registerPresentedExportPane({
      matches: (id, key) => id === 'stack-view' && key === 'single',
      readIdentity: () => ({ mode: 'remote', frameId: 'f', dataVersion: version,
        stackSource: { index: 2, total: 3, sopInstanceUid: '1.2.4' } }),
      read: () => null, readNumericCorners: () => null
    })
    try {
      const tab = createTagTab()
      const { viewerTabs, views } = createLifecycleHarness(
        [createStackTab(), tab], 'stack-tab', [{ ...createSeriesItem('ct-series'), dataVersion: 'volume::' + 'b'.repeat(64) }]
      )
      postApiMock.mockResolvedValueOnce({ seriesId: 'ct-series', dataVersion: version, index: 2, total: 3, sopInstanceUid: '1.2.4', items: [] })
      await views.openSeriesView('ct-series', 'Tag')
      expect(postApiMock.mock.calls.at(-1)?.[1]).toEqual({ seriesId: 'ct-series', index: 2, expectedDataVersion: version })
      expect(viewerTabs.value[1]).toMatchObject({ tagIndex: 2, tagDataVersion: version, tagSourceStatus: 'verified' })
    } finally { unregister() }
  })

  it.each([
    ['wrong version', { dataVersion: 'volume::' + 'b'.repeat(64) }, 'changed'],
    ['malformed version', { dataVersion: '' }, 'changed'],
    ['no version from earlier server', {}, 'unsupported']
  ] as const)('retains the last table on %s', async (_, receipt, status) => {
    const tab = createTagTab()
    const { viewerTabs, views } = createLifecycleHarness([tab], tab.key)
    postApiMock.mockResolvedValueOnce({ seriesId: 'ct-series', ...receipt, index: 1, total: 3, items: [{ value: 'wrong' }] })
    await views.setTagTabIndex(tab.key, 1)
    expect(postApiMock.mock.calls.at(-1)?.[1]).toMatchObject({ expectedDataVersion: tab.tagDataVersion })
    expect(viewerTabs.value[0]).toMatchObject({ tagIndex: 0, tagSourceStatus: status, tagItems: [{ value: 'Patient CT' }] })
    expect(viewerTabs.value[0].tagLoadError).toBeTruthy()
  })

  it.each(['legacy', 'mismatch', 'missing', 'invalid', 'downgrade'])('allows only an exact original SOP in read-only legacy mode (%s)', async kind => {
    const uid = kind === 'invalid' ? '0.0' : '1.2.4'
    const version = 'volume::' + 'a'.repeat(64)
    const unregister = registerPresentedExportPane({
      matches: (id, key) => id === 'stack-view' && key === 'single',
      readIdentity: () => ({ mode: 'numeric', frameId: 'frame', dataVersion: version,
        stackSource: { index: 1, total: 3, sopInstanceUid: uid } }),
      read: () => null, readNumericCorners: () => null
    })
    try {
      const { viewerTabs, views } = createLifecycleHarness([createStackTab()], 'stack-tab',
        [{ ...createSeriesItem('ct-series'), ...(kind === 'downgrade' && {dataVersion:version}) }])
      const sopInstanceUid = kind === 'mismatch' ? '1.2.5' : kind === 'missing' ? undefined : uid
      postApiMock.mockResolvedValueOnce({ seriesId: 'ct-series', index: 1, total: 3, sopInstanceUid, items: [{ value: 'legacy' }] })
      await views.openSeriesView('ct-series', 'Tag')
      const result = viewerTabs.value.at(-1)!
      if (kind === 'legacy') {
        expect(result).toMatchObject({ tagSourceStatus: 'unverified', tagIndex: 1, tagItems: [{ value: 'legacy' }] })
        await views.setTagTabIndex(result.key, 2)
        expect(postApiMock).toHaveBeenCalledTimes(1)
      } else {
        expect(result.tagItems).toEqual([])
        expect(result.tagLoadError).toBeTruthy()
      }
    } finally { unregister() }
  })

  it('reopens a reconstruction at the manually chosen item, never the background stack position', async () => {
    const tab = createTagTab()
    const original = { ...createStackTab(), sliceLabel: '3 / 3' }
    const { viewerTabs, views, activeTabKey, activeViewportKey } = createLifecycleHarness(
      [original, { ...original, key: 'volume', viewId: 'vol', viewType: '3D' }], 'volume'
    )
    const unregister = registerPresentedExportPane({
      matches: (id, key) => id === 'vol' && key === 'volume',
      readIdentity: () => ({ mode: 'remote', frameId: 'f', dataVersion: tab.tagDataVersion! }),
      read: () => null, readNumericCorners: () => null
    })
    try {
      const item = (index: number) => ({ seriesId: 'ct-series', index, dataVersion: tab.tagDataVersion, total: 3, items: [{ value: 'ok' }] })
      postApiMock.mockResolvedValueOnce(item(0)).mockResolvedValueOnce(item(1)).mockResolvedValueOnce(item(1))
      activeViewportKey.value = 'volume'
      await views.openSeriesView('ct-series', 'Tag')
      expect(postApiMock.mock.calls.at(-1)?.[1]).toMatchObject({ index: 0 })
      await views.setTagTabIndex(activeTabKey.value, 1)
      activeTabKey.value = 'volume'
      activeViewportKey.value = 'volume'
      await views.openSeriesView('ct-series', 'Tag')
      expect(postApiMock.mock.calls.at(-1)?.[1]).toMatchObject({ index: 1 })
      expect(viewerTabs.value.at(-1)).toMatchObject({ tagIndex: 1, tagSelectedIndex: 1 })
    } finally { unregister() }
  })

  it('keeps the previous Tag instance visible while the next instance is loading', async () => {
    let resolveRequest: ((value: unknown) => void) | undefined
    const pendingResponse = new Promise((resolve) => {
      resolveRequest = resolve
    })
    postApiMock.mockReturnValue(pendingResponse)
    const tagTab = createTagTab()
    const { viewerTabs, views } = createLifecycleHarness([tagTab], tagTab.key)

    const request = views.setTagTabIndex(tagTab.key, 1)

    expect(viewerTabs.value[0]).toMatchObject({
      tagIndex: 0,
      tagIsLoading: true,
      tagItems: [{ value: 'Patient CT' }]
    })

    resolveRequest?.({
      seriesId: tagTab.seriesId,
      dataVersion: tagTab.tagDataVersion,
      index: 1,
      total: 3,
      items: [{ tag: '(0008,0060)', name: 'Modality', keyword: 'Modality', vr: 'CS', value: 'CT' }]
    })
    await request

    expect(viewerTabs.value[0]).toMatchObject({
      tagIndex: 1,
      tagIsLoading: false,
      tagItems: [{ value: 'CT' }]
    })
  })

  it.each([
    ['different series', { seriesId: 'other', index: 1, total: 3 }],
    ['wrong instance', { seriesId: 'ct-series', index: 2, total: 3 }],
    ['invalid total', { seriesId: 'ct-series', index: 1, total: 1 }],
    ['missing source', { index: 1, total: 3 }],
    ['service failure', null]
  ] as const)('rejects an unconfirmed tag response (%s) without exposing transport details', async (_, reply) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const tab = createTagTab()
      const { viewerTabs, views } = createLifecycleHarness([tab], tab.key)
      if (reply) postApiMock.mockResolvedValueOnce({ ...reply, items: [{ value: 'wrong item' }] })
      else postApiMock.mockRejectedValueOnce(new Error('/synthetic/secrets.dcm'))
      await views.setTagTabIndex(tab.key, 1)
      expect(viewerTabs.value[0]).toMatchObject({
        tagIndex: 0, tagTotal: 3, tagIsLoading: false, tagItems: [{ value: 'Patient CT' }]
      })
      expect(viewerTabs.value[0].tagLoadError).toMatch(/DICOM 标签加载失败|Failed to load DICOM tags/)
      expect(JSON.stringify(error.mock.calls)).not.toContain('secrets.dcm')
      postApiMock.mockResolvedValueOnce({ seriesId: tab.seriesId, index: 1, total: 3, dataVersion: tab.tagDataVersion, items: [{ value: 'confirmed' }] })
      await views.setTagTabIndex(tab.key, 1)
      expect(viewerTabs.value[0]).toMatchObject({
        tagIndex: 1, tagLoadError: null, tagItems: [{ value: 'confirmed' }]
      })
    } finally {
      error.mockRestore()
    }
  })

  it('keeps a live 3D backend view when converting a volume tab to Layout', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0)
      return 1
    })
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('blob cloning unavailable in this test')
    }))
    postApiMock.mockImplementation(async (operation: string) => {
      if (operation === 'CreateViewApiV1ViewCreatePost') {
        return { viewId: 'layout-volume-view' }
      }
      return { success: true, message: 'View closed', viewId: 'volume-view' }
    })
    const { activeTabKey, activeViewportKey, viewerTabs, views } = createLifecycleHarness(
      [createVolumeTab()],
      'volume-tab',
      [createSeriesItem('ct-series')]
    )
    activeViewportKey.value = 'volume'

    await views.openLayoutView(createUniformLayoutTemplate(1, 2))

    const layoutTab = viewerTabs.value[0]
    expect(layoutTab).toMatchObject({
      key: 'volume-tab::Layout',
      viewType: 'Layout'
    })
    expect(layoutTab?.layoutSlots?.[0]).toMatchObject({
      viewType: '3D',
      sourceViewType: '3D',
      viewportKey: 'volume',
      viewId: 'volume-view'
    })
    expect(activeTabKey.value).toBe('volume-tab::Layout')
    expect(activeViewportKey.value).toBe('slot-1-1')
    expect(postApiMock).not.toHaveBeenCalledWith('CreateViewApiV1ViewCreatePost', expect.anything())
    expect(postApiMock).not.toHaveBeenCalledWith('CloseViewApiV1ViewClosePost', { viewId: 'volume-view' })
  })

  it('transfers the current PET view and display state into Layout without rebuilding it', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0)
      return 1
    })
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('blob cloning unavailable in this test')
    }))
    const petTab = createPetTab('rainbow')
    petTab.sliceLabel = '62 / 104'
    petTab.transformState = {
      rotationDegrees: 90,
      horFlip: false,
      verFlip: true,
      zoom: 2.5,
      offsetX: 14,
      offsetY: -8
    }
    petTab.petInfo = {
      ...petTab.petInfo!,
      petUnit: 'SUVbw',
      petWindowMin: 0,
      petWindowMax: 6.25,
      pseudocolorPreset: 'rainbow'
    }
    const petSeries = {
      ...createSeriesItem('pet-series'),
      modality: 'PT',
      instanceCount: 104
    } as FolderSeriesItem
    const { viewerTabs, views } = createLifecycleHarness([petTab], petTab.key, [petSeries])

    await views.openLayoutView(createUniformLayoutTemplate(1, 2))

    const slot = viewerTabs.value[0]?.layoutSlots?.[0]
    expect(slot).toMatchObject({
      viewId: 'pet-view',
      viewType: 'PET',
      sourceViewType: 'PET',
      sliceLabel: '62 / 104',
      pseudocolorPreset: 'rainbow',
      transformState: petTab.transformState,
      petInfo: {
        petUnit: 'SUVbw',
        petWindowMin: 0,
        petWindowMax: 6.25
      }
    })
    expect(viewerTabs.value[0]?.layoutSlots?.[1]?.viewId).toBeFalsy()
    expect(postApiMock).not.toHaveBeenCalledWith('CreateViewApiV1ViewCreatePost', expect.anything())
    expect(postApiMock).not.toHaveBeenCalledWith('CloseViewApiV1ViewClosePost', { viewId: 'pet-view' })
  })

  it('closes a 3D tab, releases its backend view, and ignores late image updates', async () => {
    const createObjectURL = vi.fn(() => 'blob:late-volume')
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() })
    postApiMock.mockResolvedValueOnce({ success: true, message: 'View closed', viewId: 'volume-view' })
    const { viewerTabs, views } = createVolumeHarness()

    views.closeTab('volume-tab')

    expect(viewerTabs.value).toHaveLength(0)
    await vi.waitFor(() => {
      expect(postApiMock).toHaveBeenCalledWith('CloseViewApiV1ViewClosePost', { viewId: 'volume-view' })
    })

    views.updateTabImage(
      'volume-tab',
      {
        viewId: 'volume-view',
        imageFormat: 'png'
      },
      new Uint8Array([1, 2, 3])
    )

    expect(createObjectURL).not.toHaveBeenCalled()
    expect(views.findTabByViewId('volume-view')).toBeUndefined()
  })
})

describe('useViewerWorkspaceViews fusion layer updates', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('ignores legacy PET layers and always presents the backend composite', () => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:generated-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createHarness()

    views.updateTabImage(
      'fusion-tab',
      {
        viewId: 'overlay-view',
        imageFormat: 'png',
        fusionInfo: createFusionInfo(2),
        fusionComposite: {
          mode: 'ctPetLayers',
          revision: 2,
          alpha: 0.52,
          registration: {
            translateRowMm: 4,
            translateColMm: 8,
            rotationDegrees: 12,
            saved: false
          },
          width: 200,
          height: 200,
          layers: [{ key: 'pet', role: 'pet', imageFormat: 'png' }],
          primaryImageUnchanged: true
        }
      },
      new Uint8Array([1, 2, 3]),
      { pet: new Uint8Array([4, 5, 6]) }
    )

    const tab = viewerTabs.value[0]
    expect(tab.fusionImages?.[FUSION_OVERLAY_AXIAL_PANE_KEY]).toBe('blob:generated-1')
    expect(tab.fusionLayerImages?.[FUSION_OVERLAY_AXIAL_PANE_KEY]).toBeNull()
    expect(tab.fusionComposites?.[FUSION_OVERLAY_AXIAL_PANE_KEY]).toBeNull()
  })

  it('keeps pending control state separate from the alpha of the presented backend frame', () => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:alpha-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createHarness()
    viewerTabs.value = viewerTabs.value.map((tab) => ({
      ...tab,
      fusionInfo: tab.fusionInfo ? { ...tab.fusionInfo, alpha: 0.8 } : tab.fusionInfo,
      fusionPendingAlpha: { value: 0.8, baseRevision: 1 }
    }))

    views.updateTabImage(
      'fusion-tab',
      {
        viewId: 'overlay-view',
        imageFormat: 'png',
        fusionInfo: { ...createFusionInfo(2), alpha: 0.35 }
      },
      new Uint8Array([1, 2, 3])
    )

    expect(viewerTabs.value[0]?.fusionInfo?.alpha).toBe(0.35)
    expect(viewerTabs.value[0]?.fusionPendingAlpha).toEqual({ value: 0.8, baseRevision: 1 })

    views.updateTabImage(
      'fusion-tab',
      {
        viewId: 'overlay-view',
        imageFormat: 'png',
        fusionInfo: { ...createFusionInfo(3), alpha: 0.8 }
      },
      new Uint8Array([4, 5, 6])
    )

    expect(viewerTabs.value[0]?.fusionInfo?.alpha).toBe(0.8)
    expect(viewerTabs.value[0]?.fusionPendingAlpha).toBeNull()
  })
})

describe('useViewerWorkspaceViews overlay payload preservation', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('creates WebP object URLs when the image update uses WebP transport', () => {
    const blobs: Blob[] = []
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn((blob: Blob) => {
        blobs.push(blob)
        return 'blob:stack-webp'
      }),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createStackHarness()

    views.updateTabImage(
      'stack-tab',
      {
        viewId: 'stack-view',
        imageFormat: 'webp'
      },
      new Uint8Array([1, 2, 3])
    )

    expect(viewerTabs.value[0].imageSrc).toBe('blob:stack-webp')
    expect(blobs).toHaveLength(1)
    expect(blobs[0].type).toBe('image/webp')
  })

  it('rejects inherited overlays and clears still proof on metadata-only WebRTC updates', async () => {
    const { renderedExportToken } = await import('./renderedImageUrlRegistry')
    let serial = 0
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:transport-' + ++serial, revokeObjectURL: vi.fn() })
    const { viewerTabs, views } = createStackHarness()
    const payload = { viewId: 'stack-view', imageFormat: 'png' as const, exportFrameToken: 'still',
      annotations: [], measurements: [], cornerInfo: createEmptyCornerInfo() }
    const token = () => renderedExportToken(viewerTabs.value[0].imageSrc, payload.viewId)
    views.updateTabImage('stack-tab', payload, new Uint8Array([1]))
    expect(token()).toBe('still')
    views.updateTabImage('stack-tab', { ...payload, imageTransport: 'webrtc' }, new Uint8Array())
    expect(token()).toBeNull()
    views.updateTabImage('stack-tab', { ...payload, annotations: undefined }, new Uint8Array([2]))
    expect(token()).toBeNull()
  })

  it('reapplies the last hover coordinate and HU after a new image frame arrives', () => {
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:stack-next'),
      revokeObjectURL: vi.fn()
    })
    const sample = { displayText: 'X: 210 Y:  99    115 HU' }
    const { viewerTabs, views, withHoverCornerInfo } = createStackHarness(sample)

    views.updateTabImage(
      'stack-tab',
      {
        viewId: 'stack-view',
        imageFormat: 'webp',
        cornerInfo: createEmptyCornerInfo()
      },
      new Uint8Array([1, 2, 3])
    )

    expect(withHoverCornerInfo).toHaveBeenCalledWith(expect.any(Object), sample)
    expect(viewerTabs.value[0].cornerInfo.bottomRight).toContain('X: 210 Y:  99    115 HU')
  })

  it('preserves stack measurements and annotations when a preview image update omits overlay fields', () => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:stack-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createStackHarness()
    const previousMeasurements = viewerTabs.value[0].measurements
    const previousAnnotations = viewerTabs.value[0].annotations
    const previousTransform = viewerTabs.value[0].transformState

    views.updateTabImage(
      'stack-tab',
      {
        viewId: 'stack-view',
        imageFormat: 'png',
        window_info: { ww: 900, wl: 120 }
      },
      new Uint8Array([1, 2, 3])
    )

    const tab = viewerTabs.value[0]
    expect(tab.windowLabel).toBe('WW 900  WL 120')
    expect(tab.measurements).toBe(previousMeasurements)
    expect(tab.annotations).toBe(previousAnnotations)
    expect(tab.transformState).toBe(previousTransform)
  })

  it('records the first stack image window info without overwriting it later', () => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:stack-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createStackHarness()

    views.updateTabImage(
      'stack-tab',
      {
        viewId: 'stack-view',
        imageFormat: 'png',
        window_info: { ww: 900, wl: 120 }
      },
      new Uint8Array([1, 2, 3])
    )
    views.updateTabImage(
      'stack-tab',
      {
        viewId: 'stack-view',
        imageFormat: 'png',
        window_info: { ww: 1200, wl: 300 }
      },
      new Uint8Array([4, 5, 6])
    )

    const tab = viewerTabs.value[0]
    expect(tab.windowLabel).toBe('WW 1200  WL 300')
    expect(tab.initialWindowInfo).toEqual({ ww: 900, wl: 120 })
  })

  it.each([
    [0.0147, 700.00049, 'W: 0.0147 L: 700'],
    [0.0147, 699.99951, 'W: 0.0147 L: 700'],
    [1.0000001, 0.50000002, 'W: 1 L: 0.5'],
    [1, -700.88433, 'W: 1 L: -700.884']
  ] as const)('uses the same frame’s WW %s and WL %s instead of the rounded bitmap caption', (ww, wl, caption) => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:stack', revokeObjectURL: vi.fn() })
    const { viewerTabs, views } = createStackHarness()
    const cornerInfo = { ...createEmptyCornerInfo(), bottomLeft: ['2mm', caption], tags: { windowLevel: [caption] } }
    views.updateTabImage('stack-tab', {
      viewId: 'stack-view', imageFormat: 'png', window_info: { ww, wl }, cornerInfo
    }, new Uint8Array([1]))
    const tab = viewerTabs.value[0]
    expect(tab.currentWindowInfo).toEqual({ ww, wl })
    expect(tab.windowLabel).toBe(`WW ${ww}  WL ${wl}`)
    expect(tab.cornerInfo.tags?.windowLevel).toEqual([`W: ${ww} L: ${wl}`])
    expect(tab.cornerInfo.bottomLeft).toEqual(['2mm', `W: ${ww} L: ${wl}`])
    expect(cornerInfo.tags.windowLevel).toEqual([caption])
  })

  it.each(['VOI LUT', 'SUVbw:0.00--4.49g/ml', 'W: 1 L: 0.5 (custom)'])('retains a non-scalar caption %s', caption => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:stack', revokeObjectURL: vi.fn() })
    const { viewerTabs, views } = createStackHarness()
    views.updateTabImage('stack-tab', {
      viewId: 'stack-view', imageFormat: 'png', window_info: { ww: 1, wl: 0.50000002 },
      cornerInfo: { ...createEmptyCornerInfo(), bottomLeft: [caption], tags: { windowLevel: [caption] } }
    }, new Uint8Array([1]))
    expect(viewerTabs.value[0].cornerInfo.tags?.windowLevel).toEqual([caption])
  })

  it('does not fill in a missing level from another image of the same stack', () => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:stack', revokeObjectURL: vi.fn() })
    const { viewerTabs, views } = createStackHarness()
    const frame = { viewId: 'stack-view', imageFormat: 'png' as const }
    views.updateTabImage('stack-tab', { ...frame, window_info: { ww: 1, wl: 0.50000002 } }, new Uint8Array([1]))
    const caption = 'W: 1 L: 0.3'
    views.updateTabImage('stack-tab', {
      ...frame,
      cornerInfo: { ...createEmptyCornerInfo(), bottomLeft: [caption], tags: { windowLevel: [caption] } }
    }, new Uint8Array([2]))
    expect(viewerTabs.value[0].cornerInfo.tags?.windowLevel).toEqual([caption])
  })

  it('restores a rounded MPR caption from the matching viewport revision only', () => {
    const { viewerTabs, views } = createMprHarness()
    const caption = 'WW 1  WL 0.5'
    const update = (mprRevision: number, wl: number) => views.updateMprState('mpr-tab', {
      viewId: 'mpr-ax-view', mprRevision, window_info: { ww: 1.0000001, wl },
      cornerInfo: { ...createEmptyCornerInfo(), bottomLeft: [caption], tags: { windowLevel: [caption] } }
    })
    update(5, 0.50000003)
    update(4, 0.50000002)
    const corner = viewerTabs.value[0].viewportCornerInfos?.['mpr-ax']
    expect(corner?.tags?.windowLevel).toEqual(['WW 1.0000001  WL 0.50000003'])
  })

  it('preserves decimal window labels and corner tags from image updates', () => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:stack-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createStackHarness()

    views.updateTabImage(
      'stack-tab',
      {
        viewId: 'stack-view',
        imageFormat: 'png',
        renderIntent: 'pixel-only',
        window_info: { ww: 888.6, wl: 43.4 }
      },
      new Uint8Array([1, 2, 3])
    )

    const tab = viewerTabs.value[0]
    expect(tab.windowLabel).toBe('WW 888.6  WL 43.4')
    expect(tab.cornerInfo.tags?.windowLevel).toEqual(['WW 888.6  WL 43.4'])
  })

  it('treats stack pixel-only updates as image/window changes without overlay or transform changes', () => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:stack-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createStackHarness()
    const previousMeasurements = viewerTabs.value[0].measurements
    const previousAnnotations = viewerTabs.value[0].annotations
    const previousTransform = viewerTabs.value[0].transformState

    views.updateTabImage(
      'stack-tab',
      {
        viewId: 'stack-view',
        imageFormat: 'png',
        renderIntent: 'pixel-only',
        window_info: { ww: 888, wl: 44 },
        measurements: [],
        annotations: [],
        transform: {
          ...createDefaultTransformInfo(),
          zoom: 4,
          offsetX: 100,
          offsetY: 100
        }
      },
      new Uint8Array([1, 1, 1])
    )

    const tab = viewerTabs.value[0]
    expect(tab.windowLabel).toBe('WW 888  WL 44')
    expect(tab.measurements).toBe(previousMeasurements)
    expect(tab.annotations).toBe(previousAnnotations)
    expect(tab.transformState).toBe(previousTransform)
    expect(tab.cornerInfo.tags?.windowLevel).toEqual(['WW 888  WL 44'])
  })

  it('lets geometry-preview update stack transform and projected overlay positions', () => {
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:stack-geometry'),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createStackHarness()
    viewerTabs.value[0].measurements = (viewerTabs.value[0].measurements ?? []).map((item) => ({
      ...item,
      scope: 'series' as const,
      sliceIndex: 7
    }))
    viewerTabs.value[0].annotations = (viewerTabs.value[0].annotations ?? []).map((item) => ({
      ...item,
      scope: 'series' as const,
      sliceIndex: 7
    }))
    const nextTransform = {
      ...createDefaultTransformInfo(),
      zoom: 2.4,
      offsetX: 42,
      offsetY: -18
    }
    const nextMeasurements: MeasurementOverlay[] = [
      {
        measurementId: 'm1',
        toolType: 'line',
        points: [{ x: 0.22, y: 0.33 }, { x: 0.66, y: 0.77 }],
        labelLines: ['20 mm']
      }
    ]
    const nextAnnotations: AnnotationOverlay[] = [
      {
        annotationId: 'a1',
        toolType: 'arrow',
        points: [{ x: 0.25, y: 0.25 }, { x: 0.45, y: 0.45 }],
        text: 'A',
        color: '#ffd166',
        size: 'md'
      }
    ]

    views.updateTabImage(
      'stack-tab',
      {
        viewId: 'stack-view',
        imageFormat: 'png',
        metadataMode: 'stack-zoom-preview',
        measurements: nextMeasurements,
        annotations: nextAnnotations,
        transform: nextTransform
      },
      new Uint8Array([2, 2, 2])
    )

    const tab = viewerTabs.value[0]
    expect(tab.measurements).toEqual(
      nextMeasurements.map((item) => ({
        ...item,
        scope: 'series',
        sliceIndex: 7
      }))
    )
    expect(tab.annotations).toEqual(
      nextAnnotations.map((item) => ({
        ...item,
        scope: 'series',
        sliceIndex: 7
      }))
    )
    expect(tab.transformState).toEqual(nextTransform)
  })

  it('drops stale stack image updates by render revision', () => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:stack-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createStackHarness()

    views.updateTabImage(
      'stack-tab',
      {
        viewId: 'stack-view',
        imageFormat: 'png',
        renderIntent: 'pixel-only',
        renderRevision: 5,
        window_info: { ww: 900, wl: 90 }
      },
      new Uint8Array([3, 3, 3])
    )
    views.updateTabImage(
      'stack-tab',
      {
        viewId: 'stack-view',
        imageFormat: 'png',
        renderIntent: 'pixel-only',
        renderRevision: 4,
        window_info: { ww: 100, wl: 10 }
      },
      new Uint8Array([4, 4, 4])
    )

    const tab = viewerTabs.value[0]
    expect(tab.windowLabel).toBe('WW 900  WL 90')
    expect(tab.imageUpdateRevisions?.['stack-view']).toBe(5)
  })

  it('applies backend-adapted AAA volume config from image metadata', () => {
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:volume-aaa'),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createVolumeHarness()
    const adaptiveConfig = createDefaultVolumeRenderConfig('aaa')
    const bloodLayer = adaptiveConfig.layers.find((layer) => layer.key === 'blood')!
    bloodLayer.wl = 154
    bloodLayer.ww = 210

    views.updateTabImage(
      'volume-tab',
      {
        viewId: 'volume-view',
        imageFormat: 'png',
        fastPreview: false,
        renderIntent: 'full',
        renderRevision: 6,
        volumePreset: 'aaa',
        render3dMode: 'volume',
        volumeConfig: adaptiveConfig
      },
      new Uint8Array([6, 6, 6])
    )

    const tab = viewerTabs.value[0]
    expect(tab.volumePreset).toBe('volumePreset:aaa')
    expect(tab.volumeRenderConfig?.layers.find((layer) => layer.key === 'blood')).toMatchObject({
      wl: 154,
      ww: 210
    })
  })

  it.each(['3D', 'MPR', 'Layout'] as const)('only uses the pose of the current %s volume raster', viewType => {
    let id = 0
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:pose-' + ++id, revokeObjectURL: vi.fn() })
    const tab = createVolumeTab()
    const { viewerTabs, views } = createVolumeHarness({
      ...tab, viewType, viewId: viewType === 'Layout' ? '' : tab.viewId,
      layoutSlots: viewType === 'Layout' ? [{
        id: 'slot-1-1', row: 0, column: 0, rowSpan: 1, columnSpan: 1,
        seriesId: tab.seriesId, viewType: '3D', sourceViewType: '3D',
        viewId: tab.viewId, imageSrc: 'blob:initial', ownsImageSrc: true
      }] : undefined
    })
    const pose = () => {
      const next = viewerTabs.value[0]!
      return (viewType === 'Layout' ? next.layoutSlots?.[0] : next)?.orientation?.volumeQuaternion
    }
    const first = { ...createEmptyOrientationInfo(), volumeQuaternion: [0, 0, 0, 1] as [number, number, number, number] }
    const base = { viewId: tab.viewId, imageFormat: 'png' as const }
    views.updateTabImage(tab.key, { ...base, renderRevision: 1, orientation: first }, new Uint8Array([1]))
    expect(pose()).toEqual(first.volumeQuaternion)
    views.updateTabImage(tab.key, { ...base, renderRevision: 2, imageTransport: 'webrtc', fastPreview: true,
      renderIntent: 'geometry-preview', orientation: { ...first, volumeQuaternion: [0, 0, 1, 0] } }, new Uint8Array())
    expect(pose()).toEqual(first.volumeQuaternion)
    views.updateTabImage(tab.key, { ...base, renderRevision: 3 }, new Uint8Array([3]))
    expect(pose()).toBeNull()
    views.updateTabImage(tab.key, { ...base, renderRevision: 1, orientation: first }, new Uint8Array([1]))
    expect(pose()).toBeNull()
  })

  it('preserves the settled 3D image URL for WebRTC metadata-only previews', () => {
    const createObjectURL = vi.fn(() => 'blob:must-not-be-created')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    const { viewerTabs, views } = createVolumeHarness()

    views.updateTabImage(
      'volume-tab',
      {
        viewId: 'volume-view',
        imageFormat: 'webp',
        imageTransport: 'webrtc',
        fastPreview: true,
        renderIntent: 'geometry-preview',
        renderRevision: 7,
        render3dMode: 'surface'
      },
      new Uint8Array()
    )

    expect(viewerTabs.value[0].imageSrc).toBe('blob:volume')
    expect(viewerTabs.value[0].render3dMode).toBe('surface')
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(revokeObjectURL).not.toHaveBeenCalled()
  })

  it('preserves Layout and MPR 3D slot images for WebRTC metadata-only previews', () => {
    const createObjectURL = vi.fn(() => 'blob:must-not-be-created')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    const layout = createVolumeHarness({
      ...createVolumeTab(),
      key: 'layout-tab',
      viewType: 'Layout',
      viewId: '',
      layoutSlots: [
        {
          id: 'slot-1-1',
          row: 0,
          column: 0,
          rowSpan: 1,
          columnSpan: 1,
          seriesId: 'ct-series',
          viewType: '3D',
          sourceViewType: '3D',
          viewId: 'volume-view',
          imageSrc: 'blob:layout-volume',
          ownsImageSrc: true
        }
      ]
    })
    layout.views.updateTabImage(
      'layout-tab',
      {
        viewId: 'volume-view',
        imageFormat: 'webp',
        imageTransport: 'webrtc',
        fastPreview: true,
        renderIntent: 'geometry-preview',
        renderRevision: 8
      },
      new Uint8Array()
    )
    expect(layout.viewerTabs.value[0].layoutSlots?.[0]).toMatchObject({
      imageSrc: 'blob:layout-volume',
      ownsImageSrc: true
    })

    const mpr = createMprHarness()
    mpr.viewerTabs.value[0].viewId = 'mpr-volume-view'
    mpr.viewerTabs.value[0].imageSrc = 'blob:mpr-volume'
    mpr.views.updateTabImage(
      'mpr-tab',
      {
        viewId: 'mpr-volume-view',
        imageFormat: 'webp',
        imageTransport: 'webrtc',
        fastPreview: true,
        renderIntent: 'geometry-preview',
        renderRevision: 9
      },
      new Uint8Array()
    )
    expect(mpr.viewerTabs.value[0].imageSrc).toBe('blob:mpr-volume')
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(revokeObjectURL).not.toHaveBeenCalled()
  })

  it('removes slice and 2D transform lines from normal and layout 3D corner overlays', () => {
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:volume-corners'),
      revokeObjectURL: vi.fn()
    })
    const cornerInfo = {
      topLeft: ['Scanner', 'Im: 12/320', '3D VR'],
      topRight: ['Patient'],
      bottomLeft: ['120kV 30mA', '0.6mm', 'W: 400 L: 40', '2026.07.17 09:00:00'],
      bottomRight: ['Zoom:1.20x', 'X:20 Y:13', 'Rot:0° / Flip:-'],
      tags: {
        imageIndex: ['Im: 12/320'],
        coordinates: ['X:20 Y:13'],
        transform2dState: ['Rot:0° / Flip:-'],
        technique: ['120kV 30mA'],
        sliceThickness: ['0.6mm'],
        windowLevel: ['W: 400 L: 40'],
        zoom: ['Zoom:1.20x']
      }
    }
    const imageUpdate = {
      viewId: 'volume-view',
      imageFormat: 'png' as const,
      cornerInfo,
      render3dMode: 'volume' as const,
      volumeConfig: createDefaultVolumeRenderConfig('bone')
    }

    const normal = createVolumeHarness()
    normal.views.updateTabImage('volume-tab', imageUpdate, new Uint8Array([1]))
    expect(normal.viewerTabs.value[0].cornerInfo).toMatchObject({
      topLeft: ['Scanner', '3D VR'],
      bottomLeft: ['2026.07.17 09:00:00'],
      bottomRight: ['Zoom:1.20x']
    })
    expect(normal.viewerTabs.value[0].cornerInfo.tags).not.toHaveProperty('imageIndex')
    expect(normal.viewerTabs.value[0].cornerInfo.tags).not.toHaveProperty('coordinates')
    expect(normal.viewerTabs.value[0].cornerInfo.tags).not.toHaveProperty('transform2dState')
    expect(normal.viewerTabs.value[0].cornerInfo.tags).not.toHaveProperty('technique')
    expect(normal.viewerTabs.value[0].cornerInfo.tags).not.toHaveProperty('sliceThickness')
    expect(normal.viewerTabs.value[0].cornerInfo.tags).not.toHaveProperty('windowLevel')

    const layout = createVolumeHarness({
      ...createVolumeTab(),
      key: 'layout-tab',
      viewType: 'Layout',
      viewId: '',
      layoutSlots: [
        {
          id: 'slot-1-1',
          row: 0,
          column: 0,
          rowSpan: 1,
          columnSpan: 1,
          seriesId: 'ct-series',
          viewType: '3D',
          sourceViewType: '3D',
          viewId: 'volume-view',
          imageSrc: 'blob:volume'
        }
      ]
    })
    layout.views.updateTabImage('layout-tab', imageUpdate, new Uint8Array([2]))
    const layoutCornerInfo = layout.viewerTabs.value[0].layoutSlots?.[0]?.cornerInfo
    expect(layoutCornerInfo).toMatchObject({
      topLeft: ['Scanner', '3D VR'],
      bottomLeft: ['2026.07.17 09:00:00'],
      bottomRight: ['Zoom:1.20x']
    })
    expect(layoutCornerInfo?.tags).not.toHaveProperty('imageIndex')
    expect(layoutCornerInfo?.tags).not.toHaveProperty('coordinates')
    expect(layoutCornerInfo?.tags).not.toHaveProperty('transform2dState')
    expect(layoutCornerInfo?.tags).not.toHaveProperty('technique')
    expect(layoutCornerInfo?.tags).not.toHaveProperty('sliceThickness')
    expect(layoutCornerInfo?.tags).not.toHaveProperty('windowLevel')
  })

  it('binds render and blend modes to their own 3D layout slot across staggered replies', () => {
    let index = 0
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:layout-' + ++index, revokeObjectURL: vi.fn() })
    const tab = createVolumeTab()
    const { viewerTabs, views } = createVolumeHarness({
      ...tab, viewType: 'Layout', viewId: '', layoutSlots: ['CT', 'PT'].map((seriesModality, column) => ({
        id: 'slot-1-' + (column + 1), row: 0, column, rowSpan: 1, columnSpan: 1,
        seriesModality, viewType: '3D', viewId: seriesModality, seriesId: seriesModality
      }))
    })
    for (const [viewId, render3dMode, blendMode, renderRevision] of [
      ['CT', 'surface', 'composite', 4], ['PT', 'volume', 'mip', 5], ['PT', 'volume', 'composite', 3]
    ] as const) {
      views.updateTabImage(tab.key, {
        viewId, imageFormat: 'png', renderRevision, render3dMode,
        volumeValueUnit: viewId === 'CT' ? 'HU' : null,
        volumeRenderOptions: { removeBed: false, supportsRemoveBed: viewId === 'CT' },
        volumeConfig: { ...createDefaultVolumeRenderConfig('bone'), blendMode }
      }, new Uint8Array([renderRevision]))
    }
    const updated = viewerTabs.value[0]
    expect(updated.render3dMode).toBe('surface')
    expect(updated.volumeValueUnit).toBe('HU')
    expect(updated.layoutSlots?.[0].volumeValueUnit).toBe('HU')
    expect(updated.layoutSlots?.[1].volumeValueUnit).toBeNull()
    expect(updated.layoutSlots?.[1].volumeRenderOptions?.supportsRemoveBed).toBe(false)
    expect(updated.layoutSlots?.[0]).toMatchObject({ render3dMode: 'surface', volumeRenderConfig: { blendMode: 'composite' } })
    expect(updated.layoutSlots?.[1]).toMatchObject({ render3dMode: 'volume', volumeRenderConfig: { blendMode: 'mip' } })
  })

  it('clears both 3D declarations on a new legacy frame even if a preceding frame supported both', () => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:ct'), revokeObjectURL: vi.fn() })
    const { viewerTabs, views } = createVolumeHarness({ ...createVolumeTab(), seriesModality: 'CT' })
    const frame = {
      viewId: 'volume-view', imageFormat: 'png' as const, render3dMode: 'surface' as const,
      volumeRenderOptions: { removeBed: false, supportsRemoveBed: true }
    }
    views.updateTabImage('volume-tab', { ...frame, renderRevision: 2, volumeValueUnit: 'HU' }, new Uint8Array([2]))
    expect(viewerTabs.value[0].volumeValueUnit).toBe('HU')
    expect(viewerTabs.value[0].volumeRenderOptions?.supportsRemoveBed).toBe(true)
    views.updateTabImage('volume-tab', { ...frame, renderRevision: 3 }, new Uint8Array([3]))
    expect(viewerTabs.value[0].volumeValueUnit).toBeNull()
    expect(viewerTabs.value[0].volumeRenderOptions?.supportsRemoveBed).toBe(true)
    views.updateTabImage('volume-tab', {
      ...frame, renderRevision: 4, volumeValueUnit: 'HU', volumeRenderOptions: { removeBed: false }
    }, new Uint8Array([4]))
    expect(viewerTabs.value[0].volumeValueUnit).toBe('HU')
    expect(viewerTabs.value[0].volumeRenderOptions?.supportsRemoveBed).toBeUndefined()
    views.updateTabImage('volume-tab', { ...frame, renderRevision: 5, volumeRenderOptions: undefined }, new Uint8Array([5]))
    expect(viewerTabs.value[0].volumeValueUnit).toBeNull()
    expect(viewerTabs.value[0].volumeRenderOptions?.supportsRemoveBed).toBeUndefined()
  })

  it('drops stale 3D preview updates by render revision', () => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:volume-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createVolumeHarness()

    views.updateTabImage(
      'volume-tab',
      {
        viewId: 'volume-view',
        imageFormat: 'png',
        fastPreview: false,
        renderIntent: 'full',
        renderRevision: 5,
        volumePreset: 'bone',
        render3dMode: 'volume',
        volumeConfig: createDefaultVolumeRenderConfig('bone'),
        volumeRenderOptions: {
          removeBed: true,
          clip: {
            mode: 'inside',
            points: [{ x: 0.2, y: 0.2 }, { x: 0.8, y: 0.2 }, { x: 0.5, y: 0.8 }]
          }
        }
      },
      new Uint8Array([5, 5, 5])
    )
    const acceptedImageSrc = viewerTabs.value[0].imageSrc

    views.updateTabImage(
      'volume-tab',
      {
        viewId: 'volume-view',
        imageFormat: 'png',
        fastPreview: true,
        renderIntent: 'geometry-preview',
        renderRevision: 4,
        volumePreset: 'red',
        render3dMode: 'surface',
        volumeConfig: createDefaultVolumeRenderConfig('red'),
        volumeRenderOptions: {
          removeBed: false,
          clip: null
        }
      },
      new Uint8Array([4, 4, 4])
    )

    const tab = viewerTabs.value[0]
    expect(tab.imageSrc).toBe(acceptedImageSrc)
    expect(tab.imageUpdateRevisions?.['volume-view']).toBe(5)
    expect(tab.volumePreset).toBe('volumePreset:bone')
    expect(tab.render3dMode).toBe('volume')
    expect(tab.volumeRenderOptions).toMatchObject({
      removeBed: true,
      clip: {
        mode: 'inside'
      }
    })
  })

  it.each(['CBCT', 'MR', undefined])('does not present HU from inconsistent %s source metadata', seriesModality => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:volume'), revokeObjectURL: vi.fn() })
    const { viewerTabs, views } = createVolumeHarness({ ...createVolumeTab(), seriesModality })
    views.updateTabImage('volume-tab', {
      viewId: 'volume-view', imageFormat: 'png', renderRevision: 1,
      render3dMode: 'volume', volumeValueUnit: 'HU'
    }, new Uint8Array([1]))
    expect(viewerTabs.value[0].volumeValueUnit).toBeNull()
  })

  it('shows 3D preprocess progress over an existing image', () => {
    const { viewerTabs, views } = createVolumeHarness()

    views.updateViewProgress({
      viewId: 'volume-view',
      phase: 'preprocess',
      progressPercent: 78,
      message: '正在应用 3D 裁剪...'
    })

    expect(viewerTabs.value[0].loadingProgress).toMatchObject({
      phase: 'preprocess',
      progressPercent: 78,
      message: '正在应用 3D 裁剪...'
    })

    views.updateViewProgress({
      viewId: 'volume-view',
      phase: 'complete'
    })

    expect(viewerTabs.value[0].loadingProgress).toBeNull()
  })
})

describe('useViewerWorkspaceViews PET standalone pseudocolor updates', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps a selectable standalone PET pseudocolor returned by the backend', () => {
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:pet-bwinverse'),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createPetHarness('rainbow')

    views.updateTabImage(
      'pet-tab',
      {
        viewId: 'pet-view',
        imageFormat: 'png',
        color: { pseudocolorPreset: 'rainbow' },
        petInfo: {
          ...createDefaultPetInfo('pet-series'),
          pseudocolorPreset: 'rainbow'
        }
      },
      new Uint8Array([1, 2, 3])
    )

    const tab = viewerTabs.value[0]
    expect(tab.pseudocolorPreset).toBe('rainbow')
    expect(tab.petInfo?.pseudocolorPreset).toBe('rainbow')
  })

  it('applies authoritative PET display metadata to a Montage tab', () => {
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:pet-montage'),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createPetHarness('blackbody')
    viewerTabs.value[0] = {
      ...viewerTabs.value[0]!,
      viewType: 'Montage',
      currentWindowInfo: { ww: 25_800.74, wl: 12_899.87 }
    }

    views.updateTabImage(
      'pet-tab',
      {
        viewId: 'pet-view',
        imageFormat: 'webp',
        color: { pseudocolorPreset: 'blackbody' },
        petInfo: {
          ...createDefaultPetInfo('pet-series'),
          petUnit: 'SUVbw',
          petUnitLabel: 'g/ml (SUVbw)',
          petWindowMin: 0,
          petWindowMax: 0.63,
          pseudocolorPreset: 'blackbody'
        }
      },
      new Uint8Array([1, 2, 3])
    )

    const tab = viewerTabs.value[0]!
    expect(tab.pseudocolorPreset).toBe('blackbody')
    expect(tab.petInfo).toMatchObject({
      petUnit: 'SUVbw',
      petWindowMin: 0,
      petWindowMax: 0.63,
      pseudocolorPreset: 'blackbody'
    })
  })

  it('uses the same authoritative PET upper limit in standalone and Montage views', () => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:pet-range-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    const petTab = createPetTab('blackbody')
    const montageTab = {
      ...createPetTab('blackbody'),
      key: 'pet-montage-tab',
      viewType: 'Montage' as const,
      viewId: 'pet-montage-view'
    }
    const { viewerTabs, views } = createLifecycleHarness(
      [petTab, montageTab],
      petTab.key
    )
    const authoritativePetInfo = {
      ...createDefaultPetInfo('pet-series'),
      sourceUnit: 'BQML',
      sourceUnitLabel: 'Source (BQML)',
      petUnit: 'SUVbw',
      petUnitLabel: 'g/ml (SUVbw)',
      petWindowMin: 0,
      petWindowMax: 0.63,
      autoWindowMin: 0,
      autoWindowMax: 0.63,
      controlWindowMax: 30,
      unitOptions: [
        {
          unit: 'SUVbw',
          label: 'g/ml (SUVbw)',
          available: true,
          autoWindowMin: 0,
          autoWindowMax: 0.63,
          controlWindowMax: 30
        }
      ]
    }

    views.updateTabImage(
      petTab.key,
      {
        viewId: 'pet-view',
        imageFormat: 'webp',
        petInfo: authoritativePetInfo
      },
      new Uint8Array([1, 2, 3])
    )
    views.updateTabImage(
      montageTab.key,
      {
        viewId: 'pet-montage-view',
        imageFormat: 'webp',
        petInfo: authoritativePetInfo
      },
      new Uint8Array([4, 5, 6])
    )

    const standalone = viewerTabs.value.find((tab) => tab.key === petTab.key)
    const montage = viewerTabs.value.find((tab) => tab.key === montageTab.key)
    expect(standalone?.petInfo?.petWindowMax).toBe(0.63)
    expect(montage?.petInfo?.petWindowMax).toBe(standalone?.petInfo?.petWindowMax)
    expect(montage?.petInfo?.controlWindowMax).toBe(standalone?.petInfo?.controlWindowMax)
    expect(montage?.currentWindowInfo).toEqual(standalone?.currentWindowInfo)
  })

  it.each([
    ['SUVbw', 'g/ml (SUVbw)', 'SUVbw:0.75--12.50g/ml'],
    ['SUL', 'g/ml (SUL, Janmahasatian)', 'SUL:0.75--12.50g/ml'],
    ['SUVbsa', 'cm²/ml (SUVbsa)', 'SUVbsa:0.75--12.50cm²/ml'],
    ['kBqml', 'kBq/ml', 'PET:0.75--12.50kBq/ml'],
    ['source', 'Source', 'PET:0.75--12.50Source']
  ])('shows the active %s normalization even with identical PET limits and mixed server captions', (petUnit, petUnitLabel, label) => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:pet'), revokeObjectURL: vi.fn() })
    const { viewerTabs, views } = createPetHarness()
    for (const serverCaption of ['SUV:0.75--12.50g/ml', 'SUV:0.75--12.50g/ml (SUL)', 'SUVbsa:0.75--12.50cm²/ml']) {
      views.updateTabImage(
        'pet-tab',
        {
          viewId: 'pet-view',
          imageFormat: 'png',
          petInfo: { ...createDefaultPetInfo('pet-series'), petUnit, petUnitLabel, petWindowMin: 0.75, petWindowMax: 12.5 },
          cornerInfo: {
            topLeft: [],
            topRight: [],
            bottomLeft: [serverCaption, '3.3mm'],
            bottomRight: ['SUL:0.75--12.50g/ml', 'Zoom:1x'],
            tags: { windowLevel: [serverCaption] }
          }
        },
        new Uint8Array([4, 5, 6])
      )
      const tab = viewerTabs.value[0]!
      expect(tab.cornerInfo.bottomLeft).toEqual([label, '3.3mm'])
      expect(tab.cornerInfo.bottomRight).toEqual(['Zoom:1x'])
      expect(tab.cornerInfo.tags?.windowLevel).toEqual([label])
      expect(tab.windowLabel).toBe(label)
    }
  })

  it.each([
    ['SUV:0.75--12.50g/ml', 'SUV:0.75--12.50g/ml'],
    ['SUV:0.75--12.50g/ml (SUVbw)', 'SUVbw:0.75--12.50g/ml'],
    ['SUV:0.75--12.50g/ml (SUL)', 'SUL:0.75--12.50g/ml'],
    ['SUV:0.75--12.50cm²/ml (SUVbsa)', 'SUVbsa:0.75--12.50cm²/ml'],
    ['SUL:0.75--12.50g/ml', 'SUL:0.75--12.50g/ml']
  ])('only abbreviates an explicit normalization on a corner-only frame: %s', (caption, expected) => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:pet'), revokeObjectURL: vi.fn() })
    const { viewerTabs, views } = createPetHarness()
    views.updateTabImage(
      'pet-tab',
      {
        viewId: 'pet-view',
        imageFormat: 'png',
        cornerInfo: { ...createEmptyCornerInfo(), bottomLeft: [caption], tags: { windowLevel: [caption] } }
      },
      new Uint8Array([4, 5, 6])
    )
    const tab = viewerTabs.value[0]!
    expect(tab.cornerInfo.bottomLeft).toEqual([expected])
    expect(tab.cornerInfo.tags?.windowLevel).toEqual([expected])
  })

  it('keeps PET-only range lines while filtering CT window lines from standalone PET corner info', () => {
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:pet-bwinverse'),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createPetHarness('bwinverse')

    views.updateTabImage(
      'pet-tab',
      {
        viewId: 'pet-view',
        imageFormat: 'png',
        cornerInfo: {
          topLeft: ['PET SERIES'],
          topRight: [],
          bottomLeft: ['SUV:0.00--4.49g/ml', '3.3mm', '2006.04.27 12:35:27'],
          bottomRight: ['WW 400  WL 40', 'Zoom:3x'],
          tags: {
            windowLevel: ['SUV:0.00--4.49g/ml'],
            sliceThickness: ['3.3mm']
          }
        }
      },
      new Uint8Array([4, 5, 6])
    )

    const tab = viewerTabs.value[0]
    expect(tab.cornerInfo.bottomLeft).toEqual(['SUV:0.00--4.49g/ml', '3.3mm', '2006.04.27 12:35:27'])
    expect(tab.cornerInfo.bottomRight).toEqual(['Zoom:3x'])
    expect(tab.cornerInfo.tags?.windowLevel).toEqual(['SUV:0.00--4.49g/ml'])
    expect(tab.cornerInfo.tags?.sliceThickness).toEqual(['3.3mm'])
  })
})

describe('useViewerWorkspaceViews PET-only corner info', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    [0, 0.001, '0.00--0.001'],
    [0.7501, 0.7502, '0.7501--0.7502'],
    [0.750001, 0.750003, '0.750001--0.750003'],
    [10.00001, 10.00002, '10.00001--10.00002'],
    [-0.7502, -0.7501, '-0.7502---0.7501']
  ] as const)('distinguishes PET window limits %s and %s', (petWindowMin, petWindowMax, expected) => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:pet'), revokeObjectURL: vi.fn() })
    const { viewerTabs, views } = createPetHarness()
    views.updateTabImage(
      'pet-tab',
      {
        viewId: 'pet-view',
        imageFormat: 'png',
        petInfo: {
          ...createDefaultPetInfo('pet-series'), petUnit: 'SUL', petUnitLabel: 'g/ml (SUL)', petWindowMin, petWindowMax
        },
        cornerInfo: { topLeft: [], topRight: [], bottomLeft: ['SUV:0.75--0.75g/ml'], bottomRight: [] }
      },
      new Uint8Array([4, 5, 6])
    )
    const tab = viewerTabs.value[0]!
    expect(tab.windowLabel).toBe(`SUL:${expected}g/ml`)
    expect(tab.cornerInfo.bottomLeft).toEqual([tab.windowLabel])
    expect(tab.cornerInfo.tags?.windowLevel).toEqual([tab.windowLabel])
  })

  it('unlocks PET ranges only after explicit matching replies for the visible panes, ignoring old units', () => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:pet'), revokeObjectURL: vi.fn() })
    const { viewerTabs, views } = createHarness()
    const tab = () => viewerTabs.value[0]
    tab().fusionViewIds![FUSION_PET_AXIAL_PANE_KEY] = 'pet-view'
    tab().pendingFusionPetUnit = { unit: 'kBqml', views: ['overlay-view', 'pet-view'] }
    const reply = (viewId: string, revision: number, petUnit?: string, controlsUnit = petUnit) =>
      views.updateTabImage('fusion-tab', {
        viewId,
        fusionInfo: { ...createFusionInfo(revision), petUnit },
        petInfo: controlsUnit ? { ...createDefaultPetInfo('pet-series'), petUnit: controlsUnit } : undefined
      }, new Uint8Array([1]))
    reply('pet-view', 3, 'SUVbw')
    expect(tab().pendingFusionPetUnit?.views).toHaveLength(2)
    reply('overlay-view', 4, 'kBqml')
    expect(tab().pendingFusionPetUnit?.views).toEqual(['pet-view'])
    reply('pet-view', 4)
    expect(tab().pendingFusionPetUnit?.views).toEqual(['pet-view'])
    reply('pet-view', 4, 'kBqml', 'SUVbw')
    expect(tab().pendingFusionPetUnit?.views).toEqual(['pet-view'])
    reply('pet-view', 4, 'kBqml')
    expect(tab().pendingFusionPetUnit).toBeNull()
    reply('pet-view', 3, 'SUVbw')
    expect(tab().fusionInfo?.petUnit).toBe('kBqml')
  })

  it('preserves a positive PET upper bound below the two-decimal display resolution', () => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:pet'), revokeObjectURL: vi.fn() })
    const { viewerTabs, views } = createHarness()
    viewerTabs.value[0].fusionViewIds![FUSION_PET_AXIAL_PANE_KEY] = 'pet-view'
    views.updateTabImage('fusion-tab', {
      viewId: 'pet-view',
      fusionInfo: { ...createFusionInfo(2), petUnit: 'SUVbsa', petUnitLabel: 'cm²/ml', petWindowMin: 0, petWindowMax: 0.000284 }
    }, new Uint8Array([1]))
    const tab = viewerTabs.value[0]
    expect(tab.fusionWindowLabels?.[FUSION_PET_AXIAL_PANE_KEY]).toContain('0.00--0.000284')
    expect(tab.fusionCornerInfos?.[FUSION_PET_AXIAL_PANE_KEY]?.tags?.windowLevel?.[0]).toContain('0.00--0.000284')
  })

  it.each([false, true])('keeps a calibrated signed PET window even above the CT heuristic, snake case %s', snake => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:ranges'), revokeObjectURL: vi.fn() })
    const { viewerTabs, views } = createHarness()
    viewerTabs.value[0].fusionViewIds![FUSION_PET_AXIAL_PANE_KEY] = 'pet-view'
    const range = { petUnit: 'SUVbw', petUnitLabel: 'g/ml (SUVbw)', petWindowMin: -3, petWindowMax: 197 }
    const frame = {
      viewId: 'pet-view',
      fusionInfo: { ...createFusionInfo(2), paneRole: FUSION_PET_AXIAL_PANE_KEY, ...range },
      ...snake
        ? { pet_info: { series_id: 'pet-series', pet_unit: 'SUVbw', pet_window_min: -3, pet_window_max: 197 } }
        : { petInfo: { seriesId: 'pet-series', ...range } }
    }
    views.updateTabImage('fusion-tab', frame, new Uint8Array([1]))
    const tab = viewerTabs.value[0]
    expect(tab.fusionInfo).toMatchObject(range)
    expect(tab.fusionWindowLabels?.[FUSION_PET_AXIAL_PANE_KEY]).toContain('-3.00--197.00')
    expect(tab.fusionCornerInfos?.[FUSION_PET_AXIAL_PANE_KEY]?.tags?.windowLevel?.[0]).toContain('-3.00--197.00')
  })

  it.each(['series', 'unit', 'one bound', 'absent'])('requires matching PET metadata before using a possible CT window, conflict by %s', conflict => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:guard'), revokeObjectURL: vi.fn() })
    const { viewerTabs, views } = createHarness()
    viewerTabs.value[0].fusionViewIds![FUSION_PET_AXIAL_PANE_KEY] = 'pet-view'
    views.updateTabImage('fusion-tab', {
      viewId: 'pet-view',
      fusionInfo: { ...createFusionInfo(2), petUnit: 'SUVbw', petWindowMin: -135, petWindowMax: 215 },
      petInfo: conflict === 'absent' ? undefined : {
        seriesId: conflict === 'series' ? 'another' : 'pet-series',
        petUnit: conflict === 'unit' ? 'SUL' : 'SUVbw',
        petWindowMin: -135,
        petWindowMax: conflict === 'one bound' ? 30 : 215
      }
    }, new Uint8Array([1]))
    expect(viewerTabs.value[0].fusionInfo?.petWindowMin).not.toBe(-135)
  })

  it('reflects the confirmed CT target after a fusion reset from PET', () => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:confirmed'), revokeObjectURL: vi.fn() })
    const { viewerTabs, views } = createHarness()
    const tab = viewerTabs.value[0]
    tab.fusionViewIds![FUSION_OVERLAY_AXIAL_PANE_KEY] = 'overlay'
    tab.fusionInfo = { ...createFusionInfo(2), fusionWindowTarget: 'pet' }
    views.updateTabImage('fusion-tab', {
      viewId: 'overlay',
      fusionInfo: { ...createFusionInfo(3), fusionWindowTarget: 'ct' }
    }, new Uint8Array([1]))
    expect(viewerTabs.value[0].fusionInfo?.fusionWindowTarget).toBe('ct')
  })

  it('keeps CT window labels in the CT fusion pane even when PET metadata is present', () => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:ct'), revokeObjectURL: vi.fn() })
    const { viewerTabs, views } = createHarness()
    viewerTabs.value[0].fusionViewIds![FUSION_CT_AXIAL_PANE_KEY] = 'fusion-ct-view'
    views.updateTabImage('fusion-tab', {
      viewId: 'fusion-ct-view', window_info: { ww: 350, wl: 40 },
      fusionInfo: { ...createFusionInfo(2), paneRole: FUSION_CT_AXIAL_PANE_KEY, petUnit: 'SUVbw', petWindowMin: 0, petWindowMax: 4.49 },
      cornerInfo: { topLeft: [], topRight: [], bottomLeft: ['W: 350 L: 40'], bottomRight: [], tags: { windowLevel: ['W: 350 L: 40'] } }
    }, new Uint8Array([1]))
    const corner = viewerTabs.value[0].fusionCornerInfos?.[FUSION_CT_AXIAL_PANE_KEY]
    expect(corner?.bottomLeft).toContain('W: 350 L: 40')
    expect(corner?.tags?.windowLevel).toEqual(['W: 350 L: 40'])
    expect(corner?.bottomLeft.some(line => /SUV:|PET:/.test(line))).toBe(false)
  })

  it('keeps PET range lines for fusion PET-only panes while removing CT window lines', () => {
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:fusion-pet-only'),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createHarness()
    viewerTabs.value = viewerTabs.value.map((tab) => ({
      ...tab,
      fusionViewIds: {
        ...(tab.fusionViewIds ?? createEmptyFusionViewIds()),
        [FUSION_PET_AXIAL_PANE_KEY]: 'fusion-pet-view'
      }
    }))

    views.updateTabImage(
      'fusion-tab',
      {
        viewId: 'fusion-pet-view',
        imageFormat: 'png',
        fusionInfo: {
          ...createFusionInfo(2),
          paneRole: FUSION_PET_AXIAL_PANE_KEY,
          petUnit: 'SUVbw',
          petUnitLabel: 'g/ml (SUVbw)',
          petWindowMin: 0,
          petWindowMax: 4.49
        },
        cornerInfo: {
          topLeft: ['PET SERIES'],
          topRight: [],
          bottomLeft: ['W: 4 L: 2', '3.3mm'],
          bottomRight: ['WW 4 WL 2', 'Zoom:1x'],
          tags: {
            windowLevel: ['W: 4 L: 2'],
            sliceThickness: ['3.3mm']
          }
        }
      },
      new Uint8Array([7, 8, 9])
    )

    const tab = viewerTabs.value[0]
    expect(tab.fusionCornerInfos?.[FUSION_PET_AXIAL_PANE_KEY]?.bottomLeft).toEqual(['SUVbw:0.00--4.49g/ml', '3.3mm'])
    expect(tab.fusionCornerInfos?.[FUSION_PET_AXIAL_PANE_KEY]?.bottomRight).toEqual(['Zoom:1x'])
    expect(tab.fusionCornerInfos?.[FUSION_PET_AXIAL_PANE_KEY]?.tags?.windowLevel).toEqual(['SUVbw:0.00--4.49g/ml'])
  })
})

describe('useViewerWorkspaceViews MPR state updates', () => {
  it('defers batched MPR state until the matching image batch is presented', () => {
    const { viewerTabs, views } = createMprHarness()
    const previousCrosshair = createMprCrosshair(0.2, 0.3)
    const nextCrosshair = createMprCrosshair(0.65, 0.7)
    viewerTabs.value = viewerTabs.value.map((item) => ({
      ...item,
      mprRevision: 3,
      viewportCrosshairs: {
        ...(item.viewportCrosshairs ?? {}),
        'mpr-ax': previousCrosshair
      },
      viewportSliceLabels: {
        ...(item.viewportSliceLabels ?? {}),
        'mpr-ax': '4 / 12'
      }
    }))

    views.updateMprState('mpr-tab', {
      viewId: 'mpr-ax-view',
      mprRevision: 4,
      mprBatchId: 'crosshair-1:4:preview',
      mprBatchViewportKeys: ['mpr-ax', 'mpr-cor'],
      mprBatchFinal: false,
      slice_info: { current: 8, total: 12 },
      mpr_crosshair: nextCrosshair
    })

    const tab = viewerTabs.value[0]
    expect(tab.viewportCrosshairs?.['mpr-ax']).toEqual(previousCrosshair)
    expect(tab.viewportSliceLabels?.['mpr-ax']).toBe('4 / 12')
    expect(tab.mprRevision).toBe(3)
  })

  it('keeps the active crosshair viewport pixels stable while reference viewports update', async () => {
    let urlIndex = 0
    const createObjectURL = vi.fn(() => `blob:mpr-reference-${++urlIndex}`)
    vi.stubGlobal('URL', {
      createObjectURL,
      revokeObjectURL: vi.fn()
    })
    class DecodedImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null

      set src(_value: string) {
        queueMicrotask(() => this.onload?.())
      }

      decode(): Promise<void> {
        return Promise.resolve()
      }
    }
    vi.stubGlobal('Image', DecodedImage)
    const activeLock = ref<ActiveMprCrosshairDragLock | null>({
      tabKey: 'mpr-tab',
      viewportKey: 'mpr-ax',
      phaseKey: null,
      mode: 'move',
      status: 'dragging',
      interactionId: 'crosshair-1'
    })
    const { viewerTabs, views } = createMprHarness(activeLock)
    viewerTabs.value = viewerTabs.value.map((tab) => ({
      ...tab,
      viewportViewIds: {
        ...tab.viewportViewIds,
        'mpr-cor': 'mpr-cor-view'
      },
      viewportImages: {
        ...tab.viewportImages,
        'mpr-cor': 'blob:mpr-cor-old'
      }
    }))

    const basePayload = {
      imageFormat: 'webp' as const,
      interactionId: 'crosshair-1',
      mprRevision: 4,
      mprBatchId: 'crosshair-1:4:preview',
      mprBatchViewportKeys: ['mpr-ax', 'mpr-cor'] as MprViewportKey[],
      mprBatchFinal: false,
      metadataMode: 'mpr-crosshair-preview'
    }
    views.queueMprFrameBatch(
      'mpr-tab',
      { ...basePayload, viewId: 'mpr-ax-view' },
      new Uint8Array([1]),
      {}
    )
    views.queueMprFrameBatch(
      'mpr-tab',
      { ...basePayload, viewId: 'mpr-cor-view' },
      new Uint8Array([2]),
      {}
    )

    await vi.waitFor(() => {
      expect(viewerTabs.value[0].viewportImages).toMatchObject({
        'mpr-ax': 'blob:mpr-ax',
        'mpr-cor': 'blob:mpr-reference-1'
      })
    })
    expect(createObjectURL).toHaveBeenCalledTimes(1)
  })

  it.each([false, true])('presents a decoded MPR batch with per-pane export tokens only on final images (final=%s)', async final => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:mpr-batch-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    class DecodedImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null

      set src(_value: string) {
        queueMicrotask(() => this.onload?.())
      }

      decode(): Promise<void> {
        return Promise.resolve()
      }
    }
    vi.stubGlobal('Image', DecodedImage)
    const { viewerTabs, views } = createMprHarness()
    viewerTabs.value = viewerTabs.value.map((tab) => ({
      ...tab,
      viewportViewIds: {
        ...tab.viewportViewIds,
        'mpr-cor': 'mpr-cor-view'
      },
      viewportImages: {
        ...tab.viewportImages,
        'mpr-cor': 'blob:mpr-cor-old'
      }
    }))

    const basePayload = {
      imageFormat: 'webp' as const,
      interactionId: 'crosshair-1',
      mprRevision: 4,
      mprBatchId: 'crosshair-1:4:preview',
      mprBatchViewportKeys: ['mpr-ax', 'mpr-cor'] as MprViewportKey[],
      mprBatchFinal: final,
      annotations: [], measurements: [], cornerInfo: createEmptyCornerInfo(),
      metadataMode: final ? 'full' : 'mpr-crosshair-preview'
    }
    expect(views.queueMprFrameBatch(
      'mpr-tab',
      { ...basePayload, viewId: 'mpr-ax-view', exportFrameToken: 'ax-token' },
      new Uint8Array([1]),
      {}
    )).toBe(true)
    expect(viewerTabs.value[0].viewportImages).toMatchObject({
      'mpr-ax': 'blob:mpr-ax',
      'mpr-cor': 'blob:mpr-cor-old'
    })

    expect(views.queueMprFrameBatch(
      'mpr-tab',
      { ...basePayload, viewId: 'mpr-cor-view', exportFrameToken: 'cor-token' },
      new Uint8Array([2]),
      {}
    )).toBe(true)
    await vi.waitFor(() => {
      expect(viewerTabs.value[0].viewportImages).toMatchObject({
        'mpr-ax': 'blob:mpr-batch-1',
        'mpr-cor': 'blob:mpr-batch-2'
      })
    })
    const { renderedExportToken } = await import('./renderedImageUrlRegistry')
    expect(renderedExportToken('blob:mpr-batch-1', 'mpr-ax-view')).toBe(final ? 'ax-token' : null)
    expect(renderedExportToken('blob:mpr-batch-2', 'mpr-cor-view')).toBe(final ? 'cor-token' : null)
    expect(renderedExportToken('blob:mpr-batch-1', 'mpr-cor-view')).toBeNull()
  })

  it('keeps revision 4 visible when revisions 2 and 3 finish decoding later', async () => {
    let urlIndex = 0
    const decodeResolvers = new Map<string, () => void>()
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:mpr-race-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    class DeferredImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      private source = ''

      set src(value: string) {
        this.source = value
      }

      decode(): Promise<void> {
        return new Promise((resolve) => {
          decodeResolvers.set(this.source, resolve)
        })
      }
    }
    vi.stubGlobal('Image', DeferredImage)
    const { viewerTabs, views } = createMprHarness()
    viewerTabs.value = viewerTabs.value.map((tab) => ({
      ...tab,
      viewportViewIds: {
        ...tab.viewportViewIds,
        'mpr-cor': 'mpr-cor-view'
      },
      viewportImages: {
        ...tab.viewportImages,
        'mpr-cor': 'blob:mpr-cor-old'
      }
    }))

    const queueRevision = (revision: number) => {
      const batchId = `crosshair-1:${revision}:preview`
      const common = {
        imageFormat: 'webp' as const,
        interactionId: 'crosshair-1',
        mprRevision: revision,
        mprBatchId: batchId,
        mprBatchViewportKeys: ['mpr-ax', 'mpr-cor'] as MprViewportKey[],
        mprBatchFinal: false,
        metadataMode: 'mpr-crosshair-preview'
      }
      views.queueMprFrameBatch('mpr-tab', { ...common, viewId: 'mpr-ax-view' }, new Uint8Array([revision]), {})
      views.queueMprFrameBatch('mpr-tab', { ...common, viewId: 'mpr-cor-view' }, new Uint8Array([revision]), {})
    }

    queueRevision(2)
    queueRevision(3)
    queueRevision(4)
    await vi.waitFor(() => expect(decodeResolvers.size).toBe(6))
    decodeResolvers.get('blob:mpr-race-5')?.()
    decodeResolvers.get('blob:mpr-race-6')?.()
    await vi.waitFor(() => {
      expect(viewerTabs.value[0].viewportImages).toMatchObject({
        'mpr-ax': 'blob:mpr-race-5',
        'mpr-cor': 'blob:mpr-race-6'
      })
    })

    for (const source of ['blob:mpr-race-1', 'blob:mpr-race-2', 'blob:mpr-race-3', 'blob:mpr-race-4']) {
      decodeResolvers.get(source)?.()
    }
    await Promise.resolve()
    await Promise.resolve()

    expect(viewerTabs.value[0].viewportImages).toMatchObject({
      'mpr-ax': 'blob:mpr-race-5',
      'mpr-cor': 'blob:mpr-race-6'
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('updates MPR crosshair metadata without replacing the viewport image', () => {
    const { viewerTabs, views } = createMprHarness()
    const previousImage = 'blob:mpr-cor-old'
    const previousCrosshair = createMprCrosshair(0.2, 0.3)
    const nextCrosshair = createMprCrosshair(0.55, 0.62)

    viewerTabs.value = viewerTabs.value.map((item) => ({
      ...item,
      mprRevision: 3,
      viewportViewIds: {
        ...(item.viewportViewIds ?? {}),
        'mpr-cor': 'mpr-cor-view'
      },
      viewportImages: {
        ...(item.viewportImages ?? {}),
        'mpr-cor': previousImage
      },
      viewportCrosshairs: {
        ...(item.viewportCrosshairs ?? {}),
        'mpr-cor': previousCrosshair
      }
    }))

    views.updateMprState('mpr-tab', {
      viewId: 'mpr-cor-view',
      mprRevision: 4,
      slice_info: { current: 2, total: 12 },
      mprCrosshairMode: 'double-oblique',
      mpr_crosshair: nextCrosshair
    })

    const tab = viewerTabs.value[0]
    expect(tab.viewportImages?.['mpr-cor']).toBe(previousImage)
    expect(tab.viewportSliceLabels?.['mpr-cor']).toBe('3 / 12')
    expect(tab.viewportCrosshairs?.['mpr-cor']).toEqual(nextCrosshair)
    expect(tab.mprCrosshairMode).toBe('double-oblique')
    expect(tab.mprRevision).toBe(4)
    expect(tab.viewportMprStateRevisions?.['mpr-cor']).toBe(4)
  })

  it('ignores stale MPR state revisions', () => {
    const { viewerTabs, views } = createMprHarness()
    const previousCrosshair = createMprCrosshair(0.2, 0.3)

    viewerTabs.value = viewerTabs.value.map((item) => ({
      ...item,
      mprRevision: 5,
      viewportMprStateRevisions: {
        ...(item.viewportMprStateRevisions ?? {}),
        'mpr-cor': 5
      },
      viewportViewIds: {
        ...(item.viewportViewIds ?? {}),
        'mpr-cor': 'mpr-cor-view'
      },
      viewportCrosshairs: {
        ...(item.viewportCrosshairs ?? {}),
        'mpr-cor': previousCrosshair
      }
    }))

    views.updateMprState('mpr-tab', {
      viewId: 'mpr-cor-view',
      mprRevision: 4,
      slice_info: { current: 7, total: 12 },
      mpr_crosshair: createMprCrosshair(0.55, 0.62)
    })

    const tab = viewerTabs.value[0]
    expect(tab.viewportCrosshairs?.['mpr-cor']).toEqual(previousCrosshair)
    expect(tab.viewportSliceLabels?.['mpr-cor']).toBeUndefined()
    expect(tab.mprRevision).toBe(5)
  })

  it.each(['MPR', '4D'] as const)('only retries the missing %s pane after the other planes have had time to arrive', async viewType => {
    const scope = effectScope()
    const tab = createMprTab()
    tab.viewType = viewType
    tab.viewportViewIds = { 'mpr-ax': 'ax', 'mpr-cor': 'cor', 'mpr-sag': 'sag' }
    const stage = createMprViewportStage()
    const { viewerTabs, views, activeTabKey } = scope.run(() =>
      createLifecycleHarness([tab], tab.key, undefined, undefined, stage))!
    try {
      await views.renderTab(tab.key)
      postApiMock.mockClear()
      bindViewMock.mockClear()
      vi.useFakeTimers()
      const current = viewerTabs.value[0]
      current.viewportImages = { 'mpr-ax': 'blob:first', 'mpr-cor': '', 'mpr-sag': '' }
      await vi.advanceTimersByTimeAsync(300)
      expect(bindViewMock).not.toHaveBeenCalled()
      current.viewportImages['mpr-cor'] = 'blob:second'
      await vi.advanceTimersByTimeAsync(2_000)
      expect(bindViewMock.mock.calls).toEqual([['sag']])
      expect(postApiMock).not.toHaveBeenCalled()

      // More frames from the ready panes must not loop the retry.
      current.viewportImages['mpr-ax'] = 'blob:scroll'
      await vi.advanceTimersByTimeAsync(3_000)
      expect(bindViewMock).toHaveBeenCalledTimes(1)
      current.viewportImages['mpr-sag'] = 'blob:last'
      await vi.advanceTimersByTimeAsync(50)

      current.viewportImages['mpr-cor'] = ''
      await vi.advanceTimersByTimeAsync(300)
      activeTabKey.value = 'different-study'
      await vi.advanceTimersByTimeAsync(2_000)
      expect(bindViewMock).toHaveBeenCalledTimes(1)
      activeTabKey.value = tab.key
      await vi.advanceTimersByTimeAsync(50)
      current.viewportImages['mpr-cor'] = 'blob:delayed'
      await vi.advanceTimersByTimeAsync(2_000)
      expect(bindViewMock).toHaveBeenCalledTimes(1)
    } finally {
      scope.stop()
      vi.useRealTimers()
      stage.remove()
    }
  })

  it('fills a missing MPR image without rolling back newer state-only metadata', () => {
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:mpr-cor-new'),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createMprHarness()
    const newerCrosshair = createMprCrosshair(0.64, 0.61)
    const staleCrosshair = createMprCrosshair(0.22, 0.25)

    viewerTabs.value = viewerTabs.value.map((item) => ({
      ...item,
      mprRevision: 5,
      viewportViewIds: {
        ...(item.viewportViewIds ?? {}),
        'mpr-cor': 'mpr-cor-view'
      },
      viewportImages: {
        ...(item.viewportImages ?? {}),
        'mpr-cor': ''
      },
      viewportMprStateRevisions: {
        ...(item.viewportMprStateRevisions ?? {}),
        'mpr-cor': 5
      },
      viewportCrosshairs: {
        ...(item.viewportCrosshairs ?? {}),
        'mpr-cor': newerCrosshair
      },
      viewportSliceLabels: {
        ...(item.viewportSliceLabels ?? {}),
        'mpr-cor': '8 / 12'
      }
    }))

    views.updateTabImage(
      'mpr-tab',
      {
        viewId: 'mpr-cor-view',
        imageFormat: 'png',
        mprRevision: 4,
        slice_info: { current: 1, total: 12 },
        mpr_crosshair: staleCrosshair
      },
      new Uint8Array([1, 2, 3])
    )

    const tab = viewerTabs.value[0]
    expect(tab.viewportImages?.['mpr-cor']).toBe('blob:mpr-cor-new')
    expect(tab.viewportCrosshairs?.['mpr-cor']).toEqual(newerCrosshair)
    expect(tab.viewportSliceLabels?.['mpr-cor']).toBe('8 / 12')
    expect(tab.viewportMprImageRevisions?.['mpr-cor']).toBe(4)
    expect(tab.viewportMprStateRevisions?.['mpr-cor']).toBe(5)
    expect(tab.mprRevision).toBe(5)
  })
})

describe('useViewerWorkspaceViews MPR segmentation preview updates', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function rejectedEdit() {
    const h = createMprHarness()
    h.viewerTabs.value[0].mprSegmentationDelivery = {
      viewId: 'mpr-ax-view', dataVersion: 'volume::' + 'a'.repeat(64), revision: 4, state: 'stale-interaction'
    }
    h.viewerTabs.value[0].viewportSegmentationOverlays = {}
    return h
  }

  it('keeps accepting independent MPR images after a rejected edit with a newer revision', () => {
    const { viewerTabs, views } = rejectedEdit()
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:after-rejection', revokeObjectURL: vi.fn() })
    views.updateTabImage('mpr-tab', {
      viewId: 'mpr-ax-view', imageFormat: 'png',
      mprSegmentationConfig: {
        ...viewerTabs.value[0].mprSegmentationConfig!, clientRevision: 3,
        thresholdRegions: []
      }
    }, new Uint8Array([1, 2, 3]))
    expect(viewerTabs.value[0].viewportImages?.['mpr-ax']).toBe('blob:after-rejection')
    expect(viewerTabs.value[0].mprSegmentationConfig?.clientRevision).toBe(4)
  })

  it.each(['image', 'state'])('never reintroduces highlights or metrics on a late %s after refusal', channel => {
    const { viewerTabs, views } = rejectedEdit()
    const tab = viewerTabs.value[0]
    const message = {
      viewId: 'mpr-ax-view', imageFormat: 'png' as const,
      mprSegmentationConfig: {
        ...tab.mprSegmentationConfig!, clientRevision: 4, thresholdRegions: []
      },
      mprSegmentationOverlay: {
        regions: [{
          regionId: 'r1', visible: true, rect: null, sampleRevision: 42,
          samples: { points: [1.5, 2.5, 512], totalCount: 1, sampledCount: 1 }
        }]
      }
    }
    if (channel === 'image') views.updateTabImage('mpr-tab', message, new Uint8Array([1, 2, 3]))
    else views.updateMprState('mpr-tab', message)
    const current = viewerTabs.value[0]
    expect(current.viewportSegmentationOverlays?.['mpr-ax']).toBeFalsy()
    expect(current.mprSegmentationConfig?.thresholdRegions).toHaveLength(1)
    expect(current.mprSegmentationDelivery?.state).toBe('stale-interaction')
  })

  it('accepts stale segmentation preview samples without rolling back the local config', () => {
    const { viewerTabs, views } = createMprHarness()

    views.updateTabImage(
      'mpr-tab',
      {
        viewId: 'mpr-ax-view',
        imageFormat: 'png',
        mprSegmentationConfig: {
          enabled: true,
          clientRevision: 3,
          selectedRegionId: 'r1',
          selectedVoi: false,
          selectedVoiId: null,
          thresholdRegions: [],
          voiSpheres: [],
          voiSphere: null
        },
        mprSegmentationOverlay: {
          regions: [
            {
              regionId: 'r1',
              visible: true,
              rect: null,
              sampleRevision: 9,
              samples: {
                points: [1.5, 2.5, 512],
                totalCount: 1,
                sampledCount: 1
              }
            }
          ]
        }
      },
      new Uint8Array([1, 2, 3])
    )

    const tab = viewerTabs.value[0]
    expect(tab.mprSegmentationConfig?.clientRevision).toBe(4)
    expect(tab.mprSegmentationConfig?.thresholdRegions).toHaveLength(1)
    expect(tab.viewportSegmentationOverlays?.['mpr-ax']?.regions[0]?.samples?.points).toEqual([1.5, 2.5, 512])
  })

  it('accepts stale segmentation preview world guides before samples are available', () => {
    const { viewerTabs, views } = createMprHarness()
    const guideWorldPoints = [
      { x: -1, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 1, y: 2, z: 0 },
      { x: -1, y: 2, z: 0 }
    ]

    views.updateTabImage(
      'mpr-tab',
      {
        viewId: 'mpr-ax-view',
        imageFormat: 'png',
        mprSegmentationConfig: {
          enabled: true,
          clientRevision: 3,
          selectedRegionId: 'r1',
          selectedVoi: false,
          selectedVoiId: null,
          thresholdRegions: [],
          voiSpheres: [],
          voiSphere: null
        },
        mprSegmentationOverlay: {
          regions: [
            {
              regionId: 'r1',
              visible: true,
              rect: null,
              guideWorldPoints,
              guideAuthoritative: true,
              guideIntersectsPlane: true,
              sampleRevision: 10
            }
          ]
        }
      },
      new Uint8Array([1, 2, 3])
    )

    const tab = viewerTabs.value[0]
    expect(tab.mprSegmentationConfig?.clientRevision).toBe(4)
    expect(tab.mprSegmentationConfig?.thresholdRegions).toHaveLength(1)
    expect(tab.viewportSegmentationOverlays?.['mpr-ax']?.regions[0]?.guideWorldPoints).toEqual(guideWorldPoints)
    expect(tab.viewportSegmentationOverlays?.['mpr-ax']?.regions[0]?.guideAuthoritative).toBe(true)
  })

  describe.each(['image', 'state'])('MPR %s samples', (channel) => {
    it.each([
      { name: 'null from an empty mask on the same plane', sampleRevision: 70, samples: null },
      { name: 'explicit empty list', sampleRevision: 70, samples: { points: [], sampledCount: 0, totalCount: 0 } },
      { name: 'different plane with a lower hash', sampleRevision: 10, samples: undefined },
      { name: 'different plane with a higher hash', sampleRevision: 80, samples: undefined },
      { name: 'unknown sample revision', sampleRevision: 0, samples: undefined }
    ])('never copies previous intensities into a replacement overlay with $name', ({ sampleRevision, samples }) => {
      const { viewerTabs, views } = createMprHarness()
      const region = { regionId: 'r1', visible: true, rect: null }
      const next = { ...region, sampleRevision, samples }
      const initial = { ...region, sampleRevision: 70, samples: { points: [8, 12, 512], sampledCount: 1, totalCount: 1 } }
      for (const item of [initial, next]) {
        const update = { viewId: 'mpr-ax-view', imageFormat: 'png' as const, mprSegmentationOverlay: { regions: [item] } }
        if (channel === 'image') views.updateTabImage('mpr-tab', update, new Uint8Array([1, 2, 3]))
        else views.updateMprState('mpr-tab', update)
        expect(viewerTabs.value[0]!.viewportSegmentationOverlays?.['mpr-ax']?.regions[0]).toEqual(item)
      }
    })
  })

  it('commits MPR annotations by viewport, distinguishes omitted data and removes deleted arrows', () => {
    const { viewerTabs, views } = createMprHarness()
    const frame = { viewId: 'mpr-ax-view', imageFormat: 'png' as const }
    const arrow: AnnotationOverlay = {
      annotationId: 'one', toolType: 'arrow', points: [{ x: .3, y: .2 }, { x: .5, y: .6 }],
      color: '#ffffff', text: 'Confirmed', size: 'md', scope: 'image', sliceIndex: 1
    }
    const items = () => viewerTabs.value[0]!.viewportAnnotations?.['mpr-ax']
    views.updateTabImage('mpr-tab', { ...frame, annotations: [arrow] }, new Uint8Array([1]))
    expect(items()).toEqual([arrow])
    views.updateTabImage('mpr-tab', frame, new Uint8Array([2]))
    expect(items()).toEqual([arrow])
    views.updateTabImage('mpr-tab', { ...frame, annotations: [] }, new Uint8Array([3]))
    expect(items()).toEqual([])
  })

  describe.each(['image', 'state'])('MPR %s overlay provenance', channel => {
    const plane: MprPlaneInfo = {
      viewport: 'mpr-ax',
      centerWorld: [54.4, -15, 100.2], cursorCenterWorld: [54.4, -15, 100.2],
      rowWorld: [0, 1, 0], colWorld: [1, 0, 0], normalWorld: [0, 0, 1],
      row: [0, 1, 0], col: [1, 0, 0], normal: [0, 0, 1],
      pixelSpacingRowMm: 1.5, pixelSpacingColMm: 0.8, pixelSpacingNormalMm: 1.2,
      outputShape: [41, 57], isOblique: false
    }
    const region = {
      regionId: 'r1', visible: true, rect: null, sampleRevision: 80,
      samples: { points: [8, 12, 512], sampledCount: 1, totalCount: 1 }
    }
    const cases: { name: string; changed: boolean; patch: Partial<MprPlaneInfo> }[] = [
      { name: 'the same sampling plane with a new cursor', changed: false, patch: { cursorCenterWorld: [56, -15, 100.2] } },
      { name: 'zooming and panning', changed: false, patch: { imageToCanvasMatrix: [[2, 0, 54], [0, 2, 30], [0, 0, 1]] } },
      { name: 'a different slice', changed: true, patch: { centerWorld: [54.4, -15, 103.8] } },
      { name: 'an oblique rotation', changed: true, patch: {
        rowWorld: [0, 0.8, 0.6], normalWorld: [0, -0.6, 0.8], isOblique: true
      } },
      { name: 'a new sampling grid', changed: true, patch: { outputShape: [82, 114] } },
      { name: 'different physical spacing', changed: true, patch: { pixelSpacingColMm: 1 } }
    ]
    it.each(cases)('handles an omitted threshold overlay after $name', ({ changed, patch }) => {
      const { viewerTabs, views } = createMprHarness()
      const key = 'mpr-ax'
      const header = { viewId: 'mpr-ax-view', imageFormat: 'png' as const }
      const overlay = () => viewerTabs.value[0]!.viewportSegmentationOverlays?.[key]
      views.updateTabImage('mpr-tab', {
        ...header, mprRevision: 1, mprPlane: plane, mprSegmentationOverlay: { regions: [region] }
      }, new Uint8Array([1, 2, 3]))
      expect(overlay()?.regions[0]).toEqual(region)
      const preview = {
        ...header, mprRevision: 2, mprPlane: { ...plane, ...patch },
        metadataMode: 'mpr-crosshair-preview' as const
      }
      if (channel === 'image') views.updateTabImage('mpr-tab', preview, new Uint8Array([4, 5, 6]))
      else views.updateMprState('mpr-tab', preview)
      expect(viewerTabs.value[0]!.viewportPlanes?.[key]?.centerWorld).toEqual(preview.mprPlane.centerWorld)
      expect(overlay()).toEqual(changed ? null : { regions: [region] })
      const replacement = { ...region, sampleRevision: 13, samples: { ...region.samples, points: [8, 12, 64] } }
      views.updateTabImage('mpr-tab', {
        ...header, mprRevision: 3, mprPlane: preview.mprPlane, mprSegmentationOverlay: { regions: [replacement] }
      }, new Uint8Array([7, 8, 9]))
      expect(overlay()?.regions[0]).toEqual(replacement)
    })
  })

  it('preserves segmentation overlay samples when an image update has no segmentation payload', () => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:mpr-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createMprHarness()
    const existingOverlay = {
      regions: [
        {
          regionId: 'r1',
          visible: true,
          rect: null,
          sampleRevision: 7,
          samples: {
            points: [8, 12, 512],
            totalCount: 1,
            sampledCount: 1
          }
        }
      ]
    }
    viewerTabs.value = viewerTabs.value.map((item) =>
      item.key === 'mpr-tab'
        ? {
            ...item,
            viewportSegmentationOverlays: {
              ...(item.viewportSegmentationOverlays ?? createEmptyMprSegmentationOverlays()),
              'mpr-ax': existingOverlay
            }
          }
        : item
    )

    views.updateTabImage(
      'mpr-tab',
      {
        viewId: 'mpr-ax-view',
        imageFormat: 'png',
        window_info: { ww: 1200, wl: 400 }
      },
      new Uint8Array([9, 9, 9])
    )

    const tab = viewerTabs.value[0]
    expect(tab.windowLabel).toBe('WW 1200  WL 400')
    expect(tab.viewportSegmentationOverlays?.['mpr-ax']).toEqual(existingOverlay)
    expect(tab.mprSegmentationConfig?.clientRevision).toBe(4)
  })

  it('treats MPR pixel-only updates as image/window changes without overlay or geometry changes', () => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:mpr-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createMprHarness()
    const previousMeasurements = viewerTabs.value[0].viewportMeasurements?.['mpr-ax']
    const previousTransform = viewerTabs.value[0].viewportTransformStates?.['mpr-ax']
    const previousCrosshair = createMprCrosshair(0.52, 0.48)
    const existingOverlay = {
      regions: [
        {
          regionId: 'r1',
          visible: true,
          rect: null,
          sampleRevision: 7,
          samples: {
            points: [8, 12, 512],
            totalCount: 1,
            sampledCount: 1
          }
        }
      ]
    }
    viewerTabs.value = viewerTabs.value.map((item) =>
      item.key === 'mpr-tab'
        ? {
            ...item,
            viewportSegmentationOverlays: {
              ...(item.viewportSegmentationOverlays ?? createEmptyMprSegmentationOverlays()),
              'mpr-ax': existingOverlay
            },
            viewportCrosshairs: {
              ...(item.viewportCrosshairs ?? {}),
              'mpr-ax': previousCrosshair
            }
          }
        : item
    )

    views.updateTabImage(
      'mpr-tab',
      {
        viewId: 'mpr-ax-view',
        imageFormat: 'png',
        renderIntent: 'pixel-only',
        window_info: { ww: 1500, wl: 300 },
        measurements: [],
        mprSegmentationOverlay: { regions: [] },
        transform: {
          ...createDefaultTransformInfo(),
          zoom: 8,
          offsetX: 99,
          offsetY: 99
        }
      },
      new Uint8Array([1, 2, 3])
    )

    const tab = viewerTabs.value[0]
    expect(tab.windowLabel).toBe('WW 1500  WL 300')
    expect(tab.viewportMeasurements?.['mpr-ax']).toBe(previousMeasurements)
    expect(tab.viewportTransformStates?.['mpr-ax']).toBe(previousTransform)
    expect(tab.viewportCrosshairs?.['mpr-ax']).toEqual(previousCrosshair)
    expect(tab.viewportCornerInfos?.['mpr-ax']?.tags?.windowLevel).toEqual(['WW 1500  WL 300'])
    expect(tab.viewportSegmentationOverlays?.['mpr-ax']).toEqual(existingOverlay)
  })

  it.each([
    ['geometry-preview', undefined], ['full', false]
  ] as const)('keeps a late slab preview out of the submitted MPR controls (%s)', (intent, batchFinal) => {
    let seq = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:slab-' + ++seq),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createMprHarness()
    const config = (thickness: number) => {
      const config = createDefaultMprMipConfig()
      config.enabled = true
      config.viewports['mpr-ax'].thickness = thickness
      return config
    }
    viewerTabs.value[0].mprMipConfig = config(10)
    views.updateTabImage('mpr-tab', {
      viewId: 'mpr-ax-view', imageFormat: 'png', renderIntent: intent, mprBatchFinal: batchFinal,
      mprBatchId: batchFinal === false ? 'drag:4:preview' : undefined, mprMipConfig: config(17)
    }, new Uint8Array([4, 5, 6]))
    // The paint label describes the incoming plane, but cannot instruct the
    // next COR drag to include an obsolete AX thickness.
    expect(viewerTabs.value[0].viewportProjections?.['mpr-ax']).toMatchObject({ algorithm: 'maximum', thickness: 17 })
    expect(viewerTabs.value[0].mprMipConfig).toEqual(config(10))
    views.updateTabImage('mpr-tab', {
      viewId: 'mpr-ax-view', imageFormat: 'png', renderIntent: 'full', mprBatchFinal: false,
      mprBatchId: null, mprMipConfig: config(12)
    }, new Uint8Array([7, 8, 9]))
    expect(viewerTabs.value[0].viewportProjections?.['mpr-ax']).toMatchObject({ thickness: 12, provisional: false })
    expect(viewerTabs.value[0].mprMipConfig).toEqual(config(12))
  })

  it('lets MPR geometry-preview update transform and measurements while preserving segmentation samples', () => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:mpr-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createMprHarness()
    const existingOverlay = {
      regions: [
        {
          regionId: 'r1',
          visible: true,
          rect: null,
          sampleRevision: 9,
          samples: {
            points: [1, 2, 512],
            totalCount: 1,
            sampledCount: 1
          }
        }
      ]
    }
    viewerTabs.value = viewerTabs.value.map((item) =>
      item.key === 'mpr-tab'
        ? {
            ...item,
            viewportSegmentationOverlays: {
              ...(item.viewportSegmentationOverlays ?? createEmptyMprSegmentationOverlays()),
              'mpr-ax': existingOverlay
            }
          }
        : item
    )
    const nextTransform = {
      ...createDefaultTransformInfo(),
      zoom: 2.25,
      offsetX: 30,
      offsetY: -12
    }
    const nextCrosshair = createMprCrosshair(0.61, 0.42)
    const nextMeasurements: MeasurementOverlay[] = [
      {
        measurementId: 'm1',
        toolType: 'line',
        points: [{ x: 0.25, y: 0.35 }, { x: 0.75, y: 0.85 }],
        labelLines: ['12 mm']
      }
    ]

    views.updateTabImage(
      'mpr-tab',
      {
        viewId: 'mpr-ax-view',
        imageFormat: 'png',
        renderIntent: 'geometry-preview',
        measurements: nextMeasurements,
        mpr_crosshair: nextCrosshair,
        mprSegmentationOverlay: { regions: [] },
        transform: nextTransform
      },
      new Uint8Array([4, 5, 6])
    )

    const tab = viewerTabs.value[0]
    expect(tab.viewportMeasurements?.['mpr-ax']).toEqual(nextMeasurements)
    expect(tab.viewportTransformStates?.['mpr-ax']).toEqual(nextTransform)
    expect(tab.viewportCrosshairs?.['mpr-ax']).toEqual(nextCrosshair)
    expect(tab.viewportCornerInfos?.['mpr-ax']?.tags?.transform2dState).toBeUndefined()
    expect(tab.viewportSegmentationOverlays?.['mpr-ax']).toEqual(existingOverlay)
  })

  it('accepts MPR model-rotate preview segmentation guide overlays', () => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:mpr-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createMprHarness()
    const guidePoints = [
      { x: 0.2, y: 0.25 },
      { x: 0.8, y: 0.25 },
      { x: 0.75, y: 0.7 },
      { x: 0.25, y: 0.65 }
    ]

    views.updateTabImage(
      'mpr-tab',
      {
        viewId: 'mpr-ax-view',
        imageFormat: 'jpeg',
        metadataMode: 'mpr-model-rotate-preview',
        mprSegmentationOverlay: {
          regions: [
            {
              regionId: 'r1',
              visible: true,
              rect: null,
              guidePoints,
              guideAuthoritative: true,
              guideIntersectsPlane: true,
              sampleRevision: 12
            }
          ]
        }
      },
      new Uint8Array([7, 8, 9])
    )

    const tab = viewerTabs.value[0]
    expect(tab.viewportSegmentationOverlays?.['mpr-ax']?.regions[0]?.guidePoints).toEqual(guidePoints)
    expect(tab.viewportSegmentationOverlays?.['mpr-ax']?.regions[0]?.guideAuthoritative).toBe(true)
  })

  it.each(['png', 'jpeg', 'webp'] as const)('preserves MPR measurements when a %s image update omits overlay fields', (imageFormat) => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:mpr-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createMprHarness()
    const previousMeasurements = viewerTabs.value[0].viewportMeasurements?.['mpr-ax']
    const previousTransform = viewerTabs.value[0].viewportTransformStates?.['mpr-ax']

    views.updateTabImage(
      'mpr-tab',
      {
        viewId: 'mpr-ax-view',
        imageFormat,
        window_info: { ww: 1100, wl: 350 }
      },
      new Uint8Array([4, 5, 6])
    )

    const tab = viewerTabs.value[0]
    expect(tab.windowLabel).toBe('WW 1100  WL 350')
    expect(tab.viewportMeasurements?.['mpr-ax']).toBe(previousMeasurements)
    expect(tab.viewportTransformStates?.['mpr-ax']).toBe(previousTransform)
  })

  it('clears MPR measurements only when the payload explicitly contains an empty measurements array', () => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:mpr-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createMprHarness()

    views.updateTabImage(
      'mpr-tab',
      {
        viewId: 'mpr-ax-view',
        imageFormat: 'png',
        measurements: []
      },
      new Uint8Array([7, 8, 9])
    )

    expect(viewerTabs.value[0].viewportMeasurements?.['mpr-ax']).toEqual([])
  })

  it('preserves MPR viewport transform when a preview update sends transform as null', () => {
    let urlIndex = 0
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:mpr-${++urlIndex}`),
      revokeObjectURL: vi.fn()
    })
    const { viewerTabs, views } = createMprHarness()
    const previousTransform = viewerTabs.value[0].viewportTransformStates?.['mpr-ax']

    views.updateTabImage(
      'mpr-tab',
      {
        viewId: 'mpr-ax-view',
        imageFormat: 'png',
        transform: null
      },
      new Uint8Array([10, 11, 12])
    )

    expect(viewerTabs.value[0].viewportTransformStates?.['mpr-ax']).toBe(previousTransform)
  })
})
